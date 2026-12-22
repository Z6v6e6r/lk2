import {
  compatibleRoutes,
  previousRoute,
  bankReturn,
  canRegister,
  controlScope,
  fiscalRoute,
} from './route.js';
import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  randomBytes,
  randomInt,
  randomUUID,
  timingSafeEqual,
} from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { z } from 'zod';
import { storefrontCustomAmountMinimumMinor } from '../../packages/gift-certificates/src/storefront.js';
import { checkDevice, hash, inspection, hex, type transport } from './device.js';
import { declineReader, declineRequest } from './decline.js';
import { acceptedAlfaForm } from './form.js';
import {
  accepted,
  amount,
  saleAmount,
  type Bank,
  compareDocument,
  id,
  income,
  itemName,
  observation,
  processing,
  uuid,
} from './providers.js';

export const configSchema = z
  .strictObject({
    tenantId: uuid,
    shop: inspection,
    inn: z.string().regex(/^\d{12}$/),
    returnUrl: z.literal(bankReturn),
    encryptionKey: hex,
    lookupKey: hex,
    // Independent evidence is provisioned offline. Never take this from an order.
    route: fiscalRoute,
    previousRoute,
  })
  .refine(compatibleRoutes)
  .refine(
    (c) =>
      hash(c.inn) === c.shop.profile.innSha &&
      c.encryptionKey !== c.lookupKey &&
      c.shop.registeredPlaceSha !== hash('https://padlhub.ru/giftcard'),
  );
const command = z.strictObject({
  tenantId: uuid,
  orderId: uuid,
  amountMinor: saleAmount,
  fixedHundred: z.literal(true).optional(),
  fixedDenominationId: uuid.optional(),
  currency: z.literal('RUB'),
  email: z.string().email().max(254),
});
type Row = {
  order_id: string;
  bank_id: string | null;
  amount_minor: number;
  profile_sha: string;
  sealed_email: Buffer;
  sealed_form: Buffer | null;
  payment_status: string;
  receipt_status: string;
  receipt_id: string | null;
  request_id: string;
  refunded_minor: number;
  refund_hold: boolean;
  certificate_id: string | null;
  failures: number;
  reason: string;
};
const status = z.object({ Success: z.literal(true), Model: z.enum(['Queued', 'Processed']) });

export function sales(
  pool: Pool,
  config: unknown,
  bank: Bank,
  cloud: ReturnType<typeof transport>,
  webhookSecret: string,
) {
  if (webhookSecret.length < 16) throw Error('SECRET');
  const c = configSchema.parse(config);
  const key = Buffer.from(c.encryptionKey, 'hex');
  const tenant = c.tenantId;
  const fingerprint = (route: typeof c.route) =>
    hash(
      JSON.stringify([
        tenant,
        c.shop,
        c.route.merchant,
        c.returnUrl,
        hash(c.encryptionKey),
        hash(c.lookupKey),
        ...controlScope(route),
      ]),
    );
  const profile = fingerprint(c.route);
  const previous = c.previousRoute && fingerprint(c.previousRoute);
  const allowed = () => Date.parse(c.route.validUntil) > Date.now();
  function seal(aad: string, value: string) {
    const iv = randomBytes(12);
    const enc = createCipheriv('aes-256-gcm', key, iv);
    enc.setAAD(Buffer.from(profile + aad));
    return Buffer.concat([iv, enc.update(value, 'utf8'), enc.final(), enc.getAuthTag()]);
  }
  function open(aad: string, data: Buffer) {
    const dec = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12));
    dec.setAAD(Buffer.from(profile + aad));
    dec.setAuthTag(data.subarray(-16));
    return Buffer.concat([dec.update(data.subarray(12, -16)), dec.final()]).toString('utf8');
  }
  async function tx<T>(fn: (db: PoolClient) => Promise<T>) {
    const db = await pool.connect();
    try {
      await db.query('begin');
      await db.query('set local synchronous_commit=on');
      await db.query("select set_config('gift04.tenant',$1,true)", [tenant]);
      const result = await fn(db);
      await db.query('commit');
      return result;
    } catch (e) {
      await db.query('rollback').catch(() => undefined);
      throw e;
    } finally {
      db.release();
    }
  }
  async function start(raw: unknown) {
    const v = command.parse(raw);
    // Only the signed storefront command can identify a server-priced CUP preset.
    if (v.fixedHundred && (v.amountMinor !== 10000 || c.route.merchant !== 'ffc'))
      throw Error('INVALID_DENOMINATION');
    if (
      v.fixedDenominationId &&
      (v.fixedHundred ||
        c.route.merchant !== 'ffc' ||
        c.route.bankFiscalization !== 'DISABLED' ||
        v.amountMinor >= storefrontCustomAmountMinimumMinor)
    )
      throw Error('INVALID_DENOMINATION');
    if (
      !v.fixedDenominationId &&
      !v.fixedHundred &&
      !(c.route.bankFiscalization !== 'DISABLED' && v.amountMinor === 10000)
    )
      amount.parse(v.amountMinor);
    if (v.tenantId !== tenant || !canRegister(c.route)) throw Error('ROUTE_CLOSED');
    const order = v.orderId;
    const first = await tx(async (db) => {
      const r = await db.query(
        `insert into gift04.orders(tenant_id,order_id,amount_minor,profile_sha,sealed_email)
 values($1,$2,$3,$4,$5) on conflict do nothing`,
        [tenant, order, v.amountMinor, profile, seal(order + 'email', v.email)],
      );
      return r.rowCount === 1;
    });
    // Durable reservation before the only register.do. Look up by number after any ambiguity.
    let form = null;
    if (first && canRegister(c.route)) {
      const fields = new URLSearchParams({
        orderNumber: order.replaceAll('-', ''),
        amount: String(v.amountMinor),
        language: 'ru',
        description: itemName,
        currency: '643',
        returnUrl: c.returnUrl,
        failUrl: c.returnUrl,
      });
      form = acceptedAlfaForm(
        await bank('register.do', fields).catch(() => null),
        c.route.merchant,
      );
    }
    return tx(async (db) => {
      const row = (
        await db.query<Row>(
          'select * from gift04.orders where tenant_id=$1 and order_id=$2 for update',
          [tenant, order],
        )
      ).rows[0];
      if (
        !row ||
        row.profile_sha !== profile ||
        row.amount_minor !== v.amountMinor ||
        open(order + 'email', row.sealed_email) !== v.email
      )
        throw Error('ORDER_CONFLICT');
      if (row.payment_status !== 'PENDING' || row.refund_hold) return null;
      if (first) {
        if (form && row.bank_id && form.orderId !== row.bank_id) throw Error('BANK_CONFLICT');
        await db.query(
          `update gift04.orders set bank_id=coalesce(bank_id,$3),sealed_form=$4,reason=$5,due_at=clock_timestamp()
 where tenant_id=$1 and order_id=$2`,
          [
            tenant,
            order,
            form?.orderId ?? null,
            form ? seal(order + 'form', form.formUrl) : null,
            form ? 'REGISTERED' : 'REGISTRATION_UNKNOWN',
          ],
        );
        return form?.formUrl ?? null;
      }
      return row.sealed_form ? open(order + 'form', row.sealed_form) : null;
    });
  }

  async function issue(db: PoolClient, row: Row) {
    const cert = randomUUID();
    const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
    for (let i = 0; i < 8; i++) {
      const code =
        'PhuL02-' + Array.from({ length: 6 }, () => chars[randomInt(chars.length)]).join('');
      const mac = createHmac('sha256', Buffer.from(c.lookupKey, 'hex')).update(code).digest('hex');
      const inserted = await db.query(
        `insert into gift04.certificates(tenant_id,order_id,certificate_id,code_hmac,sealed_code)
 select tenant_id,order_id,$3,$4,$5 from gift04.orders where tenant_id=$1 and order_id=$2
 and certificate_id is null and issuance_status='PENDING' and payment_status='PAID'
 and not refund_hold and not redemption_reserved and refunded_minor=0
 and clock_timestamp() between checked_at and checked_at+interval '60 seconds'
 on conflict(code_hmac) do nothing`,
        [tenant, row.order_id, cert, mac, seal(row.order_id + 'code' + cert, code)],
      );
      if (inserted.rowCount === 1) {
        await db.query(
          `update gift04.orders set certificate_id=$3,issuance_status='ISSUED',reason='CERTIFICATE_ISSUED',
 failures=0,due_at=clock_timestamp() where tenant_id=$1 and order_id=$2`,
          [tenant, row.order_id, cert],
        );
        return;
      }
    }
    throw Error('ISSUE_FAILED');
  }

  async function step(db: PoolClient): Promise<null | {
    reason: string;
    send?: { order: string; basket: ReturnType<typeof income>; request: string };
  }> {
    const candidate = (
      await db.query<Row>(
        `select * from gift04.orders where tenant_id=$1 and ($2::text is null or profile_sha=$2) and due_at<=clock_timestamp()
 order by due_at,order_id limit 1 for update skip locked`,
        [tenant, c.route.bankFiscalization === 'DISABLED' ? null : profile],
      )
    ).rows[0];
    if (!candidate) return null;
    const row = candidate;
    const order = row.order_id;
    const params = [tenant, order];
    async function wait(reason: string, failure = true, clear = false) {
      await db.query(
        `update gift04.orders set reason=$3, failures=case when $4 then least(failures+1,8) else 0 end,
 due_at=clock_timestamp()+make_interval(secs=>case when $4 then least(case when certificate_id is not null and payment_status='PAID' and not $5 then 30 else 600 end,5*(1<<failures)) else 30 end),
 checked_at=case when $5 then null else checked_at end where tenant_id=$1 and order_id=$2`,
        [...params, reason, failure, clear],
      );
      return { reason };
    }
    await db.query('savepoint processing');
    try {
      return await processOrder();
    } catch (error) {
      await db.query('rollback to savepoint processing');
      return wait(
        error instanceof Error && 'code' in error && error.code === '23505'
          ? 'IDENTITY_CONFLICT'
          : 'ORDER_ERROR',
        true,
        true,
      );
    }
    async function processOrder() {
      const historical =
        row.profile_sha === previous &&
        row.certificate_id !== null &&
        row.receipt_status === 'VERIFIED' &&
        row.bank_id !== null;
      if (row.profile_sha !== profile && !historical) return wait('PROFILE_MISMATCH', true, true);
      const lookup = (fields: Record<string, string>) =>
        bank('getOrderStatusExtended.do', new URLSearchParams(fields)).catch(() => null);
      const raw = await lookup(
        row.bank_id ? { orderId: row.bank_id } : { orderNumber: order.replaceAll('-', '') },
      );
      if (processing.safeParse(raw).success) return wait('BANK_PROCESSING', false, true);
      const observed = {
        ...row,
        attempt_id: order,
        state:
          row.payment_status === 'PAID'
            ? 'WAITING_FOR_RECEIPT'
            : row.bank_id
              ? 'REGISTERED'
              : 'UNKNOWN',
      };
      const paid = observation(observed, raw, row.amount_minor);
      if (!paid) return wait(raw === null ? 'BANK_UNAVAILABLE' : 'BANK_MISMATCH', true, true);
      if (!row.bank_id) {
        const second = observation(
          { ...observed, bank_id: paid.bank },
          await lookup({ orderId: paid.bank }),
          row.amount_minor,
        );
        if (!second || second.state !== paid.state || second.refund !== paid.refund)
          return wait('BANK_ID_MISMATCH', true, true);
      }
      if (paid.state !== 'WAITING_FOR_RECEIPT') {
        const payment =
          paid.state === 'REGISTERED'
            ? 'PENDING'
            : paid.state === 'REFUND_OBSERVED'
              ? 'REFUNDED'
              : paid.state === 'DECLINE_OBSERVED'
                ? 'DECLINED'
                : 'CANCELLED';
        const reason =
          payment === 'REFUNDED' && row.certificate_id && row.receipt_status === 'PENDING'
            ? 'REFUND_BEFORE_INCOME_REVIEW'
            : paid.state;
        await db.query(
          `update gift04.orders set payment_status=$3,bank_id=$4,refunded_minor=$5,checked_at=null,
 issuance_status=case when $3='PENDING' then issuance_status else 'HOLD' end,
 reason=$6,failures=0,due_at=case when $3='PENDING' then clock_timestamp()+
 case when created_at > clock_timestamp()-interval '5 minutes' then interval '3 seconds' else interval '30 seconds' end
 when $3='REFUNDED' and ($5<amount_minor or receipt_status in ('QUEUED','UNKNOWN') or $6='REFUND_BEFORE_INCOME_REVIEW') then clock_timestamp()+interval '10 minutes' else 'infinity' end
 where tenant_id=$1 and order_id=$2`,
          [...params, payment, paid.bank, paid.refund, reason],
        );
        if (payment !== 'REFUNDED' || !row.receipt_id || row.receipt_status === 'VERIFIED')
          return { reason };
      } else {
        await db.query(
          `update gift04.orders set payment_status='PAID',bank_id=$3,checked_at=clock_timestamp(),
 reason='DEPOSIT_CONFIRMED',due_at=clock_timestamp()+interval '30 seconds'
 where tenant_id=$1 and order_id=$2`,
          [...params, paid.bank],
        );
        if (row.refund_hold) return wait('REFUND_HOLD', false);
        if (row.certificate_id && row.receipt_status === 'VERIFIED') return { reason: 'SETTLED' };
      }
      // No new issue, fiscal request or registration under the previous profile.
      if (historical) return wait('PROFILE_MISMATCH', true, true);
      let basket;
      try {
        basket = income(
          c.shop,
          order,
          { email: open(order + 'email', row.sealed_email), inn: c.inn },
          row.amount_minor,
          c.route.merchant === 'ffc',
        );
      } catch {
        return wait('BASKET_INVALID');
      }
      if (paid.state === 'WAITING_FOR_RECEIPT' && !row.certificate_id) {
        // Commit the code before any call to the fiscal provider. The next due tick
        // reconciles the receipt independently, including after a worker restart.
        if (allowed()) {
          await db.query('savepoint issuance');
          try {
            await issue(db, row);
            return { reason: 'CERTIFICATE_ISSUED' };
          } catch {
            await db.query('rollback to savepoint issuance');
            // A code collision or schema problem must not suppress the income receipt.
            await db.query(
              "update gift04.orders set reason='ISSUE_FAILED' where tenant_id=$1 and order_id=$2",
              params,
            );
          }
        }
        if (row.receipt_status === 'VERIFIED')
          return wait(allowed() ? 'ISSUE_FAILED' : 'ROUTE_CLOSED');
      }
      if (!row.receipt_id) {
        if (!allowed()) return wait('ROUTE_CLOSED');
        const digest = hash(JSON.stringify(basket));
        try {
          await checkDevice(c.shop, cloud);
        } catch {
          return wait('KKT_UNAVAILABLE');
        }
        // The window starts at the FIRST durable claim. Never refresh it. The provider
        // deduplicates X-Request-ID for one hour. Allow at most three calls in ten minutes.
        const claim = await db.query(
          `update gift04.orders set receipt_status='UNKNOWN',
       claimed_at=coalesce(claimed_at,clock_timestamp()),basket_sha=$3,sends=sends+1,
       reason=case when sends=0 then 'INCOME_CLAIMED' else 'RECOVER_SAME_REQUEST' end
       where tenant_id=$1 and order_id=$2 and not refund_hold and payment_status='PAID'
       and sends<$4 and (claimed_at is null or (basket_sha=$3
        and clock_timestamp() between claimed_at and claimed_at+interval '10 minutes'))
       and clock_timestamp() between checked_at and checked_at+interval '60 seconds'`,
          [
            ...params,
            digest,
            c.route.bankFiscalization === 'DISABLED' && c.route.receiptIdempotencyProof ? 3 : 1,
          ],
        );
        if (!claim.rowCount) return wait('INCOME_REVIEW');
        return { reason: 'INCOME_CLAIMED', send: { order, basket, request: row.request_id } };
      }
      await db.query('savepoint processing');
      if (row.receipt_status !== 'VERIFIED') {
        const body = { Id: row.receipt_id };
        const result = await cloud('receipt/status/get', body).catch(() => null);
        const parsed = status.safeParse(result);
        if (!parsed.success) return wait(result === null ? 'KKT_UNAVAILABLE' : 'STATUS_INVALID');
        if (parsed.data.Model === 'Queued') return wait('RECEIPT_QUEUED', false);
        const original = await cloud('receipt/get', body).catch(() => null);
        const doc = compareDocument(original, c.shop, basket, row.receipt_id);
        if (!doc) return wait(original === null ? 'DOCUMENT_UNAVAILABLE' : 'DOCUMENT_MISMATCH');
        await db.query(
          `update gift04.orders set receipt_status='VERIFIED',fd=$3,fp=$4,reason='DOCUMENT_VERIFIED',failures=0
 where tenant_id=$1 and order_id=$2`,
          [...params, doc.fd, doc.fp],
        );
      }
      if (paid.state === 'REFUND_OBSERVED') return { reason: 'REFUND_OBSERVED' };
      return row.certificate_id
        ? { reason: 'DOCUMENT_VERIFIED' }
        : wait(allowed() ? 'ISSUE_FAILED' : 'ROUTE_CLOSED');
    }
  }

  async function record(order: string, receipt: string) {
    return tx(async (db) => {
      const saved = await db.query(
        `update gift04.orders set receipt_id=$3,receipt_status='QUEUED',reason='RECEIPT_QUEUED',due_at=clock_timestamp()
 where tenant_id=$1 and order_id=$2 and profile_sha=$4 and receipt_status='UNKNOWN' and claimed_at is not null`,
        [tenant, order, receipt, profile],
      );
      if (saved.rowCount !== 1) {
        const match = await db.query(
          'select 1 from gift04.orders where tenant_id=$1 and order_id=$2 and receipt_id=$3 and profile_sha=$4',
          [tenant, order, receipt, profile],
        );
        if (!match.rowCount) throw Error('RECEIPT_CONFLICT');
      }
    });
  }
  async function tick() {
    const action = await tx(step);
    if (!action) return 'IDLE';
    if (!('send' in action) || !action.send) return action.reason;
    const { order, basket, request } = action.send;
    return tx(async (db) => {
      const locked = await db.query(
        `select 1 from gift04.orders where tenant_id=$1 and order_id=$2
      and request_id=$3 and basket_sha=$4 and receipt_status='UNKNOWN' and payment_status='PAID'
      and not refund_hold and refunded_minor=0
      and clock_timestamp() between claimed_at and claimed_at+interval '10 minutes'
      and clock_timestamp() between checked_at and checked_at+interval '60 seconds'
      for update`,
        [tenant, order, request, hash(JSON.stringify(basket))],
      );
      if (!locked.rowCount || !allowed()) return 'SEND_BLOCKED';
      const reply = accepted.safeParse(await cloud('receipt', basket, request).catch(() => null));
      const receipt = reply.success ? reply.data.Model.Id : null;
      await db.query(
        `update gift04.orders set receipt_id=$3,receipt_status=case when $3::text is null then 'UNKNOWN' else 'QUEUED' end,
      reason=case when $3::text is null then 'INCOME_UNKNOWN' else 'RECEIPT_QUEUED' end,
      due_at=clock_timestamp()+interval '30 seconds' where tenant_id=$1 and order_id=$2`,
        [tenant, order, receipt],
      );
      return receipt ? 'RECEIPT_QUEUED' : 'INCOME_UNKNOWN';
    });
  }
  async function webhook(body: Buffer, signature: string) {
    const mac = createHmac('sha256', webhookSecret).update(body).digest();
    const supplied = Buffer.from(signature, 'base64');
    if (body.length > 16384 || supplied.length !== mac.length || !timingSafeEqual(mac, supplied))
      throw Error('SIGNATURE');
    const params = new URLSearchParams(body.toString('utf8'));
    if (
      ['Id', 'InvoiceId', 'Type'].some((k) => params.getAll(k).length !== 1) ||
      params.get('Type') !== 'Income'
    )
      throw Error('INVALID_RECEIPT');
    const order = id
      .parse(params.get('InvoiceId'))
      .replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
    await record(uuid.parse(order), id.parse(params.get('Id')));
    return { code: 0 };
  }
  const readDecline = declineReader(bank);
  async function decline(raw: unknown) {
    const input = declineRequest.parse(raw);
    if (input.tenantId !== tenant) throw Error('TENANT');
    const { orderId, bankId, amountMinor } = input;
    // Release the connection before the status request. Never schedule or replay a payment.
    const matches = await tx(
      async (db) =>
        (
          await db.query(
            `select 1 from gift04.orders where tenant_id=$1 and order_id=$2 and bank_id=$3
       and amount_minor=$4 and currency='RUB' and profile_sha in ($5,$6) and payment_status='DECLINED'
       and refunded_minor=0 and certificate_id is null`,
            [tenant, orderId, bankId, amountMinor, profile, previous ?? null],
          )
        ).rowCount === 1,
    );
    return { orderId, bankId, code: matches ? await readDecline(input) : null };
  }
  return { start, tick, webhook, decline };
}
