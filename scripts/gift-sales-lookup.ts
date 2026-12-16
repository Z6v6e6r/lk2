import type { Pool } from 'pg';
import { z } from 'zod';
import type { VerificationQuery } from '../apps/api/src/admin/gift-certificate-legacy-source.js';
import { salesDigest, shortGiftCode } from '../packages/gift-certificates/src/verification.js';

const sale = z.strictObject({
  certificate_id: z.string().uuid(),
  issued_at: z.date(),
  amount_minor: z.number().int().positive(),
  paid: z.boolean(),
  refunded_minor: z.number().int().nonnegative(),
  refund_hold: z.boolean(),
  activation_status: z.enum(['ACTIVATED', 'NOT_ACTIVATED']).nullable(),
  binding_status: z.enum(['BOUND', 'UNBOUND']).nullable(),
});

export function salesLookup(pool: Pool, lookupKey: Buffer, phoneKey: Buffer) {
  if (lookupKey.length !== 32 || phoneKey.length !== 32 || phoneKey.equals(lookupKey))
    throw new Error('INVALID_KEYS');
  return async (tenant: string, query: VerificationQuery) => {
    const code = 'code' in query;
    const digest = code
      ? salesDigest(lookupKey, shortGiftCode(query.code))
      : salesDigest(phoneKey, query.phone);
    const db = await pool.connect();
    try {
      await db.query('begin read only');
      await db.query("select set_config('gift04.tenant',$1,true)", [tenant]);
      const { rows } = await db.query(
        `select c.certificate_id,c.issued_at,o.amount_minor,o.refunded_minor,o.refund_hold,
           o.payment_status in ('PAID','REFUNDED') and o.receipt_status='VERIFIED'
             and (o.payment_status='REFUNDED' or (o.issuance_status='ISSUED'
             and coalesce(clock_timestamp() between o.checked_at and o.checked_at + interval '60 seconds',false))) as paid,
           s.activation_status,s.binding_status
         from gift04.certificates c
         join gift04.orders o using(tenant_id,order_id,certificate_id)
         left join gift04.operator_status s using(tenant_id,order_id)
         where c.tenant_id=$1 and o.currency='RUB'
           and case when $2::boolean then c.code_hmac=$3 else s.phone_hmac=$3 end
         order by c.issued_at desc limit 11`,
        [tenant, code, digest],
      );
      await db.query('commit');
      return rows.map((value) => {
        const r = sale.parse(value);
        if (r.refunded_minor > r.amount_minor) throw new Error('INCONSISTENT');
        return {
          source: 'GIFT04',
          certificateNumber: r.certificate_id,
          issuedAt: r.issued_at.toISOString(),
          amountMinor: r.amount_minor,
          currency: 'RUB',
          paymentStatus: r.paid ? 'PAID' : 'UNKNOWN',
          refundStatus:
            r.refunded_minor === r.amount_minor
              ? 'REFUNDED'
              : r.refunded_minor
                ? 'PARTIAL'
                : r.refund_hold
                  ? 'HOLD'
                  : 'NONE',
          activationStatus: r.activation_status ?? 'UNKNOWN',
          bindingStatus: r.binding_status ?? 'UNKNOWN',
          status: r.activation_status ?? 'UNKNOWN',
        };
      });
    } catch (error) {
      await db.query('rollback').catch(() => undefined);
      throw error;
    } finally {
      db.release();
    }
  };
}
