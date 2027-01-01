import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { it, expect, vi } from 'vitest';
import f from '../../../../../packages/api-contracts/src/fixtures/game-sales-v1.json';
import {
  publishCourtSchedule,
  type CourtScope,
} from '../../../../../packages/database/src/local-court-capacity.js';
import { protection as openProtection } from '../open-seats/book.js';
import { resolveLocalGameActor } from '../local-actor/local-actor.js';
import { createSalePilot, type PilotSources } from './runtime.js';
import { offers, holdQuoted, place, attempt, checkout } from './sale.js';

const tenantId = randomUUID(),
  payerId = randomUUID(),
  stationId = randomUUID(),
  courtId = randomUUID();
const actor = () =>
  resolveLocalGameActor(
    {
      tenantId,
      padlHubClaims: {
        sub: payerId,
        sid: randomUUID(),
        tenants: [tenantId],
        roles: ['client'],
        permissions: ['games.play'],
        aud: 'client',
        exp: Math.floor(Date.now() / 1000) + 600,
      },
    },
    {
      isAccessSessionActive: () => Promise.resolve(true),
      getUserContext: () => Promise.resolve({ tenantId, id: payerId, displayName: 'test' }),
    },
    { JWT_AUDIENCE: 'client', JWT_ADMIN_AUDIENCE: 'admin' },
  );
function setup(pool: Pool) {
  const now = Date.now(),
    time = (delta: number) => new Date(now + delta).toISOString();
  const day = time(4 * 86400000).slice(0, 10),
    startsAt = day + 'T18:00:00+03:00',
    endsAt = day + 'T19:30:00+03:00';
  const slot = { ...f.schedule.slots[0]!, currency: 'RUB' as const, startsAt, endsAt };
  const schedule = {
    ...f.schedule,
    stationId,
    courtId,
    mode: 'PREBLOCKED' as const,
    slots: [slot],
  };
  const profile = {
    ...f.profile,
    tenantId,
    stationId,
    validFrom: time(-86400000),
    validUntil: time(10 * 86400000),
  };
  const protection = {
    ...f.protection,
    tenantId,
    stationId,
    courtId,
    startsAt,
    endsAt,
    verifiedAt: time(-1000),
    validUntil: time(240000),
  };
  const offer = { ...f.offer, stationId, courtId, startsAt, endsAt, expiresAt: time(200000) };
  const account = {
    tenantId,
    sellerId: profile.sellerId,
    environment: 'test' as const,
    inn: '0'.repeat(10),
  };
  const request = vi.fn(() => Promise.reject(new Error('synthetic lost response')));
  const row = {
    tenantId,
    payerId,
    intervalId: randomUUID() as string,
    profile,
    published: profile,
    offer,
    schedule,
    protection,
  };
  const { sellerId, sellerProfileId, sellerProfileVersion, serviceId } = profile;
  const search = { day, stationId, serviceId };
  const rates = (['weekday', 'weekend'] as const).flatMap((dayType) => [
    { dayType, fromMinute: 480, untilMinute: 1140, hourlyMinor: 500000, priceVersion: 2 },
    { dayType, fromMinute: 1140, untilMinute: 1380, hourlyMinor: 600000, priceVersion: 2 },
  ]);
  const source: PilotSources = {
    pool,
    current: () => true,
    covered: () => true,
    holdSeconds: 180,
    binding: () => ({
      tenantId,
      stationId,
      courtId,
      intervalId: row.intervalId,
      serviceId,
      startsAt,
      endsAt,
      sellerId,
      sellerProfileId,
      sellerProfileVersion,
      channel: 'lk2_web',
      contractVersion: 1,
      poolVersion: 1,
      mappingVersion: 1,
    }),
    catalog: (_actor, target) =>
      Promise.resolve({
        row: 'orderId' in target ? { ...row, orderId: target.orderId } : row,
        pricing: {
          validUntil: offer.expiresAt,
          opens: 480,
          closes: 1380,
          step: 30,
          minLead: 30,
          rates,
          occupied: [],
          closures: [],
        },
      }),
    readRights: (scope) =>
      Promise.resolve({
        scope,
        complete: true,
        observedAt: protection.verifiedAt,
        expiresAt: offer.expiresAt,
        rights: [],
      }),
    cancellations: { allows: () => false, evaluate: () => null },
    emulator: {
      request,
      route: {
        seller: account,
        matchesPublishedInn: () => true,
        acquiring: {
          ...account,
          routeId: profile.acquiringRouteId,
          merchantId: randomUUID(),
          bank: 'alfa',
          issuesReceipts: false,
        },
        fiscal: {
          ...account,
          routeId: profile.fiscalRouteId,
          cashboxId: randomUUID(),
          policyVersion: profile.fiscalPolicyVersion,
          directIssuance: true,
        },
      },
    },
  };
  return { source, search, request, row, rates };
}

it('recomputes the server rate before a hold and denies revoked sessions with no payment traffic', async () => {
  const connect = vi.fn(),
    { source, search, request, row, rates } = setup({ connect } as unknown as Pool);
  const a = await actor(),
    port = createSalePilot(source);
  expect(await offers(port, a, search)).toEqual({ offers: [row.offer] });
  for (const rate of rates) rate.hourlyMinor = 1;
  await expect(offers(port, a, search)).rejects.toThrow('SALE_PRICE_CHANGED');
  source.current = () => false;
  await expect(offers(port, a, search)).rejects.toThrow('FORBIDDEN');
  await expect(checkout(port, a, randomUUID())).rejects.toThrow('FORBIDDEN');
  expect(connect).not.toHaveBeenCalled();
  expect(request).not.toHaveBeenCalled();
});

it('checks current rights again after the asynchronous rights and replay reads', async () => {
  let allowed = true;
  const client = {
    release: () => {},
    query: (sql: string) => {
      if (sql === 'commit') allowed = false;
      return Promise.resolve({ rows: sql.includes('identity.users') ? [{ id: payerId }] : [] });
    },
  };
  const { source, search, request } = setup({
    connect: () => Promise.resolve(client),
  } as unknown as Pool);
  source.current = () => allowed;
  const port = createSalePilot(source),
    a = await actor();
  await expect(
    port.replay({
      actor: a,
      operation: 'holdQuotedSlot',
      key: randomUUID(),
      correlationId: randomUUID(),
    }),
  ).rejects.toThrow('FORBIDDEN');
  allowed = true;
  const read = source.readRights;
  source.readRights = async (s) => {
    const r = await read(s);
    allowed = false;
    return r;
  };
  await expect(offers(port, a, search)).rejects.toThrow('FORBIDDEN');
  expect(request).not.toHaveBeenCalled();
});
function disposable() {
  if (
    process.env.GITHUB_ACTIONS !== 'true' ||
    process.env.APP_ENV !== 'ci' ||
    !process.env.DATABASE_URL
  )
    return;
  const u = new URL(process.env.DATABASE_URL);
  if (
    !['localhost', '127.0.0.1'].includes(u.hostname) ||
    u.username !== 'phub' ||
    u.pathname !== '/phub' ||
    u.port !== '5432' ||
    u.search ||
    !['postgresql:', 'postgres:'].includes(u.protocol)
  )
    throw Error('DISPOSABLE_CI_ONLY');
  return u.toString();
}
const db = disposable();
it.skipIf(!db)(
  'restarts with persisted receipts after lost registration, no second send when closed',
  async () => {
    const pool = new Pool({ connectionString: db, max: 1 });
    try {
      const { source, row, search, request } = setup(pool);
      const { schedule, profile: p, protection: x, offer: q } = row;
      const contactId = randomUUID();
      await pool.query(
        "insert into identity.tenants(id,tenant_key,display_name) values ($1,$2,'test')",
        [tenantId, 'test-' + tenantId],
      );
      await pool.query('insert into identity.users(tenant_id,id) values($1,$2)', [
        tenantId,
        payerId,
      ]);
      await pool.query(
        `insert into locations.profiles(tenant_id,id,slug,title,timezone,publication_status,created_by,updated_by,published_at)
      values ($1,$2,'test','test','Europe/Moscow','PUBLISHED',$3,$3,now())`,
        [tenantId, stationId, payerId],
      );
      const address = 'synthetic-' + contactId + '@example.invalid';
      await pool.query(
        `insert into profile.user_summaries(tenant_id,user_id,display_name,email,profile_verified_email)
       values ($1,$2,'test',$3,$3)`,
        [tenantId, payerId, address],
      );
      await pool.query(
        `insert into profile.contacts(tenant_id,id,user_id,type,normalized_value,source_kind,created_by_actor_id,updated_by_actor_id)
       values ($1,$2,$3,'EMAIL',$4,'LOCAL',$3,$3)`,
        [tenantId, contactId, payerId, address],
      );
      const scope: CourtScope = {
        tenantId,
        stationId,
        courtId,
        actorId: payerId,
        mappingVersion: 1,
        correlationId: randomUUID(),
        grant: 'game_sales.schedule.write',
        environment: 'test',
        holdSeconds: 180,
        validUntil: x.validUntil,
        bufferMinutes: 0,
        exclusions: [],
        covered: { startsAt: q.startsAt, endsAt: q.endsAt, poolVersion: 1 },
        approvedSchedule: schedule,
      };
      await publishCourtSchedule(pool, scope, randomUUID(), schedule);
      const { rows } = await pool.query<{ id: string }>(
        `insert into games.sale_protection(tenant_id,interval_id,revision,evidence_id,mode,state,verified_at,valid_until)
      select tenant_id,id,1,$2,'PREBLOCKED','VERIFIED',$3,$4 from games.sale_intervals where tenant_id=$1 returning interval_id id`,
        [tenantId, x.evidenceId, x.verifiedAt, x.validUntil],
      );
      row.intervalId = rows[0]!.id;
      await pool.query(
        `insert into games.sale_profiles(tenant_id,profile_id,profile_version,station_id,seller_id,seller_kind,service_id,service_version,environment,channel,valid_from,valid_until,acquiring_route_id,fiscal_route_id,fiscal_issuer,fiscal_policy_version)
      values($1,$2,$3,$4,$5,'legal_entity',$6,$7,'test','lk2_web',$8,$9,$10,$11,'direct',$12)`,
        [
          tenantId,
          p.sellerProfileId,
          p.sellerProfileVersion,
          stationId,
          p.sellerId,
          p.serviceId,
          p.serviceVersion,
          p.validFrom,
          p.validUntil,
          p.acquiringRouteId,
          p.fiscalRouteId,
          p.fiscalPolicyVersion,
        ],
      );
      const a = await actor(),
        port = createSalePilot(source);
      expect(await offers(port, a, search)).toEqual({ offers: [q] });
      const key = randomUUID(),
        trace = randomUUID(),
        input = { quoteId: q.quoteId };
      const held = await holdQuoted(port, a, input, key, trace);
      const create = { ...f.create, holdId: held.holdId, receiptContactId: contactId };
      const sale = await place(port, a, create, key, trace);
      expect(sale.nextAction).toBe('request_payment');
      const orderId = sale.order.orderId,
        body = { expectedVersion: sale.order.version };
      const first = await attempt(port, a, orderId, body, key, trace);
      expect(request).toHaveBeenCalledTimes(1);
      source.binding = () => null;
      const after = createSalePilot(source),
        session = await actor();
      expect(await holdQuoted(after, session, input, key, trace)).toEqual(held);
      expect((await place(after, session, create, key, trace)).order.orderId).toBe(orderId);
      expect(await attempt(after, session, orderId, body, key, trace)).toMatchObject({
        attemptId: first.attemptId,
        nextAction: 'wait',
      });
      expect((await checkout(after, session, orderId)).order.paymentStatus).toBe(
        'registration_unknown',
      );
      await expect(attempt(after, session, orderId, body, randomUUID(), trace)).rejects.toThrow(
        'SALE_PAYMENT_UNRESOLVED',
      );
      expect(request).toHaveBeenCalledTimes(1);

      // Verify the exact PostgreSQL duration before the pg driver drops microseconds.
      const client = await pool.connect();
      try {
        await client.query('begin');
        const read = () =>
          openProtection(
            {
              db: client,
              tenant: tenantId,
              now: () => Promise.resolve(Date.parse(x.verifiedAt) + 1),
            },
            { b: { intervalId: row.intervalId, enabled: true, protectionRevision: 1 } },
          );
        for (const revision of [2, 3]) {
          await client.query(
            `insert into games.sale_protection
            (tenant_id,interval_id,revision,evidence_id,mode,state,verified_at,valid_until)
            values ($1,$2,$3,$4,'PREBLOCKED','VERIFIED',$5::timestamptz,
            $5::timestamptz + interval '300 seconds' + $6::integer * interval '1 microsecond')`,
            [tenantId, row.intervalId, revision, randomUUID(), x.verifiedAt, revision - 2],
          );
          if (revision === 2) expect((await read())?.current.revision).toBe(2);
          else expect(await read()).toBeNull();
        }
      } finally {
        await client.query('rollback');
        client.release();
      }
    } finally {
      await pool.end();
    }
  },
  20000,
);

it('pins the start rate to the registered Yasenevo station, independent of the catalog', async () => {
  const connect = vi.fn();
  const { source, search, row, rates, request } = setup({ connect } as unknown as Pool);
  const a = await actor();
  const base = source.binding() as Record<string, unknown>;
  const approval = {
    confirmed: true,
    tenantId,
    stationId,
    serviceId: row.offer.serviceId,
    serviceVersion: row.offer.serviceVersion,
    termsVersion: row.offer.termsVersion,
    priceVersion: row.offer.priceVersion,
    day: search.day,
    confirmedAt: row.protection.verifiedAt,
    validUntil: row.offer.endsAt,
    rates: structuredClone(rates),
  };
  const configured = {
    ...source,
    yasenevoStation: {
      tenantId: tenantId.toUpperCase(),
      stationId: stationId.toUpperCase(),
    },
  };
  expect(() =>
    createSalePilot({ ...source, yasenevoStation: { tenantId, stationId: 'invalid' } }),
  ).toThrow();
  await expect(offers(createSalePilot(configured), a, search)).rejects.toThrow(
    'SALE_PRICE_CHANGED',
  );
  const bound = {
    ...configured,
    binding: () => ({
      ...base,
      yasenevoTariff: {
        ...approval,
        tenantId: tenantId.toUpperCase(),
        stationId: stationId.toUpperCase(),
      },
    }),
  };
  await expect(offers(createSalePilot(bound), a, search)).rejects.toThrow('SALE_PRICE_CHANGED');
  row.schedule.slots[0]!.amountMinor = row.offer.amountMinor = 750000;
  expect(await offers(createSalePilot(bound), a, search)).toEqual({ offers: [row.offer] });
  await expect(
    offers(
      createSalePilot({ ...bound, yasenevoStation: { tenantId, stationId: randomUUID() } }),
      a,
      search,
    ),
  ).rejects.toThrow('SALE_PRICE_CHANGED');
  await expect(
    offers(
      createSalePilot({ ...bound, yasenevoStation: { tenantId: randomUUID(), stationId } }),
      a,
      search,
    ),
  ).rejects.toThrow('SALE_PRICE_CHANGED');
  const unapproved = {
    ...bound,
    binding: () => ({ ...base, yasenevoTariff: { ...approval, confirmed: false } }),
  };
  await expect(offers(createSalePilot(unapproved), a, search)).rejects.toThrow(
    'SALE_PROFILE_INACTIVE',
  );
  const swapped = {
    ...bound,
    async readRights(...args: Parameters<typeof source.readRights>) {
      const rights = await source.readRights(...args);
      approval.priceVersion++;
      return rights;
    },
  };
  await expect(offers(createSalePilot(swapped), a, search)).rejects.toThrow(
    'SALE_PROFILE_INACTIVE',
  );
  expect(connect).not.toHaveBeenCalled();
  expect(request).not.toHaveBeenCalled();
});
