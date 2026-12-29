// Included unchanged at the start of the module executed inside the installed LK2 API image.
import { createHash, randomUUID } from 'node:crypto';

export function check(value) {
  if (!value) throw new Error('level check failed');
}
export const fingerprint = (value) =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex');
export function plan(row, payload, types, grade, now) {
  const {
    sourceEventId,
    occurredAt,
    level: { code, numericValue },
    source: { eventType },
  } = payload;
  const externalClientId = row.external_id;
  const date = Date.parse(occurredAt);
  check(
    typeof sourceEventId === 'string' &&
      /^[a-zA-Z0-9._:~-]{8,200}$/.test(sourceEventId) &&
      Number.isFinite(date) &&
      new Date(date).toISOString() === occurredAt &&
      date <= now + 1000 &&
      types.includes(eventType) &&
      typeof numericValue === 'number' &&
      numericValue >= 1 &&
      numericValue <= 7 &&
      Math.round(numericValue * 1e5) / 1e5 === numericValue &&
      grade(numericValue) === code,
  );
  const event = {
    schemaVersion: 1,
    sourceEventId,
    sourceRevision: 0,
    occurredAt,
    player: { externalClientId },
    sportCode: 'PADEL',
    level: { code, numericValue },
    source: { eventType, formulaVersion: 'padel-rating-grade-v1' },
  };
  check(fingerprint(payload) === fingerprint(event));
  const replay = row.source_event_id === sourceEventId;
  if (row.source_event_id != null) {
    check(row.external_mapping_id === row.id && row.ledger_ok);
    const previous = Number(row.source_revision);
    check(Number.isSafeInteger(previous) && previous >= 0 && previous < Number.MAX_SAFE_INTEGER);
    if (!replay) check(date > new Date(row.occurred_at).getTime());
    event.sourceRevision = replay ? previous : previous + 1;
  }
  const requestHash = fingerprint(event);
  if (replay) check(requestHash === row.request_hash);
  return {
    replay,
    input: {
      tenantId: row.tenant_id,
      externalClientId,
      sportCode: event.sportCode,
      levelCode: code,
      numericValue,
      sourceRevision: event.sourceRevision,
      sourceEventId,
      sourceEventType: eventType,
      formulaVersion: event.source.formulaVersion,
      occurredAt,
      requestHash,
      correlationId: randomUUID(),
    },
  };
}
