import { createPublicKey, randomUUID } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { createServer, type TLSSocket } from 'node:tls';
import { z } from 'zod';
import { createDatabasePool } from '@phub/database';
import {
  runCustomerAutomation,
  createCustomerReceiver,
  customerReceiverRoleSafe,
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
  directoryOnly: z.literal(true).optional(),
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
async function serve(
  socket: TLSSocket,
  config: z.infer<typeof settings>,
  pool: Database,
  currentPolicy: () => boolean,
) {
  if (
    !currentPolicy() ||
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
    ...(config.directoryOnly ? { directoryOnly: true } : {}),
    ...(config.analyticsSites ? { analyticsSites: config.analyticsSites } : {}),
    publicKey: createPublicKey(config.signingPublicKey),
    stillCurrent: async () => {
      if (socket.destroyed || !currentPolicy()) return false;
      const challenge = randomUUID();
      socket.write(JSON.stringify({ check: challenge }) + '\n');
      const reply = z
        .strictObject({ challenge: z.literal(challenge), current: z.boolean() })
        .parse((await frames.next()).value);
      return reply.current && !socket.destroyed && currentPolicy();
    },
  });
  const result = await receive(signed);
  if (!currentPolicy()) return socket.destroy();
  if (!socket.destroyed) socket.end(JSON.stringify({ result }) + '\n');
}

export async function startCustomerBridge(path: string | undefined, unavailable: () => void) {
  if (!path) return;
  const config = (() => {
    try {
      if (!isAbsolute(path) || !statSync(path).isFile() || (statSync(path).mode & 0o077) !== 0)
        throw new Error();
      const value = settings.parse(JSON.parse(readFileSync(path, 'utf8')));
      if (
        value.directoryOnly &&
        (value.segmentTimer || value.automationWorkers || value.analyticsSites)
      )
        throw new Error();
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
    if (
      !(await customerReceiverRoleSafe(
        pool,
        config.segmentTimer === true,
        config.directoryOnly === true,
      ))
    )
      throw new Error('CUSTOMER_BRIDGE_ROLE_INVALID');
    let stopping = false;
    const currentPolicy = () => {
      if (stopping) return false;
      const file = statSync(path);
      if (!file.isFile() || file.mode & 0o077 || file.size > 262144) return false;
      const actual = settings.parse(JSON.parse(readFileSync(path, 'utf8')));
      return JSON.stringify(actual) === JSON.stringify(config);
    };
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
        void serve(socket, config, pool, currentPolicy).catch(() => socket.destroy());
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
        const closed = new Promise<void>((resolve) => server.close(() => resolve()));
        await Promise.all([active, closed]);
        await pool.end();
      },
    };
  } catch {
    await pool.end();
    throw new Error('CUSTOMER_BRIDGE_UNAVAILABLE');
  }
}
