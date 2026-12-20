import { createPublicKey, randomUUID } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { createServer, type TLSSocket } from 'node:tls';
import { z } from 'zod';
import { createDatabasePool } from '@phub/database';
import {
  runCustomerAutomation,
  createCustomerReceiver,
  startCustomerSegments,
} from '@phub/database/customers';

const settings = z.strictObject({
  databaseUrl: z.string().regex(/^postgres(?:ql)?:\/\//),
  host: z.string().min(1),
  port: z.int().min(1).max(65535),
  tenant: z.uuid(),
  station: z.uuid(),
  ca: z.string().min(1),
  cert: z.string().min(1),
  key: z.string().min(1),
  peer: z.string().regex(/^[a-f0-9]{64}$/),
  automationWorkers: z
    .array(
      z.strictObject({
        staff: z.string().regex(/^[a-f0-9]{64}$/),
        team: z.uuid(),
        rule: z.uuid(),
        version: z.int().positive(),
      }),
    )
    .max(30)
    .optional(),
  segmentTimer: z.literal(true).optional(),
  analyticsSites: z.array(z.uuid()).min(2).max(32).optional(),
  signingPublicKey: z.string().min(1),
});
type Database = Parameters<typeof createCustomerReceiver>[0];

async function* lines(socket: TLSSocket) {
  let pending = '';
  socket.setEncoding('utf8');
  for await (const part of socket) {
    pending += String(part);
    if (pending.length > 8192) throw new Error('CUSTOMER_BRIDGE_FRAME');
    while (pending.includes('\n')) {
      const end = pending.indexOf('\n');
      const message: unknown = JSON.parse(pending.slice(0, end));
      pending = pending.slice(end + 1);
      yield message;
    }
  }
}

// One command per mutually authenticated connection. No callback address or credential
// is supplied by the browser. Each recheck belongs to this socket and a new challenge.
async function serve(socket: TLSSocket, config: z.infer<typeof settings>, pool: Database) {
  if (
    !socket.authorized ||
    socket.getPeerCertificate().fingerprint256.replaceAll(':', '').toLowerCase() !== config.peer
  ) {
    socket.destroy();
    return;
  }
  const frames = lines(socket);
  const signed = z
    .string()
    .max(4096)
    .parse((await frames.next()).value);
  const receive = createCustomerReceiver(pool, {
    tenant: config.tenant,
    station: config.station,
    ...(config.analyticsSites ? { analyticsSites: config.analyticsSites } : {}),
    publicKey: createPublicKey(config.signingPublicKey),
    stillCurrent: async () => {
      if (socket.destroyed) return false;
      const challenge = randomUUID();
      socket.write(JSON.stringify({ check: challenge }) + '\n');
      const reply = z
        .strictObject({ challenge: z.literal(challenge), current: z.boolean() })
        .parse((await frames.next()).value);
      return reply.current && !socket.destroyed;
    },
  });
  const result = await receive(signed);
  if (!socket.destroyed) socket.end(JSON.stringify({ result }) + '\n');
}

export async function startCustomerBridge(path: string | undefined, unavailable: () => void) {
  if (!path) return;
  const config = (() => {
    try {
      if (!isAbsolute(path) || !statSync(path).isFile() || (statSync(path).mode & 0o077) !== 0)
        throw new Error();
      const value = settings.parse(JSON.parse(readFileSync(path, 'utf8')));
      if (createPublicKey(value.signingPublicKey).asymmetricKeyType !== 'ed25519')
        throw new Error();
      return value;
    } catch {
      throw new Error('CUSTOMER_RECEIVER_CONFIG_INVALID');
    }
  })();
  // Never occupy the request pool while waiting on a CUP recheck.
  const pool = createDatabasePool(config.databaseUrl, { max: 4 });
  pool.on('error', unavailable);
  try {
    const role = await pool.query<{ safe: boolean }>(
      `select not rolsuper and not rolbypassrls
       and (select count(*)=3 from pg_class where oid in ('integration.customer_rules'::regclass,
         'integration.customer_rule_steps'::regclass,'integration.customer_rule_commands'::regclass)
         and relrowsecurity and relforcerowsecurity and row_security_active(oid)
         and not has_any_column_privilege(oid,'UPDATE') and not has_table_privilege(oid,'DELETE,TRUNCATE,TRIGGER'))
       and (select count(*)=5 from pg_class where oid in ('integration.customer_segments'::regclass,
         'integration.customer_membership'::regclass,'integration.customer_owner_receipts'::regclass,
         'integration.customer_coverage'::regclass,'integration.customer_cohorts'::regclass)
         and relrowsecurity and relforcerowsecurity and row_security_active(oid))
       and (select count(*)=2 from pg_class where oid in ('integration.customer_team_members'::regclass,
         'integration.customer_team_history'::regclass) and relrowsecurity and relforcerowsecurity and row_security_active(oid))
       and exists(select 1 from pg_policy where polrelid='integration.customer_team_history'::regclass
         and polname='customer_team_erase_only' and polcmd='w' and not polpermissive and polroles='{0}'::oid[]
         and polqual is not null and polwithcheck is not null)
       and not exists(select 1 from unnest(array['integration.customer_segments','integration.customer_membership','integration.customer_cohorts']) t(name)
         where has_any_column_privilege(name,'UPDATE') or has_table_privilege(name,'DELETE,TRUNCATE,TRIGGER'))
       and not has_table_privilege('integration.customer_owner_requests','UPDATE,DELETE,TRUNCATE,TRIGGER')
       and not has_any_column_privilege('integration.customer_owner_requests','UPDATE')
       and not has_column_privilege('integration.customer_owner_actions','proof_id','SELECT')
       and not has_table_privilege('integration.customer_team_members','INSERT,UPDATE,DELETE,TRUNCATE,TRIGGER')
       and not has_any_column_privilege('integration.customer_team_members','INSERT,UPDATE')
       and not has_table_privilege('integration.customer_team_history','UPDATE,DELETE,TRUNCATE,TRIGGER')
       and not exists(select 1 from pg_attribute where attrelid='integration.customer_team_history'::regclass
         and attnum>0 and not attisdropped and attname<>'body' and has_column_privilege(attrelid,attnum,'UPDATE'))
       and not has_table_privilege('integration.customer_link_proofs','INSERT,UPDATE,DELETE,TRUNCATE')
       and not has_any_column_privilege('integration.customer_link_proofs','INSERT,UPDATE')
       and not has_any_column_privilege('integration.customer_link_receipts','UPDATE')
       and not has_table_privilege('integration.customer_link_receipts','UPDATE,DELETE,TRUNCATE')
       and not has_any_column_privilege('integration.customer_display_grants','SELECT,INSERT,UPDATE')
       and not exists(select 1 from unnest(array['integration.customer_card_facts','integration.customer_events',
         'integration.customer_displays','integration.customer_incident_links','integration.customer_diagnostic_gaps',
         'integration.customer_event_subjects','integration.customer_journey','integration.customer_lunda_pages',
         'integration.customer_lunda_cursors','integration.customer_lunda_orders','integration.customer_owner_actions',
         'integration.customer_display_grants','integration.customer_owner_receipts','integration.customer_coverage']) t(name)
         where has_any_column_privilege(name,'INSERT,UPDATE') or has_table_privilege(name,'DELETE,TRUNCATE,TRIGGER'))
       and case when $1::boolean then
         has_table_privilege('integration.customer_cohorts','INSERT') and has_table_privilege('integration.customer_membership','INSERT')
         else not has_any_column_privilege('integration.customer_cohorts','INSERT') end
       and has_table_privilege('integration.customer_link_proofs','SELECT')
       as safe from pg_roles where rolname=current_user`,
      [config.segmentTimer === true],
    );
    if (role.rows[0]?.safe !== true) throw new Error('CUSTOMER_BRIDGE_ROLE_INVALID');
    const server = createServer(
      {
        ca: config.ca,
        cert: config.cert,
        key: config.key,
        requestCert: true,
        rejectUnauthorized: true,
        minVersion: 'TLSv1.3',
        handshakeTimeout: 3000,
      },
      (socket) => {
        const deadline = setTimeout(() => socket.destroy(), 15000);
        socket.once('close', () => clearTimeout(deadline));
        socket.on('error', () => socket.destroy());
        void serve(socket, config, pool).catch(() => socket.destroy());
      },
    );
    server.maxConnections = 12;
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(config.port, config.host, () => {
        server.off('error', reject);
        resolve();
      });
    });
    server.on('error', unavailable);
    let stopping = false;
    const currentPolicy = () => {
      if (stopping) return false;
      const file = statSync(path);
      if (!file.isFile() || file.mode & 0o077 || file.size > 262144) return false;
      const actual = settings.parse(JSON.parse(readFileSync(path, 'utf8')));
      return JSON.stringify(actual) === JSON.stringify(config);
    };
    const stop = config.segmentTimer
      ? startCustomerSegments(
          pool,
          config.tenant,
          config.station,
          (changed) => {
            if (changed === null) unavailable();
          },
          currentPolicy,
        )
      : undefined;
    const runRules = async () => {
      for (const rule of config.automationWorkers ?? []) {
        if (stopping) break;
        const permitted = () => Promise.resolve().then(currentPolicy);
        try {
          const result = await runCustomerAutomation(pool, {
            ...rule,
            tenant: config.tenant,
            station: config.station,
            correlation: randomUUID(),
            permitted,
            localAccess: currentPolicy,
          });
          if (!result.ok) unavailable();
        } catch {
          unavailable();
        }
      }
    };
    let active: Promise<void> | undefined;
    const tick = () => {
      if (!active && !stopping)
        active = runRules().finally(() => {
          active = undefined;
        });
    };
    const timer = config.automationWorkers?.length ? setInterval(tick, 60000) : undefined;
    timer?.unref();
    if (timer) tick();
    return {
      close: async () => {
        stopping = true;
        clearInterval(timer);
        stop?.();
        await active;
        await new Promise<void>((resolve) => server.close(() => resolve()));
        await pool.end();
      },
    };
  } catch {
    await pool.end();
    throw new Error('CUSTOMER_BRIDGE_UNAVAILABLE');
  }
}
