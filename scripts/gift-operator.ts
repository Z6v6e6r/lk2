import { createHash, createHmac } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { actorId, sealActivation } from './gift-activation.js';
import { z } from 'zod';

const common = {
  actorRef: z.string().regex(/^[a-f0-9]{64}$/),
  code: z
    .string()
    .trim()
    .regex(/^PhuL02-[A-Z0-9]{6}$/i)
    .transform((v) => 'PhuL02-' + v.slice(-6).toUpperCase()),
};
const write = {
  ...common,
  key: z.string().regex(/^[a-zA-Z0-9._-]{8,128}$/),
  phone: z.string().regex(/^\+7[0-9]{10}$/),
  certificateId: z.string().uuid(),
};
const request = z.discriminatedUnion('action', [
  z.strictObject({ ...common, action: z.literal('lookup') }),
  z.strictObject({ ...write, action: z.literal('activate-local'), tenant: z.uuid(), actorId }),
  z.strictObject({ ...write, action: z.literal('bind-phone') }),
  z.strictObject({ ...write, action: z.literal('reserve') }),
  z.strictObject({ ...write, action: z.literal('resume') }),
  z.strictObject({
    ...write,
    action: z.literal('activate'),
    confirmed: z.literal(true),
    externalReference: z
      .string()
      .trim()
      .regex(/^[a-zA-Z0-9][a-zA-Z0-9._/-]{2,95}$/)
      .transform((v) => v.toUpperCase()),
    amountMinor: z.number().int().positive(),
    reservationId: z.string().uuid(),
  }),
]);
type Command = Exclude<z.infer<typeof request>, { action: 'lookup' | 'resume' }>;
const kind = {
  'activate-local': 'ACTIVATE',
  'bind-phone': 'BIND_PHONE',
  reserve: 'RESERVE',
  activate: 'ACTIVATE',
} as const;
interface Sale {
  order_id: string;
  certificate_id: string;
  amount_minor: string;
  issued_at: Date;
  payment_status: string;
  receipt_status: string;
  issuance_status: string;
  refunded_minor: string;
  refund_hold: boolean;
  redemption_reserved: boolean;
  currency: string;
  fresh: boolean;
  valid_until: Date;
  valid: boolean;
  delivery_ready: boolean;
}
interface Action {
  kind: (typeof kind)[keyof typeof kind];
  client_ref: string;
  actor_ref: string;
  event_id: string;
}
function blocked(row: Sale) {
  if (
    row.currency !== 'RUB' ||
    !Number.isSafeInteger(Number(row.amount_minor)) ||
    Number(row.amount_minor) < 1000
  )
    return 'INELIGIBLE';
  if (
    row.refund_hold !== false ||
    Number(row.refunded_minor) !== 0 ||
    row.payment_status === 'REFUNDED'
  )
    return 'REFUND';
  if (row.payment_status !== 'PAID') return 'UNPAID';
  if (row.receipt_status !== 'VERIFIED' || row.issuance_status !== 'ISSUED' || !row.issued_at)
    return 'UNVERIFIED';
  if (!row.delivery_ready) return 'DELIVERY';
  if (!row.valid) return 'EXPIRED';
  if (!row.fresh) return 'STALE';
  return null;
}
async function actions(db: PoolClient, tenant: string, row: Sale) {
  const values = [tenant, row.order_id, row.certificate_id];
  const { rows } = await db.query<Action>(
    `select kind,client_ref,actor_ref,event_id from gift04.operator_actions
    where tenant_id=$1 and order_id=$2 and certificate_id=$3 and result='SUCCESS'`,
    values,
  );
  return {
    bound: rows.find((a) => a.kind === 'BIND_PHONE'),
    reserved: rows.find((a) => a.kind === 'RESERVE'),
    used: rows.some((a) => a.kind === 'ACTIVATE'),
  };
}
type State = Awaited<ReturnType<typeof actions>>;
function denial(row: Sale, s: State, c: Command, phone: string) {
  const stop = blocked(row);
  if (stop) return stop;
  if (s.used) return 'USED';
  if (c.action === 'activate-local') {
    if (s.reserved || row.redemption_reserved) return 'BUSY';
    return s.bound && s.bound.client_ref !== phone ? 'PHONE' : null;
  }
  if (c.action === 'bind-phone') return s.bound || row.redemption_reserved ? 'BOUND' : null;
  if (!s.bound || s.bound.client_ref !== phone) return 'PHONE';
  if (c.action === 'reserve') return s.reserved || row.redemption_reserved ? 'BUSY' : null;
  if (
    !row.redemption_reserved ||
    s.reserved?.actor_ref !== c.actorRef ||
    s.reserved.event_id !== c.reservationId ||
    s.reserved.client_ref !== phone
  )
    return 'RESERVATION';
  return c.amountMinor === Number(row.amount_minor) ? null : 'AMOUNT';
}

async function present(
  db: PoolClient,
  tenant: string,
  row: Sale,
  actor: string,
  phoneVerified = false,
) {
  const s = await actions(db, tenant, row);
  const stop = blocked(row);
  const step =
    s.used || stop
      ? null
      : s.reserved || row.redemption_reserved
        ? s.reserved?.actor_ref === actor && row.redemption_reserved
          ? phoneVerified
            ? 'activate'
            : 'resume'
          : 'busy'
        : s.bound
          ? 'reserve'
          : 'bind-phone';
  const history = await db.query<{
    kind: string;
    result: string;
    occurred_at: Date;
    actor: string;
  }>(
    `select kind,result,occurred_at,left(actor_ref,10) actor from gift04.operator_actions
     where tenant_id=$1 and order_id=$2 order by occurred_at desc,event_id desc limit 25`,
    [tenant, row.order_id],
  );
  return {
    source: 'GIFT04',
    certificateNumber: row.certificate_id,
    amountMinor: Number(row.amount_minor),
    currency: row.currency,
    issuedAt: row.issued_at.toISOString(),
    paymentStatus: row.payment_status,
    bindingStatus: s.bound ? 'BOUND' : 'UNBOUND',
    activationStatus: s.used ? 'ACTIVATED' : 'NOT_ACTIVATED',
    status: s.used ? 'ACTIVATED' : 'NOT_ACTIVATED',
    refundStatus: row.refund_hold
      ? 'HOLD'
      : row.payment_status === 'REFUNDED' || Number(row.refunded_minor) > 0
        ? 'REFUNDED'
        : 'NONE',
    validUntil: row.valid_until.toISOString(),
    serviceStep: step,
    serviceBlock: stop,
    reservationId: step === 'activate' ? s.reserved?.event_id : undefined,
    operatorActions: history.rows.map((a) => ({
      kind: a.kind,
      result: a.result,
      occurredAt: a.occurred_at.toISOString(),
      actorRef: a.actor,
    })),
  };
}
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const hmac = (key: Buffer, value: string) => createHmac('sha256', key).update(value).digest('hex');
// GIFT-01 reads only the tenant's projected timeline. Never return phone/code hashes.
const page = z.strictObject({
  action: z.literal('history'),
  actorRef: common.actorRef,
  before: z.string().uuid().optional(),
});
async function registryPage(pool: Pool, tenant: string, before?: string) {
  const db = await pool.connect();
  try {
    await db.query('begin read only');
    await db.query("select set_config('gift04.tenant',$1,true)", [tenant]);
    const { rows } = await db.query<{ eventId: string }>(
      `select event_id "eventId",order_id "orderId",certificate_id "certificateId",occurred_at "occurredAt",
   payload->>'kind' kind,payload->>'result' result,payload->>'reason' reason,(payload->>'amountMinor')::integer "amountMinor",
   left(payload->>'actorRef',10) actor,left(payload->>'clientRef',10) client
   from gift04.operator_history where tenant_id=$1 and ($2::uuid is null or (occurred_at,event_id) <
    (select occurred_at,event_id from gift04.operator_history where tenant_id=$1 and event_id=$2))
   order by occurred_at desc,event_id desc limit 26`,
      [tenant, before ?? null],
    );
    await db.query('commit');
    return { items: rows.slice(0, 25), next: rows.length > 25 ? rows[24]?.eventId : null };
  } catch (error) {
    await db.query('rollback');
    throw error;
  } finally {
    db.release();
  }
}

export function giftOperator(pool: Pool, tenant: string, lookupKey: Buffer, phoneKey: Buffer) {
  if (
    !z.string().uuid().safeParse(tenant).success ||
    lookupKey.length !== 32 ||
    phoneKey.length !== 32 ||
    phoneKey.equals(lookupKey)
  )
    throw new Error('OPERATOR_CONFIGURATION');
  return async (input: unknown) => {
    const history = page.safeParse(input);
    if (history.success) return registryPage(pool, tenant, history.data.before);
    const parsed = request.safeParse(input);
    if (!parsed.success) return { error: 'INPUT' };
    const c = parsed.data;
    if (c.action === 'activate-local' && c.tenant !== tenant) return { error: 'INELIGIBLE' };
    if (
      c.action === 'activate' &&
      (/^PHUL02-/.test(c.externalReference) ||
        [c.certificateId, c.reservationId].some((id) => id.toUpperCase() === c.externalReference) ||
        c.externalReference.replace(/[./-]/g, '').slice(-10) === c.phone.slice(-10))
    )
      return { error: 'INPUT' };
    const db = await pool.connect();
    try {
      await db.query(
        c.action === 'lookup'
          ? 'begin isolation level repeatable read read only'
          : 'begin isolation level read committed',
      );
      await db.query("select set_config('gift04.tenant',$1,true)", [tenant]);
      async function finish<T>(answer: T) {
        await db.query('commit');
        return answer;
      }
      const digest = hmac(lookupKey, c.code);
      if (c.action !== 'lookup') {
        // Lock the same order as the payment reconciler. Read fresh facts in a new statement after waiting.
        const locked = await db.query(
          `select o.order_id from gift04.orders o join gift04.certificates c using(tenant_id,order_id)
          where o.tenant_id=$1 and c.code_hmac=$2 and c.certificate_id=$3 for update of o`,
          [tenant, digest, c.certificateId],
        );
        if (locked.rowCount !== 1) return await finish({ error: 'NOT_FOUND' });
      }
      const { rows } = await db.query<Sale>(
        `select o.order_id,c.certificate_id,c.issued_at,t.valid_until,t.delivery_ready,clock_timestamp()<t.valid_until as valid,o.amount_minor,o.currency,
        o.payment_status,o.receipt_status,case when o.certificate_id=c.certificate_id then o.issuance_status else 'HOLD' end issuance_status,o.refunded_minor,o.refund_hold,o.redemption_reserved,
        clock_timestamp() between o.checked_at and o.checked_at+interval '60 seconds' as fresh
        from gift04.orders o join gift04.certificates c using(tenant_id,order_id)
        join gift04.certificate_terms t on t.tenant_id=c.tenant_id and t.certificate_id=c.certificate_id
        where o.tenant_id=$1 and c.code_hmac=$2`,
        [tenant, digest],
      );
      const row = rows[0];
      if (
        !row ||
        rows.length !== 1 ||
        (c.action !== 'lookup' && row.certificate_id !== c.certificateId)
      )
        return await finish({ error: 'NOT_FOUND' });
      if (c.action === 'lookup')
        return await finish({ certificate: await present(db, tenant, row, c.actorRef) });
      if (Number(row.amount_minor) < 1000) return await finish({ error: 'INELIGIBLE' });
      const clientRef = hmac(phoneKey, c.phone);
      if (c.action === 'resume') {
        const s = await actions(db, tenant, row);
        const reason = blocked(row);
        if (reason || s.used || !row.redemption_reserved || s.reserved?.actor_ref !== c.actorRef)
          return await finish({ error: reason ?? 'RESERVATION' });
        if (s.bound?.client_ref !== clientRef || s.reserved.client_ref !== clientRef)
          return await finish({ error: 'PHONE' });
        return await finish({
          result: 'SUCCESS',
          certificate: await present(db, tenant, row, c.actorRef, true),
        });
      }
      const commandHash = hash(c.key);
      const requestHash = hmac(phoneKey, JSON.stringify(c));
      const prior = await db.query<{ request_hash: string; result: string; reason: string }>(
        'select request_hash,result,reason from gift04.operator_actions where tenant_id=$1 and actor_ref=$2 and command_hash=$3',
        [tenant, c.actorRef, commandHash],
      );
      const replay = prior.rows[0];
      if (replay) {
        if (replay.request_hash !== requestHash) return await finish({ error: 'CONFLICT' });
        if (replay.result === 'REJECTED') return await finish({ error: replay.reason });
      } else {
        const state = await actions(db, tenant, row);
        const reason = denial(row, state, c, clientRef);
        if (!reason && c.action === 'activate-local' && !state.bound) {
          await db.query(
            `insert into gift04.operator_actions
             (tenant_id,order_id,certificate_id,actor_ref,client_ref,amount_minor,kind,result,reason,command_hash,request_hash)
             values($1,$2,$3,$4,$5,$6,'BIND_PHONE','SUCCESS','OK',$7,$8)`,
            [
              tenant,
              row.order_id,
              row.certificate_id,
              c.actorRef,
              clientRef,
              row.amount_minor,
              hash('bind:' + commandHash),
              requestHash,
            ],
          );
        }
        const insert = async (failure: string | null) =>
          db.query(
            `insert into gift04.operator_actions
          (tenant_id,order_id,certificate_id,actor_ref,client_ref,amount_minor,kind,result,reason,command_hash,request_hash,viva_reference,sealed_activation)
          values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
          on conflict (tenant_id,viva_reference) where viva_reference is not null do nothing`,
            [
              tenant,
              row.order_id,
              row.certificate_id,
              c.actorRef,
              clientRef,
              row.amount_minor,
              kind[c.action],
              failure ? 'REJECTED' : 'SUCCESS',
              failure ?? 'OK',
              commandHash,
              requestHash,
              !failure && c.action === 'activate' ? c.externalReference : null,
              !failure && c.action === 'activate-local'
                ? sealActivation(lookupKey, tenant, row.certificate_id, {
                    actorId: c.actorId,
                    phone: c.phone,
                  })
                : null,
            ],
          );
        if ((await insert(reason)).rowCount !== 1) {
          await insert('REFERENCE');
          return await finish({ error: 'REFERENCE' });
        }
        if (reason) return await finish({ error: reason });
        if (c.action === 'reserve' || c.action === 'activate-local') {
          const updated = await db.query(
            'update gift04.orders set redemption_reserved=true where tenant_id=$1 and order_id=$2 and not redemption_reserved',
            [tenant, row.order_id],
          );
          if (updated.rowCount !== 1) throw new Error('RESERVATION_LOST');
          row.redemption_reserved = true;
        }
      }
      return await finish({
        result: 'SUCCESS',
        certificate: await present(db, tenant, row, c.actorRef, c.action === 'reserve'),
      });
    } catch (error) {
      await db.query('rollback');
      if ((error as { code?: string }).code === '23505') return { error: 'CONFLICT' };
      throw error;
    } finally {
      db.release();
    }
  };
}
