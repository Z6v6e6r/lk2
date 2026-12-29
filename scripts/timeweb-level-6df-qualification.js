// Read-only qualification for the exact LEVEL installation subject. These pins describe retained
// evidence; neither a successful match nor a ledger state can authorize a production transition.
import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, openSync, readSync } from 'node:fs';
import { join } from 'node:path';
import { parseStrictJson } from './strict-json.js';

const predecessor = '7976243a38c21951af6ae465aae58b14298063b2';
const candidate = '6df4274be07d415afdccc6aa725540895ccec7ba';
const candidateTree = 'c0595d30da2d48624044e2260c0d854dad4afe86';
const restoreRehearsalSource = '51e4996dd292432e8d1b60403fb33e4f9433515a';
const ociSha256 = 'cb1304924ec7ce6575a5fc2baf469a43d389ec3b174504011250a157ff404e7f';
const consoleSha256 = '0d5abd19fdbab8cc818ff1d20e535c54a4f7004806eae4eee2fd8a411bd55cfa';
const sealSha256 = '843140e5a75b83c7f8c1a11f2e05b8dff3e55f76c90a2e3d14da87eca5e9ac25';
const isolationSha256 = 'b9ece84394ecfb2d4e7f9fb7848b4b9be36a1d116b8d49d909b72cd695537e02';
const restoreMarkerSha256 = '32790ea26f23d404b77c97e4eccce5cd8783d106adbc9ddb5c7bb5bd505de656';
const receiptPins = [
  [7390348508, 61, predecessor, 'd0f565ab04cd851ec62de07d79bceaed202495ddd3abe17e308769b007b6d19b'],
  [7391116026, 61, predecessor, '5c94366bdf971691f3ad9e250ec58f7d80c186c20b5180ab4f0842ec14d6afdf'],
  [
    7391082498,
    71,
    restoreRehearsalSource,
    'd26cbea5ed25c362b781c70d390628f0cfffe0b4828c0ff9e5b820db6308b80f',
  ],
];
const prefixHashes = new Map([
  [125, '86647615150f43cf8092d8af630467bc8267119ba097a8cf61aed4b84126a0c2'],
  [126, 'fcbed30526332991785b89736847ebdaa2b417dd0eedb5b247d9f69ce6446673'],
  [127, 'bbe5ee9a9f85fd9535f146d417b78e1e73945d1a753461b71e3dbedd68e13db5'],
  [128, 'd661aa3e5b47b2d2e2b3403bb5461ff4c5738d408977d9d511f349b7ba9eea16'],
  [129, 'b3c15e877e2c51f9cca129c9841568adfc2ea783dc390e8731fac780fcd4a092'],
]);
const roleEvidenceNames = new Set([
  'fixture.clone.log',
  'level-125-to-129.clone.log',
  'postflight-role-closure.clone.log',
  'postflight.clone.log',
  'roles-after.clone.log',
  'roles-before.clone.log',
  'level-before-ledger.txt',
  'level-after-ledger.txt',
  'level-after-aggregates.txt',
  'level-live-readonly-ledger.txt',
]);
const target = {
  hostname: 'lk2.padlhub.su',
  serverId: 8886471,
  projectId: 262717,
  database: 'phub_beta',
};
const limit = 64 * 1024;
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

function check(condition, code) {
  if (!condition) throw Error(`TIMEWEB_LEVEL_6DF_${code}`);
}

function readBounded(file) {
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    check(stat.isFile() && stat.size > 0 && stat.size <= limit, 'INPUT_FILE');
    const bytes = Buffer.alloc(stat.size + 1);
    let size = 0;
    while (size < bytes.length) {
      const n = readSync(fd, bytes, size, bytes.length - size, null);
      if (n === 0) break;
      size += n;
    }
    check(size === stat.size, 'INPUT_CHANGED');
    return bytes.subarray(0, size);
  } finally {
    closeSync(fd);
  }
}

function pinned(file, expected) {
  const bytes = readBounded(file);
  check(sha256(bytes) === expected, 'EVIDENCE_HASH');
  return bytes;
}

function orderedLines(bytes) {
  return bytes.toString('utf8').replace(/\n$/u, '').split('\n');
}

export function classifyTimewebLevelLedger(bytes) {
  const lines = orderedLines(bytes);
  const digest = sha256(lines.join('\n'));
  if (digest !== prefixHashes.get(lines.length))
    return { state: 'LEDGER_DRIFT', rows: lines.length };
  const state =
    lines.length === 125 ? 'BEFORE_DDL' : lines.length === 129 ? 'AFTER_DDL' : 'PARTIAL_DDL';
  return { state, rows: lines.length, sha256: digest };
}

function field(bytes, pattern) {
  const match = pattern.exec(bytes.toString('utf8'));
  check(match, 'RETAINED_FIELD');
  return match[1];
}

function readRestoredLedger(directory) {
  const seal = pinned(join(directory, 'LEVEL-ROLE-PROOF-SHA256SUMS'), sealSha256);
  const metadata = new Map();
  for (const line of orderedLines(seal)) {
    const match = /^([a-f0-9]{64})  (?:\.\/)?([a-z0-9.-]+)$/u.exec(line);
    check(match && roleEvidenceNames.has(match[2]) && !metadata.has(match[2]), 'ROLE_SEAL');
    metadata.set(match[2], pinned(join(directory, 'role-raw', match[2]), match[1]));
  }
  check(metadata.size === roleEvidenceNames.size, 'ROLE_SEAL');
  const before = metadata.get('level-before-ledger.txt');
  const after = metadata.get('level-after-ledger.txt');
  check(
    before.equals(metadata.get('level-live-readonly-ledger.txt')) &&
      classifyTimewebLevelLedger(before).state === 'BEFORE_DDL' &&
      classifyTimewebLevelLedger(after).state === 'AFTER_DDL',
    'RESTORE_LEDGER',
  );
  return classifyTimewebLevelLedger(after);
}

export function qualifyTimewebLevel6df(directory, observedLedgerPath) {
  const images = parseStrictJson(pinned(join(directory, 'oci.json'), ociSha256));
  check(
    images.source === candidate &&
      images.tree === candidateTree &&
      images.targetServer === target.serverId,
    'OCI_SUBJECT',
  );
  for (const [id, task, source, digest] of receiptPins) {
    const receipt = parseStrictJson(pinned(join(directory, `ecp-${id}.json`), digest));
    check(
      receipt.result === 'accepted' &&
        receipt.comment_id === id &&
        receipt.task_id === task &&
        receipt.payload?.task_id === task &&
        receipt.payload?.commit_sha === source,
      'ECP_RECEIPT',
    );
  }
  const console = pinned(join(directory, 'TIMEWEB-CONSOLE-READBACK.txt'), consoleSha256);
  const restore = pinned(join(directory, 'role-raw', 'restore-complete'), restoreMarkerSha256);
  const isolation = parseStrictJson(
    pinned(join(directory, 'role-raw', 'restore-isolation.json'), isolationSha256),
  );
  const source = field(restore, /^source_system=([0-9]+)$/mu);
  const copy = field(restore, /^restore_system=([0-9]+)$/mu);
  const validatedAt = field(restore, /^validated_at=([^\n]+)$/mu);
  check(
    source !== copy &&
      source === field(console, /^source_system=([0-9]+)$/mu) &&
      copy === field(console, /^restore_system=([0-9]+)$/mu) &&
      validatedAt === field(console, /^validated_at=([^\n]+)$/mu) &&
      isolation.container === field(console, /^restore_container=([a-f0-9]{64})$/mu) &&
      isolation.network === 'none' &&
      isolation.readOnlyRoot === true &&
      isolation.hostBinds === false &&
      isolation.publishedPorts === false,
    'RESTORE_BINDING',
  );
  const restoredLedger = readRestoredLedger(directory);
  const observedLedger = observedLedgerPath
    ? {
        scope: 'SUPPLIED_BYTES_ONLY',
        ...classifyTimewebLevelLedger(readBounded(observedLedgerPath)),
      }
    : null;
  return {
    status: 'HOLD',
    authority: 'NONE',
    replayAllowed: false,
    target,
    predecessor,
    candidate,
    candidateTree,
    oci: { status: 'RETAINED_LOCAL_ONLY', sha256: ociSha256 },
    backup: {
      status: 'RETAINED_BOUND',
      receiptIds: receiptPins.map(([id]) => id),
      completedAt: field(console, /^backup-completed-at=([^\n]+)$/mu),
      archiveSha256: field(console, /^database\.pgcustom sha256=([a-f0-9]{64})$/mu),
      validatedAt,
      sourceSystemIdentifier: source,
      floorLedgerSha256: prefixHashes.get(125),
      restoredLedger,
      rehearsalSource: restoreRehearsalSource,
    },
    observedLedger,
    pending: [
      'EXACT_CANONICAL_PUBLICATION',
      'ENROLLED_PRODUCTION_CONTROLLER_AND_PREIMAGE',
      'ON_HOST_BACKUP_HASH_IDENTITY_AND_FRESHNESS',
      'MIGRATOR_CREDENTIAL_EFFECTIVE_ROLES_AND_SINGLE_EXECUTOR',
      'COMPATIBLE_RECOVERY_AND_CLOSED_TARGET_POSTCHECKS',
    ],
  };
}

export function readTimewebLevel6dfPlan(args) {
  try {
    const [directory, ledger] = args;
    check(directory && args.length <= 2, 'PLAN_ENTRY');
    return qualifyTimewebLevel6df(directory, ledger);
  } catch (error) {
    const code = /^TIMEWEB_LEVEL_6DF_[A-Z_]+$/u.test(error?.message ?? '')
      ? error.message
      : 'TIMEWEB_LEVEL_6DF_INPUT_UNAVAILABLE';
    return { status: 'STOP', code, replayAllowed: false };
  }
}
