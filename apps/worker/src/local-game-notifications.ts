import { withTenantTransaction } from '@phub/database';
import type { Pool } from 'pg';
import { z } from 'zod';

const id = z.uuid();
const stamp = z.iso
  .datetime({ offset: true })
  .refine((value) => Number.isFinite(Date.parse(value)));
const scope = z.strictObject({
  tenantId: id,
  grant: z.literal('game_sales.project_inbox'),
  expiresAt: stamp,
});
const fact = z.strictObject({
  tenantId: id,
  eventId: id,
  type: z.enum(['booking.confirmed', 'booking.cancelled', 'refund.updated']),
  aggregateId: id,
  aggregateVersion: z.int().positive().max(2147483647),
  commandId: id,
  schemaVersion: z.literal(1),
  occurredAt: stamp,
});
const source = z.object({
  payload: fact,
  correlation_id: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/),
  event_type: fact.shape.type,
  aggregate_id: id,
});
const target = z.object({
  tenant_id: id,
  recipient: id,
  booking_id: id,
  order_id: id.nullable(),
  refund_id: id.nullable(),
  result: z.enum(['confirmed', 'rejected', 'released']),
});
const copy = {
  booked: 'Бронь подтверждена',
  cancelled: 'Бронь отменена',
  refunded: 'Возврат подтверждён',
  rejected: 'Заявка на возврат отклонена',
};
// Command IDs tie secondary outbox facts to the same committed operation. Never read a
// recipient, a URL or rendered text from the event or the caller. L08 confirms the
// order, L11 cancels the booking (possibly before order creation), L15 owns the refund.
const origins = {
  'booking.confirmed': `select o.tenant_id,o.payer_id recipient,o.booking_id,o.id order_id,null::uuid refund_id,b.state result
 from games.sale_orders o join games.sale_bookings b on b.tenant_id=o.tenant_id and b.id=o.booking_id and b.payer_id=o.payer_id
 join games.sale_commands c on c.tenant_id=o.tenant_id and c.aggregate_id=o.id and c.aggregate_version=$3 and c.id=$4
 where o.tenant_id=$1 and o.id=$2 and o.revision>=$3 and o.captured_minor=o.amount_minor and o.refunded_minor=0
 and b.source='customer' and b.state='confirmed' for share of o,b`,
  'booking.cancelled': `select b.tenant_id,b.payer_id recipient,b.id booking_id,o.id order_id,null::uuid refund_id,b.state result
 from games.sale_bookings b join games.games g on g.tenant_id=b.tenant_id and g.booking_id=b.id and g.organizer_user_id=b.payer_id
 join games.sale_commands c on c.tenant_id=b.tenant_id and c.id=$4 and c.aggregate_id=g.id and c.operation='localGame.cancel'
 and c.actor_id=b.payer_id and c.aggregate_version=g.revision
 left join games.sale_orders o on o.tenant_id=b.tenant_id and o.booking_id=b.id
 where b.tenant_id=$1 and b.id=$2 and b.revision=$3 and b.state='released' and b.source='customer'
 and g.lifecycle_state='CANCELLED' and (o.id is null or (o.payer_id=b.payer_id and o.game_id=g.id))
 and not exists(select 1 from notifications.intents i where i.tenant_id=b.tenant_id
   and i.source_event_id=c.event_id and i.recipient_user_id=b.payer_id)
 and not exists(select 1 from notifications.trigger_rules r join notifications.templates t
   on t.tenant_id=r.tenant_id and t.id=r.template_id where r.tenant_id=b.tenant_id
   and r.source_event_type='game.cancelled.v1' and r.active and t.active
   and 'IN_APP'=any(coalesce(r.channel_override,t.channels))) for share of b,g`,
  'refund.updated': `select o.tenant_id,o.payer_id recipient,o.booking_id,o.id order_id,r.id refund_id,r.state result
 from games.sale_refunds r join games.sale_orders o on o.tenant_id=r.tenant_id and o.id=r.order_id
 join games.sale_commands c on c.tenant_id=r.tenant_id and c.aggregate_id=r.id and c.aggregate_version=r.revision and c.id=$4
 where r.tenant_id=$1 and r.id=$2 and r.revision=$3 and (r.state='rejected' or (r.state='confirmed' and o.refunded_minor>=r.amount_minor))
 for share of r,o`,
};

// Called by a trusted worker only after host validation. No subscription at startup.
// One transaction covers inbox, dedupe, delivery receipt and notification outbox.
// The caller retries 'retry' with the original event ID, independently of payment.
export async function projectGameNotice(
  pool: Pool,
  worker: z.input<typeof scope>,
  eventId: string,
): Promise<'ignored' | 'delivered' | 'duplicate' | 'retry'> {
  const grant = scope.safeParse(worker);
  if (!grant.success || !id.safeParse(eventId).success) return 'ignored';
  const { tenantId, expiresAt } = grant.data;
  const expired = () => Date.parse(expiresAt) <= Date.now();
  if (expired()) return 'ignored';
  try {
    return await withTenantTransaction(pool, tenantId, async (db) => {
      await db.query("set local lock_timeout='3s'");
      const events = await db.query(
        'select payload,correlation_id,event_type,aggregate_id from audit.outbox_events where tenant_id=$1 and id=$2',
        [tenantId, eventId],
      );
      const event = source.safeParse(events.rows[0]);
      if (!event.success || events.rowCount !== 1) return 'ignored';
      const { payload: p, correlation_id: trace } = event.data;
      if (
        p.tenantId !== tenantId ||
        p.eventId !== eventId ||
        p.aggregateId !== event.data.aggregate_id ||
        p.type !== event.data.event_type ||
        Date.parse(p.occurredAt) > Date.now()
      )
        return 'ignored';
      const resolved = await db.query(origins[p.type], [
        tenantId,
        p.aggregateId,
        p.aggregateVersion,
        p.commandId,
      ]);
      const row = target.safeParse(resolved.rows[0]);
      if (!row.success || resolved.rowCount !== 1 || row.data.tenant_id !== tenantId)
        return 'ignored';
      const {
        recipient,
        booking_id: booking,
        order_id: order,
        refund_id: refund,
        result,
      } = row.data;
      if (
        p.type === 'booking.confirmed' &&
        (order !== p.aggregateId || result !== 'confirmed' || refund !== null)
      )
        return 'ignored';
      if (
        p.type === 'booking.cancelled' &&
        (booking !== p.aggregateId || result !== 'released' || refund !== null)
      )
        return 'ignored';
      if (
        p.type === 'refund.updated' &&
        (!order || refund !== p.aggregateId || result === 'released')
      )
        return 'ignored';
      const kind =
        p.type === 'booking.cancelled'
          ? 'cancelled'
          : p.type === 'booking.confirmed'
            ? 'booked'
            : result === 'confirmed'
              ? 'refunded'
              : 'rejected';
      const title = copy[kind];
      const body = order
        ? 'Подробности доступны в заказе игры.'
        : 'Резерв снят до создания заказа.';
      const link = order ? '/games?order=' + order : '/games';
      const key = 'game-sale:' + p.type + ':' + p.aggregateId;
      const template = await db.query<{ id: unknown }>(
        `select t.id from notifications.templates t
 join identity.tenants a on a.id=t.tenant_id and a.active
 join identity.users u on u.tenant_id=t.tenant_id and u.id=$2 and u.status='ACTIVE'
 join notifications.tenant_runtime_settings s on s.tenant_id=t.tenant_id and s.in_app_enabled
 where t.tenant_id=$1 and t.active and t.locale='ru-RU' and t.category='GAME' and t.template_key=$3 and t.version=1
 and t.channels=array['IN_APP']::text[] and not exists(select 1 from notifications.user_preferences pref
 where pref.tenant_id=t.tenant_id and pref.user_id=u.id and pref.category=t.category and pref.channel='IN_APP' and not pref.enabled)
 for share of t,u,a,s`,
        [tenantId, recipient, 'game.sale.' + kind],
      );
      const tmpl = id.safeParse(template.rows[0]?.id);
      if (!tmpl.success || template.rowCount !== 1 || expired()) return 'ignored';
      const saved = await db.query<{ id: unknown }>(
        `insert into notifications.intents(tenant_id,recipient_user_id,source_event_id,template_id,dedupe_key,rendered_title,rendered_body,rendered_deep_link,state,completed_at)
 values ($1,$2,$3,$4,$5,$6,$7,$8,'DELIVERED',now()) on conflict(tenant_id,dedupe_key) do nothing returning id`,
        [tenantId, recipient, eventId, tmpl.data, key, title, body, link],
      );
      if (saved.rowCount === 0) return 'duplicate';
      const intent = id.parse(saved.rows[0]?.id);
      const delivery = await db.query<{ id: unknown }>(
        `insert into notifications.deliveries(tenant_id,intent_id,channel,state,completed_at)
 values ($1,$2,'IN_APP','DELIVERED',now()) returning id`,
        [tenantId, intent],
      );
      const inbox = await db.query<{ id: unknown }>(
        `insert into notifications.inbox_items(tenant_id,intent_id,user_id,category,title,body,deep_link)
 values ($1,$2,$3,'GAME',$4,$5,$6) returning id`,
        [tenantId, intent, recipient, title, body, link],
      );
      const inboxItemId = id.parse(inbox.rows[0]?.id),
        deliveryId = id.parse(delivery.rows[0]?.id);
      const log = await db.query(
        `insert into audit.outbox_events(tenant_id,event_type,aggregate_id,correlation_id,payload)
 values ($1,'notifications.intent.created.v1',$7,$4,$8::jsonb),
 ($1,'notifications.inbox.created.v1',$2,$4,$5::jsonb),($1,'notifications.delivery.changed.v1',$3,$4,$6::jsonb)`,
        [
          tenantId,
          inboxItemId,
          deliveryId,
          trace,
          { inboxItemId, recipientUserId: recipient },
          { deliveryId, state: 'DELIVERED' },
          intent,
          { intentId: intent, recipientUserId: recipient },
        ],
      );
      const audit = await db.query(
        `insert into audit.audit_log(tenant_id,action,resource_type,resource_id,result,correlation_id,new_value)
 values($1,'NOTIFICATION_INTENT_PROJECTED','NOTIFICATION_INTENT',$2,'SUCCESS',$3,$4::jsonb)`,
        [
          tenantId,
          intent,
          trace,
          {
            sourceEventId: eventId,
            state: 'DELIVERED',
            inAppDelivered: true,
            pushDeliveryCount: 0,
          },
        ],
      );
      if (expired() || log.rowCount !== 3 || audit.rowCount !== 1)
        throw new Error('GAME_INBOX_ABORT');
      return 'delivered';
    });
  } catch {
    return 'retry';
  }
}
