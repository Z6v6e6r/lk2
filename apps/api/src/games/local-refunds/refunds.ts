import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { AdminApiComponents } from '@phub/api-contracts';
import { z } from 'zod';

import type {
  GameRefundRepository,
  GameRefundTransaction,
  RefundRow,
  RefundReceipt,
} from '../../../../../packages/database/src/game-refund-repository.js';
import { command, events, id, pinned, requireSale } from '../local-orders/order.js';
import { assertPinnedRoute, gameSaleVersion as version } from '../local-payments/seller-profile.js';
import {
  evidenceDigest,
  independentStatement,
  manualRecord,
  minor,
  type FinancialEvidencePort,
  type RefundSource,
  type Verification,
} from './financial-evidence.js';

type View = AdminApiComponents['schemas']['GameSaleRefund'];
const actorSchema = z.strictObject({
  tenantId: id,
  actorId: id,
  correlationId: id,
  audience: z.literal('admin'),
});
export type RefundActor = z.infer<typeof actorSchema>;
const request = z.strictObject({
  expectedVersion: version,
  amountMinor: minor,
  currency: z.literal('RUB'),
  reason: z.enum(['cancellation', 'overpayment', 'service_adjustment']),
});
const revision = z.strictObject({ expectedVersion: version });
const proof = revision.extend({ evidenceId: id });
const target = { refundId: id, key: z.string() };
const input = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('request'), orderId: id, key: z.string(), body: request }),
  z.strictObject({
    action: z.literal('decide'),
    ...target,
    body: revision.extend({ decision: z.enum(['approve', 'reject']) }),
  }),
  z.strictObject({ action: z.literal('claim'), ...target, body: revision }),
  z.strictObject({ action: z.literal('record'), ...target, body: proof }),
  z.strictObject({ action: z.literal('verify'), ...target, body: proof }),
  z.strictObject({ action: z.literal('close'), ...target, body: revision }),
]);
type Instruction = z.infer<typeof input>;
const policy = {
  request: ['requestGameSaleRefund', 'request'],
  decide: ['decideGameSaleRefund', 'decide'],
  claim: ['claimGameSaleRefund', 'record'],
  record: ['recordGameSaleRefundEvidence', 'record'],
  verify: ['verifyGameSaleRefund', 'verify'],
  close: ['closeGameSaleRefund', 'verify'],
} as const;
type Grant = 'read' | (typeof policy)[keyof typeof policy][1];
export interface RefundServices {
  store: GameRefundRepository;
  evidence: FinancialEvidencePort;
  // Server-side authorization against the current session on every transaction.
  allows(
    actor: Readonly<RefundActor>,
    permission: `game_sales.refund.${Grant}`,
    stationId: string,
  ): boolean;
}

function view(f: RefundRow): View {
  return {
    refundId: f.refundId,
    orderId: f.orderId,
    version: f.version,
    amountMinor: f.amountMinor,
    currency: 'RUB',
    status: f.state === 'confirmed' && !f.closed ? 'pending' : f.state,
  };
}
const saved = z.object({
  refund: z.strictObject({
    refundId: id,
    orderId: id,
    version,
    amountMinor: minor,
    currency: z.literal('RUB'),
    status: z.enum(['requested', 'approved', 'pending', 'unknown', 'confirmed', 'rejected']),
  }),
});
const issued = z.object({
  state: z.literal('issued'),
  reason: z.literal('issued'),
  review: z.literal(false),
  proofId: id,
  revision: version,
  intentDigest: z.string().regex(/^[0-9a-f]{64}$/),
});
function verified(d: RefundReceipt | undefined) {
  return (
    !!d &&
    d.state === 'issued' &&
    id.safeParse(d.documentId).success &&
    id.safeParse(d.originalId).success &&
    id.safeParse(d.jobId).success &&
    issued.safeParse(d.journal).success
  );
}
function receiptReady(receipts: RefundReceipt[], refundId: string) {
  const original = receipts.find((d) => d.kind === 'prepayment' && d.refundId === null);
  const returned = receipts.find((d) => d.kind === 'refund' && d.refundId === refundId);
  if (!returned || !verified(original) || !verified(returned)) return false;
  const proofId = issued.parse(returned.journal).proofId;
  return receipts.every(
    (d) =>
      d === returned ||
      (d.documentId !== returned.documentId &&
        d.originalId !== returned.originalId &&
        d.jobId !== returned.jobId &&
        issued.safeParse(d.journal).data?.proofId !== proofId),
  );
}
const open = (f: RefundRow) => f.state !== 'confirmed' && f.state !== 'rejected';

async function locked(
  tx: GameRefundTransaction,
  s: RefundServices,
  actor: RefundActor,
  grant: Grant,
  orderId: string,
) {
  const row = await tx.orders.lockOrder(orderId);
  requireSale(row, 'FORBIDDEN');
  const { order, priceVersion, termsVersion } = pinned(row);
  const p = order.seller.profile;
  requireSale(
    order.tenantId === actor.tenantId &&
      p.tenantId === actor.tenantId &&
      p.stationId === order.stationId &&
      s.allows(actor, `game_sales.refund.${grant}`, order.stationId) === true,
    'FORBIDDEN',
  );
  const attempt = await tx.orders.attempt(orderId);
  const observed = z
    .object({ attemptId: id, paymentStatus: z.literal('captured'), finalDeclineEvidence: z.null() })
    .safeParse(attempt?.observation);
  requireSale(
    attempt &&
      attempt.state === 'captured' &&
      observed.success &&
      observed.data.attemptId === attempt.attemptId &&
      attempt.amountMinor === row.capturedMinor &&
      row.capturedMinor === row.amountMinor &&
      attempt.bankId &&
      id.safeParse(attempt.bankId).success,
    'SALE_PAYMENT_UNRESOLVED',
  );
  const { balance: b, refunds, receipts } = await tx.ledger(orderId);
  requireSale(
    b.stationId === order.stationId &&
      b.profileId === p.sellerProfileId &&
      b.profileVersion === p.sellerProfileVersion &&
      b.routeId === p.acquiringRouteId &&
      b.sellerId === p.sellerId &&
      p.state === 'published' &&
      b.serviceId === order.serviceId &&
      p.serviceId === order.serviceId &&
      b.serviceVersion === order.serviceVersion &&
      p.serviceVersion === order.serviceVersion,
    'SALE_PROFILE_INACTIVE',
  );
  const sum = (filter: (f: RefundRow) => boolean) =>
    refunds.filter(filter).reduce((a, f) => a + f.amountMinor, 0);
  requireSale(
    refunds.every((f) => f.orderId === orderId && f.attemptId === attempt.attemptId) &&
      b.refundedMinor === sum((f) => f.state === 'confirmed') &&
      b.reservedMinor === sum(open) &&
      b.refundedMinor + b.reservedMinor <= row.capturedMinor,
    'SALE_PAYMENT_UNRESOLVED',
  );
  return {
    row,
    order,
    priceVersion,
    termsVersion,
    attemptId: attempt.attemptId,
    bankId: attempt.bankId,
    refunds,
    receipts,
    refunded: b.refundedMinor,
    reserved: b.reservedMinor,
    available: row.capturedMinor - b.refundedMinor - b.reservedMinor,
  };
}
type Context = Awaited<ReturnType<typeof locked>>;
function source(c: Context, f: RefundRow): RefundSource {
  const { order } = c;
  const { profile: p, merchantId } = order.seller;
  return {
    tenantId: order.tenantId,
    stationId: order.stationId,
    orderId: order.orderId,
    attemptId: c.attemptId,
    bankId: c.bankId,
    refundId: f.refundId,
    sellerId: p.sellerId,
    merchantId,
    acquiringRouteId: p.acquiringRouteId,
    sellerProfileId: p.sellerProfileId,
    sellerProfileVersion: p.sellerProfileVersion,
    amountMinor: f.amountMinor,
    currency: 'RUB',
    capturedMinor: c.row.capturedMinor,
    refundedBeforeMinor: c.refunded,
  };
}

async function requested(
  tx: GameRefundTransaction,
  c: Context,
  actor: RefundActor,
  op: Extract<Instruction, { action: 'request' }>,
): Promise<RefundRow> {
  const { orderId, key, body } = op;
  requireSale(body.expectedVersion === c.row.version);
  requireSale(body.amountMinor <= c.available, 'SALE_REFUND_LIMIT');
  // One outstanding manual instruction per original payment. Even a fresh
  // idempotency key cannot create another while the bank outcome is ambiguous.
  requireSale(!c.refunds.some(open), 'SALE_PAYMENT_UNRESOLVED');
  const obligation = await tx.cancellation(orderId, c.row.version);
  if (body.reason !== 'cancellation' && obligation !== undefined) {
    // Preserve the exact revision until the original cancellation is claimed.
    requireSale(
      z.object({ outcome: z.enum(['review', 'cancelled']), refund: z.null() }).safeParse(obligation)
        .success,
      'SALE_PAYMENT_UNRESOLVED',
    );
  }
  if (body.reason === 'cancellation') {
    requireSale(id.safeParse(key).success && key === key.toLowerCase());
    const { tenantId, stationId, serviceId, serviceVersion } = c.order;
    const { sellerId, sellerProfileId, sellerProfileVersion } = c.order.seller.profile;
    const decision = z
      .strictObject({
        decisionId: id,
        orderId: id,
        bookingId: id,
        gameId: id,
        version,
        outcome: z.literal('cancelled'),
        release: z.literal('released'),
        reason: z.literal('customer_request'),
        source: z.strictObject({
          tenantId: id,
          stationId: id,
          serviceId: id,
          serviceVersion: version,
          sellerId: id,
          sellerProfileId: id,
          sellerProfileVersion: version,
          termsVersion: version,
          priceVersion: version,
        }),
        refund: request,
      })
      .safeParse(obligation);
    requireSale(
      decision.success &&
        decision.data.decisionId === key &&
        decision.data.orderId === orderId &&
        decision.data.bookingId === c.row.bookingId &&
        decision.data.gameId === c.row.gameId &&
        decision.data.version === c.row.version &&
        isDeepStrictEqual(decision.data.source, {
          tenantId,
          stationId,
          serviceId,
          serviceVersion,
          sellerId,
          sellerProfileId,
          sellerProfileVersion,
          priceVersion: c.priceVersion,
          termsVersion: c.termsVersion,
        }) &&
        isDeepStrictEqual(decision.data.refund, body),
    );
  }
  return {
    orderId,
    attemptId: c.attemptId,
    refundId: randomUUID(),
    amountMinor: body.amountMinor,
    version: 1,
    reason: body.reason,
    state: 'requested',
    requestedBy: actor.actorId,
    decidedBy: null,
    recordedBy: null,
    verifiedBy: null,
    recordedEvidenceId: null,
    verifiedEvidenceId: null,
    claimedBy: null,
    claimDigest: null,
    recordDigest: null,
    closed: false,
  };
}

function verification(
  s: RefundServices,
  c: Context,
  f: RefundRow,
  actor: RefundActor,
  evidenceId: string,
): Verification {
  requireSale(
    (f.state === 'pending' || f.state === 'unknown') &&
      f.recordedEvidenceId &&
      f.recordedBy &&
      f.claimedBy === f.recordedBy,
  );
  requireSale(
    actor.actorId !== f.recordedBy && evidenceId !== f.recordedEvidenceId,
    'SALE_SEPARATION_REQUIRED',
  );
  const original = source(c, f);
  const record = manualRecord(s.evidence, original, f.recordedBy, f.recordedEvidenceId);
  requireSale(
    f.claimDigest === evidenceDigest(original) && f.recordDigest === evidenceDigest(record),
    'SALE_PAYMENT_UNRESOLVED',
  );
  return { record, verifiedBy: actor.actorId, evidenceId };
}

type Result = { refund: View; manualPermit: boolean };
type Readback = { expected: Verification; bankRefundId: string | null };
async function transition(
  s: RefundServices,
  actor: RefundActor,
  op: Instruction,
  read?: Readback,
): Promise<Result | Verification> {
  const [operation, grant] = policy[op.action];
  const cmd = command(operation, op.key, [
    op.action === 'request' ? op.orderId : op.refundId,
    JSON.stringify(op.body),
  ]);
  return s.store.run(actor, async (tx) => {
    const prior = await tx.orders.receipt(cmd);
    const orderId = op.action === 'request' ? op.orderId : await tx.orderFor(op.refundId);
    requireSale(orderId, 'FORBIDDEN');
    const c = await locked(tx, s, actor, grant, orderId);
    if (prior) {
      requireSale(prior.payloadDigest === cmd.payloadDigest, 'IDEMPOTENCY_KEY_REUSED');
      const r = saved.safeParse(prior.outcome);
      requireSale(
        r.success &&
          r.data.refund.orderId === orderId &&
          r.data.refund.refundId === prior.aggregateId &&
          r.data.refund.version === prior.version &&
          (op.action === 'request' || r.data.refund.refundId === op.refundId),
      );
      // Replaying the durable result never authorizes another cabinet operation.
      return { refund: r.data.refund, manualPermit: false };
    }
    assertPinnedRoute(c.order.seller, s.evidence.route);
    let previous: RefundRow | undefined;
    let f: RefundRow;
    let bankRefundId: string | null = null;
    if (op.action === 'request') f = await requested(tx, c, actor, op);
    else {
      previous = c.refunds.find((r) => r.refundId === op.refundId);
      requireSale(
        previous && previous.version === op.body.expectedVersion && previous.version < 2147483647,
      );
      f = { ...previous, version: previous.version + 1 };
      const who = actor.actorId;
      switch (op.action) {
        case 'decide':
          requireSale(f.state === 'requested');
          requireSale(f.requestedBy !== who, 'SALE_SEPARATION_REQUIRED');
          f.decidedBy = who;
          f.state = op.body.decision === 'approve' ? 'approved' : 'rejected';
          break;
        case 'claim':
          requireSale(f.state === 'approved' && !f.claimedBy && !f.recordedBy);
          f.claimedBy = who;
          f.claimDigest = evidenceDigest(source(c, f));
          // Commit uncertainty BEFORE permitting any work in the original cabinet.
          f.state = 'unknown';
          break;
        case 'record': {
          requireSale(f.state === 'unknown' && f.claimedBy === who && !f.recordedBy, 'FORBIDDEN');
          const original = source(c, f);
          requireSale(f.claimDigest === evidenceDigest(original));
          const evidence = manualRecord(s.evidence, original, who, op.body.evidenceId);
          await tx.uniqueEvidence(evidence.evidenceId);
          f.recordedBy = who;
          f.recordedEvidenceId = evidence.evidenceId;
          f.recordDigest = evidenceDigest(evidence);
          f.state = evidence.outcome === 'submitted' ? 'pending' : 'unknown';
          break;
        }
        case 'verify': {
          const expected = verification(s, c, f, actor, op.body.evidenceId);
          if (!read) return expected;
          requireSale(isDeepStrictEqual(expected, read.expected));
          if (!read.bankRefundId) f.state = 'unknown';
          else {
            await tx.uniqueEvidence(expected.evidenceId);
            bankRefundId = read.bankRefundId;
            f.verifiedEvidenceId = expected.evidenceId;
            f.verifiedBy = who;
            // 0146 confirmed is a bank fact. It unlocks the L13 return receipt.
            // The public operation stays pending until close verifies that receipt.
            f.state = 'confirmed';
          }
          break;
        }
        case 'close': {
          requireSale(
            f.state === 'confirmed' &&
              !f.closed &&
              f.verifiedBy &&
              f.recordedBy &&
              f.recordedBy !== f.verifiedBy &&
              f.verifiedEvidenceId &&
              f.recordedEvidenceId &&
              f.verifiedEvidenceId !== f.recordedEvidenceId,
          );
          requireSale(receiptReady(c.receipts, f.refundId), 'SALE_PAYMENT_UNRESOLVED');
          f.closed = true;
          break;
        }
      }
    }
    const refund = view(f);
    await tx.persist(previous, f, c.row.version, bankRefundId);
    const facts = events(
      actor.tenantId,
      f.refundId,
      f.version,
      new Date(),
      'refund.updated',
      op.action === 'request'
        ? 'refund.requested'
        : f.state === 'unknown'
          ? 'reconciliation.required'
          : undefined,
    );
    await tx.record(
      cmd,
      { refund, bankStatus: f.state, claimDigest: f.claimDigest, recordDigest: f.recordDigest },
      facts,
    );
    return { refund, manualPermit: op.action === 'claim' };
  });
}

// Internal command handler. Never serialize the one-time manual permit as a
// public response. A lost permit requires reconciliation of the original case.
export async function executeGameRefund(
  s: RefundServices,
  subject: RefundActor,
  request: unknown,
): Promise<Result> {
  const actor = actorSchema.safeParse(subject),
    op = input.safeParse(request);
  requireSale(actor.success, 'FORBIDDEN');
  requireSale(op.success);
  const first = await transition(s, actor.data, op.data);
  if ('refund' in first) return first;
  // A slow or lost read never holds an order lock. Reauthorize and compare the
  // entire record again when persisting a read from the independent source.
  const bankRefundId = await independentStatement(s.evidence, first);
  const result = await transition(s, actor.data, op.data, { expected: first, bankRefundId });
  requireSale('refund' in result);
  return result;
}

export async function inspectGameRefunds(s: RefundServices, subject: RefundActor, orderId: string) {
  const parsed = actorSchema.safeParse(subject);
  requireSale(parsed.success, 'FORBIDDEN');
  const actor = parsed.data;
  requireSale(id.safeParse(orderId).success);
  return s.store.run(actor, async (tx) => {
    const c = await locked(tx, s, actor, 'read', id.parse(orderId));
    return {
      orderVersion: c.row.version,
      capturedMinor: c.row.capturedMinor,
      reservedMinor: c.reserved,
      refundedMinor: c.refunded,
      availableMinor: c.available,
      refunds: c.refunds.map((f) => {
        const receipt = c.receipts.find((d) => d.kind === 'refund' && d.refundId === f.refundId);
        return {
          refund: view(f),
          bankStatus: f.state,
          receiptStatus:
            f.state !== 'confirmed'
              ? 'not_due'
              : receiptReady(c.receipts, f.refundId)
                ? 'issued'
                : receipt?.state === 'issued'
                  ? 'unknown'
                  : (receipt?.state ?? 'pending'),
          bankOpen: open(f),
          receiptOpen: f.state === 'confirmed' && !f.closed,
        };
      }),
    };
  });
}

// Expose only the L01 view to the admin boundary. Internal financial diagnostics
// and the one-time cabinet permit never enter the response.
export async function listGameSaleRefunds(
  s: RefundServices,
  subject: RefundActor,
  orderId: string,
  cursor?: string,
): Promise<AdminApiComponents['schemas']['GameSaleRefundList']> {
  const { refunds } = await inspectGameRefunds(s, subject, orderId);
  const offset =
    cursor === undefined ? 0 : refunds.findIndex((r) => r.refund.refundId === cursor) + 1;
  requireSale(cursor === undefined || offset > 0);
  const page = refunds.slice(offset, offset + 100).map((row) => row.refund);
  return {
    refunds: page,
    nextCursor: offset + page.length < refunds.length ? (page.at(-1)?.refundId ?? null) : null,
  };
}
