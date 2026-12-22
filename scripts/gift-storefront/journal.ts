import {
  compatibleRoutes,
  bankReturn,
  canRegister,
  controlScope,
  type FiscalRoute,
} from '../gift04/route.js';
import { createCipheriv, createDecipheriv, createHmac, randomBytes, randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { z } from 'zod';
import {
  controlDenomination,
  storefrontCustomAmountMinimumMinor,
  storefrontOrder,
  storefrontCatalog,
  type StorefrontStatus,
} from '../../packages/gift-certificates/src/storefront.js';
import { readActivation } from '../gift-activation.js';
import { report, reportRequest } from './analytics.js';
import type { DeclineRequest } from '../gift04/decline.js';
import { query } from './private.js';
import { hash, type Shop, type Sale } from './checkout.js';

// Compose inside the private GIFT-04 boundary. No direct grants to the public Web app.
export interface Integration {
  pool: Pool;
  config: {
    tenantId: string;
    shop: unknown;
    returnUrl: string;
    encryptionKey: string;
    lookupKey: string;
    route: FiscalRoute;
    previousRoute?: FiscalRoute | undefined;
  };
  decline?: (input: DeclineRequest) => Promise<number | null>;
  start: (command: unknown) => Promise<string | null>;
  checkoutKey: Buffer;
  catalog: unknown;
  artwork: readonly { id: string; x: number; y: number }[];
  historical?: (id: string) => { catalog: Shop['catalog']; artwork: Integration['artwork'] };
  published?: () => Shop['catalog'] | undefined;
  enabled: () => boolean;
  render: (
    sale: Sale,
    certificate: string,
    code: string,
  ) => Promise<{ pdf: Buffer; picture: Buffer }>;
  mail: (
    id: string,
    buyer: string,
    pdf: Buffer,
    message: string,
    code: string,
    picture: Buffer,
    sixMonths: boolean,
  ) => Promise<boolean>;
}
interface RegistryResult {
  tenant: string;
  items: (ReturnType<typeof summary> & {
    alfa?: { id: string | null; declined: boolean; code: number | null };
  })[];
  next: string | null;
}
interface Facts extends RecordRow {
  issued_at: Date | null;
  paid_at: Date | null;
  activated_at: Date | null;
  valid_until: Date | null;
  sealed_activation: Buffer | null;
}
function summary(
  r: Facts,
  sale: Sale | undefined,
  activation?: { phone: string; actorId: string },
) {
  const order = sale?.order;
  const delivery = (address: string, accepted: boolean | null) => ({
    address,
    status:
      accepted === true || r.delivery === 'SENT'
        ? 'SENT'
        : accepted === false || r.delivery === 'UNKNOWN' || r.stale
          ? 'UNKNOWN'
          : 'PENDING',
  });
  const targets = order ? [delivery(order.buyerEmail, r.buyer_accepted)] : [];
  if (order?.sendToRecipient && order.buyerEmail !== order.recipientEmail)
    targets.push(delivery(order.recipientEmail, r.recipient_accepted));
  return {
    order: r.order_id,
    certificate: r.cert,
    amount: r.total,
    paid: r.paid_at,
    issued: r.issued_at,
    activated: r.activated_at,
    validUntil: r.valid_until,
    blocked: !!(r.refund_hold || r.refunded_minor || r.issuance_status === 'HOLD'),
    reserved: r.redemption_reserved,
    buyer: order?.senderName ?? null,
    recipient: order?.recipientName ?? null,
    buyerPhone: order?.senderPhone ?? null,
    phone: activation?.phone ?? null,
    actor: activation?.actorId ?? null,
    targets,
  };
}
interface RecordRow {
  id: string;
  owner_hash: string;
  operation: string;
  amount_minor: number;
  order_id: string;
  sealed_input: Buffer;
  certificate_id: string | null;
  sealed_pdf: Buffer | null;
  delivery: string;
  six_months: boolean;
  buyer_accepted: boolean | null;
  recipient_accepted: boolean | null;
  stale: boolean;
  profile_sha: string | null;
  bank_id: string | null;
  sealed_form: Buffer | null;
  sealed_email: Buffer;
  payment_status: string;
  receipt_status: string;
  issuance_status: string;
  refund_hold: boolean;
  refunded_minor: number;
  redemption_reserved: boolean;
  fresh: boolean;
  reason: string;
  observed: boolean;
  cert: string;
  code_hmac: string;
  sealed_code: Buffer;
  total: number;
  currency: string;
}
const fields = `select x.*,x.claimed_at<clock_timestamp()-interval '2 minutes' as stale,
 o.profile_sha,o.bank_id,o.sealed_form,o.sealed_email,o.payment_status,o.receipt_status,o.issuance_status,
 o.refund_hold,o.refunded_minor,o.redemption_reserved,o.reason,(o.due_at>clock_timestamp() and o.due_at<=clock_timestamp()+interval '30 seconds') as observed,o.amount_minor as total,o.currency,
 clock_timestamp() between o.checked_at and o.checked_at+interval '60 seconds' as fresh,
 c.certificate_id as cert,c.code_hmac,c.sealed_code from gift06.checkout x`;
const join = ` gift04.orders o on o.tenant_id=x.tenant_id and o.order_id=x.order_id
 left join gift04.certificates c on c.tenant_id=o.tenant_id and c.order_id=o.order_id and c.certificate_id=o.certificate_id `;
function eligible(r: RecordRow) {
  return (
    r.payment_status === 'PAID' &&
    r.issuance_status === 'ISSUED' &&
    r.cert &&
    !r.refund_hold &&
    !r.redemption_reserved &&
    !r.refunded_minor &&
    r.fresh
  );
}
function decrypt(key: Buffer, aad: string, data: Buffer) {
  const dec = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12));
  dec.setAAD(Buffer.from(aad));
  dec.setAuthTag(data.subarray(-16));
  return Buffer.concat([dec.update(data.subarray(12, -16)), dec.final()]);
}
export function storefront(rt: Integration): Shop & {
  recover: () => Promise<void>;
  deliver: () => Promise<string>;
  analytics: (input: unknown) => ReturnType<typeof report>;
  registry: (input: unknown) => Promise<RegistryResult>;
} {
  const c = rt.config;
  const tenant = z.uuid().parse(c.tenantId);
  const catalog = storefrontCatalog.parse(rt.catalog);
  if (!compatibleRoutes(c)) throw Error('PROFILE_MISMATCH');
  const profileFor = (route: FiscalRoute) =>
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
  const fingerprint = profileFor(c.route);
  const previous = c.previousRoute && profileFor(c.previousRoute);
  const key = rt.checkoutKey;
  const financialKey = Buffer.from(c.encryptionKey, 'hex');
  const lookup = Buffer.from(c.lookupKey, 'hex');
  if (
    key.length !== 32 ||
    financialKey.length !== 32 ||
    lookup.length !== 32 ||
    key.equals(financialKey) ||
    key.equals(lookup) ||
    c.returnUrl !== bankReturn
  )
    throw Error('CONFIG');
  const allowed = () => rt.enabled() && canRegister(c.route);
  const control = c.route.bankFiscalization === 'DISABLED' ? null : c.route;
  const small = catalog.denominations.find((d) => d.amountMinor === controlDenomination);
  const publicHundred = Boolean(small && !control && c.route.merchant === 'ffc');
  if (small && !control && !publicHundred) throw Error('INVALID_DENOMINATION');
  function seal(aad: string, data: Buffer) {
    const iv = randomBytes(12);
    const enc = createCipheriv('aes-256-gcm', key, iv);
    enc.setAAD(Buffer.from(aad));
    return Buffer.concat([iv, enc.update(data), enc.final(), enc.getAuthTag()]);
  }
  async function tx<T>(fn: (db: PoolClient) => Promise<T>) {
    const db = await rt.pool.connect();
    try {
      await db.query('begin');
      await db.query('set local synchronous_commit=on');
      await db.query("select set_config('gift04.tenant',$1,true)", [tenant]);
      const result = await fn(db);
      await db.query('commit');
      return result;
    } catch (error) {
      await db.query('rollback').catch(() => undefined);
      throw error;
    } finally {
      db.release();
    }
  }
  const binding = (sale: Omit<Sale, 'order'>, order: string, route = c.route) =>
    JSON.stringify([
      'gift06',
      tenant,
      sale.id,
      sale.owner,
      sale.operation,
      sale.amount,
      order,
      ...controlScope(route),
    ]);
  function readRoute(row: RecordRow) {
    return c.previousRoute &&
      row.profile_sha === previous &&
      row.certificate_id &&
      row.receipt_status === 'VERIFIED'
      ? c.previousRoute
      : c.route;
  }
  function getSale(row: RecordRow, route = c.route) {
    const expected = profileFor(route);
    const core = {
      id: row.id,
      owner: row.owner_hash,
      operation: row.operation,
      amount: row.amount_minor,
    };
    const raw = decrypt(key, binding(core, row.order_id, route), row.sealed_input);
    const sale = { ...core, order: storefrontOrder.parse(JSON.parse(raw.toString())) };
    if (
      row.profile_sha !== null &&
      (row.profile_sha !== expected ||
        row.total !== sale.amount ||
        row.currency !== 'RUB' ||
        decrypt(financialKey, expected + row.order_id + 'email', row.sealed_email).toString() !==
          sale.order.buyerEmail)
    )
      throw Error('SALE_CONFLICT');
    return sale;
  }
  // The client chooses an ID. Only the authenticated GIFT-06 handoff supplies money.
  function priced(sale: Sale, version: Shop['catalog'], recovering = false) {
    if (
      version.id !== sale.order.catalogId ||
      !version.designs.some((d) => d.id === sale.order.designId) ||
      JSON.stringify(version.documents) !== JSON.stringify(sale.order.documents)
    )
      return false;
    const { customAmountMinor, denominationId } = sale.order;
    if (customAmountMinor !== undefined)
      return (
        !denominationId &&
        customAmountMinor === sale.amount &&
        customAmountMinor >= storefrontCustomAmountMinimumMinor
      );
    const preset = version.denominations.find((d) => d.id === denominationId);
    // Only a sealed in-flight order may reference the pinned 100 RUB item from
    // the previous release, which was absent from the archived CUP catalogue.
    if (!preset)
      return (
        recovering &&
        publicHundred &&
        sale.amount === controlDenomination &&
        denominationId === small?.id
      );
    if (preset.amountMinor !== sale.amount) return false;
    if (sale.amount >= storefrontCustomAmountMinimumMinor) return true;
    if (control) return sale.amount === controlDenomination && preset.id === small?.id;
    return (
      c.route.merchant === 'ffc' &&
      (Boolean(rt.published) || (publicHundred && preset.id === small?.id))
    );
  }
  function dispatch(sale: Sale, orderId: string) {
    return rt.start({
      tenantId: tenant,
      orderId,
      amountMinor: sale.amount,
      ...(!control && sale.amount < storefrontCustomAmountMinimumMinor
        ? { fixedDenominationId: sale.order.denominationId }
        : {}),
      currency: 'RUB',
      email: sale.order.buyerEmail,
    });
  }
  async function opened(openingHash: string, design: Shop['catalog']['designs'][number]) {
    if (control || !allowed()) throw Error('PAUSED');
    await tx((db) =>
      db.query(
        `insert into gift06.form_openings(tenant_id,opening_hash,design_key,design_title)
        values($1,$2,$3,$4) on conflict (tenant_id,opening_hash) do nothing`,
        [tenant, openingHash, design.key, design.title],
      ),
    );
  }
  async function analytics(input: unknown) {
    const command = reportRequest.parse(input);
    if (command.tenant !== tenant || control) throw Error('REGISTRY_SCOPE');
    return tx((db) => report(db, command));
  }
  async function start(sale: Sale) {
    if (!allowed()) throw Error('PAUSED');
    const current = rt.published ? rt.published() : catalog;
    if (!current || current.id !== sale.order.catalogId) throw Error('CATALOG_CHANGED');
    if (!priced(sale, current)) throw Error('INVALID_DENOMINATION');
    const design = current.designs.find((d) => d.id === sale.order.designId)!;
    const order = randomUUID();
    const inserted = await tx(async (db) => {
      const result = await db.query(
        `insert into gift06.checkout(tenant_id,id,owner_hash,operation,order_id,amount_minor,sealed_input,six_months,opening_hash,design_key,design_title)
        values($1,$2,$3,$4,$5,$6,$7,true,$8,$9,$10) on conflict do nothing`,
        [
          tenant,
          sale.id,
          sale.owner,
          sale.operation,
          order,
          sale.amount,
          seal(binding(sale, order), Buffer.from(JSON.stringify(sale.order))),
          sale.openingHash ?? null,
          design.key,
          design.title,
        ],
      );
      if (result.rowCount === 1) return true;
      const previous = (
        await db.query<RecordRow>(
          fields +
            ' left join ' +
            join +
            'where x.tenant_id=$1 and x.id=$2 and x.owner_hash=$3 and x.operation=$4',
          [tenant, sale.id, sale.owner, sale.operation],
        )
      ).rows[0];
      if (
        !previous ||
        previous.amount_minor !== sale.amount ||
        JSON.stringify(getSale(previous).order) !==
          JSON.stringify(storefrontOrder.parse(sale.order))
      )
        throw Error('CONFLICT');
      return false;
    });
    if (inserted && allowed()) await dispatch(sale, order);
  }
  async function read(id: string, owner: string, delivery = false) {
    return tx(
      async (db) =>
        (
          await db.query<RecordRow>(
            fields +
              ' left join ' +
              join +
              "where x.tenant_id=$1 and x.id=$2 and x.owner_hash=$3 and ($4::boolean or x.created_at > clock_timestamp()-interval '24 hours')",
            [tenant, id, owner, delivery],
          )
        ).rows[0],
    );
  }
  function readCode(r: RecordRow) {
    const code = decrypt(
      financialKey,
      profileFor(readRoute(r)) + r.order_id + 'code' + r.cert,
      r.sealed_code,
    ).toString();
    if (
      !/^PhuL02-[A-Z0-9]{6}$/.test(code) ||
      createHmac('sha256', lookup).update(code).digest('hex') !== r.code_hmac
    )
      throw Error('CODE_MISMATCH');
    return code;
  }
  async function status(
    id: string,
    owner: string,
    preview = false,
  ): Promise<StorefrontStatus | undefined> {
    const row = await read(id, owner);
    if (!row) return;
    const route = readRoute(row);
    const sale = getSale(row, route);
    const base = { id, currency: 'RUB' as const, amountMinor: sale.amount };
    if (row.refund_hold || row.refunded_minor || row.redemption_reserved)
      return { ...base, status: 'HELD' };
    if (row.payment_status === 'DECLINED') return { ...base, status: 'FAILED' };
    if (row.payment_status === 'CANCELLED') return { ...base, status: 'CANCELLED' };
    if (row.issuance_status === 'HOLD') return { ...base, status: 'HELD' };
    const visible = preview ? (rt.published ? rt.published() : catalog) : undefined;
    const selected =
      visible && (visible.id === sale.order.catalogId || catalog.id === sale.order.catalogId)
        ? visible.designs.find((d) => d.id === sale.order.designId)
        : undefined;
    const design = selected && {
      id: selected.id,
      amountXPercent: selected.amountXPercent,
      amountYPercent: selected.amountYPercent,
    };
    if (row.payment_status === 'PAID') {
      const receipt = row.receipt_status === 'VERIFIED' ? 'VERIFIED' : 'PENDING';
      // Legacy clients require a verified receipt on READY and never receive the code.
      if (
        (preview || receipt === 'VERIFIED') &&
        eligible(row) &&
        row.sealed_pdf &&
        row.cert === row.certificate_id
      ) {
        const art =
          design &&
          (rt.historical?.(sale.order.catalogId).artwork ?? rt.artwork).find(
            (a) => a.id === design.id,
          );
        return {
          ...base,
          status: 'READY',
          receipt,
          ...(preview ? { bothAddresses: hasRecipient(sale) } : {}),
          ...(design && art
            ? { preview: { ...design, x: art.x, y: art.y, code: readCode(row) } }
            : {}),
          delivery:
            row.delivery === 'SENT'
              ? 'SENT'
              : row.delivery === 'UNKNOWN' || row.stale
                ? 'UNKNOWN'
                : 'PENDING',
        };
      }
      return {
        ...base,
        status: 'PAID',
        ...(design ? { design } : {}),
        receipt,
      };
    }
    // GIFT-04 stores the form due immediately. Only the REGISTERED bank observation schedules +30s.
    const form =
      route === c.route &&
      allowed() &&
      row.payment_status === 'PENDING' &&
      row.reason === 'REGISTERED' &&
      row.observed &&
      row.bank_id &&
      row.sealed_form
        ? {
            orderId: row.bank_id,
            formUrl: decrypt(
              financialKey,
              fingerprint + row.order_id + 'form',
              row.sealed_form,
            ).toString(),
          }
        : null;
    return { ...base, status: 'PENDING', form, ...(design ? { design } : {}) };
  }
  async function readPdf(id: string, owner: string, delivery: boolean) {
    const r = await read(id, owner, delivery);
    if (!r || !eligible(r) || r.certificate_id !== r.cert || !r.sealed_pdf) return;
    const route = readRoute(r);
    return decrypt(key, binding(getSale(r, route), r.order_id, route) + r.cert, r.sealed_pdf);
  }

  function download(id: string, owner: string) {
    return readPdf(id, owner, false);
  }
  async function recover() {
    if (!allowed()) return;
    // Retry only a missing handoff to GIFT-04, never a bank operation. Same private order UUID.
    const orphan = await tx(
      async (db) =>
        (
          await db.query<RecordRow>(
            fields +
              ' left join ' +
              join +
              `where x.tenant_id=$1 and ($2::timestamptz is null or x.created_at >= $2) and o.order_id is null and x.dispatches<4 and x.dispatch_at<=clock_timestamp()
      and x.created_at>clock_timestamp()-interval '10 minutes' order by x.created_at limit 1 for update of x skip locked`,
            [tenant, control?.opensAt ?? null],
          )
        ).rows[0],
    );
    if (!orphan) return;
    const claim = await tx((db) =>
      db.query(
        `update gift06.checkout set dispatches=dispatches+1,dispatch_at=clock_timestamp()+interval '45 seconds'
     where tenant_id=$1 and id=$2 and dispatch_at<=clock_timestamp() and dispatches<4
     and not exists(select 1 from gift04.orders where tenant_id=$1 and order_id=$3)`,
        [tenant, orphan.id, orphan.order_id],
      ),
    );
    if (!claim.rowCount || !allowed()) return;
    const sale = getSale(orphan);
    const accepted = rt.historical?.(sale.order.catalogId).catalog ?? catalog;
    if (!priced(sale, accepted, true)) return;
    await dispatch(sale, orphan.order_id);
  }

  // The promise made on older checkouts was buyer-only.
  function hasRecipient({ order }: Sale) {
    return order.sendToRecipient === true && order.recipientEmail !== order.buyerEmail;
  }

  async function deliver() {
    // Claim one checkout and check the payment again before committing the PDF.
    const job = await tx(async (db) => {
      const r = (
        await db.query<RecordRow>(
          fields +
            ' join ' +
            join +
            `where x.tenant_id=$1 and o.profile_sha=$2 and x.delivery='PENDING' and x.attempts<5 and x.retry_at<=clock_timestamp()
        and o.payment_status='PAID' and o.issuance_status='ISSUED'
        and not o.refund_hold and not o.redemption_reserved and o.refunded_minor=0
        and clock_timestamp() between o.checked_at and o.checked_at+interval '60 seconds'
        order by x.created_at limit 1 for update of x skip locked`,
          [tenant, fingerprint],
        )
      ).rows[0];
      if (!r || !eligible(r)) return;
      await db.query('savepoint render_pdf');
      try {
        const sale = getSale(r);
        const code = readCode(r);
        const { pdf, picture } = await rt.render(sale, r.cert, code);
        if (pdf.length < 4096 || pdf.length > 2000000 || pdf.subarray(0, 5).toString() !== '%PDF-')
          throw Error('PDF_INVALID');
        const claimed = await db.query(
          `update gift06.checkout x set certificate_id=$3,sealed_pdf=$4,delivery='CLAIMED',claimed_at=clock_timestamp()
        from gift04.orders o where x.tenant_id=$1 and x.id=$2 and x.delivery='PENDING' and o.tenant_id=x.tenant_id
        and o.order_id=x.order_id and o.certificate_id=$3 and o.payment_status='PAID' and o.issuance_status='ISSUED' and not o.refund_hold and not o.redemption_reserved and o.refunded_minor=0 and clock_timestamp() between o.checked_at and o.checked_at+interval '60 seconds'`,
          [tenant, r.id, r.cert, seal(binding(sale, r.order_id) + r.cert, pdf)],
        );
        if (claimed.rowCount === 1)
          return { sale, cert: r.cert, code, picture, sixMonths: r.six_months };
      } catch {
        await db.query('rollback to savepoint render_pdf');
        await db.query(
          `update gift06.checkout set attempts=attempts+1,retry_at=clock_timestamp()+interval '1 minute'*(1<<attempts) where tenant_id=$1 and id=$2`,
          [tenant, r.id],
        );
        return 'RENDER_FAILED' as const;
      }
    });
    if (!job) return 'IDLE';
    if (job === 'RENDER_FAILED') return job;
    const { sale, cert } = job;
    // The durable claim is never replayed, including after SMTP timeout or a lost commit response.
    const pdf = await readPdf(sale.id, sale.owner, true);
    const targets = [{ id: cert, address: sale.order.buyerEmail }];
    if (hasRecipient(sale))
      targets.push({ id: cert + '-recipient', address: sale.order.recipientEmail });
    const results =
      pdf &&
      (await Promise.all(
        targets.map(({ id, address }) =>
          rt
            .mail(id, address, pdf, sale.order.message, job.code, job.picture, job.sixMonths)
            .catch(() => false),
        ),
      ));
    const result = results && results.every(Boolean) ? 'SENT' : 'UNKNOWN';
    await tx((db) =>
      db.query(
        `update gift06.checkout set delivery=$3,buyer_accepted=$4,recipient_accepted=$5,finished_at=clock_timestamp()
      where tenant_id=$1 and id=$2 and delivery='CLAIMED'`,
        [tenant, sale.id, result, results?.[0] ?? null, results?.[1] ?? null],
      ),
    );
    return result;
  }
  async function registry(input: unknown) {
    const cmd = query.parse(input);
    if (cmd.tenant !== tenant || control) throw Error('REGISTRY_SCOPE');
    const detail = cmd.action === 'detail';
    const rows = await tx(
      async (db) =>
        (
          await db.query<Facts>(
            `select o.order_id,o.profile_sha,o.amount_minor as total,o.currency,o.sealed_email,
       ${detail ? 'o.bank_id,' : ''}
       clock_timestamp() between o.checked_at and o.checked_at+interval '60 seconds' as fresh,
       o.payment_status,o.issuance_status,o.refund_hold,o.refunded_minor,o.redemption_reserved,o.receipt_status,
       x.id,x.owner_hash,x.operation,x.amount_minor,x.sealed_input,x.certificate_id,x.delivery,x.buyer_accepted,x.recipient_accepted,
       x.claimed_at<clock_timestamp()-interval '2 minutes' as stale,
       c.certificate_id as cert,f.issued_at,f.valid_until,f.paid_at,f.activated_at,f.sealed_activation
       ${detail ? ',x.sealed_pdf,c.sealed_code,c.code_hmac' : ''}
       from gift04.orders o join gift04.service_facts f using(tenant_id,order_id)
       left join gift04.certificates c on c.tenant_id=o.tenant_id and c.order_id=o.order_id and c.certificate_id=o.certificate_id
       left join gift06.checkout x on x.tenant_id=o.tenant_id and x.order_id=o.order_id
       where o.tenant_id=$1 and (o.amount_minor>=500000 or f.created_at>='2026-12-16T14:32:47Z')
       and ${
         detail
           ? 'o.order_id=$2'
           : `c.certificate_id is not null and ($2::uuid is null or (f.issued_at,o.order_id) <
       (select issued_at,order_id from gift04.service_facts where tenant_id=$1 and order_id=$2))
       order by f.issued_at desc,o.order_id desc limit 26`
       }`,
            [tenant, detail ? cmd.order : (cmd.before ?? null)],
          )
        ).rows,
    );
    const items: RegistryResult['items'] = rows.slice(0, 25).map((r) => {
      const route =
        detail && r.payment_status === 'DECLINED' && c.previousRoute && r.profile_sha === previous
          ? c.previousRoute
          : readRoute(r);
      const sale = r.id ? getSale(r, route) : undefined;
      const activation = r.sealed_activation
        ? readActivation(lookup, tenant, r.cert, r.sealed_activation)
        : undefined;
      const item = summary(r, sale, activation);
      if (
        !detail ||
        !sale ||
        item.blocked ||
        !r.fresh ||
        !item.targets.some((t) => t.status === 'SENT') ||
        !r.cert ||
        r.payment_status !== 'PAID' ||
        r.issuance_status !== 'ISSUED'
      )
        return item;
      const copy =
        r.cert === r.certificate_id && r.sealed_pdf && item.targets.some((t) => t.status === 'SENT')
          ? decrypt(key, binding(sale, r.order_id, route) + r.cert, r.sealed_pdf).toString('base64')
          : null;
      return { ...item, code: readCode(r), copy };
    });
    const row = rows[0];
    if (detail && row && items[0]) {
      const declined = row.payment_status === 'DECLINED';
      const code =
        declined && row.bank_id && rt.decline
          ? await rt
              .decline({
                action: 'decline',
                tenantId: tenant,
                orderId: row.order_id,
                bankId: row.bank_id,
                amountMinor: row.total,
              })
              .catch(() => null)
          : null;
      items[0].alfa = { id: row.bank_id, declined, code };
    }
    return { tenant, items, next: rows.length > 25 ? rows[24]!.order_id : null };
  }
  return {
    catalog,
    publicHundred,
    allowed,
    start,
    status,
    download,
    deliver,
    recover,
    registry,
    opened,
    analytics,
  };
}
