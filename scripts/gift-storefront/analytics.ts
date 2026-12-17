import type { PoolClient } from 'pg';
import { z } from 'zod';

export const reportRequest = z
  .strictObject({
    action: z.literal('analytics'),
    tenant: z.uuid(),
    actorRef: z.string().regex(/^[0-9a-f]{64}$/),
    from: z.iso.date().optional(),
    through: z.iso.date().optional(),
  })
  .refine(
    ({ from, through }) =>
      (!from && !through) ||
      (!!from &&
        !!through &&
        from <= through &&
        Date.parse(through) - Date.parse(from) < 366 * 86400000),
  );

interface Metrics {
  designKey: string;
  title: string;
  openings: number;
  purchases: number;
  convertedOpenings: number;
  revenueMinor: string;
  orders: number;
  issued: number;
  refunds: string;
}

// Each order has at most one service_facts row, irrespective of how often the bank was polled.
// Count a conversion once, even if an opening produces several orders.
export async function report(db: PoolClient, input: z.infer<typeof reportRequest>) {
  const result = await db.query<{ checked: Date; firstOpening: Date | null; rows: Metrics[] }>(
    `with period as (
       select coalesce($2::date::timestamp at time zone 'Europe/Moscow','-infinity') as lo,
       coalesce(($3::date+1)::timestamp at time zone 'Europe/Moscow','infinity') as hi
     ), sales as (
       select x.design_key,x.design_title,x.opening_hash,o.amount_minor,o.refunded_minor,
         f.created_at>=lo and f.created_at<hi as created,
         f.issued_at>=lo and f.issued_at<hi as issued,
         f.paid_at>=lo and f.paid_at<hi as paid,
         o.payment_status='PAID' and o.refunded_minor=0 as kept
       from gift04.orders o join gift04.service_facts f using(tenant_id,order_id)
       left join gift06.checkout x using(tenant_id,order_id) cross join period
       where o.tenant_id=$1 and f.created_at>='2026-12-16T14:32:47Z'
     ), visits as (
       select v.design_key,v.design_title,v.opening_hash from gift06.form_openings v cross join period
       where v.tenant_id=$1 and v.opened_at>=lo and v.opened_at<hi
     ), counts as (
       select design_key, max(design_title) as title,count(*) filter(where created)::int orders,
       count(*) filter(where issued)::int issued, count(*) filter(where paid and kept)::int purchases,
       coalesce(sum(amount_minor) filter(where paid and kept),0)::text revenue,
       coalesce(sum(refunded_minor) filter(where paid),0)::text refunds
       from sales where created or issued or paid group by design_key
     ), traffic as (
       select design_key,max(design_title) title,count(*)::int openings,
       count(s.opening_hash)::int converted from visits v left join
       (select distinct design_key,opening_hash from sales where paid and kept) s using(design_key,opening_hash)
       group by design_key
     ), metrics as (
       select coalesce(design_key,'_legacy') as "designKey",coalesce(c.title,t.title,'Без данных о дизайне') title,
       coalesce(c.orders,0) orders,coalesce(c.issued,0) issued,coalesce(c.purchases,0) purchases,
       coalesce(c.revenue,'0') as "revenueMinor", coalesce(c.refunds,'0') refunds,
       coalesce(t.openings,0) openings,coalesce(t.converted,0) as "convertedOpenings"
       from counts c full join traffic t using(design_key)
     )
     select statement_timestamp() checked,
       (select min(opened_at) from gift06.form_openings where tenant_id=$1) as "firstOpening",
       coalesce((select json_agg(metrics order by openings desc,title,"designKey") from metrics),'[]') as rows`,
    [input.tenant, input.from ?? null, input.through ?? null],
  );
  const { checked, firstOpening, rows } = result.rows[0]!;
  return {
    tenant: input.tenant,
    checked,
    firstOpening,
    rows: rows.map((r) => ({
      ...r,
      revenueMinor: Number(r.revenueMinor),
      refunds: Number(r.refunds),
    })),
  };
}
