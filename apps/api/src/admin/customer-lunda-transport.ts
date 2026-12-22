import type { KeyObject } from 'node:crypto';
import { isIP } from 'node:net';
import { createServer, type TLSSocket } from 'node:tls';
import { z } from 'zod';
import { createCustomerLundaImporter, createLundaCursorReader } from '@phub/database/customers';

type Database = Parameters<typeof createCustomerLundaImporter>[0];
type Config = {
  host: string;
  port: number;
  ca: string;
  cert: string;
  key: string;
  peer: string;
  tenant: string;
  station: string;
  account: string;
  courts: readonly string[];
  verifier: KeyObject;
  stillCurrent: () => Promise<boolean>;
  unavailable: () => void;
  timeoutMs?: number;
};

const protocol = 'cup-lunda-import/1';
const uuid = z.uuid().regex(/^[a-f0-9-]+$/);
const base = { tenant: uuid, station: uuid, account: uuid, nonce: uuid };
const command = z.discriminatedUnion('action', [
  z.strictObject({ ...base, action: z.literal('cursor') }),
  z.strictObject({
    ...base,
    action: z.literal('page'),
    body: z
      .string()
      .min(1)
      .max(174763)
      .regex(/^[A-Za-z0-9_-]+$/),
    signature: z.string().regex(/^[A-Za-z0-9_-]{86}$/),
  }),
]);
const invalid = () => new Error('CUSTOMER_LUNDA_TRANSPORT_INVALID');

// Dedicated pool provided by the owner. Never share the staff bridge's role or its ACL.
async function assertImportRole(db: Database) {
  const role = await db.query<{ safe: boolean }>(
    `select not rolsuper and not rolbypassrls and not rolcreaterole and not rolcreatedb
      and (select count(*)=6 from pg_class where oid in
        ('integration.customer_sources'::regclass,'integration.customer_links'::regclass,
         'integration.customer_facts'::regclass,'integration.customer_lunda_pages'::regclass,
         'integration.customer_lunda_orders'::regclass,'integration.customer_lunda_cursors'::regclass)
        and relrowsecurity and relforcerowsecurity and row_security_active(oid))
      and not exists(select 1 from pg_class c join pg_namespace n on c.relnamespace=n.oid
        where n.nspname='integration' and c.relname like 'customer\\_%'
        and c.relkind in ('r','p','v','m') and (
        has_table_privilege(c.oid,'DELETE,TRUNCATE,TRIGGER') or
        (c.relname<>'customer_lunda_cursors' and has_any_column_privilege(c.oid,'UPDATE')) or
        (c.relname not in ('customer_lunda_cursors','customer_lunda_pages','customer_lunda_orders',
          'customer_sources','customer_links','customer_facts') and has_any_column_privilege(c.oid,'SELECT,INSERT'))))
      and not exists(select 1 from unnest(array['integration.customer_lunda_cursors',
        'integration.customer_lunda_pages','integration.customer_lunda_orders',
        'integration.customer_sources','integration.customer_links']) t(name)
        where not has_table_privilege(name,'SELECT') or not has_table_privilege(name,'INSERT'))
      and has_table_privilege('integration.customer_lunda_cursors','UPDATE')
      and has_table_privilege('integration.customer_facts','INSERT')
      and not exists(select 1 from unnest(array['audit.audit_log','audit.outbox_events']) t(name)
        where not has_table_privilege(name,'INSERT') or has_any_column_privilege(name,'UPDATE,SELECT')
          or has_table_privilege(name,'DELETE,TRUNCATE,TRIGGER'))
      as safe from pg_roles where rolname=current_user`,
  );
  if (role.rows[0]?.safe !== true) throw invalid();
}

async function frame(socket: TLSSocket) {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of socket.iterator({ destroyOnReturn: false })) {
    if (!Buffer.isBuffer(chunk)) throw invalid();
    size += chunk.length;
    if (size > 176128) throw invalid();
    chunks.push(chunk);
    const end = chunk.indexOf(10);
    if (end < 0) continue;
    if (end !== chunk.length - 1) throw invalid();
    return command.parse(JSON.parse(Buffer.concat(chunks).toString('utf8')));
  }
  throw invalid();
}

// No bootstrap hook. An isolated server owns one pinned client certificate and one stream.
export async function startCustomerLundaTransport(pool: Database, input: Config) {
  const {
    host,
    port,
    ca,
    cert,
    key,
    peer,
    verifier,
    tenant,
    station,
    account,
    stillCurrent,
    unavailable,
    timeoutMs = 4500,
  } = input;
  const courts = [...input.courts];
  if (
    !isIP(host) ||
    host === '0.0.0.0' ||
    host === '::' ||
    !Number.isInteger(port) ||
    port < 0 ||
    port > 65535 ||
    !/^[a-f0-9]{64}$/.test(peer) ||
    ![ca, cert, key].every((s) => typeof s === 'string' && s.trim()) ||
    !courts.length ||
    new Set(courts).size !== courts.length ||
    ![tenant, station, account, ...courts].every((v) => uuid.safeParse(v).success) ||
    verifier.type !== 'public' ||
    verifier.asymmetricKeyType !== 'ed25519' ||
    !Number.isInteger(timeoutMs) ||
    timeoutMs < 1 ||
    timeoutMs > 10000
  )
    throw invalid();
  await assertImportRole(pool);
  const sockets = new Set<TLSSocket>();
  let closing = false;
  async function serve(socket: TLSSocket, signal: AbortSignal) {
    if (
      closing ||
      !socket.authorized ||
      socket.alpnProtocol !== protocol ||
      socket.getPeerCertificate()?.fingerprint256?.replaceAll(':', '').toLowerCase() !== peer
    )
      throw invalid();
    const req = await frame(socket);
    if (req.tenant !== tenant || req.station !== station || req.account !== account)
      throw invalid();
    const alive = () => !closing && !signal.aborted && !socket.destroyed;
    const policy = {
      tenant,
      station,
      account,
      stillCurrent: async () => alive() && (await stillCurrent()) === true && alive(),
    };
    const respond = (value: object) => {
      if (alive()) socket.end(JSON.stringify({ nonce: req.nonce, ...value }) + '\n');
    };
    try {
      if (req.action === 'cursor') {
        respond({ data: await createLundaCursorReader(pool, policy)(signal) });
      } else {
        const payload = Buffer.from(req.body, 'base64url').toString('utf8');
        if (Buffer.from(payload).toString('base64url') !== req.body) throw invalid();
        const receive = createCustomerLundaImporter(pool, { ...policy, courts, verifier });
        respond({ data: await receive(payload, req.signature) });
      }
    } catch (error) {
      const reason = error instanceof Error ? error.message : '';
      if (reason === 'CUSTOMER_LUNDA_CURSOR_DENIED') respond({ error: 'DENIED' });
      else if (reason === 'CUSTOMER_LUNDA_CURSOR_CONFLICT') respond({ error: 'CONFLICT' });
      else if (
        [
          'CUSTOMER_LUNDA_INVALID',
          'CUSTOMER_LUNDA_GUEST_REVIEW',
          'CUSTOMER_LUNDA_VERSION_CONFLICT',
        ].includes(reason)
      )
        respond({ error: 'INVALID' });
      else {
        unavailable();
        socket.destroy();
      }
    }
  }

  const server = createServer(
    {
      key,
      cert,
      ca,
      minVersion: 'TLSv1.3',
      requestCert: true,
      rejectUnauthorized: true,
      ALPNProtocols: [protocol],
      handshakeTimeout: Math.min(timeoutMs, 3000),
    },
    (socket) => {
      sockets.add(socket);
      const abort = new AbortController();
      const timeout = setTimeout(() => {
        abort.abort();
        socket.destroy();
      }, timeoutMs);
      socket.once('close', () => {
        abort.abort();
        sockets.delete(socket);
        clearTimeout(timeout);
      });
      socket.on('error', () => socket.destroy());
      void serve(socket, abort.signal).catch(() => socket.destroy());
    },
  );
  server.maxConnections = 8;
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.off('error', reject);
      resolve();
    });
  });
  server.on('error', () => unavailable());
  return {
    address: () => server.address(),
    async close() {
      closing = true;
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
