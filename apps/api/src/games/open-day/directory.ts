import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { id, requireSale } from '../local-orders/order.js';
import { checkMode, principal, type OpenOptions } from '../open-seats/contract.js';
import { inStore } from '../open-seats/store.js';

export const dayInput = z.iso.date().refine((day) => Number(day.slice(0, 4)) >= 2000);
const access = principal.extend({
  grantId: id,
  permission: z.enum(['games.play', 'game_sales.roster.read']),
  expiresAt: z.iso.datetime({ offset: true }),
});
type Access = z.infer<typeof access>;
// This callback is a trusted server binding to the same current grant as D07.
// It never takes authority, actor, or station from query or navigation parameters.
export type OpenDaySession = () => Promise<Access | null>;
const entry = z.strictObject({
  gameId: id,
  courtId: id,
  startsAt: z.date(),
  rosterVersion: z.int().positive(),
});

const listSql = `
 select r.game_id "gameId", g.court_id "courtId", g.starts_at "startsAt", r.revision "rosterVersion"
 from games.open_rosters r
 join games.games g on g.tenant_id=r.tenant_id and g.id=r.game_id and g.booking_id=r.booking_id
 join games.sale_bookings b on b.tenant_id=r.tenant_id and b.id=r.booking_id
 join games.sale_quotes q on q.tenant_id=b.tenant_id and q.id=b.quote_id and q.interval_id=b.interval_id
 join games.sale_profiles p on p.tenant_id=q.tenant_id and p.profile_id=q.profile_id and p.profile_version=q.profile_version
 join games.sale_resources c on c.tenant_id=g.tenant_id and c.court_id=g.court_id
 where r.tenant_id=$1 and g.station_id=$2 and q.station_id=$2 and p.station_id=$2 and c.station_id=$2
 and p.environment='test' and p.channel='lk2_web' and c.time_zone='Europe/Moscow'
 and g.payment_mode='SPLIT' and g.capacity=4 and g.organizer_user_id=r.organizer_id
 and r.organizer_id=b.payer_id and r.quote_id=b.quote_id and g.court_id=b.court_id
 and g.starts_at=b.starts_at and g.ends_at=b.ends_at and r.starts_at=g.starts_at and b.source='customer'
 and g.starts_at >= $3::timestamptz and g.starts_at < $4::timestamptz
 and ((g.lifecycle_state in ('DRAFT','SCHEDULED') and r.state<>'cancelled') or
   (g.lifecycle_state='CANCELLED' and r.state='cancelled' and b.state='review'))
 and ($5::boolean or r.organizer_id=$6 or
   (r.state='cancelled' and exists (
     select 1 from games.open_share_orders o where o.tenant_id=r.tenant_id and o.game_id=r.game_id and o.payer_id=$6)) or (
    b.state='confirmed' and g.lifecycle_state='SCHEDULED' and r.state not in ('draft','cancelled')
 ))
 order by g.starts_at,g.court_id,r.game_id limit 101`;

export async function currentGrant(current: OpenDaySession, permission: Access['permission']) {
  const grant = access.safeParse(await current());
  requireSale(
    grant.success &&
      grant.data.permission === permission &&
      Date.parse(grant.data.expiresAt) > Date.now(),
    'FORBIDDEN',
  );
  return grant.data;
}

async function list(
  options: OpenOptions,
  current: OpenDaySession,
  day: string,
  permission: Access['permission'],
) {
  checkMode(options);
  dayInput.parse(day);
  const from = Date.parse(day + 'T00:00:00+03:00');
  const to = from + 86400000;
  const check = () => currentGrant(current, permission);
  const grant = await check();
  const { tenantId, actorId, tenantKey, stationId } = grant;
  const desk = permission === 'game_sales.roster.read';
  const items = await inStore(
    options,
    { tenantId, actorId, tenantKey, stationId },
    async (store) => {
      if (!desk) await store.active();
      const res = await store.db.query(listSql, [
        tenantId,
        stationId,
        new Date(from),
        new Date(to),
        desk,
        actorId,
      ]);
      requireSale(res.rows.length <= 100);
      const seen = new Set<string>();
      return res.rows.map((raw) => {
        const row = entry.parse(raw);
        requireSale(
          row.startsAt.getTime() >= from && row.startsAt.getTime() < to && !seen.has(row.gameId),
        );
        seen.add(row.gameId);
        return { ...row, startsAt: row.startsAt.toISOString() };
      });
    },
  );
  requireSale(isDeepStrictEqual(grant, await check()), 'FORBIDDEN');
  return { grant, items };
}

export async function readShiftDay(options: OpenOptions, current: OpenDaySession, day: string) {
  const {
    grant: { tenantId, actorId, stationId },
    items,
  } = await list(options, current, day, 'game_sales.roster.read');
  return { tenantId, actorId, stationId, day, complete: true as const, items };
}
export async function readPlayerDay(options: OpenOptions, current: OpenDaySession, day: string) {
  const { grant, items } = await list(options, current, day, 'games.play');
  return {
    access: { tenantId: grant.tenantId, userId: grant.actorId, grantId: grant.grantId },
    freshUntil: new Date(Math.min(Date.now() + 30000, Date.parse(grant.expiresAt))).toISOString(),
    games: items.map(({ gameId, rosterVersion }) => ({ gameId, rosterVersion })),
  };
}
