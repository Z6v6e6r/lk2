import test from 'node:test';
import assert from 'node:assert/strict';
import { plan } from './plan.js';

const row = { id: 'link', external_id: 'one', tenant_id: 'tenant' };
const event = {
  schemaVersion: 1,
  sourceEventId: 'event-one',
  sourceRevision: 0,
  occurredAt: '2026-01-01T10:00:00.000Z',
  player: { externalClientId: 'one' },
  sportCode: 'PADEL',
  level: { code: 'D+', numericValue: 2.5 },
  source: { eventType: 'manual', formulaVersion: 'padel-rating-grade-v1' },
};
const run = (r, p) =>
  plan(r, p, ['manual'], (n) => (n === 2.5 ? 'D+' : 'D'), Date.parse('2026-01-05'));
const previous = {
  ...row,
  source_event_id: event.sourceEventId,
  source_revision: '0',
  occurred_at: event.occurredAt,
  external_mapping_id: 'link',
  ledger_ok: true,
  request_hash: run(row, event).input.requestHash,
};

test('first projection, replay, later change with no source counter', () => {
  assert.equal(run(row, event).input.sourceRevision, 0);
  assert.ok(run(previous, event).replay);
  const next = { ...event, sourceEventId: 'event-two', occurredAt: '2026-01-02T00:00:00.000Z' };
  const proposal = run(previous, next).input;
  assert.equal(proposal.sourceRevision, 1);
  assert.ok(
    run(
      {
        ...previous,
        source_event_id: next.sourceEventId,
        source_revision: '1',
        request_hash: proposal.requestHash,
        occurred_at: next.occurredAt,
      },
      next,
    ).replay,
  );
});
test('refuse wrong actor, extra fields, invalid grade, future, stale, id conflict and competing sender', () => {
  for (const changes of [
    { player: { externalClientId: 'two' } },
    { extra: true },
    { level: { code: 'C', numericValue: 2.5 } },
    { occurredAt: '2030-01-01T00:00:00.000Z' },
    { sourceEventId: 'event-two', occurredAt: '2025-01-02T00:00:00.000Z' },
    { sourceEventId: 'event-two' },
    { occurredAt: '2026-01-02T00:00:00.000Z' },
    { sourceRevision: 1 },
  ]) {
    assert.throws(() => run(previous, { ...event, ...changes }));
  }
});
test('reject remap and inconsistent ledger', () => {
  for (const changes of [
    { external_mapping_id: 'other' },
    { ledger_ok: false },
    { request_hash: 'bad' },
  ])
    assert.throws(() => run({ ...previous, ...changes }, event));
});
test('pg Date preserves millisecond ordering', () => {
  const r = { ...previous, occurred_at: new Date('2026-01-01T10:00:00.900Z') };
  for (const ms of ['100', '900'])
    assert.throws(() =>
      run(r, {
        ...event,
        sourceEventId: 'event-two',
        occurredAt: '2026-01-01T10:00:00.' + ms + 'Z',
      }),
    );
  assert.equal(
    run(r, { ...event, sourceEventId: 'event-two', occurredAt: '2026-01-01T10:00:00.901Z' }).input
      .sourceRevision,
    1,
  );
});
