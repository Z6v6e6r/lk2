import { createHash, randomUUID } from 'node:crypto';
import type { components } from '@phub/api-contracts';
import { z } from 'zod';
import { acceptsOffer, yasenevoTariff } from '../local-offers/quote.js';
import { assertLocalGameActor, type LocalGameActor } from '../local-actor/local-actor.js';
import { readSaleRights, type ReadLegacyRights } from '../local-actor/legacy-rights.js';
import { currentSaleProtection } from '../local-offers/protection.js';

type Sale = components['schemas'];
const id = z.uuid().toLowerCase();
const version = z.int().positive().max(2147483647);
const amount = z.int().min(1).max(10_000_000);
const stamp = z.iso
  .datetime({ offset: true })
  .refine((value) => Number.isFinite(Date.parse(value)) && !/\.\d{3}\d*[1-9]/.test(value));
const price = {
  startsAt: stamp,
  endsAt: stamp,
  amountMinor: amount,
  currency: z.literal('RUB'),
  priceVersion: version,
};
const locationFields = { stationId: id, courtId: id };
const service = { serviceId: id, serviceVersion: version };
const saleScope = z.literal('NEW_SALE_PREBLOCKED');
const offer = z.strictObject({
  ...price,
  ...locationFields,
  ...service,
  quoteId: id,
  termsVersion: version,
  expiresAt: stamp,
  timeZone: z.literal('Europe/Moscow'),
  sellerDisplayName: z.string().trim().min(1).max(160),
  saleScope,
});
const seller = z.strictObject({
  tenantId: id,
  stationId: id,
  ...service,
  sellerId: id,
  sellerProfileId: id,
  sellerProfileVersion: version,
  channel: z.literal('lk2_web'),
  environment: z.literal('test'),
  state: z.literal('published'),
  sellerKind: z.enum(['legal_entity', 'individual_entrepreneur']),
  acquiringRouteId: id,
  fiscalRouteId: id,
  fiscalIssuer: z.enum(['direct', 'bank']),
  fiscalPolicyVersion: version,
  validFrom: stamp,
  validUntil: stamp,
});
const schedule = z.strictObject({
  ...locationFields,
  ...service,
  poolVersion: version,
  expectedVersion: z.int().nonnegative(),
  categoryId: id,
  directionId: id,
  mode: z.literal('PREBLOCKED'),
  slots: z.array(z.strictObject(price)).min(1).max(250),
  timeZone: z.literal('Europe/Moscow'),
});
const proof = z.strictObject({
  ...locationFields,
  tenantId: id,
  startsAt: stamp,
  endsAt: stamp,
  protectionMode: z.literal('PREBLOCKED'),
  poolVersion: version,
  mappingVersion: version,
  protectionState: z.literal('VERIFIED'),
  verifiedAt: stamp,
  validUntil: stamp,
  evidenceId: id,
  expectedVersion: z.int().nonnegative(),
});
const binding = z.strictObject({
  yasenevoTariff: yasenevoTariff.optional(),
  tenantId: id,
  stationId: id,
  courtId: id,
  serviceId: id,
  mappingVersion: version,
  sellerProfileId: id,
  sellerProfileVersion: version,
  sellerId: id,
  poolVersion: version,
  intervalId: id,
  startsAt: stamp,
  endsAt: stamp,
  contractVersion: z.literal(1),
  channel: z.literal('lk2_web'),
});
export const snapshot = z.strictObject({
  tenantId: id,
  payerId: id,
  intervalId: id,
  offer,
  profile: seller,
  published: seller,
  schedule,
  protection: proof,
  orderId: id.optional(),
});
const hold = z.strictObject({ holdId: id, quoteId: id, expiresAt: stamp, version });
export const order = z.strictObject({
  ...locationFields,
  orderId: id,
  bookingId: id,
  gameId: id,
  version,
  startsAt: stamp,
  endsAt: stamp,
  amountMinor: amount,
  currency: z.literal('RUB'),
  bookingStatus: z.enum(['pending', 'confirmed', 'cancelled', 'review', 'completed']),
  paymentStatus: z.enum([
    'not_started',
    'registered',
    'registration_unknown',
    'authorized',
    'captured',
    'unknown',
    'declined',
  ]),
  serviceStatus: z.enum(['not_provided', 'provided', 'unknown', 'cancelled']),
  refundStatus: z.enum(['none', 'review', 'pending', 'partial', 'refunded', 'failed', 'unknown']),
  receiptStatus: z.enum(['not_started', 'pending', 'issued', 'failed', 'unknown']),
  updatedAt: stamp,
  saleScope,
});
const payment = z.strictObject({
  orderId: id,
  attemptId: id,
  nextAction: z.enum(['wait', 'refresh_order', 'contact_support']),
});
export const query = z.strictObject({ stationId: id, serviceId: id, day: z.iso.date() });
export const reserve = z.strictObject({ quoteId: id });
export const create = z.strictObject({
  quoteId: id,
  holdId: id,
  termsVersion: version,
  acceptedAmountMinor: amount,
  receiptContactId: id,
});
export const start = z.strictObject({ expectedVersion: version });
export const cancellation = start.extend({ reason: z.literal('customer_request') });
export const orderPath = z.strictObject({ orderId: id });
export const keySchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/);
export type WindowBinding = z.infer<typeof binding>;
type Snapshot = z.infer<typeof snapshot>;
type Offer = z.infer<typeof offer>;
type Created = z.infer<typeof create>;
type Command = {
  actor: LocalGameActor;
  key: string;
  correlationId: string;
  operation: 'holdQuotedSlot' | 'createGameOrder' | 'startGameSaleAttempt';
};
type Replay = {
  tenantId: string;
  payerId: string;
  payloadDigest: string;
  response: unknown;
  // Resolve these from the original locked sale, never the active pilot binding.
  stationId: string;
  courtId: string;
  gameId?: string;
};
type Fence = {
  binding: WindowBinding;
  quote: Offer;
  profile: Snapshot['profile'];
  evidenceId: string;
  proofRevision: number;
  until: string;
};
type Target = { quoteId: string } | { orderId: string } | z.infer<typeof query>;

// The composition root supplies test-only adapters. Actor and command receipts are
// server-owned. L06/L08/L11 must enforce the fence again under their database locks.
// Every command persists its receipt, audit and outbox atomically. No client chooses
// a source. The authorization read for L07 is repeated before committing.
export interface SalePilot {
  assertActive?(actor: LocalGameActor): void;
  readonly environment: 'test';
  readonly readRights: ReadLegacyRights;
  binding(): unknown;
  snapshot(
    actor: LocalGameActor,
    target: Target,
    tariff?: WindowBinding['yasenevoTariff'],
  ): Promise<unknown>;
  replay(command: Command): Promise<Replay | null>;
  hold(command: Command, fence: Fence): Promise<Sale['GameSaleHold']>;
  // L11 resolves the authenticated hold and uses its own deterministic draft key.
  draft(command: Command, fence: Fence, input: Created): Promise<{ gameId: string }>;
  // L08 checks L07 contact ownership and pinned publisher inside its transaction.
  attach(
    command: Command,
    fence: Fence,
    gameId: string,
    input: Created,
  ): Promise<{ orderId: string }>;
  preparePayment(
    command: Command,
    fence: Fence,
    orderId: string,
    expectedVersion: number,
  ): Promise<void>;
  attempt(
    command: Command,
    fence: Fence,
    orderId: string,
    expectedVersion: number,
  ): Promise<Sale['GameSalePayment']>;
  // Read the original owner even when the new-sale binding is no longer available.
  own(actor: LocalGameActor, orderId: string): Promise<unknown>;
  cancel?(
    actor: LocalGameActor,
    order: Sale['GameSaleOrder'],
    key: string,
    correlationId: string,
    input: z.infer<typeof cancellation>,
  ): Promise<'review' | 'cancelled'>;
}
export class PilotError extends Error {
  constructor(
    readonly code:
      | 'SALE_OWNER_UNKNOWN'
      | 'SALE_PROFILE_INACTIVE'
      | 'SALE_PROTECTION_UNVERIFIED'
      | 'SALE_QUOTE_EXPIRED'
      | 'SALE_PRICE_CHANGED'
      | 'SALE_RIGHT_UNSUPPORTED'
      | 'SALE_PAYMENT_UNRESOLVED'
      | 'IDEMPOTENCY_KEY_REUSED'
      | 'SALE_VERSION_CONFLICT'
      | 'SALE_SLOT_UNAVAILABLE',
  ) {
    super(code);
  }
}
function requireThat(
  value: unknown,
  code: PilotError['code'] = 'SALE_OWNER_UNKNOWN',
): asserts value {
  if (!value) throw new PilotError(code);
}
const digest = (values: unknown) =>
  createHash('sha256').update(JSON.stringify(values)).digest('hex');
export function checkLive(port: SalePilot, actor: LocalGameActor, f: Fence) {
  assertLocalGameActor(actor);
  port.assertActive?.(actor);
  requireThat(
    port.environment === 'test' && digest(binding.parse(port.binding())) === digest(f.binding),
    'SALE_PROFILE_INACTIVE',
  );
  requireThat(Date.now() < Date.parse(f.until), 'SALE_QUOTE_EXPIRED');
}
async function resolve(
  port: SalePilot,
  actor: LocalGameActor,
  target: Target,
): Promise<Fence | null> {
  const rule = binding.safeParse(port.binding());
  requireThat(port.environment === 'test' && rule.success, 'SALE_PROFILE_INACTIVE');
  const b = rule.data;
  if (
    'stationId' in target &&
    (target.stationId !== b.stationId ||
      target.serviceId !== b.serviceId ||
      b.tenantId !== actor.tenantId)
  )
    return null;
  requireThat(actor.tenantId === b.tenantId);
  const snap = snapshot.safeParse(await port.snapshot(actor, target, b.yasenevoTariff));
  requireThat(snap.success, 'SALE_PROTECTION_UNVERIFIED');
  const {
    profile: p,
    published,
    schedule: s,
    offer: q,
    protection: x,
    intervalId,
    tenantId,
    payerId,
  } = snap.data;
  requireThat(
    tenantId === actor.tenantId && payerId === actor.userId && intervalId === b.intervalId,
  );
  if ('orderId' in target) requireThat(snap.data.orderId === target.orderId);
  if ('quoteId' in target) requireThat(q.quoteId === target.quoteId);
  if ('day' in target)
    requireThat(
      new Intl.DateTimeFormat('sv-SE', { timeZone: q.timeZone }).format(new Date(q.startsAt)) ===
        target.day,
      'SALE_SLOT_UNAVAILABLE',
    );
  const now = Date.now(),
    from = Date.parse(q.startsAt),
    end = Date.parse(q.endsAt);
  requireThat(
    q.stationId === b.stationId &&
      q.serviceId === b.serviceId &&
      q.courtId === b.courtId &&
      q.startsAt === b.startsAt &&
      q.endsAt === b.endsAt &&
      from < end &&
      from > now,
    'SALE_SLOT_UNAVAILABLE',
  );
  requireThat(
    digest(p) === digest(published) &&
      p.tenantId === tenantId &&
      p.stationId === q.stationId &&
      p.serviceId === q.serviceId &&
      p.serviceVersion === q.serviceVersion &&
      p.sellerId === b.sellerId &&
      p.sellerProfileId === b.sellerProfileId &&
      p.sellerProfileVersion === b.sellerProfileVersion &&
      Date.parse(p.validFrom) <= now &&
      Date.parse(p.validUntil) >= end,
    'SALE_PROFILE_INACTIVE',
  );
  const slots = s.slots.filter((t) => Date.parse(t.startsAt) < end && Date.parse(t.endsAt) > from);
  const t = slots[0];
  requireThat(
    s.slots.every((row) => Date.parse(row.startsAt) < Date.parse(row.endsAt)) &&
      s.stationId === q.stationId &&
      s.courtId === q.courtId &&
      s.serviceId === q.serviceId &&
      s.serviceVersion === q.serviceVersion &&
      s.poolVersion === b.poolVersion &&
      slots.length === 1 &&
      t &&
      t.startsAt === q.startsAt &&
      t.endsAt === q.endsAt &&
      t.amountMinor === q.amountMinor &&
      t.priceVersion === q.priceVersion,
    'SALE_PRICE_CHANGED',
  );
  const at = Date.parse(x.verifiedAt),
    until = Date.parse(x.validUntil);
  requireThat(
    x.tenantId === tenantId &&
      x.stationId === q.stationId &&
      x.courtId === q.courtId &&
      x.mappingVersion === b.mappingVersion &&
      x.poolVersion === s.poolVersion &&
      x.startsAt === q.startsAt &&
      x.endsAt === q.endsAt &&
      currentSaleProtection(at, until, now),
    'SALE_PROTECTION_UNVERIFIED',
  );
  const rights = await readSaleRights(
    actor,
    {
      intervalId,
      stationId: q.stationId,
      serviceId: q.serviceId,
      serviceVersion: q.serviceVersion,
      startsAt: q.startsAt,
      timeZone: q.timeZone,
    },
    port.readRights,
  );
  requireThat(rights.route === 'local', 'SALE_RIGHT_UNSUPPORTED');
  const limit = Math.min(from, Date.parse(q.expiresAt), until, Date.parse(rights.expiresAt));
  const f = {
    binding: b,
    quote: q,
    profile: p,
    evidenceId: x.evidenceId,
    proofRevision: x.expectedVersion + 1,
    until: new Date(limit).toISOString(),
  };
  checkLive(port, actor, f);
  return f;
}
export async function offers(port: SalePilot, actor: LocalGameActor, input: z.infer<typeof query>) {
  const found = await resolve(port, actor, input);
  return { offers: found ? [found.quote] : [] };
}
function receipt(
  actor: LocalGameActor,
  operation: Command['operation'],
  key: string,
  trace: string,
): Command {
  assertLocalGameActor(actor);
  return Object.freeze({
    actor,
    operation,
    key: keySchema.parse(key),
    correlationId: id.safeParse(trace).success ? trace.toLowerCase() : randomUUID(),
  });
}
async function replay(port: SalePilot, cmd: Command) {
  requireThat(port.environment === 'test');
  const item = await port.replay(cmd);
  assertLocalGameActor(cmd.actor);
  if (item === null) return;
  requireThat(item);
  requireThat(item.payerId === cmd.actor.userId && item.tenantId === cmd.actor.tenantId);

  return item;
}
export async function holdQuoted(
  port: SalePilot,
  actor: LocalGameActor,
  input: z.infer<typeof reserve>,
  key: string,
  trace: string,
) {
  const cmd = receipt(actor, 'holdQuotedSlot', key, trace);
  const old = await replay(port, cmd);
  if (old) {
    requireThat(
      old.payloadDigest === digest([id.parse(old.stationId), id.parse(old.courtId), input]),
      'IDEMPOTENCY_KEY_REUSED',
    );
    const restored = hold.parse(old.response);
    requireThat(restored.quoteId === input.quoteId);
    return restored;
  }
  const fence = await resolve(port, actor, input);
  requireThat(fence);
  const result = hold.parse(await port.hold(cmd, fence));
  assertLocalGameActor(actor);
  requireThat(
    result.quoteId === input.quoteId &&
      Date.parse(result.expiresAt) <= Date.parse(fence.quote.startsAt) &&
      Date.parse(result.expiresAt) > Date.now(),
    'SALE_VERSION_CONFLICT',
  );
  return result;
}
const document = z.strictObject({
  orderId: id,
  documentId: id,
  kind: z.enum(['prepayment', 'settlement', 'refund']),
  status: z.enum(['pending', 'issued', 'failed', 'unknown']),
  amountMinor: amount,
  currency: z.literal('RUB'),
});
const refund = z.strictObject({
  orderId: id,
  refundId: id,
  version,
  amountMinor: amount,
  currency: z.literal('RUB'),
  status: z.enum(['requested', 'approved', 'pending', 'unknown', 'confirmed', 'rejected']),
});
const own = z.strictObject({
  receipts: z.array(document).max(64),
  refunds: z.array(refund).max(64),
  heldUntil: stamp.nullable().optional(),
  tenantId: id,
  payerId: id,
  order,
  quoteId: id,
  intervalId: id,
  profile: seller,
  gameState: z.enum(['DRAFT', 'SCHEDULED', 'CANCELLED', 'COMPLETED', 'REVIEW']),
});
async function readOriginal(port: SalePilot, actor: LocalGameActor, orderId: string) {
  assertLocalGameActor(actor);
  requireThat(port.environment === 'test');
  const row = own.parse(await port.own(actor, orderId));
  assertLocalGameActor(actor);
  const o = row.order;
  requireThat(
    row.tenantId === actor.tenantId &&
      row.payerId === actor.userId &&
      o.orderId === orderId &&
      Date.parse(o.startsAt) < Date.parse(o.endsAt),
  );
  requireThat(
    row.profile.tenantId === row.tenantId &&
      row.profile.stationId === o.stationId &&
      row.receipts.every((d) => d.orderId === orderId && d.amountMinor <= o.amountMinor) &&
      row.refunds.every((d) => d.orderId === orderId) &&
      new Set(row.receipts.map((d) => d.documentId)).size === row.receipts.length &&
      new Set(row.refunds.map((d) => d.refundId)).size === row.refunds.length &&
      row.refunds.reduce((sum, d) => sum + (d.status === 'rejected' ? 0 : d.amountMinor), 0) <=
        o.amountMinor,
  );
  return row;
}
function project(row: z.infer<typeof own>): Sale['GameSaleCheckout'] {
  const o = row.order;
  const refunds = row.refunds;
  const receipts = row.receipts.map(({ documentId, kind, status, amountMinor, currency }) => ({
    documentId,
    kind,
    status,
    amountMinor,
    currency,
  }));
  const issued = receipts.length > 0 || o.receiptStatus !== 'not_started';
  const noReturn = o.refundStatus === 'none' && refunds.length === 0;
  const open = o.serviceStatus === 'not_provided' && noReturn;
  if (
    o.paymentStatus === 'not_started' &&
    o.bookingStatus === 'pending' &&
    row.heldUntil !== undefined &&
    (!row.heldUntil || Date.parse(row.heldUntil) <= Date.now())
  ) {
    return { order: o, nextAction: 'contact_support', receipts, refunds };
  }
  const active = open && o.paymentStatus === 'captured' && row.gameState === 'SCHEDULED';
  const waiting = open && row.gameState === 'DRAFT' && o.paymentStatus === 'captured';
  // L09 and L12 also read bookingStatus, independently of nextAction.
  if (o.bookingStatus === 'confirmed' && !active) {
    return {
      order: { ...o, bookingStatus: waiting ? 'pending' : 'review' },
      nextAction: waiting ? 'wait' : 'contact_support',
      receipts,
      refunds,
    };
  }
  let nextAction: Sale['GameSaleCheckout']['nextAction'] = 'wait';
  if (
    !open ||
    o.bookingStatus === 'cancelled' ||
    o.bookingStatus === 'review' ||
    o.paymentStatus === 'declined' ||
    row.gameState === 'CANCELLED' ||
    row.gameState === 'REVIEW'
  ) {
    nextAction = 'contact_support';
  } else if (active && o.bookingStatus === 'confirmed') nextAction = 'view_booking';
  else if (
    o.paymentStatus === 'not_started' &&
    o.bookingStatus === 'pending' &&
    row.gameState === 'DRAFT' &&
    !issued
  )
    nextAction = 'request_payment';
  return { order: o, nextAction, receipts, refunds };
}
export async function checkout(port: SalePilot, actor: LocalGameActor, orderId: string) {
  const row = await readOriginal(port, actor, orderId);
  const result = project(row);
  if (result.nextAction === 'request_payment') {
    try {
      const f = await resolve(port, actor, { orderId });
      if (f && pinned(row, f)) return project(row);
    } catch {
      // An unavailable new-sale route must not hide the existing order.
    }
    assertLocalGameActor(actor);
    port.assertActive?.(actor);
    return { ...result, nextAction: 'contact_support' as const };
  }
  return result;
}
function sameProfile(p: Snapshot['profile']) {
  return digest({ ...p, validFrom: Date.parse(p.validFrom), validUntil: Date.parse(p.validUntil) });
}
function pinned(row: z.infer<typeof own>, f: Fence) {
  return (
    row.quoteId === f.quote.quoteId &&
    row.intervalId === f.binding.intervalId &&
    sameProfile(row.profile) === sameProfile(f.profile) &&
    matches(row.order, f)
  );
}
export async function place(
  port: SalePilot,
  actor: LocalGameActor,
  input: Created,
  key: string,
  trace: string,
) {
  const cmd = receipt(actor, 'createGameOrder', key, trace);
  const old = await replay(port, cmd);
  if (old) {
    const original = id.parse(old.gameId);
    requireThat(
      old.payloadDigest ===
        digest([
          original,
          input.holdId,
          input.quoteId,
          input.termsVersion,
          input.acceptedAmountMinor,
          input.receiptContactId,
        ]),
      'IDEMPOTENCY_KEY_REUSED',
    );
    const value = await checkout(
      port,
      actor,
      z.object({ orderId: id }).parse(old.response).orderId,
    );
    requireThat(value.order.gameId === original);
    return value;
  }
  const f = await resolve(port, actor, { quoteId: input.quoteId });
  requireThat(f);
  requireThat(acceptsOffer(f.quote, input, Date.now()), 'SALE_PRICE_CHANGED');
  const gameId = id.parse((await port.draft(cmd, f, input)).gameId);
  checkLive(port, actor, f);
  const created = await port.attach(cmd, f, gameId, input);
  const row = await readOriginal(port, actor, id.parse(created.orderId));
  const result = project(row);
  requireThat(result.order.gameId === gameId && pinned(row, f), 'SALE_VERSION_CONFLICT');
  return result;
}
function matches(o: Sale['GameSaleOrder'], f: Fence) {
  return (
    o.stationId === f.quote.stationId &&
    o.courtId === f.quote.courtId &&
    Date.parse(o.startsAt) === Date.parse(f.quote.startsAt) &&
    Date.parse(o.endsAt) === Date.parse(f.quote.endsAt) &&
    o.amountMinor === f.quote.amountMinor
  );
}
export async function attempt(
  port: SalePilot,
  actor: LocalGameActor,
  orderId: string,
  input: z.infer<typeof start>,
  key: string,
  trace: string,
) {
  const cmd = receipt(actor, 'startGameSaleAttempt', key, trace);
  const old = await replay(port, cmd);
  if (old) {
    requireThat(
      old.payloadDigest === digest([orderId, input.expectedVersion]),
      'IDEMPOTENCY_KEY_REUSED',
    );
    const restored = payment.parse(old.response);
    requireThat(restored.orderId === orderId);
    return restored;
  }
  const original = await readOriginal(port, actor, orderId);
  const current = project(original);
  requireThat(current.nextAction === 'request_payment', 'SALE_PAYMENT_UNRESOLVED');
  requireThat(current.order.version === input.expectedVersion, 'SALE_VERSION_CONFLICT');
  const f = await resolve(port, actor, { orderId });
  requireThat(f && pinned(original, f));
  await port.preparePayment(cmd, f, orderId, input.expectedVersion);
  checkLive(port, actor, f);
  const result = payment.parse(await port.attempt(cmd, f, orderId, input.expectedVersion));
  assertLocalGameActor(actor);
  requireThat(result.orderId === orderId);
  return result;
}
export async function cancel(
  port: SalePilot,
  actor: LocalGameActor,
  orderId: string,
  input: z.infer<typeof cancellation>,
  key: string,
  trace: string,
) {
  const { order } = await readOriginal(port, actor, orderId);
  requireThat(typeof port.cancel === 'function', 'SALE_PROFILE_INACTIVE');
  // L14 rechecks the organizer on the locked original. Exact replays may
  // legitimately carry a version older than the current order.
  const outcome = await port.cancel(
    actor,
    order,
    key,
    id.safeParse(trace).success ? trace.toLowerCase() : randomUUID(),
    input,
  );
  const result = project(await readOriginal(port, actor, orderId));
  if (outcome === 'cancelled' && result.order.bookingStatus === 'cancelled') return result;
  return {
    ...result,
    order: { ...result.order, bookingStatus: 'review' as const },
    nextAction: 'contact_support' as const,
  };
}
