import { isDeepStrictEqual } from 'node:util';
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import { command, id, requireSale } from '../local-orders/order.js';
import { gameSaleVersion as version } from '../local-payments/seller-profile.js';
import { seatNumber } from '../open-rules/rules.js';
import { mutations, type OpenOptions } from '../open-seats/contract.js';
import type { Loaded, Store } from '../open-seats/store.js';
import { dayInput } from './directory.js';
import { operationKeySchema, type Current } from './host.js';
import { journalOwner, sameDay } from './journal.js';
import { readSeatQuote } from './seat-quote.js';

const amount = z.int().min(1).max(10_000_000);
const reference = z.strictObject({
  access: z.strictObject({ tenantId: id, userId: id, grantId: id }),
  stationId: id,
  gameId: id,
  operationKey: operationKeySchema,
  expectedVersion: version,
  seat: seatNumber,
  amountMinor: amount,
  quoteId: id,
  termsVersion: version,
  priceVersion: version,
  receiptContactId: id,
});
const intent = z.discriminatedUnion('intent', [
  reference.extend({ intent: z.literal('apply') }),
  reference.extend({
    intent: z.literal('acceptInvite'),
    applicationId: id,
    applicationVersion: version,
  }),
]);
type Intent = z.infer<typeof intent>;

// D07 hashes the canonical parsed request, including the operation and game.
// Do not use the digest of the UI command or of a database JSON serialization.
function proof(i: Intent) {
  const {
    intent: op,
    gameId,
    expectedVersion,
    quoteId,
    receiptContactId,
    termsVersion,
    amountMinor,
  } = i;
  const body = {
    expectedVersion,
    quoteId,
    receiptContactId,
    termsVersion,
    acceptedAmountMinor: amountMinor,
    ...(i.intent === 'apply'
      ? { action: 'hold', seat: i.seat }
      : { applicationId: i.applicationId }),
  };
  const input = mutations.parse({ op, gameId, body });
  return command('open.' + op, i.operationKey, [JSON.stringify(input)]);
}

const receipt = z.object({
  receiptId: id,
  orderId: id,
  applicationId: id,
  response: z.object({
    gameId: id,
    bookingId: id,
    stationId: id,
    courtId: id,
    rosterVersion: version,
    myApplication: z.object({
      applicationId: id,
      applicationVersion: version,
      seat: seatNumber,
      state: z.literal('pending'),
    }),
    myOrders: z
      .array(
        z.object({
          orderId: id,
          orderVersion: version,
          kind: z.enum(['seat', 'topup']),
          seats: z.array(seatNumber).min(1).max(4),
          amountMinor: amount,
          currency: z.literal('RUB'),
          paymentStatus: z.string(),
        }),
      )
      .max(100),
  }),
});

// The receipt describes the initial pending order. Its later payment status
// comes from the current D07 roster, never from this historical response.
async function reconcile(db: Store, game: Loaded, i: Intent) {
  const c = proof(i);
  const result = await db.db.query(
    `
 select c.id "receiptId", o.id "orderId", o.application_id "applicationId", r.response
 from games.open_command_results r
 join games.sale_commands c on c.tenant_id=r.tenant_id and c.id=r.command_id and c.actor_id=r.actor_id
 join games.open_seat_intents i on i.tenant_id=r.tenant_id and i.actor_id=r.actor_id
   and i.station_id=r.station_id and i.game_id=r.game_id
 join games.open_share_orders o on o.tenant_id=i.tenant_id and o.game_id=i.game_id and o.payer_id=i.actor_id
   and o.kind='seat' and o.seat=i.seat and o.offer_id=i.quote_id and o.receipt_contact_id=i.receipt_contact_id
   and o.roster_version=i.roster_version and o.terms_version=i.terms_version and o.price_version=i.price_version
   and o.amount_minor=i.accepted_amount_minor and (i.application_id is null or i.application_id=o.application_id)
 where r.tenant_id=$1 and r.actor_id=$2 and r.station_id=$3 and r.game_id=$4 and i.operation_key=$5
   and c.operation=$6 and c.key_digest=$7 and c.payload_digest=$8 and c.aggregate_id=r.game_id
   and c.aggregate_version=i.roster_version+1 and r.invitation is null limit 2`,
    [
      db.tenant,
      db.actor.actorId,
      db.actor.stationId,
      i.gameId,
      i.operationKey,
      c.operation,
      c.keyDigest,
      c.payloadDigest,
    ],
  );
  if (result.rows.length !== 1) return;
  const parsed = receipt.safeParse(result.rows[0]);
  if (!parsed.success) return;
  const { receiptId, orderId, applicationId, response } = parsed.data;
  const { myApplication: app, myOrders } = response;
  const matches = myOrders.filter((o) => o.orderId === orderId);
  const order = matches[0];
  const invited = i.intent === 'acceptInvite';
  if (
    new Set([receiptId, orderId, i.operationKey, i.gameId]).size !== 4 ||
    response.gameId !== i.gameId ||
    response.stationId !== i.stationId ||
    response.bookingId !== game.b.bookingId ||
    response.courtId !== game.b.courtId ||
    response.rosterVersion !== i.expectedVersion + 1 ||
    game.r.revision < response.rosterVersion ||
    app.applicationId !== applicationId ||
    app.seat !== i.seat ||
    app.applicationVersion !== (invited ? i.applicationVersion + 1 : 1) ||
    (invited && i.applicationId !== applicationId) ||
    !game.orders.some(
      (o) =>
        o.id === orderId &&
        o.payerId === db.actor.actorId &&
        o.contactId === i.receiptContactId &&
        o.amountMinor === i.amountMinor,
    ) ||
    !game.apps.some(
      (a) =>
        a.id === applicationId &&
        a.playerId === db.actor.actorId &&
        a.seat === i.seat &&
        a.revision >= app.applicationVersion,
    ) ||
    !order ||
    matches.length !== 1 ||
    order.kind !== 'seat' ||
    order.orderVersion !== 1 ||
    order.paymentStatus !== 'pending' ||
    order.amountMinor !== i.amountMinor ||
    order.seats.length !== 1 ||
    order.seats[0] !== i.seat
  )
    return;
  return {
    receiptId,
    orderId,
    expectedVersion: i.expectedVersion,
    seat: i.seat,
    amountMinor: i.amountMinor,
    ...(invited ? { applicationId } : {}),
  };
}

export async function bindSeatJournal(
  options: OpenOptions,
  request: FastifyRequest,
  day: string,
  session: Current,
) {
  dayInput.parse(day);
  const { subject, grantId, run } = await journalOwner(options, request, session, false);
  const { tenantId, actorId, stationId } = subject;
  const access = Object.freeze({ tenantId, userId: actorId, grantId });
  const owner = [tenantId, actorId, stationId, day];
  async function locked(db: Store, gameId: string) {
    const b = await db.lock({ gameId });
    sameDay(b, day);
    const game = await db.load(gameId, b);
    const hasOrder = game.orders.some((o) => o.payerId === actorId);
    requireSale(
      b.organizerId !== actorId &&
        game.r.gameId === gameId &&
        ((game.r.scheduled && b.state === 'confirmed' && game.r.state !== 'draft') ||
          (game.r.state === 'cancelled' && b.state === 'review' && hasOrder)),
      'FORBIDDEN',
    );
    const result = await db.db.query<{ original: unknown }>(
      `
 select jsonb_strip_nulls(jsonb_build_object(
   'operationKey', operation_key, 'intent', intent, 'expectedVersion', roster_version,
   'seat', seat, 'quoteId', quote_id, 'receiptContactId', receipt_contact_id,
   'termsVersion', terms_version, 'priceVersion', price_version, 'amountMinor', accepted_amount_minor,
   'applicationId', application_id, 'applicationVersion', application_version)) original
 from games.open_seat_intents
 where tenant_id=$1 and actor_id=$2 and station_id=$3 and game_day=$4 and game_id=$5`,
      [...owner, gameId],
    );
    requireSale(result.rows.length <= 1);
    const scope = { access, stationId, gameId };
    const row = result.rows[0];
    const original = row
      ? intent.parse({ ...z.record(z.string(), z.unknown()).parse(row.original), ...scope })
      : undefined;
    // A historic paid or pending seat without a journal cannot be called clear.
    requireSale(
      original ||
        (!hasOrder &&
          !game.apps.some(
            (a) => a.playerId === actorId && (a.state === 'pending' || a.state === 'paid'),
          )),
    );
    return { game, original, scope };
  }

  async function read(value: string) {
    const gameId = id.parse(value);
    return run(day, async (db) => {
      const { game, original, scope } = await locked(db, gameId);
      if (!original) return { ...scope, state: 'clear' as const };
      const ref = { ...scope, operationKey: original.operationKey };
      const match = await reconcile(db, game, original);
      return match
        ? { ...ref, state: 'recorded' as const, ...match }
        : { ...ref, state: 'unknown' as const };
    });
  }

  async function reserve(value: unknown) {
    const i = intent.parse(value);
    requireSale(i.stationId === stationId && isDeepStrictEqual(i.access, access), 'FORBIDDEN');
    const { gameId, operationKey, expectedVersion, seat, quoteId, receiptContactId } = i;
    // Only an independent operation UUID may survive reauthentication.
    requireSale(
      ![
        tenantId,
        actorId,
        grantId,
        request.padlHubClaims?.sid?.toLowerCase(),
        stationId,
        gameId,
        quoteId,
        receiptContactId,
        i.intent === 'acceptInvite' ? i.applicationId : undefined,
      ].includes(operationKey),
      'FORBIDDEN',
    );
    const result = await run(day, async (db) => {
      // Same lock order as D07: operation first, then booking and roster.
      const prior = await db.prior(proof(i));
      const { game, original, scope } = await locked(db, gameId);
      if (original) {
        if (original.operationKey === operationKey) requireSale(isDeepStrictEqual(original, i));
        return {
          ref: { ...scope, state: 'existing' as const, operationKey: original.operationKey },
        };
      }
      requireSale(!prior);
      const invited = i.intent === 'acceptInvite';
      if (invited)
        requireSale(
          game.apps.some(
            (a) =>
              a.id === i.applicationId &&
              a.revision === i.applicationVersion &&
              a.playerId === actorId,
          ),
          'FORBIDDEN',
        );
      const offer = await readSeatQuote(db, game, receiptContactId, {
        expectedVersion,
        seat,
        ...(invited ? { applicationId: i.applicationId } : {}),
      });
      requireSale(
        offer.quoteId === quoteId &&
          offer.priceVersion === i.priceVersion &&
          offer.termsVersion === i.termsVersion &&
          offer.amountMinor === i.amountMinor,
      );
      await db.one(
        `
 insert into games.open_seat_intents
 (tenant_id,actor_id,station_id,game_day,game_id,operation_key,intent,roster_version,seat,
  interval_id,quote_id,receipt_contact_id,terms_version,price_version,accepted_amount_minor,
  application_id,application_version)
 values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17) on conflict do nothing`,
        [
          ...owner,
          gameId,
          operationKey,
          i.intent,
          expectedVersion,
          seat,
          game.b.intervalId,
          quoteId,
          receiptContactId,
          i.termsVersion,
          i.priceVersion,
          i.amountMinor,
          invited ? i.applicationId : null,
          invited ? i.applicationVersion : null,
        ],
      );
      return {
        ref: { ...scope, state: 'inserted' as const, operationKey },
        expiresAt: offer.expiresAt,
      };
    });
    if (result.expiresAt)
      requireSale(
        (options.testNow?.().getTime() ?? Date.now()) < Date.parse(result.expiresAt),
        'SALE_QUOTE_EXPIRED',
      );
    return result.ref;
  }
  return { read, reserve };
}
