import { createHash } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { testing } from './index.js';

function paidGame() {
  const organizer = 'fixture-organizer';
  const paymentRef = 'fixture-payment-ref';
  const tenantKey = 'fixture-provider-tenant';
  const exerciseId = 'c3ad110c-ffdb-4c36-ab83-102f2f3790e5';
  const bookingId = 'fixture-booking';
  const transactionId = 'fixture-transaction';
  const studioId = 'legacy-station';
  const roomId = 'legacy-room';
  const startsAt = '2026-12-03T11:00:00.000Z';
  const endsAt = '2026-12-03T12:00:00.000Z';
  const levelRestriction = { schemaVersion: 1, minLevel: 3.5, maxLevel: 4.7 };
  const levelAnchorBinding = createHash('sha256')
    .update(
      JSON.stringify([
        tenantKey,
        organizer,
        paymentRef,
        exerciseId,
        bookingId,
        transactionId,
        studioId,
        roomId,
        startsAt,
        endsAt,
        levelRestriction.minLevel,
        levelRestriction.maxLevel,
      ]),
    )
    .digest('hex');
  return {
    id: 'legacy-game',
    revision: 3,
    createdByFlow: true,
    status: 'PAID',
    tenantKey,
    updatedAt: '2026-12-02T10:00:10.000Z',
    organizer: { id: organizer, name: 'Организатор', rating: 'B+' },
    participants: [],
    settings: {
      payMode: 'split',
      minRating: 'C+',
      maxRating: 'B',
      levelAnchorOrigin: 'LK1_HUB_VERIFIED_PAYMENT_V1',
      levelAnchorBinding,
      levelAnchor: {
        schemaVersion: 1,
        organizerClientId: organizer,
        capturedAt: '2026-12-02T09:00:00.000Z',
        ratingNumeric: 4.25,
        scale: 'padel-rating-grade-v1',
        source: 'CUP_CANONICAL',
      },
      levelRestriction,
    },
    booking: {
      studioId,
      studioName: 'Корт',
      roomId,
      timeFromIso: startsAt,
      timeToIso: endsAt,
      vivaExerciseId: exerciseId,
      bookingIds: [bookingId],
    },
    payment: { paid: true, paymentRef },
    metadata: {
      splitPayment: {
        organizerPaymentConfirmationSource: 'viva_transaction_readback',
        organizerPaymentConfirmedAt: '2026-12-02T10:00:00.000Z',
        payments: [
          {
            role: 'ORGANIZER',
            clientId: organizer,
            status: 'PAID',
            paymentRef,
            transactionStatus: 'PAID',
            transactionStatusSource: 'viva_transaction_readback',
            transactionId,
            bookingId,
          },
        ],
      },
    },
  };
}

function observe(game: ReturnType<typeof paidGame>) {
  const snapshot = testing.mapLegacyGame(game);
  expect(snapshot).toBeDefined();
  return testing.observedCreateAnchor(game, testing.normalizeMongoSnapshot(snapshot!));
}

describe('trusted LK1 CREATE anchor observation', () => {
  it('carries the original canonical anchor only with exact organizer payment evidence', () => {
    const observation = observe(paidGame());
    expect(observation).toMatchObject({
      organizerClientId: 'fixture-organizer',
      providerTenantKey: 'fixture-provider-tenant',
      ratingNumeric: 4.25,
      capturedAt: '2026-12-02T09:00:00.000Z',
      individualRule: { minLevel: 3.5, maxLevel: 4.7 },
    });
    expect(observation).not.toHaveProperty('paymentRef');
    expect(observation).not.toHaveProperty('transactionId');
    expect(observation).not.toHaveProperty('levelAnchorBinding');
  });

  it.each([
    (game: ReturnType<typeof paidGame>) => {
      game.settings.levelAnchorOrigin = 'browser';
    },
    (game: ReturnType<typeof paidGame>) => {
      game.payment.paid = false;
    },
    (game: ReturnType<typeof paidGame>) => {
      game.metadata.splitPayment.payments[0]!.transactionStatus = 'PENDING';
    },
    (game: ReturnType<typeof paidGame>) => {
      game.metadata.splitPayment.payments[0]!.clientId = 'different-organizer';
    },
    (game: ReturnType<typeof paidGame>) => {
      game.booking.bookingIds = ['different-booking'];
    },
    (game: ReturnType<typeof paidGame>) => {
      game.settings.levelAnchor.ratingNumeric = 4.123456;
    },
    (game: ReturnType<typeof paidGame>) => {
      game.settings.levelAnchor.capturedAt = '2026-12-03T11:00:00.000Z';
    },
    (game: ReturnType<typeof paidGame>) => {
      game.settings.levelRestriction.minLevel = 5;
    },
    (game: ReturnType<typeof paidGame>) => {
      game.metadata.splitPayment.payments.push(game.metadata.splitPayment.payments[0]!);
    },
    (game: ReturnType<typeof paidGame>) => {
      Reflect.deleteProperty(game.settings, 'levelAnchorBinding');
    },
    (game: ReturnType<typeof paidGame>) => {
      game.settings.levelAnchorBinding = 'not-a-digest';
    },
    (game: ReturnType<typeof paidGame>) => {
      game.booking.timeToIso = '2026-12-03T13:00:00.000Z';
    },
    (game: ReturnType<typeof paidGame>) => {
      game.booking.studioId = 'different-station';
    },
    (game: ReturnType<typeof paidGame>) => {
      game.booking.roomId = 'different-room';
    },
    (game: ReturnType<typeof paidGame>) => {
      game.booking.vivaExerciseId = '343c7afb-ae58-4df3-8545-ca9bfdc5806a';
    },
    (game: ReturnType<typeof paidGame>) => {
      Object.assign(game.metadata, { vivaExerciseId: '343c7afb-ae58-4df3-8545-ca9bfdc5806a' });
    },
    (game: ReturnType<typeof paidGame>) => {
      game.payment.paymentRef = 'different-payment';
      game.booking.bookingIds = ['different-booking'];
      Object.assign(game.metadata.splitPayment.payments[0]!, {
        paymentRef: 'different-payment',
        bookingId: 'different-booking',
        transactionId: 'different-transaction',
      });
    },
    (game: ReturnType<typeof paidGame>) => {
      game.settings.levelRestriction.minLevel = 3.75;
    },
  ])('does not trust an invalid publication or payment binding', (change) => {
    const game = paidGame();
    change(game);
    expect(observe(game)).toBeUndefined();
  });

  it('keeps canonical anchor facts out of the public mapping', () => {
    const game = paidGame();
    const publicSnapshot = testing.sanitizeSnapshot(testing.mapLegacyGame(game)!);
    expect(JSON.stringify(publicSnapshot)).not.toContain('levelAnchor');
    expect(JSON.stringify(publicSnapshot)).not.toContain('fixture-transaction');
  });
});
