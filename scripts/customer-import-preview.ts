// IMP-01. Offline only. Never pass an unscreened export to the database importer.
import { createHash, createPublicKey, verify } from 'node:crypto';
import { closeSync, constants, fstatSync, openSync, readSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { previewCustomerImport } from '../packages/database/src/customer-import.js';
import { parseStrictJson } from './strict-json.js';

const uuid = z.uuid().regex(/^[0-9a-f-]+$/);
// Narrower than the generic source syntax. Unknown identifiers need explicit review.
const opaque = z.union([
  uuid,
  z
    .string()
    .regex(/^[a-zA-Z0-9_-]{1,96}$/)
    .refine((value) => /[a-zA-Z]/.test(value) && value.replace(/\D/g, '').length < 10),
]);
const instant = z.int().positive().max(8640000000000000);
const scope = z.strictObject({
  tenant: uuid,
  station: uuid,
  cupStation: z.literal('Lyubertsy'),
  account: opaque,
  studio: opaque,
  batch: uuid,
  from: instant,
  until: instant,
});
const policy = z.strictObject({ scope, verifierSpki: z.base64().length(60) });
const event = {
  objectId: uuid,
  participant: z.enum(['LOGIN_ACTOR', 'PLAYER', 'PAYER', 'BENEFICIARY']),
  occurred: instant,
  studio: opaque,
};
const snapshot = z.strictObject({
  purpose: z.literal('customer.preview.lyubertsy.v1'),
  scope,
  issued: instant,
  expires: instant,
  facts: z
    .array(
      z.discriminatedUnion('origin', [
        z.strictObject({ ...event, origin: z.literal('VIVA'), clientId: opaque }),
        z.strictObject({ ...event, origin: z.literal('LK1'), actor: uuid }),
      ]),
    )
    .min(1)
    .max(10000),
  actors: z.array(z.strictObject({ actor: uuid, clientId: opaque })).max(10000),
  // One explicit observation per source, including verified absence. No implicit defaults.
  profiles: z
    .array(
      z.strictObject({
        clientId: opaque,
        current: z.enum(['ABSENT', 'GUEST', 'REVIEW', 'LINKED', 'REVOKED']),
        activeCandidate: uuid.nullable(),
      }),
    )
    .min(1)
    .max(10000),
});

const invalid = () => new Error('CUSTOMER_PREVIEW_INVALID');
const maxBytes = 8 * 1024 * 1024;

function screen(config: Buffer, payload: Buffer, signature: Buffer) {
  if (config.length > 4096 || payload.length > maxBytes || signature.length !== 64) throw invalid();
  const trusted = policy.parse(parseStrictJson(config));
  const der = Buffer.from(trusted.verifierSpki, 'base64');
  const key = createPublicKey({ key: der, format: 'der', type: 'spki' });
  if (
    key.asymmetricKeyType !== 'ed25519' ||
    !key.export({ format: 'der', type: 'spki' }).equals(der) ||
    !verify(null, payload, key, signature)
  )
    throw invalid();
  const input = snapshot.parse(parseStrictJson(payload));
  const { scope: s, issued, expires, facts, actors, profiles } = input;
  const now = Date.now();
  if (
    JSON.stringify(s) !== JSON.stringify(trusted.scope) ||
    s.from >= s.until ||
    s.until > issued ||
    issued > now ||
    expires <= now ||
    expires - issued > 86400000
  )
    throw invalid();

  const actorMap = new Map(actors.map((x) => [x.actor, x.clientId]));
  const inventory = new Map(profiles.map((x) => [x.clientId, x]));
  if (
    actorMap.size !== actors.length ||
    new Set(actorMap.values()).size !== actors.length ||
    inventory.size !== profiles.length
  )
    throw invalid();
  const actorsSeen = new Set<string>();
  const sources = new Set<string>();
  const objects = new Set<string>();
  const disputed = new Set<string>();
  const occupants = new Map<string, string>();
  const candidates = new Map<string, string>();
  let lk1 = 0;
  let duplicates = 0;
  for (const p of profiles) {
    if (!p.activeCandidate) continue;
    const prev = candidates.get(p.activeCandidate);
    if (prev) {
      disputed.add(prev);
      disputed.add(p.clientId);
    }
    candidates.set(p.activeCandidate, p.clientId);
  }
  const rows = facts.map((f) => {
    if (f.studio !== s.studio || f.occurred < s.from || f.occurred >= s.until) throw invalid();
    if (f.origin === 'LK1') {
      actorsSeen.add(f.actor);
      lk1++;
    }
    const clientId = f.origin === 'VIVA' ? f.clientId : actorMap.get(f.actor);
    if (!clientId) throw invalid();
    const profile = inventory.get(clientId);
    if (!profile) throw invalid();
    sources.add(clientId);
    const slot = JSON.stringify([f.objectId, f.participant]);
    const identity = JSON.stringify([slot, clientId]);
    if (objects.has(identity)) duplicates++;
    objects.add(identity);
    const prev = occupants.get(slot);
    if (prev && prev !== clientId) {
      disputed.add(prev);
      disputed.add(clientId);
    }
    occupants.set(slot, clientId);
    return {
      provider: 'VIVA',
      account: s.account,
      kind: 'PROFILE',
      externalId: clientId,
      stationId: s.station,
      objectId: f.objectId,
      participant: f.participant,
      candidateId: profile.activeCandidate,
    };
  });
  if (sources.size !== inventory.size || actorsSeen.size !== actorMap.size) throw invalid();
  const tally = previewCustomerImport(rows);
  const existing = profiles.filter((x) => x.current !== 'ABSENT').length;
  const blocked = existing > 0 || duplicates > 0 || disputed.size > 0 || tally.conflicts > 0;
  const report = {
    result: blocked ? 'HOLD' : 'PREVIEW',
    rows: tally.rows,
    viva: facts.length - lk1,
    lk1,
    stationLinks: tally.stationLinks,
    withCandidates: tally.withCandidates,
    existing,
    duplicates,
    disputedSources: disputed.size,
    ...(blocked ? {} : { snapshotSha256: createHash('sha256').update(payload).digest('hex') }),
  };
  return { report, scope: s, rows, expires };
}

export function previewLyubertsy(config: Buffer, payload: Buffer, signature: Buffer) {
  try {
    return screen(config, payload, signature).report;
  } catch {
    throw invalid();
  }
}

/** Write-side caller must use the same strict screen before touching PostgreSQL. */
export function planLyubertsyImport(config: Buffer, payload: Buffer, signature: Buffer) {
  try {
    return screen(config, payload, signature);
  } catch {
    throw invalid();
  }
}

export function readPrivateFile(path: string, limit: number) {
  if (!isAbsolute(path)) throw invalid();
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const st = fstatSync(fd);
    if (
      !st.isFile() ||
      st.uid !== process.getuid?.() ||
      st.nlink !== 1 ||
      (st.mode & 0o077) !== 0 ||
      st.size === 0 ||
      st.size > limit
    )
      throw invalid();
    const data = Buffer.alloc(st.size + 1);
    if (readSync(fd, data, 0, data.length, 0) !== st.size) throw invalid();
    return data.subarray(0, st.size);
  } finally {
    closeSync(fd);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const [config, payload, signature] = process.argv.slice(2);
    if (!config || !payload || !signature || process.argv.length !== 5) throw invalid();
    const report = previewLyubertsy(
      readPrivateFile(config, 4096),
      readPrivateFile(payload, maxBytes),
      readPrivateFile(signature, 64),
    );
    console.log(JSON.stringify(report));
    if (report.result === 'HOLD') process.exitCode = 2;
  } catch {
    console.error('CUSTOMER_PREVIEW_INVALID');
    process.exitCode = 1;
  }
}
