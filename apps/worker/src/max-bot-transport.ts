import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { request } from 'node:https';

// The same public trust anchor as the CUP login bot. Never extend the process trust store.
const rootDigest = '936a43fea6e8e525bcc0f81acd9c3d21b4fc4b9b68acea7906d698005afc6504';

export function verifyMaxRoot(pem: Buffer) {
  if (createHash('sha256').update(pem).digest('hex') !== rootDigest)
    throw new Error('MAX_CA_MISMATCH');
  return pem.toString('ascii');
}

export async function readMaxRoot() {
  return verifyMaxRoot(await readFile('/run/phub/max-bot-root.pem'));
}

export function postMaxMessage(url: string, init: RequestInit, ca: string): Promise<Response> {
  if (
    !/^https:\/\/platform-api2\.max\.ru\/messages\?user_id=[1-9][0-9]{0,18}&disable_link_preview=true$/.test(
      url,
    ) ||
    init.method !== 'POST' ||
    typeof init.body !== 'string' ||
    !init.signal ||
    !ca
  )
    throw new Error('MAX_REQUEST_INVALID');
  const body = init.body;
  return new Promise((resolve, reject) => {
    const req = request(
      url,
      {
        method: 'POST',
        ca,
        rejectUnauthorized: true,
        minVersion: 'TLSv1.2',
        agent: false,
        signal: init.signal ?? undefined,
        headers: Object.fromEntries(new Headers(init.headers)),
      },
      (res) => {
        const status = res.statusCode ?? 0;
        if (
          status !== 200 ||
          !res.headers['content-type']?.toLowerCase().startsWith('application/json')
        ) {
          res.destroy();
          resolve(new Response(null, { status: status >= 400 && status < 500 ? status : 502 }));
          return;
        }
        const chunks: Buffer[] = [];
        let size = 0;
        res.on('error', reject);
        res.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > 16_384) res.destroy(new Error('MAX_RESPONSE_LIMIT'));
          else chunks.push(chunk);
        });
        res.on('end', () =>
          resolve(
            new Response(Buffer.concat(chunks).toString('utf8'), {
              headers: { 'Content-Type': 'application/json' },
            }),
          ),
        );
      },
    );
    req.on('error', reject);
    req.end(body);
  });
}
