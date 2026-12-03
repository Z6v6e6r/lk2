import { describe, expect, it } from 'vitest';

import { reconcilePending } from './reconcile-level-roster-pending.mjs';

const original = {
  tenantKey: 'local-padel',
  legacyGameId: 'original-legacy-game',
  canonicalGameId: '6418f90b-0fa6-4c04-a3da-57707e2f0ae2',
  owner: 'canonical',
  kind: 'SPLIT_WAITLIST',
  operationId: 'original-owner-operation',
  waitlistEntryId: 'd39e4287-e65c-4e75-88e4-4447e4c91ddb',
  decisionId: '49d4e88c-7d52-4c1c-8f80-2fc99b42f9ca',
  reservationId: '05d8cc21-9ab9-4ec2-a966-cb52ef13dd29',
  bookingId: 'original-booking',
  transactionId: 'original-payment',
  idempotencyKey: 'original-idempotency-key',
  state: 'PENDING',
  terminalReceiptSha256: null as string | null,
};
const snapshot = (...records: (typeof original)[]) => ({
  schemaVersion: 1,
  handoffId: 'verified-handoff-1',
  scopeSha256: 'a'.repeat(64),
  receipts: { canonical: 'b'.repeat(64), legacy: 'c'.repeat(64) },
  records,
});

describe('LEVEL pending comparison', () => {
  it('preserves the original composite locator across STOP and rollback', () => {
    const first = reconcilePending(snapshot(original), snapshot(original));
    const afterRestart = reconcilePending(
      snapshot(original),
      snapshot({ ...original, state: 'CONFIRMED', terminalReceiptSha256: 'd'.repeat(64) }),
    );
    expect(first).toMatchObject({ verified: true, pending: 1, legacyPending: 0 });
    expect(afterRestart).toMatchObject({ verified: true, settled: 1 });
    expect(first.originalIdsSha256).toBe(afterRestart.originalIdsSha256);
    expect(JSON.stringify(first)).not.toContain(original.operationId);
  });

  it.each(['waitlistEntryId', 'decisionId', 'reservationId', 'transactionId', 'owner'])(
    'holds when the original %s changes',
    (field) => {
      const replacement =
        field === 'owner'
          ? 'legacy'
          : field === 'transactionId'
            ? 'other-payment'
            : original.canonicalGameId;
      expect(
        reconcilePending(snapshot(original), snapshot({ ...original, [field]: replacement })),
      ).toMatchObject({ verified: false, identityChanged: 1 });
    },
  );

  it('distinguishes preserved legacy pending from canonical readiness', () => {
    const legacy = { ...original, owner: 'legacy' };
    expect(reconcilePending(snapshot(legacy), snapshot(legacy))).toMatchObject({
      verified: true,
      legacyPending: 1,
    });
    expect(
      reconcilePending(snapshot(original), snapshot({ ...original, state: 'UNKNOWN' })),
    ).toMatchObject({
      verified: false,
      unknown: 1,
    });
    expect(() =>
      reconcilePending(snapshot(original), {
        ...snapshot(original),
        receipts: { legacy: '', canonical: 'c'.repeat(64) },
      }),
    ).toThrow('complete two-owner inventory');
  });
});
