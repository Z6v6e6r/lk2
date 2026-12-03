import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const stableId = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/;
const sha256 = /^[a-f0-9]{64}$/;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const owners = ['legacy', 'canonical'];
const statuses = ['PENDING', 'CONFIRMED', 'CANCELLED', 'UNKNOWN'];
const fields = [
  'tenantKey',
  'legacyGameId',
  'canonicalGameId',
  'owner',
  'kind',
  'operationId',
  'waitlistEntryId',
  'decisionId',
  'reservationId',
  'bookingId',
  'transactionId',
  'idempotencyKey',
];

function inventory(document) {
  if (
    !document ||
    document.schemaVersion !== 1 ||
    !stableId.test(document.handoffId ?? '') ||
    typeof document.scopeSha256 !== 'string' ||
    !sha256.test(document.scopeSha256) ||
    !document.receipts ||
    !owners.every(
      (owner) =>
        typeof document.receipts[owner] === 'string' && sha256.test(document.receipts[owner]),
    ) ||
    !Array.isArray(document.records)
  ) {
    throw Error('A complete two-owner inventory for the same handoff is required');
  }
  const records = new Map();
  for (const row of document.records) {
    if (
      !row ||
      Object.keys(row).length !== fields.length + 2 ||
      !fields.every((field) => Object.hasOwn(row, field)) ||
      !statuses.includes(row.state) ||
      !Object.hasOwn(row, 'terminalReceiptSha256') ||
      (row.state === 'CONFIRMED' || row.state === 'CANCELLED'
        ? typeof row.terminalReceiptSha256 !== 'string' || !sha256.test(row.terminalReceiptSha256)
        : row.terminalReceiptSha256 !== null) ||
      !owners.includes(row.owner) ||
      !['JOIN', 'SPLIT_WAITLIST', 'ORGANIZER'].includes(row.kind) ||
      !['tenantKey', 'legacyGameId', 'operationId', 'idempotencyKey'].every(
        (field) => typeof row[field] === 'string' && stableId.test(row[field]),
      ) ||
      !uuid.test(row.canonicalGameId ?? '') ||
      !['waitlistEntryId', 'decisionId', 'reservationId'].every(
        (field) => row[field] === null || (typeof row[field] === 'string' && uuid.test(row[field])),
      ) ||
      !['bookingId', 'transactionId'].every(
        (field) =>
          row[field] === null || (typeof row[field] === 'string' && stableId.test(row[field])),
      ) ||
      (row.owner === 'canonical' && (!row.decisionId || !row.reservationId)) ||
      (row.kind === 'SPLIT_WAITLIST' && (!row.waitlistEntryId || !row.decisionId))
    ) {
      throw Error('Invalid original-operation inventory record');
    }
    const key = JSON.stringify([row.tenantKey, row.legacyGameId, row.kind, row.operationId]);
    if (records.has(key)) throw Error('Duplicate or ambiguous original operation');
    records.set(key, row);
  }
  return records;
}

function identity(row) {
  return JSON.stringify(fields.map((field) => row[field]));
}

export function reconcilePending(before, after) {
  const prior = inventory(before);
  const current = inventory(after);
  if (before.handoffId !== after.handoffId || before.scopeSha256 !== after.scopeSha256)
    throw Error('Handoff revision or scope mismatch');
  const result = {
    totalBefore: prior.size,
    totalAfter: current.size,
    pending: 0,
    settled: 0,
    missing: 0,
    newRecords: 0,
    identityChanged: 0,
    unknown: 0,
    stateConflict: 0,
  };
  for (const [key, row] of prior) {
    const next = current.get(key);
    if (!next) result.missing++;
    else if (identity(row) !== identity(next)) result.identityChanged++;
    else if (row.state === 'UNKNOWN' || next.state === 'UNKNOWN') result.unknown++;
    else if (
      row.state !== 'PENDING' &&
      (next.state !== row.state || row.terminalReceiptSha256 !== next.terminalReceiptSha256)
    )
      result.stateConflict++;
    else if (next.state === 'PENDING') result.pending++;
    else result.settled++;
  }
  result.newRecords = [...current.keys()].filter((key) => !prior.has(key)).length;
  return {
    ...result,
    verified:
      result.missing +
        result.identityChanged +
        result.unknown +
        result.stateConflict +
        result.newRecords ===
      0,
    legacyPending: [...current.values()].filter(
      (row) => row.owner === 'legacy' && row.state === 'PENDING',
    ).length,
    originalIdsSha256: createHash('sha256')
      .update(JSON.stringify([...prior.values()].map(identity).sort()))
      .digest('hex'),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [before, after, extra] = process.argv.slice(2);
    if (!before || !after || extra)
      throw Error('Usage: reconcile-level-roster-pending.mjs <before.json> <after.json>');
    const result = reconcilePending(
      JSON.parse(readFileSync(before, 'utf8')),
      JSON.parse(readFileSync(after, 'utf8')),
    );
    process.stdout.write(JSON.stringify(result) + '\n');
    if (!result.verified) process.exitCode = 1;
  } catch {
    // File paths, input fragments and original identifiers stay out of shared logs.
    process.stderr.write('Pending reconciliation input rejected.\n');
    process.exitCode = 1;
  }
}
