import { fstatSync } from 'node:fs';
import { createServer } from 'node:http';
import { z } from 'zod';

const common = { tenant: z.uuid(), actorRef: z.string().regex(/^[0-9a-f]{64}$/) };
export const query = z.discriminatedUnion('action', [
  z.strictObject({ ...common, action: z.literal('issued'), before: z.uuid().optional() }),
  z.strictObject({ ...common, action: z.literal('detail'), order: z.uuid() }),
]);

// An inherited, bridge-only systemd socket. Never mount this handler on the storefront.
export function privateRegistry(read: (input: unknown) => Promise<unknown>) {
  if (
    process.env.LISTEN_PID !== String(process.pid) ||
    process.env.LISTEN_FDS !== '1' ||
    process.env.LISTEN_FDNAMES !== 'gift-service' ||
    !fstatSync(3).isSocket()
  )
    throw Error('REGISTRY_SOCKET_REQUIRED');
  const server = createServer(
    { requestTimeout: 4000, headersTimeout: 3000, maxHeaderSize: 2048 },
    (req, res) => {
      res.setHeader('Cache-Control', 'private, no-store');
      if (
        req.method !== 'POST' ||
        req.url !== '/service' ||
        req.headers['content-type'] !== 'application/json'
      ) {
        res.writeHead(404).end();
        return;
      }
      async function run() {
        let size = 0;
        const chunks: Buffer[] = [];
        for await (const part of req.iterator({ destroyOnReturn: false })) {
          size += (part as Buffer).length;
          if (size > 1024) {
            res.writeHead(413).end();
            return;
          }
          chunks.push(part as Buffer);
        }
        const result = await read(JSON.parse(Buffer.concat(chunks).toString()));
        res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(result));
      }
      void run().catch(() => res.writeHead(503).end());
    },
  );
  server.listen({ fd: 3 }, () => {
    const address = server.address();
    if (address !== null && typeof address !== 'string') {
      server.close();
      throw Error('UNIX_ONLY');
    }
  });
}
