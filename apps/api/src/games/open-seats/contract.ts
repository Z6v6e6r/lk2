import type { FastifyRequest } from 'fastify';
import type { Pool } from 'pg';
import { z } from 'zod';
import type { ResolveReceiptContact } from '../../../../../packages/database/src/game-order-repository.js';
import { id } from '../local-orders/order.js';
import type { AlfaTestPort } from '../local-payments/alfa.js';
import { gameSaleVersion as version } from '../local-payments/seller-profile.js';
import { seatNumber, type SeatBenefit } from '../open-rules/rules.js';

export const principal = z.strictObject({
  tenantId: id,
  actorId: id,
  stationId: id,
  tenantKey: z.string().min(1).max(128),
});
export type Principal = z.infer<typeof principal>;
export type Scope = 'user' | 'game_sales.roster.read' | 'game_sales.roster.invite';
export type OpenOptions = {
  pool: Pool;
  environment: 'local' | 'ci';
  // These are request-scoped server capabilities, never request JSON or delegated user IDs.
  authorize(request: FastifyRequest, scope: Scope): Promise<Principal | null>;
  authorizeWorker(worker: Principal): Promise<boolean>;
  // Independent L14 decision for this game, local capability only. Never inferred from roster access.
  authorizeCancellation?(worker: Principal, gameId: string): Promise<boolean>;
  // A separate personal grant for this game, including roster, shift and finance read.
  canReadTopUpReview?(actor: Principal, gameId: string): Promise<boolean>;
  // A separate L14 decision for one original payment. It cannot cancel an entire game.
  authorizeLateInviteRefund?(worker: Principal, gameId: string, orderId: string): Promise<boolean>;
  authorizeLateTopUpRefund?(worker: Principal, gameId: string, orderId: string): Promise<boolean>;
  canReadCreation(actor: Principal): Promise<boolean>;
  canReadInvite(actor: Principal): Promise<boolean>;
  verifiedContact: ResolveReceiptContact;
  port: AlfaTestPort;
  sellerName: string;
  admit(actor: Principal, intervalId: string): boolean;
  benefit(actor: Principal, quoteId: string): SeatBenefit;
  testNow?: () => Date;
};
export const keySchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/);
const amount = z.int().min(1).max(10_000_000);
const quote = {
  quoteId: id,
  receiptContactId: id,
  termsVersion: version,
  acceptedAmountMinor: amount,
};
const application = { expectedVersion: version, applicationId: id };
const game = { gameId: id };
const create = z.strictObject({ holdId: id, ...quote });
const apply = z.discriminatedUnion('action', [
  z.strictObject({ expectedVersion: version, action: z.literal('queue') }),
  z.strictObject({
    expectedVersion: version,
    action: z.literal('hold'),
    seat: seatNumber,
    ...quote,
  }),
]);
const acceptTopUp = z
  .strictObject({
    expectedVersion: version,
    offerId: id,
    receiptContactId: id,
    termsVersion: version,
    priceVersion: version,
    acceptedAmountMinor: amount,
    seats: z.array(seatNumber).min(1).max(3),
    confirmConversion: z.boolean(),
  })
  .refine(
    (c) =>
      new Set(c.seats).size === c.seats.length && c.confirmConversion === (c.seats.length === 3),
  );
export const invitation = z.strictObject({ ...application, seat: seatNumber });
export const mutations = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('create'), body: create }),
  z.strictObject({ op: z.literal('apply'), ...game, body: apply }),
  z.strictObject({ op: z.literal('leave'), ...game, body: z.strictObject(application) }),
  z.strictObject({
    op: z.literal('acceptInvite'),
    ...game,
    body: z.strictObject({ ...application, ...quote }),
  }),
  z.strictObject({ op: z.literal('invite'), ...game, body: invitation }),
  z.strictObject({ op: z.literal('acceptTopUp'), ...game, body: acceptTopUp }),
  z.strictObject({
    op: z.literal('declineTopUp'),
    ...game,
    body: z.strictObject({ expectedVersion: version, offerId: id }),
  }),
]);
export type Mutation = z.infer<typeof mutations>;
export class Missing extends Error {}
export class Unauthorized extends Error {}
export function checkMode(o: OpenOptions) {
  if (
    (o.environment !== 'local' && o.environment !== 'ci') ||
    (o.testNow && o.environment !== 'local') ||
    o.port.route.seller.environment !== 'test'
  )
    throw Error('OPEN_SEATS_TEST_ONLY');
}
