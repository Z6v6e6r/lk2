import type { Pool } from 'pg';

import { withTenantTransaction } from './connection.js';

export interface GiftCertificateAnalyticsRow {
  readonly designKey: string;
  readonly title: string;
  readonly openings: number;
  readonly convertedOpenings: number;
  readonly purchases: number;
  readonly revenueMinor: number;
}

export interface GiftCertificateAnalyticsRepository {
  recordOpening(tenantId: string, openingId: string, designId: string): Promise<void>;
  readPeriod(
    tenantId: string,
    from: string,
    through: string,
  ): Promise<readonly GiftCertificateAnalyticsRow[]>;
}

interface AnalyticsRow {
  readonly design_key: string;
  readonly design_title: string;
  readonly openings: string;
  readonly converted_openings: string;
  readonly purchases: string;
  readonly revenue_minor: string;
}

export function createGiftCertificateAnalyticsRepository(
  pool: Pool,
): GiftCertificateAnalyticsRepository {
  return {
    recordOpening(tenantId, openingId, designId) {
      return withTenantTransaction(pool, tenantId, async (client) => {
        await client.query(
          `insert into gift_certificates.checkout_openings
             (tenant_id, id, design_id, design_key, design_title)
           select d.tenant_id, $2, d.id, d.design_key, d.title
             from gift_certificates.designs d
             join gift_certificates.catalog_versions c
               on c.tenant_id = d.tenant_id and c.id = d.catalog_id
            where d.tenant_id = $1 and d.id = $3 and d.active
              and c.status = 'PUBLISHED' and c.public_enabled
              and (c.available_from is null or c.available_from <= now())
              and (c.available_to is null or c.available_to > now())
           on conflict (tenant_id, id) do nothing`,
          [tenantId, openingId, designId],
        );
      });
    },

    readPeriod(tenantId, from, through) {
      return withTenantTransaction(pool, tenantId, async (client) => {
        const result = await client.query<AnalyticsRow>(
          `with period as (
             select $2::date::timestamp at time zone 'Europe/Moscow' as start_at,
                    ($3::date + 1)::timestamp at time zone 'Europe/Moscow' as end_at
           ), paid as (
             select o.design_snapshot->>'key' as design_key,
                    o.design_snapshot->>'title' as design_title,
                    o.design_id, o.analytics_opening_id, o.created_at, o.paid_at, o.amount_minor
               from gift_certificates.orders o cross join period p
              where o.tenant_id = $1 and o.status = 'PAID'
                and o.paid_at >= p.start_at and o.paid_at < p.end_at
           ), opened as (
             select v.id, v.design_id, v.design_key, v.design_title, v.opened_at
               from gift_certificates.checkout_openings v cross join period p
              where v.tenant_id = $1 and v.opened_at >= p.start_at and v.opened_at < p.end_at
           ), purchase_totals as (
             select design_key, count(*) as purchases, sum(amount_minor) as revenue_minor
               from paid group by design_key
           ), opening_totals as (
             select v.design_key, count(distinct v.id) as openings,
                    count(distinct v.id) filter (where o.analytics_opening_id is not null)
                      as converted_openings
               from opened v
               left join paid o on o.analytics_opening_id = v.id and o.design_id = v.design_id
                               and o.paid_at >= v.opened_at
                               and v.opened_at <= o.created_at + interval '30 seconds'
              group by v.design_key
           ), titles as (
             select distinct on (design_key) design_key, design_title
               from (
                 select d.design_key, d.title as design_title, 1 as current_title,
                        c.published_at as observed_at
                   from gift_certificates.designs d
                   join gift_certificates.catalog_versions c
                     on c.tenant_id = d.tenant_id and c.id = d.catalog_id
                  where d.tenant_id = $1 and c.status = 'PUBLISHED' and d.active
                 union all
                 select design_key, design_title, 0, paid_at from paid
                 union all
                 select design_key, design_title, 0, opened_at from opened
               ) candidates
              where design_key is not null
              order by design_key, current_title desc, observed_at desc, design_title
           )
           select t.design_key, t.design_title, coalesce(v.openings, 0)::text as openings,
                  coalesce(v.converted_openings, 0)::text as converted_openings,
                  coalesce(o.purchases, 0)::text as purchases,
                  coalesce(o.revenue_minor, 0)::text as revenue_minor
             from titles t
             left join opening_totals v on v.design_key = t.design_key
             left join purchase_totals o on o.design_key = t.design_key
            order by t.design_title, t.design_key`,
          [tenantId, from, through],
        );
        return result.rows.map((row) => ({
          designKey: row.design_key,
          title: row.design_title,
          openings: Number(row.openings),
          convertedOpenings: Number(row.converted_openings),
          purchases: Number(row.purchases),
          revenueMinor: Number(row.revenue_minor),
        }));
      });
    },
  };
}
