import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import type {
  RefundReceipt,
  RefundRow,
} from '../../../../../packages/database/src/game-refund-repository.js';
import { id, requireSale, type Actor } from '../local-orders/order.js';
import { gameSaleVersion as version } from '../local-payments/seller-profile.js';
import { minor } from '../local-refunds/financial-evidence.js';
import { check, findOrder, type LockedBook, type PersonalOrder } from './ledger.js';

// A work list, not authority to transfer money. Every item follows its original
// payer and attempt, including an old order whose seat already belongs to someone else.
export function unfinished(tx: LockedBook, actor: Actor) {
  check(tx, actor, 'reconcile');
  return tx.book.orders.flatMap((o) => {
    const task =
      o.paymentStatus === 'pending'
        ? 'reconcile_payment'
        : o.paymentStatus !== 'captured'
          ? null
          : !o.advanceId
            ? 'prepayment'
            : !o.detached
              ? null
              : !o.refund
                ? 'refund_decision'
                : !o.refund.bankConfirmed
                  ? 'reconcile_refund'
                  : !o.refund.documentId
                    ? 'refund_receipt'
                    : null;
    return task ? [{ orderId: o.payment.orderId, attemptId: o.payment.attemptId, task }] : [];
  });
}

// Trusted L14/L15 cancellation decision, including independent treatment of a late capture.
// The L15 request key is derived from the order and refund IDs, never a batch index.
export function reserveRefund(
  tx: LockedBook,
  actor: Actor,
  decision: {
    orderId: string;
    attemptId: string;
    amountMinor: number;
    refundId: string;
  },
) {
  check(tx, actor, 'refund');
  const o = findOrder(tx.book, decision.orderId);
  const { amountMinor, refundId } = decision;
  requireSale(
    o.detached &&
      o.advanceId &&
      o.paymentStatus === 'captured' &&
      decision.attemptId === o.payment.attemptId &&
      id.parse(refundId) === refundId &&
      minor.safeParse(amountMinor).success &&
      amountMinor <= o.payment.amountMinor &&
      !tx.book.orders.some((other) => other !== o && other.refund?.refundId === refundId),
  );
  if (o.refund) {
    requireSale(o.refund.refundId === refundId && o.refund.amountMinor === amountMinor);
    return;
  }
  o.refund = {
    refundId,
    amountMinor,
    documentId: null,
    bankConfirmed: false,
    verifiedEvidenceId: null,
  };
}

function match(tx: LockedBook, source: PersonalOrder['payment']) {
  const o = findOrder(tx.book, source.orderId);
  requireSale(isDeepStrictEqual(o.payment, source) && o.paymentStatus === 'captured' && o.bankId);
  return o;
}

// Projection of the trusted L15 journal after independent bank reconciliation.
// A request, approval or uncertain transfer does not unlock a refund receipt.
export function recordRefund(
  tx: LockedBook,
  actor: Actor,
  source: PersonalOrder['payment'],
  row: RefundRow,
) {
  check(tx, actor, 'refund');
  const o = match(tx, source);
  const r = o.refund;
  requireSale(
    r &&
      r.refundId === row.refundId &&
      r.amountMinor === row.amountMinor &&
      row.orderId === source.orderId &&
      row.attemptId === source.attemptId &&
      row.state === 'confirmed' &&
      [
        row.requestedBy,
        row.decidedBy,
        row.recordedBy,
        row.verifiedBy,
        row.recordedEvidenceId,
        row.verifiedEvidenceId,
      ].every((v) => id.safeParse(v).success) &&
      row.requestedBy !== row.decidedBy &&
      row.recordedBy === row.claimedBy &&
      row.recordedBy !== row.verifiedBy &&
      row.recordedEvidenceId !== row.verifiedEvidenceId &&
      (!r.verifiedEvidenceId || r.verifiedEvidenceId === row.verifiedEvidenceId) &&
      !tx.book.orders.some(
        (p) => p !== o && p.refund?.verifiedEvidenceId === row.verifiedEvidenceId,
      ),
  );
  r.bankConfirmed = true;
  r.verifiedEvidenceId = row.verifiedEvidenceId;
}

const issued = z.object({
  state: z.literal('issued'),
  reason: z.literal('issued'),
  review: z.literal(false),
  proofId: id,
  revision: version,
  intentDigest: z.string().regex(/^[0-9a-f]{64}$/),
});

// L13 supplies the original document's scope from its journal, never from the
// caller's target order, contact or current roster.
export type ShareReceipt = RefundReceipt & {
  tenantId: string;
  orderId: string;
  attemptId: string;
  payerId: string;
  contactId: string;
  contactVersion: number;
  amountMinor: number;
};

// L13 owns issuance and uniqueness of receipt proofs across tenants and orders.
// Read only the original payment's journal and verified contact, never a roster lookup.
export function recordReceipt(
  tx: LockedBook,
  actor: Actor,
  source: PersonalOrder['payment'],
  contactId: string,
  amountMinor: number,
  receipt: ShareReceipt,
) {
  check(tx, actor, 'receipts');
  const o = match(tx, source);
  const doc = receipt.documentId;
  const journal = issued.safeParse(receipt.journal);
  requireSale(
    o.contactId === contactId &&
      receipt.tenantId === o.payment.tenantId &&
      receipt.orderId === o.payment.orderId &&
      receipt.attemptId === o.payment.attemptId &&
      receipt.payerId === o.payerId &&
      receipt.contactId === o.contactId &&
      receipt.contactVersion === o.contactVersion &&
      receipt.amountMinor === amountMinor &&
      receipt.state === 'issued' &&
      id.parse(doc) === doc &&
      receipt.originalId &&
      id.parse(receipt.originalId) === receipt.originalId &&
      receipt.jobId &&
      id.parse(receipt.jobId) === receipt.jobId &&
      journal.success,
  );
  const evidence = {
    orderId: source.orderId,
    documentId: doc,
    originalId: receipt.originalId,
    jobId: receipt.jobId,
    proofId: journal.data.proofId,
    intentDigest: journal.data.intentDigest,
  };
  const prior = tx.book.documents.find(
    (d) =>
      d.documentId === doc ||
      d.originalId === receipt.originalId ||
      d.jobId === receipt.jobId ||
      d.proofId === evidence.proofId,
  );
  requireSale(!prior || isDeepStrictEqual(prior, evidence));
  if (receipt.kind === 'prepayment') {
    requireSale(
      receipt.refundId === null &&
        amountMinor === o.payment.amountMinor &&
        (!o.advanceId || o.advanceId === doc),
    );
    o.advanceId = doc;
  } else {
    const r = o.refund;
    requireSale(
      receipt.kind === 'refund' &&
        o.advanceId &&
        o.advanceId !== doc &&
        r?.bankConfirmed &&
        receipt.refundId === r.refundId &&
        amountMinor === r.amountMinor &&
        (!r.documentId || r.documentId === doc),
    );
    r.documentId = doc;
  }
  if (!prior) tx.book.documents.push(evidence);
}
