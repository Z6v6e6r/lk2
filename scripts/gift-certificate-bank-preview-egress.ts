import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { request } from 'node:https';
import { readFileSync } from 'node:fs';

import {
  dispatchGiftFiscalProfile,
  findGiftFiscalProfile,
  type FiscalWire,
} from '../apps/api/src/gift-certificates/gift-certificate-fiscal-test.js';

import { readGiftTestProfiles } from '../apps/api/src/gift-certificates/gift-certificate-test-profiles.js';

type Route = readonly [hostname: string, path: string, contentType: string];
const routes = new Map<string, Route>([
  ['/tbank-init', ['securepay.tinkoff.ru', '/v2/Init', 'application/json']],
  ['/tbank-status', ['securepay.tinkoff.ru', '/v2/GetState', 'application/json']],
  [
    '/alfa-register',
    ['alfa.rbsuat.com', '/payment/rest/register.do', 'application/x-www-form-urlencoded'],
  ],
  [
    '/alfa-status',
    [
      'alfa.rbsuat.com',
      '/payment/rest/getOrderStatusExtended.do',
      'application/x-www-form-urlencoded',
    ],
  ],
]);

if (process.env.LISTEN_PID !== String(process.pid) || process.env.LISTEN_FDS !== '1') {
  throw new Error('Expected the gift preview systemd socket');
}
const ca = readFileSync('/etc/padlhub-giftcard-preview/bank-tls-root.pem');
const fiscalFile = process.env.GIFT_CERTIFICATE_FISCAL_TEST_PROFILE_FILE;
const fiscalProfiles = fiscalFile ? readGiftTestProfiles(fiscalFile) : [];
const maxBytes = 32768;
let active = 0;

async function collect(stream: IncomingMessage, maximum: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const data of stream) {
    const chunk = data as Buffer;
    size += chunk.length;
    if (size > maximum) throw new Error('Message too large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function observeRegistration(path: string, response: Buffer): void {
  if (path !== '/v2/Init' && path !== '/payment/rest/register.do') return;
  try {
    const result = JSON.parse(response.toString('utf8')) as Record<string, unknown>;
    const rawUrl = result.PaymentURL ?? result.formUrl;
    const url = typeof rawUrl === 'string' ? new URL(rawUrl) : undefined;
    const hostname = url?.hostname;
    const publicHost = hostname && /^[a-z0-9.-]{1,253}$/.test(hostname) ? hostname : undefined;
    const code = result.ErrorCode ?? result.errorCode;
    const name = url?.pathname.split('/').filter(Boolean) ?? [];
    console.info(
      JSON.stringify({
        operation: path,
        code:
          typeof code === 'number' || (typeof code === 'string' && /^\d{1,8}$/.test(code))
            ? code
            : undefined,
        accepted: result.Success === true || typeof result.orderId === 'string',
        tbankFields:
          path === '/v2/Init'
            ? ['TerminalKey', 'OrderId', 'Amount', 'PaymentId'].filter((key) => key in result)
            : undefined,
        formHost: publicHost,
        formPath: name
          .map((part) =>
            [
              'new',
              'payment',
              'merchants',
              'eacq',
              'payment_ru.html',
              'v2',
              'pay',
              'demo',
              'test',
              'form',
            ].includes(part)
              ? part
              : 'id',
          )
          .join('/'),
      }),
    );
  } catch {
    console.info(JSON.stringify({ operation: path, malformedResponse: true }));
  }
}

async function forward(
  input: IncomingMessage,
  output: ServerResponse,
  [hostname, path, contentType]: Route,
): Promise<void> {
  const body = await collect(input, 4096);
  if (hostname === 'securepay.tinkoff.ru') {
    const parsed = JSON.parse(body.toString('utf8')) as { TerminalKey?: unknown };
    const terminal = parsed?.TerminalKey;
    if (typeof terminal !== 'string' || !/^[A-Za-z0-9_-]{1,60}DEMO$/.test(terminal)) {
      output.writeHead(400).end();
      return;
    }
  }
  await new Promise<void>((resolve, reject) => {
    const controller = new AbortController();
    const stop = setTimeout(() => controller.abort(), 5000);
    const upstream = request(
      {
        hostname,
        port: 443,
        path,
        method: 'POST',
        ca,
        rejectUnauthorized: true,
        minVersion: 'TLSv1.2',
        signal: controller.signal,
        headers: {
          'Content-Type': contentType,
          Accept: 'application/json',
          'Content-Length': body.length,
        },
      },
      (response) => {
        void collect(response, maxBytes)
          .then((data) => {
            if (response.statusCode !== 200) output.writeHead(502).end();
            else {
              observeRegistration(path, data);
              output.writeHead(200, { 'Content-Type': 'application/json' }).end(data);
            }
            resolve();
          })
          .catch(reject);
      },
    );
    upstream.on('error', reject);
    upstream.end(body);
    output.once('close', () => {
      clearTimeout(stop);
      controller.abort();
    });
  });
}

const testFiscalWire: FiscalWire = (options, body) =>
  new Promise((resolve, reject) => {
    const upstream = request(
      {
        ...options,
        // These routes still verify peer TLS. Non-200 provider statuses are evidence for reconciliation.
        rejectUnauthorized: true,
        minVersion: 'TLSv1.2',
        signal: AbortSignal.timeout(5500),
        headers: {
          Accept: 'application/json',
          ...(body === undefined
            ? {}
            : { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) }),
          ...options.headers,
        },
      },
      (response) => {
        void collect(response, maxBytes)
          .then((data) => {
            const status = response.statusCode ?? 502;
            resolve({
              status,
              body: status === 200 && data.length ? JSON.parse(data.toString('utf8')) : null,
            });
          })
          .catch(reject);
      },
    );
    upstream.on('error', reject);
    upstream.end(body);
  });

async function forwardTestFiscal(input: IncomingMessage, output: ServerResponse) {
  const body = await collect(input, 1024);
  const command: unknown = JSON.parse(body.toString('utf8'));
  if (input.url === '/test-fiscal-ready') {
    output.writeHead(findGiftFiscalProfile(fiscalProfiles, command) ? 204 : 503).end();
    return;
  }
  const result = await dispatchGiftFiscalProfile(command, fiscalProfiles, testFiscalWire);
  if (!result) {
    output.writeHead(204).end();
    return;
  }
  output.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(result));
}

createServer(
  { requestTimeout: 8000, headersTimeout: 4000, maxHeaderSize: 4096 },
  (input, output) => {
    const route = input.method === 'POST' && routes.get(input.url ?? '');
    const fiscal =
      input.method === 'POST' &&
      (input.url === '/test-fiscal' || input.url === '/test-fiscal-ready');
    if ((!route && !fiscal) || active >= 8) {
      output.writeHead(route || fiscal ? 429 : 404).end();
      return;
    }
    active += 1;
    const result = route ? forward(input, output, route) : forwardTestFiscal(input, output);
    void result
      .catch(() => {
        if (!output.headersSent) output.writeHead(502).end();
      })
      .finally(() => {
        active -= 1;
      });
  },
).listen({ fd: 3 });
