import { fstatSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { Pool } from 'pg';
import { z } from 'zod';
import { giftOperator } from './gift-operator.js';

// One private, mode 0600 systemd socket belonging to the CUP bridge. No TCP listener.
const env = process.env;
if (env.LISTEN_PID !== String(process.pid) || env.LISTEN_FDS !== '1' || !fstatSync(3).isSocket())
  throw new Error('OPERATOR_SOCKET_REQUIRED');
const pool = new Pool({
  host: z
    .string()
    .regex(/^\/run\/[a-zA-Z0-9_-]+$/)
    .parse(env.GIFT04_SOCKET_DIR),
  port: 5432,
  database: 'gift04',
  user: 'giftoperator',
  max: 4,
  connectionTimeoutMillis: 1500,
  options:
    '-c statement_timeout=2500 -c lock_timeout=1500 -c idle_in_transaction_session_timeout=5000',
});
pool.on('error', () => console.error('OPERATOR_DATABASE_UNAVAILABLE'));
const handle = giftOperator(
  pool,
  z.string().uuid().parse(env.GIFT04_TENANT_ID),
  readFileSync(z.string().parse(env.GIFT04_LOOKUP_KEY_FILE)),
  readFileSync(z.string().parse(env.GIFT04_PHONE_KEY_FILE)),
);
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
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of req.iterator({ destroyOnReturn: false })) {
        size += (chunk as Buffer).length;
        if (size > 4096) {
          res.writeHead(413).end();
          return;
        }
        chunks.push(chunk as Buffer);
      }
      const result = await handle(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(result));
    }
    void run().catch(() => {
      console.error('OPERATOR_REQUEST_FAILED');
      res.writeHead(503).end();
    });
  },
);
server.listen({ fd: 3 }, () => {
  const address = server.address();
  if (address !== null && typeof address !== 'string') {
    server.close();
    throw new Error('UNIX_ONLY');
  }
});
