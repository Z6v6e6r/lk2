import { createHmac, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import type { sales } from './sales.js';

export function orderServer(app: ReturnType<typeof sales>, orderKey: Buffer) {
  // Private socket for the trusted order service. Proxies must expose only /receipt.
  return createServer({ requestTimeout: 15000, headersTimeout: 10000 }, (req, res) => {
    void (async () => {
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Content-Type', 'application/json');
      try {
        if (req.method !== 'POST' || !['/receipt', '/orders', '/decline'].includes(req.url ?? ''))
          throw Error('PATH');
        const chunks: Buffer[] = [];
        let size = 0;
        for await (const part of req) {
          const buf = Buffer.from(part as Uint8Array);
          size += buf.length;
          if (size > 16384) throw Error('SIZE');
          chunks.push(buf);
        }
        const body = Buffer.concat(chunks);
        if (req.url === '/receipt') {
          const mac = req.headers['content-hmac'];
          if (typeof mac !== 'string') throw Error('SIGNATURE');
          res.end(JSON.stringify(await app.webhook(body, mac)));
        } else {
          const raw = req.headers['x-gift-signature'];
          const at = req.headers['x-gift-time'];
          if (
            typeof raw !== 'string' ||
            typeof at !== 'string' ||
            !/^\d{13}$/.test(at) ||
            Math.abs(Date.now() - Number(at)) > 60000
          )
            throw Error('AUTH');
          const expected = createHmac('sha256', orderKey)
            .update(at + '.')
            .update(body)
            .digest();
          const sig = Buffer.from(raw, 'base64');
          if (sig.length !== expected.length || !timingSafeEqual(sig, expected))
            throw Error('AUTH');
          const data = JSON.parse(body.toString('utf8')) as unknown;
          if (req.url === '/decline') {
            res.end(JSON.stringify(await app.decline(data)));
            return;
          }
          const form = await app.start(data);
          res.statusCode = form ? 200 : 202;
          res.end(JSON.stringify({ formUrl: form }));
        }
      } catch {
        res.writeHead(503);
        res.end('{"code":1}');
      }
    })().catch(() => res.destroy());
  });
}
