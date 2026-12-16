import { createHmac, timingSafeEqual } from 'node:crypto';
import { readFileSync, chmodSync } from 'node:fs';
import { createServer } from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';
import { Pool } from 'pg';
import { z } from 'zod';
import { transport } from './device.js';
import { alfaTransport } from './providers.js';
import { sales, configSchema } from './sales.js';

async function main() {
  const root = '/run/credentials/padlhub-gift04.service';
  if (process.env.CREDENTIALS_DIRECTORY !== root || !process.getuid?.()) throw Error('CLOSED');
  const read = (name: string) => readFileSync(root + '/' + name, 'utf8');
  const config = configSchema.parse(JSON.parse(read('profile')));
  const api = z
    .strictObject({ publicId: z.string(), secret: z.string() })
    .parse(JSON.parse(read('cloud')));
  const pool = new Pool({
    host: '/run/gift04-pg',
    database: 'gift04',
    user: 'gift04worker',
    port: 5432,
    ssl: false,
    application_name: 'gift04',
    max: 12,
    query_timeout: 9000,
    statement_timeout: 8000,
    connectionTimeoutMillis: 4000,
  });
  pool.on('error', () => console.error('GIFT04_DB_DISCONNECTED'));
  const check = await pool.query<{
    ok: boolean;
  }>(`select current_database()='gift04' and session_user=current_user
 and current_user='gift04worker' and not (rolsuper or rolbypassrls or rolcreaterole or rolcreatedb)
 and current_setting('fsync')='on' and inet_server_addr() is null
 and not exists(select from pg_auth_members where member=pg_roles.oid)
 and not exists(select from pg_class where relnamespace='gift04'::regnamespace and relowner=pg_roles.oid)
 and not has_any_column_privilege(current_user,'gift04.events','INSERT,UPDATE')
 and not has_any_column_privilege(current_user,'gift04.certificates','UPDATE')
 and not has_column_privilege(current_user,'gift04.orders','refund_hold','UPDATE')
 and not has_column_privilege(current_user,'gift04.orders','redemption_reserved','UPDATE')
 and not exists(select from pg_class where relnamespace='gift04'::regnamespace and relkind='r'
 and has_table_privilege(current_user,pg_class.oid,'TRUNCATE,DELETE'))
 and (select count(*)=2 from pg_trigger where tgrelid='gift04.orders'::regclass and tgname in ('guard','journal') and tgenabled='O')
 and row_security_active('gift04.orders') and row_security_active('gift04.certificates')
 and not has_table_privilege(current_user,'gift04.events','INSERT,UPDATE,DELETE')
 and not has_table_privilege(current_user,'gift04.certificates','UPDATE,DELETE')
 as ok from pg_roles where rolname=session_user`);
  if (check.rows[0]?.ok !== true) throw Error('ISOLATION');
  const app = sales(
    pool,
    config,
    alfaTransport(read('alfa'), root + '/ca', config.route.merchant),
    transport(api.publicId, api.secret, config.shop.publicIdSha),
    api.secret,
  );
  const orderKey = Buffer.from(
    z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .parse(read('order-key')),
    'hex',
  );
  // Private socket for the trusted order service. Proxies must expose only /receipt.
  const server = createServer({ requestTimeout: 15000, headersTimeout: 10000 }, (req, res) => {
    void (async () => {
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Content-Type', 'application/json');
      try {
        if (req.method !== 'POST' || !['/receipt', '/orders'].includes(req.url ?? ''))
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
  const sock = '/run/padlhub-gift04/orders.sock';
  server.listen(sock, () => chmodSync(sock, 0o660));
  // Bound concurrency and back off infrastructure failures. PostgreSQL holds the schedule.
  async function poll() {
    let delay = 1000;
    for (;;) {
      try {
        const result = await app.tick();
        delay = 1000;
        if (result !== 'IDLE' && result !== 'SETTLED') console.log('GIFT04', result);
        await sleep(result === 'IDLE' ? 1000 : 100);
      } catch {
        console.error('GIFT04_PROCESSING_FAILED');
        await sleep(delay);
        delay = Math.min(30000, delay * 2);
      }
    }
  }
  await Promise.all([poll(), poll(), poll(), poll()]);
}
void main().catch(() => {
  console.error('GIFT04_CLOSED');
  process.exit(1);
});
