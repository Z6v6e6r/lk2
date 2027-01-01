import { isDeepStrictEqual } from 'node:util';
import { currentSaleProtection } from '../local-offers/protection.js';

import type { InternalApiComponents } from '@phub/api-contracts';
import { z } from 'zod';

import { readAlfa, registerAlfa, type AlfaTestPort, type BankObservation } from './alfa.js';
import {
  assertPinnedRoute,
  assertSaleProfile,
  GameSalePaymentError,
  gameSaleId as id,
  gameSaleTimestamp as timestamp,
  gameSaleVersion as version,
  profileSchema,
  type PinnedSeller,
} from './seller-profile.js';

type Key = Readonly<{ tenantId: string; orderId: string; attemptId: string }>;
type Protection = InternalApiComponents['schemas']['GameSaleProtection'];

/** Trusted order snapshot from L08. No field here is bound directly from a client request. */
export type PaymentOrder = Key &
  Readonly<{
    stationId: string;
    courtId: string;
    serviceId: string;
    serviceVersion: number;
    startsAt: string;
    endsAt: string;
    poolVersion: number;
    mappingVersion: number;
    saleScope: 'NEW_SALE_PREBLOCKED';
    amountMinor: number;
    currency: 'RUB';
    seller: PinnedSeller;
  }>;

export type AlfaAttempt = BankObservation &
  Readonly<{
    order: PaymentOrder;
    revision: number;
    requiresReconciliation: boolean;
  }>;

export type SaleGate = Readonly<{
  order: PaymentOrder;
  heads: readonly PinnedSeller[];
  protection: Protection;
  holdExpiresAt: string;
  payable: boolean;
  now: number;
}>;

// L08 provides a tenant/order lock, checks payer or worker grants, and commits the
// change, command outcome, audit and outbox BEFORE resolving. No bank I/O inside.
// A different command key must see the same unresolved attempt on this order.
export interface AttemptJournal {
  transact<T>(
    key: Pick<Key, 'tenantId' | 'orderId'>,
    decide: (
      existing: AlfaAttempt | null,
      gate: SaleGate | null,
    ) => { save?: AlfaAttempt; result: T },
  ): Promise<T>;
}

function lockKey({ tenantId, orderId }: Key) {
  return { tenantId, orderId };
}

// Equality between two malformed snapshots is not proof of capacity.
const interval = {
  tenantId: id,
  stationId: id,
  courtId: id,
  startsAt: timestamp,
  endsAt: timestamp,
  poolVersion: version,
  mappingVersion: version,
};
export const paymentOrder = z.strictObject({
  ...interval,
  attemptId: id,
  orderId: id,
  serviceId: id,
  serviceVersion: version,
  saleScope: z.literal('NEW_SALE_PREBLOCKED'),
  currency: z.literal('RUB'),
  amountMinor: z.int().positive().max(10_000_000),
  seller: z.strictObject({ profile: profileSchema, merchantId: id, cashboxId: id }),
});
const protection = z.strictObject({
  ...interval,
  protectionMode: z.literal('PREBLOCKED'),
  protectionState: z.literal('VERIFIED'),
  verifiedAt: timestamp,
  validUntil: timestamp,
  evidenceId: id,
  expectedVersion: z.int().nonnegative(),
});

export function validateClaim(order: PaymentOrder, gate: SaleGate, port: AlfaTestPort) {
  const { protection: proof, now } = gate;
  if (!paymentOrder.safeParse(order).success)
    throw new GameSalePaymentError('SALE_VERSION_CONFLICT');
  if (
    gate.payable !== true ||
    !Number.isSafeInteger(now) ||
    !timestamp.safeParse(gate.holdExpiresAt).success ||
    !(now < Date.parse(gate.holdExpiresAt))
  )
    throw new GameSalePaymentError('SALE_HOLD_EXPIRED');
  const start = Date.parse(order.startsAt),
    end = Date.parse(order.endsAt);
  if (
    !protection.safeParse(proof).success ||
    proof.tenantId !== order.tenantId ||
    proof.stationId !== order.stationId ||
    proof.courtId !== order.courtId ||
    proof.poolVersion !== order.poolVersion ||
    proof.mappingVersion !== order.mappingVersion ||
    !(
      currentSaleProtection(Date.parse(proof.verifiedAt), Date.parse(proof.validUntil), now) &&
      now < start &&
      start < end &&
      Date.parse(proof.startsAt) <= start &&
      end <= Date.parse(proof.endsAt)
    )
  )
    throw new GameSalePaymentError('SALE_PROTECTION_UNVERIFIED');
  assertSaleProfile(order, gate.heads, now);
  if (!isDeepStrictEqual(order, gate.order))
    throw new GameSalePaymentError('SALE_VERSION_CONFLICT');
  assertPinnedRoute(order.seller, port.route);
}

function summary(attempt: AlfaAttempt) {
  const {
    order: { attemptId, orderId },
    paymentStatus,
    requiresReconciliation,
  } = attempt;
  return { attemptId, orderId, paymentStatus, requiresReconciliation };
}

function ensureIdentity(row: AlfaAttempt | null, key: Key): asserts row is AlfaAttempt {
  if (
    !row ||
    row.order.tenantId !== key.tenantId ||
    row.order.orderId !== key.orderId ||
    row.order.attemptId !== key.attemptId
  )
    throw new GameSalePaymentError('SALE_VERSION_CONFLICT');
}

function commit(journal: AttemptJournal, before: AlfaAttempt, observed: BankObservation | null) {
  return journal.transact(lockKey(before.order), (current) => {
    ensureIdentity(current, before.order);
    // A faster reconciliation (or a cancellation) wins over a late registration reply.
    if (current.revision !== before.revision) return { result: summary(current) };
    const next = observed ?? { paymentStatus: 'unknown', bankId: current.bankId };
    const save: AlfaAttempt = {
      ...current,
      ...next,
      revision: current.revision + 1,
      // An observed decline alone does not grant permission to start a second payment.
      requiresReconciliation: next.paymentStatus !== 'captured',
    };
    return { save, result: summary(save) };
  });
}

function expected({ order }: AlfaAttempt) {
  return {
    attemptId: order.attemptId,
    amountMinor: order.amountMinor,
    seller: order.seller,
  };
}

export function registerGamePayment(
  journal: AttemptJournal,
  port: AlfaTestPort,
  order: PaymentOrder,
) {
  return registerJournalPayment(journal, port, lockKey(order), order);
}

// L08 assigns the attempt ID and reads the pinned order under the same lock as
// the journal claim. No second registration if a command is replayed after restart.
export async function registerJournalPayment(
  journal: AttemptJournal,
  port: AlfaTestPort,
  key: Pick<Key, 'tenantId' | 'orderId'>,
  expectedOrder?: PaymentOrder,
) {
  const claim = await journal.transact<{ attempt: AlfaAttempt; dispatch: boolean }>(
    key,
    (existing, gate) => {
      const order = expectedOrder ?? existing?.order ?? gate?.order;
      if (!order || order.tenantId !== key.tenantId || order.orderId !== key.orderId)
        throw new GameSalePaymentError('SALE_VERSION_CONFLICT');
      if (existing) {
        ensureIdentity(existing, order);
        if (!isDeepStrictEqual(existing.order, order))
          throw new GameSalePaymentError('SALE_VERSION_CONFLICT');
        return { result: { attempt: existing, dispatch: false } };
      }
      if (!gate) throw new GameSalePaymentError('SALE_VERSION_CONFLICT');
      validateClaim(order, gate, port);
      // Crash between claim and dispatch is ambiguous too. Recovery is lookup only.
      const save: AlfaAttempt = {
        order: structuredClone(order),
        paymentStatus: 'registration_unknown',
        bankId: null,
        revision: 1,
        requiresReconciliation: true,
      };
      return { save, result: { attempt: save, dispatch: true } };
    },
  );
  if (!claim.dispatch) return summary(claim.attempt);
  return commit(journal, claim.attempt, await registerAlfa(port, expected(claim.attempt)));
}

export async function reconcileGamePayment(journal: AttemptJournal, port: AlfaTestPort, key: Key) {
  const before = await journal.transact(lockKey(key), (existing) => {
    ensureIdentity(existing, key);
    return { result: existing };
  });
  if (!before.requiresReconciliation) return summary(before);
  // Revocation and expiry stop new attempts. Read existing attempts under their original route.
  const observed = await readAlfa(port, expected(before), before.bankId);
  return commit(journal, before, observed);
}
