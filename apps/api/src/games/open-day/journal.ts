import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import { command, id, requireSale } from '../local-orders/order.js';
import {
  invitation,
  mutations,
  type Mutation,
  type OpenOptions,
  type Principal,
} from '../open-seats/contract.js';
import { active, protection } from '../open-seats/book.js';
import { deadlines, priceSeat } from '../open-rules/rules.js';
import { inStore, type Booking, type Store } from '../open-seats/store.js';
import {
  profileSchema,
  assertPinnedRoute,
  assertSaleProfile,
} from '../local-payments/seller-profile.js';
import { dayInput } from './directory.js';
import { readSeatQuote, seatSelection, verifyQuoteContact } from './seat-quote.js';
import { bindDaySubject, operationKeySchema, type CreationJournal, type Current } from './host.js';

type Creation = Extract<Mutation, { op: 'create' }>['body'];

// This binding is server-only. An old request cannot survive a change of grant.
// A reauthenticated owner must pass both current checks again on a fresh binding.
export async function journalOwner(
  options: OpenOptions,
  request: FastifyRequest,
  session: Current,
  staff: boolean,
) {
  const { subject, current, grantId } = await bindDaySubject(
    options,
    request,
    session,
    staff ? 'game_sales.roster.read' : 'games.play',
  );
  async function check() {
    await current();
    if (staff) {
      requireSale(
        isDeepStrictEqual(await options.authorize(request, 'game_sales.roster.invite'), subject) &&
          (await options.canReadInvite(subject)) === true,
        'FORBIDDEN',
      );
    } else requireSale((await options.canReadCreation(subject)) === true, 'FORBIDDEN');
    await current();
  }
  await check();
  async function run<T>(day: string, work: (db: Store) => Promise<T>) {
    await check();
    const result = await inStore(options, subject, async (db) => {
      await db.active();
      await db.db.query(
        "select set_config('app.open_station_id',$1,true),set_config('app.open_day',$2,true)",
        [subject.stationId, day],
      );
      const value = await work(db);
      await check();
      return value;
    });
    await check();
    return result;
  }
  return { subject, grantId, run, check };
}

export function sameDay(b: Booking, day: string) {
  const from = Date.parse(day + 'T00:00:00+03:00');
  requireSale(
    b.timeZone === 'Europe/Moscow' &&
      from <= b.startsAt.getTime() &&
      b.startsAt.getTime() < from + 86400000,
    'FORBIDDEN',
  );
}

// A rejected quote must not consume the hold, draft or operation key. D07
// revalidates the same business facts in its own transaction before admitting a sale.
async function readOffer(
  db: Store,
  b: Booking,
  original: Pick<Creation, 'quoteId' | 'receiptContactId' | 'termsVersion'>,
) {
  const { actorId, stationId } = db.actor;
  requireSale(
    b.enabled &&
      b.state === 'held' &&
      b.organizerId === actorId &&
      b.quoteId === original.quoteId &&
      b.termsVersion === original.termsVersion,
  );
  const proof = await db.db.query<{ version: number; expiresAt: Date; from: Date; until: Date }>(
    `
 select c.version, q.expires_at "expiresAt", p.verified_at "from", p.valid_until "until"
 from games.sale_quotes q
 join games.sale_intervals i on i.tenant_id=q.tenant_id and i.id=q.interval_id
 join profile.contacts c on c.tenant_id=q.tenant_id and c.user_id=q.payer_id
 join games.sale_protection p on p.tenant_id=q.tenant_id and p.interval_id=q.interval_id and p.revision=q.protection_revision
 where q.tenant_id=$1 and q.id=$2 and q.payer_id=$3 and c.id=$4 and c.type in ('EMAIL','PHONE')
 and q.station_id=$5 and q.interval_id=$6 and q.amount_minor=$7 and q.terms_version=$8
 and q.protection_revision=$9 and i.price_version=$10 and p.state='VERIFIED'
 and not exists(select 1 from games.sale_protection newer where newer.tenant_id=p.tenant_id
   and newer.interval_id=p.interval_id and newer.revision>p.revision)
 for share of c,p`,
    [
      db.tenant,
      original.quoteId,
      actorId,
      original.receiptContactId,
      stationId,
      b.intervalId,
      b.amountMinor,
      b.termsVersion,
      b.protectionRevision,
      b.priceVersion,
    ],
  );
  const row = proof.rows[0];
  requireSale(row && proof.rows.length === 1, 'SALE_QUOTE_EXPIRED');
  await verifyQuoteContact(db, original.receiptContactId, row.version);
  const now = await db.now();
  const close = Date.parse(deadlines(b.startsAt.toISOString()).recruitmentClosesAt);
  requireSale(
    now < Math.min(b.holdExpiresAt.getTime(), close, row.expiresAt.getTime()),
    'SALE_QUOTE_EXPIRED',
  );
  requireSale(
    row.from.getTime() <= now &&
      now < row.until.getTime() &&
      db.options.admit(db.actor, b.intervalId) === true,
    'SALE_PROTECTION_UNVERIFIED',
  );
  const profile = profileSchema.parse(b.profile);
  const route = db.options.port.route;
  const seller = {
    profile,
    merchantId: route.acquiring.merchantId,
    cashboxId: route.fiscal.cashboxId,
  };
  assertPinnedRoute(seller, route);
  assertSaleProfile(
    {
      tenantId: db.tenant,
      stationId,
      serviceId: b.serviceId,
      serviceVersion: b.serviceVersion,
      seller,
    },
    [seller],
    now,
  );
  const right = db.options.benefit(db.actor, original.quoteId);
  const amountMinor = priceSeat(b.amountMinor, 1, right).amountMinor;
  const expiresAt = new Date(
    Math.min(
      b.holdExpiresAt.getTime(),
      close,
      row.expiresAt.getTime(),
      row.until.getTime(),
      Date.parse(profile.validUntil),
    ),
  ).toISOString();
  return { amountMinor, expiresAt };
}

export async function bindCreationJournal(
  options: OpenOptions,
  request: FastifyRequest,
  day: string,
  session: Current,
) {
  dayInput.parse(day);
  const { subject, grantId, run, check } = await journalOwner(options, request, session, false);
  const scope = Object.freeze({ ...subject, grantId, day });
  const args = [subject.tenantId, subject.actorId, subject.stationId, day];
  const journal: CreationJournal = async (caller) => {
    requireSale(isDeepStrictEqual(caller, scope), 'FORBIDDEN');
    const entries = await run(day, async (db) => {
      const result = await db.db.query<{ draftId: string; operationKey: string; body: Creation }>(
        `
 select draft_id "draftId",operation_key "operationKey",
 jsonb_build_object('holdId',hold_id,'quoteId',quote_id,'receiptContactId',receipt_contact_id,
 'termsVersion',terms_version,'acceptedAmountMinor',accepted_amount_minor) body
 from games.open_creation_intents
 where tenant_id=$1 and actor_id=$2 and station_id=$3 and game_day=$4 order by draft_id limit 101`,
        args,
      );
      requireSale(result.rows.length <= 100);
      return result.rows;
    });
    return { ...scope, complete: true, entries };
  };
  async function create<T>(
    draftId: string,
    body: unknown,
    key: string,
    dispatch: (original: Creation, key: string) => Promise<T>,
  ) {
    const draft = id.parse(draftId);
    operationKeySchema.parse(key);
    const input = mutations.parse({ op: 'create', body });
    requireSale(input.op === 'create' && typeof dispatch === 'function');
    const original = input.body;
    await run(day, async (db) => {
      const prior = await db.prior(command('open.create', key, [JSON.stringify(input)]));
      requireSale(!prior);
      // Bound the complete D09 page even for concurrent independent drafts.
      await db.db.query('select pg_advisory_xact_lock(hashtextextended($1,0))', [
        'creation/day/' + args.join('/'),
      ]);
      const size = await db.db.query<{ n: number }>(
        `select count(*)::int n from games.open_creation_intents
 where tenant_id=$1 and actor_id=$2 and station_id=$3 and game_day=$4`,
        args,
      );
      requireSale(size.rows[0] && size.rows[0].n < 100);
      const b = await db.lock({ holdId: original.holdId });
      sameDay(b, day);
      const offer = await readOffer(db, b, original);
      requireSale(offer.amountMinor === original.acceptedAmountMinor);
      // One insert wins across new keys, drafts and re-bound sessions. Uncertainty
      // between this commit and dispatch leaves an intent, never a retry permit.
      await db.one(
        `insert into games.open_creation_intents
 (tenant_id,actor_id,station_id,game_day,operation_key,draft_id,hold_id,quote_id,receipt_contact_id,terms_version,accepted_amount_minor)
 values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) on conflict do nothing`,
        [
          ...args,
          key,
          draft,
          original.holdId,
          original.quoteId,
          original.receiptContactId,
          original.termsVersion,
          original.acceptedAmountMinor,
        ],
      );
    });
    const result = await dispatch(original, key);
    await check();
    return result;
  }
  async function quote(holdId: string, receiptContactId: string) {
    id.parse(holdId);
    id.parse(receiptContactId);
    return run(day, async (db) => {
      const b = await db.lock({ holdId });
      sameDay(b, day);
      const { quoteId, termsVersion, priceVersion } = b;
      const price = await readOffer(db, b, { quoteId, termsVersion, receiptContactId });
      return {
        ...price,
        offerId: quoteId,
        quoteId,
        holdId,
        seats: [1] as [1],
        rosterVersion: 1,
        termsVersion,
        priceVersion,
        sellerName: options.sellerName,
        requiresConversion: false,
      };
    });
  }
  async function seatQuote(gameId: string, receiptContactId: string, value: unknown) {
    const target = id.parse(gameId);
    const contactId = id.parse(receiptContactId);
    const input = seatSelection.parse(value);
    const result = await run(day, async (db) => {
      const b = await db.lock({ gameId: target });
      sameDay(b, day);
      return readSeatQuote(db, await db.load(target, b), contactId, input);
    });
    // Session and commit checks can run past a short-lived invitation.
    requireSale(
      (options.testNow?.().getTime() ?? Date.now()) < Date.parse(result.expiresAt),
      'SALE_QUOTE_EXPIRED',
    );
    return result;
  }
  return { journal, create, quote, seatQuote };
}

const target = z.strictObject({
  tenantId: id,
  actorId: id,
  stationId: id,
  day: dayInput,
  gameId: id,
});
const instant = z.iso.datetime().refine((value) => new Date(value).toISOString() === value);
const reference = target.extend({
  key: operationKeySchema,
  fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
  issuedAt: instant,
  expiresAt: instant,
});
type Target = z.infer<typeof target>;
type Reference = z.infer<typeof reference>;
type Stored = {
  key: string;
  fingerprint: string;
  issuedAt: Date;
  expiresAt: Date;
  version: number;
};

// Must agree byte-for-byte with CUP invitationFingerprint, regardless of input key order.
function fingerprint(t: Target, body: z.infer<typeof invitation>) {
  const { tenantId, stationId, day, actorId, gameId } = t;
  const { expectedVersion, seat, applicationId } = body;
  return createHash('sha256')
    .update(
      JSON.stringify([
        'game_sales.roster.invite',
        { tenantId, stationId, day, actorId, gameId },
        { expectedVersion, seat, applicationId },
      ]),
    )
    .digest('hex');
}
async function latest(db: Store, t: Target) {
  const result = await db.db.query<Stored>(
    `select operation_key "key",fingerprint,issued_at "issuedAt",expires_at "expiresAt",roster_version "version"
 from games.open_invite_intents where tenant_id=$1 and actor_id=$2 and station_id=$3 and game_day=$4 and game_id=$5
 order by roster_version desc limit 1`,
    [t.tenantId, t.actorId, t.stationId, t.day, t.gameId],
  );
  return result.rows[0];
}
// Read the original D07 receipt under the same transaction and actor policies.
// A missing or mismatched receipt cannot be cleared by a timeout or a new key.
async function verifyReceipt(db: Store, t: Target, row: Stored) {
  const { keyDigest } = command('open.invite', row.key, []);
  const result = await db.db.query<{ invitation: unknown; revision: number }>(
    `
 select r.invitation,c.aggregate_version revision from games.open_command_results r
 join games.sale_commands c on c.tenant_id=r.tenant_id and c.id=r.command_id and c.actor_id=r.actor_id
 where r.tenant_id=$1 and r.actor_id=$2 and r.station_id=$3 and r.game_id=$4 and c.operation='open.invite'
 and c.key_digest=$5 and c.aggregate_id=r.game_id`,
    [db.tenant, t.actorId, t.stationId, t.gameId, keyDigest],
  );
  const receipt = result.rows[0];
  requireSale(receipt && result.rows.length === 1 && receipt.revision === row.version + 1);
  const body = invitation.parse(receipt.invitation);
  requireSale(body.expectedVersion === row.version && fingerprint(t, body) === row.fingerprint);
}
function subjectOf(actor: Principal, t: Target) {
  requireSale(
    t.tenantId === actor.tenantId && t.actorId === actor.actorId && t.stationId === actor.stationId,
    'FORBIDDEN',
  );
}

export async function bindInviteJournal(
  options: OpenOptions,
  request: FastifyRequest,
  session: Current,
) {
  const { subject, run } = await journalOwner(options, request, session, true);
  async function recentInvite(value: Target): Promise<Reference | null> {
    const t = target.parse(value);
    subjectOf(subject, t);
    return run(t.day, async (db) => {
      sameDay(await db.lock({ gameId: t.gameId }), t.day);
      const previous = await latest(db, t);
      if (!previous) return null;
      const now = await db.now();
      requireSale(previous.issuedAt.getTime() <= now);
      if (previous.expiresAt.getTime() <= now) {
        await verifyReceipt(db, t, previous);
        return null;
      }
      return reference.parse({
        ...t,
        key: previous.key,
        fingerprint: previous.fingerprint,
        issuedAt: previous.issuedAt.toISOString(),
        expiresAt: previous.expiresAt.toISOString(),
      });
    });
  }
  async function reserveInvite(value: Reference): Promise<'inserted' | 'existing'> {
    const ref = reference.parse(value);
    const { key, issuedAt, expiresAt, fingerprint: digest, ...t } = ref;
    subjectOf(subject, t);
    const issued = Date.parse(issuedAt),
      expires = Date.parse(expiresAt);
    return run(t.day, async (db) => {
      // Serialize all claims for a game with its D07 owner, including two new keys.
      const b = await db.lock({ gameId: t.gameId });
      sameDay(b, t.day);
      const previous = await latest(db, t);
      if (previous?.key === key) {
        requireSale(previous.fingerprint === digest);
        return 'existing';
      }
      if (previous) await verifyReceipt(db, t, previous);
      const loaded = await db.load(t.gameId, b);
      const { r, apps } = loaded;
      const verified = await protection(db, loaded);
      requireSale(
        verified && options.admit(subject, b.intervalId) === true,
        'SALE_PROTECTION_UNVERIFIED',
      );
      const { now } = verified;
      requireSale(
        b.state === 'confirmed' &&
          r.scheduled &&
          r.state === 'recruiting' &&
          issued <= now &&
          now < expires &&
          expires <= Math.min(issued + 300000, r.closesAt.getTime()),
      );
      const head = apps.find((a) => a.state === 'queued' && a.position === 1);
      requireSale(head);
      const seat = ([1, 2, 3, 4] as const).find(
        (n) =>
          !apps.some((a) => active(a) && a.seat === n) &&
          fingerprint(t, { expectedVersion: r.revision, seat: n, applicationId: head.id }) ===
            digest,
      );
      requireSale(seat);
      // D07 takes its advisory key before the booking lock. Do not acquire
      // that key in reverse order here. Existing receipts are never retry permits.
      const prior = await db.db.query(
        `select 1 from games.sale_commands where tenant_id=$1 and actor_id=$2
 and operation='open.invite' and key_digest=$3`,
        [db.tenant, t.actorId, command('open.invite', key, []).keyDigest],
      );
      requireSale(prior.rowCount === 0);
      await db.one(
        `insert into games.open_invite_intents
 (tenant_id,actor_id,station_id,game_day,game_id,operation_key,roster_version,fingerprint,issued_at,expires_at)
 values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) on conflict do nothing`,
        [
          db.tenant,
          t.actorId,
          t.stationId,
          t.day,
          t.gameId,
          key,
          r.revision,
          digest,
          issuedAt,
          expiresAt,
        ],
      );
      return 'inserted';
    });
  }
  return { recentInvite, reserveInvite };
}
