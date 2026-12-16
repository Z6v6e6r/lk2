-- Run inside an existing tenant-scoped read-only transaction. $1 is the campaign code.
with sales as (
 select x.amount_minor, o.payment_status, o.refunded_minor,
   coalesce(o.currency='RUB' and x.amount_minor=o.amount_minor and (not o.refund_hold or o.payment_status='REFUNDED')
     and o.refunded_minor between 0 and o.amount_minor, false) as verified
 from gift06.checkout x
 left join gift04.orders o on o.tenant_id=x.tenant_id and o.order_id=x.order_id
 where x.tenant_id=current_setting('gift04.tenant')::uuid and x.utm_campaign=$1
   and x.amount_minor>=500000
)
select json_build_object('campaign',$1::text,'content','gift_cup',
 'paid',count(*) filter(where verified and payment_status in ('PAID','REFUNDED')),
 'gross',coalesce(sum(amount_minor) filter(where verified and payment_status in ('PAID','REFUNDED')),0),
 'refund',coalesce(sum(refunded_minor) filter(where verified and payment_status='REFUNDED'),0),
 'pending',count(*) filter(where verified and payment_status='PENDING'),
 'review',count(*) filter(where not verified)) as report
from sales
having nullif(current_setting('gift04.tenant'),'')::uuid is not null
  and $1::text ~ '^ph_20[0-9]{2}(0[1-9]|1[0-2])_[a-z]{2,20}$';
