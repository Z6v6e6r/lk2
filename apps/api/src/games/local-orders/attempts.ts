import { randomUUID } from 'node:crypto';

import { z } from 'zod';

import type {
  AttemptRow,
  BookingContext,
  OrderCommand,
} from '../../../../../packages/database/src/game-order-repository.js';
import {
  type AlfaAttempt,
  type AttemptJournal,
  reconcileGamePayment,
  registerJournalPayment,
} from '../local-payments/game-payment.js';
import { gameSaleVersion as version } from '../local-payments/seller-profile.js';

import {
  type Actor,
  type OrderServices,
  admission,
  authorize,
  command,
  covered,
  events,
  id,
  locked,
  type pinned,
  requireSale,
} from './order.js';

const keySchema = z.strictObject({ tenantId: id, orderId: id, attemptId: id });
type Key = z.infer<typeof keySchema>;
const notice = keySchema.extend({ merchantId: id, eventId: id });
type Decline = Key & { merchantId: string; bankId: string; amountMinor: number; currency: 'RUB' };
export interface ReconciliationServices extends OrderServices {
  // One scheduler binding per historic profile, including revoked profiles with
  // outstanding obligations. Never derive this from the notification body.
  pollScope: Readonly<{ stationId: string; sellerProfileId: string; sellerProfileVersion: number }>;
  // A verified notice requests a read only. The injected test verifier authenticates
  // the source and parses the envelope before returning these five internal IDs.
  authenticateNotice(input: unknown): unknown;
  // Independent terminal evidence is required to reopen payment. A single bank
  // observation, client return or unsigned callback can never grant a retry.
  finalDeclineEvidence(fact: Readonly<Decline>): string | null;
}
const observation = z.strictObject({
  attemptId: id,
  revision: version,
  paymentStatus: z.enum([
    'registered',
    'registration_unknown',
    'authorized',
    'captured',
    'unknown',
    'declined',
  ]),
  review: z.boolean(),
  finalDeclineEvidence: id.nullable(),
});
function restore(sale: ReturnType<typeof pinned>, row: AttemptRow): AlfaAttempt {
  const decoded = observation.safeParse(row.observation);
  requireSale(
    decoded.success &&
      decoded.data.attemptId === row.attemptId &&
      sale.order.amountMinor === row.amountMinor,
  );
  const { revision, paymentStatus, finalDeclineEvidence } = decoded.data;
  requireSale(
    paymentStatus === row.state && (row.state === 'declined') === (finalDeclineEvidence !== null),
  );
  requireSale(row.bankId === null || id.safeParse(row.bankId).success);
  requireSale(
    row.bankId !== null || row.state === 'registration_unknown' || row.state === 'unknown',
  );
  return {
    order: { ...sale.order, attemptId: row.attemptId },
    revision,
    paymentStatus,
    bankId: row.bankId,
    requiresReconciliation: row.state !== 'declined' && row.state !== 'captured',
  };
}
type Start = { cmd: OrderCommand; expectedVersion: number };
type Operation =
  { kind: 'start'; start: Start } | { kind: 'poll'; key: Key; services: ReconciliationServices };
function move(booking: BookingContext, state: string, canConfirm: boolean) {
  if (
    booking.bookingState !== 'payment_pending' &&
    booking.bookingState !== 'unknown' &&
    booking.bookingState !== 'held'
  )
    return booking.bookingState;
  if (state === 'captured') return canConfirm ? 'confirmed' : 'review';
  if (state === 'declined') return 'held';
  return state === 'authorized' || state === 'registered' ? 'payment_pending' : 'unknown';
}

// L04 calls once to claim/read, then again to commit an observation. Neither
// transaction spans the emulator call. The SQL lock is always the parent order.
function journal(services: OrderServices, actor: Actor, operation: Operation): AttemptJournal {
  let claimed: string | undefined;
  return {
    transact(key, decide) {
      requireSale(key.tenantId === actor.tenantId, 'FORBIDDEN');
      return services.store.run(actor, async (tx) => {
        const first = operation.kind === 'start' && !claimed ? operation.start : undefined;
        if (actor.audience === 'user') requireSale(await tx.activePayer(), 'FORBIDDEN');
        const receipt = first ? await tx.receipt(first.cmd) : undefined;
        if (receipt)
          requireSale(
            receipt.payloadDigest === first?.cmd.payloadDigest &&
              receipt.aggregateId === key.orderId,
            'IDEMPOTENCY_KEY_REUSED',
          );
        const { row, sale } = await locked(tx, services, actor, key.orderId);
        const replay = receipt ? observation.safeParse(receipt.outcome) : undefined;
        requireSale(!replay || replay.success);
        const desired =
          operation.kind === 'poll'
            ? operation.key.attemptId
            : (claimed ?? replay?.data?.attemptId);
        const previous = await tx.attempt(row.orderId, desired);
        if (desired) requireSale(previous && previous.attemptId === desired);
        if (first && !receipt) {
          requireSale(!previous && row.capturedMinor === 0, 'SALE_PAYMENT_UNRESOLVED');
          requireSale(first.expectedVersion === row.version);
        }
        const existing = previous ? restore(sale, previous) : null;
        const booking = await tx.lockBooking(row);
        requireSale(
          booking &&
            booking.bookingId === row.bookingId &&
            booking.payerId === row.payerId &&
            booking.amountMinor === row.amountMinor,
        );
        const gate =
          !existing && first
            ? await admission(tx, services, actor, booking, row.orderId, randomUUID(), sale)
            : null;
        const { result, save } = decide(existing, gate);
        if (!save) return result;
        const { attemptId } = save.order;
        requireSale(
          save.revision === (existing?.revision ?? 0) + 1 &&
            row.capturedMinor === 0 &&
            (!previous?.bankId || previous.bankId === save.bankId),
        );
        let evidence: string | null = null;
        if (operation.kind === 'poll' && save.paymentStatus === 'declined' && save.bankId) {
          evidence = operation.services.finalDeclineEvidence({
            ...operation.key,
            merchantId: sale.order.seller.merchantId,
            bankId: save.bankId,
            amountMinor: row.amountMinor,
            currency: sale.order.currency,
          });
          requireSale(evidence === null || id.safeParse(evidence).success);
        }
        const state =
          save.paymentStatus === 'declined' && !evidence ? 'unknown' : save.paymentStatus;
        const { proof, now } = await tx.coverage(booking.intervalId);
        const capacity =
          covered(booking, proof, now) &&
          booking.courtId === sale.order.courtId &&
          booking.stationId === sale.order.stationId &&
          booking.poolVersion === sale.order.poolVersion &&
          booking.mappingVersion === sale.order.mappingVersion &&
          booking.startsAt.toISOString() === sale.order.startsAt &&
          booking.endsAt.toISOString() === sale.order.endsAt;
        if (first)
          requireSale(capacity && booking.quoteExpiresAt > now, 'SALE_PROTECTION_UNVERIFIED');
        const confirmation =
          capacity && ['payment_pending', 'unknown'].includes(booking.bookingState);
        // Keep the observed money and the prepayment document outside the
        // booking savepoint. Never claim a different court or call the bank here.
        await tx.saveAttempt(row, attemptId, state, previous, save.bankId);
        const record = async (confirmed: boolean) => {
          const review = state === 'captured' && !confirmed;
          await tx.move(booking, move(booking, state, confirmed));
          const cmd =
            first?.cmd ??
            command('observeGameSaleAttempt', attemptId + '.' + save.revision, [
              row.orderId,
              attemptId,
              save.revision,
              state,
            ]);
          const facts = events(
            actor.tenantId,
            row.orderId,
            row.version + 1,
            now,
            state === 'captured'
              ? 'payment.captured'
              : state === 'unknown' || state === 'registration_unknown'
                ? 'attempt.unknown'
                : 'reconciliation.required',
            state === 'captured'
              ? review
                ? 'reconciliation.required'
                : 'booking.confirmed'
              : undefined,
          );
          await tx.record(
            cmd,
            {
              attemptId,
              revision: save.revision,
              paymentStatus: state,
              review,
              finalDeclineEvidence: evidence,
            },
            facts,
            attemptId,
          );
        };
        const finalCoverage = async () => {
          // Audit and outbox writes may block past the original deadline.
          const final = await tx.coverage(booking.intervalId);
          const safe =
            covered(booking, final.proof, final.now) &&
            final.proof.revision === proof?.revision &&
            final.proof.evidenceId === proof.evidenceId;
          if (first) {
            requireSale(booking.holdExpiresAt > final.now, 'SALE_HOLD_EXPIRED');
            requireSale(booking.quoteExpiresAt > final.now, 'SALE_QUOTE_EXPIRED');
            requireSale(
              safe &&
                gate &&
                gate.protection.expectedVersion + 1 === final.proof?.revision &&
                gate.protection.evidenceId === final.proof.evidenceId,
              'SALE_PROTECTION_UNVERIFIED',
            );
          }
          return safe;
        };
        if (state === 'captured' && confirmation) {
          await tx.confirmOrReview(
            async () => {
              await record(true);
              return finalCoverage();
            },
            () => record(false),
          );
        } else {
          await record(false);
          if (first) await finalCoverage();
        }
        claimed = attemptId;
        return result;
      });
    },
  };
}

export async function startGameSaleAttempt(
  services: OrderServices,
  actor: Actor,
  orderId: string,
  key: string,
  input: unknown,
) {
  authorize(actor, 'user');
  const body = z.strictObject({ expectedVersion: version }).safeParse(input);
  requireSale(body.success && id.safeParse(orderId).success);
  const { expectedVersion } = body.data;
  const cmd = command('startGameSaleAttempt', key, [orderId, expectedVersion]);
  const attempt = await registerJournalPayment(
    journal(services, actor, { kind: 'start', start: { cmd, expectedVersion } }),
    services.port,
    { tenantId: actor.tenantId, orderId },
  );
  // A handoff is a separate, authenticated operation. Never expose a bank URL
  // or infer success from registration. Refresh reads the independent statuses.
  return {
    orderId,
    attemptId: attempt.attemptId,
    nextAction: attempt.requiresReconciliation ? ('wait' as const) : ('refresh_order' as const),
  };
}
export async function reconcile(services: ReconciliationServices, worker: Actor, key: Key) {
  authorize(worker, 'internal');
  requireSale(keySchema.safeParse(key).success && key.tenantId === worker.tenantId, 'FORBIDDEN');
  const result = await reconcileGamePayment(
    journal(services, worker, { kind: 'poll', key, services }),
    services.port,
    key,
  );
  // Return only a fresh committed result. L04's provisional decline is neither
  // a final rejection nor permission to issue a new merchant reference.
  return services.store.run(worker, async (tx) => {
    const { row, sale } = await locked(tx, services, worker, key.orderId);
    const previous = await tx.attempt(row.orderId, result.attemptId);
    requireSale(previous);
    const { paymentStatus, requiresReconciliation } = restore(sale, previous);
    return {
      attemptId: result.attemptId,
      orderId: result.orderId,
      paymentStatus,
      requiresReconciliation,
    };
  });
}
export async function receiveGamePaymentNotice(
  services: ReconciliationServices,
  worker: Actor,
  input: unknown,
) {
  authorize(worker, 'internal');
  const parsed = notice.safeParse(services.authenticateNotice(input));
  requireSale(parsed.success && parsed.data.tenantId === worker.tenantId, 'FORBIDDEN');
  const { merchantId, eventId, ...key } = parsed.data;
  const fresh = await services.store.run(worker, async (tx) => {
    const { sale } = await locked(tx, services, worker, key.orderId);
    requireSale(
      sale.order.seller.merchantId === merchantId &&
        !!(await tx.attempt(key.orderId, key.attemptId)),
      'FORBIDDEN',
    );
    return tx.receive(eventId);
  });
  // A crash after inbox acceptance leaves the original attempt on the poll list.
  if (fresh) await reconcile(services, worker, key);
  return { duplicate: !fresh };
}
export async function pollGamePayments(
  services: ReconciliationServices,
  worker: Actor,
  limit = 20,
) {
  authorize(worker, 'internal');
  requireSale(Number.isSafeInteger(limit) && limit > 0 && limit <= 100);
  const { stationId, sellerProfileId, sellerProfileVersion } = services.pollScope;
  const {
    merchantId,
    sellerId,
    tenantId,
    routeId: acquiringRouteId,
    environment,
  } = services.port.route.acquiring;
  requireSale(
    tenantId === worker.tenantId &&
      environment === 'test' &&
      [stationId, sellerProfileId, merchantId, sellerId, acquiringRouteId].every(
        (value) => id.safeParse(value).success,
      ) &&
      version.safeParse(sellerProfileVersion).success &&
      services.allows(worker, 'reconcile', stationId) === true,
    'FORBIDDEN',
  );
  const list = await services.store.run(worker, (tx) =>
    tx.pending(limit, {
      stationId,
      sellerProfileId,
      sellerProfileVersion,
      merchantId,
      sellerId,
      acquiringRouteId,
    }),
  );
  let failed = 0;
  for (const item of list) {
    try {
      await reconcile(services, worker, { tenantId: worker.tenantId, ...item });
    } catch {
      await services.store.run(worker, (tx) => tx.recordPollFailure(item.orderId, item.attemptId));
      failed++;
    }
  }
  return { processed: list.length - failed, failed };
}
