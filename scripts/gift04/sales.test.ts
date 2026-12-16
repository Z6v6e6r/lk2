import { randomUUID, randomBytes, createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Pool } from 'pg';
import { expect, it } from 'vitest';
import { canRegister } from './route.js';
import { sales, configSchema } from './sales.js';
import { hash } from './device.js';
import { income, observation } from './providers.js';

const tenantId = randomUUID(),
  orderId = randomUUID(),
  bankId = randomUUID(),
  secret = randomUUID(),
  inn = '0'.repeat(12);
const shop = {
  site: '1234567',
  publicIdSha: hash('fixture'),
  device: '123',
  reg: '345',
  fn: '456',
  registeredPlaceSha: hash('offline'),
  profile: { innSha: hash(inn) },
};
const config = {
  tenantId,
  shop,
  inn,
  returnUrl: 'https://padlhub.su/giftcard/return',
  encryptionKey: randomBytes(32).toString('hex'),
  lookupKey: randomBytes(32).toString('hex'),
  route: {
    merchant: 'fixture',
    issuer: 'CLOUDKASSIR_DIRECT',
    bankFiscalization: 'DISABLED',
    evidenceSha: hash('fixture'),
    shortNamespaceFree: true,
    validUntil: '2099-01-01T00:00:00Z',
  },
};
const amountMinor = 512345,
  email = 'order@example.test';
const command = { tenantId, orderId, amountMinor, currency: 'RUB', email };
const bankState = {
  errorCode: 0,
  orderId: bankId,
  orderNumber: orderId.replaceAll('-', ''),
  orderStatus: 2,
  actionCode: 0,
  amount: amountMinor,
  currency: 643,
  paymentAmountInfo: { paymentState: 'DEPOSITED', depositedAmount: amountMinor, refundedAmount: 0 },
};
it('rejects a second fiscal route, pilot amount and mismatched bank identities', () => {
  for (const route of [
    { ...config.route, bankFiscalization: 'ENABLED' },
    { ...config.route, shortNamespaceFree: false },
    undefined,
  ]) {
    expect(configSchema.safeParse({ ...config, route }).success).toBe(false);
  }
  expect(() => income(shop, orderId, { inn, email }, 1000)).toThrow();
  for (const delta of [
    { orderId: randomUUID() },
    { orderNumber: 'other' },
    { amount: 1000 },
    { currency: 840 },
    { chargeback: true },
    { refunds: [{ actionCode: '000', amount: amountMinor }] },
    { orderStatus: 6 },
  ]) {
    expect(
      observation(
        {
          order_id: orderId,
          attempt_id: orderId,
          bank_id: bankId,
          state: 'REGISTERED',
          refunded_minor: 0,
        },
        { ...bankState, ...delta },
        amountMinor,
      ),
    ).toBeNull();
  }
});

it('recognizes full net and gross Alfa refunds and rejects incomplete or conflicting evidence', () => {
  const prior = {
    order_id: orderId,
    attempt_id: orderId,
    bank_id: bankId,
    state: 'WAITING_FOR_RECEIPT',
    refunded_minor: 0,
  };
  const info = {
    paymentState: 'REFUNDED',
    approvedAmount: amountMinor,
    totalAmount: amountMinor,
    depositedAmount: 0,
    refundedAmount: amountMinor,
  };
  const full = {
    ...bankState,
    orderStatus: 4,
    paymentAmountInfo: info,
    refunds: [{ amount: amountMinor, actionCode: '000' }],
  };
  const expected = { state: 'REFUND_OBSERVED', bank: bankId, refund: amountMinor };
  expect(observation(prior, full, amountMinor)).toEqual(expected);
  expect(
    observation(
      prior,
      { ...full, paymentAmountInfo: { ...info, depositedAmount: amountMinor } },
      amountMinor,
    ),
  ).toEqual(expected);
  expect(
    observation(
      prior,
      {
        ...full,
        refunds: [{ amount: amountMinor, actionCode: '001' }],
        paymentAmountInfo: { ...info, depositedAmount: amountMinor },
      },
      amountMinor,
    ),
  ).toBeNull();
  expect(
    observation(
      prior,
      { ...full, refunds: undefined, paymentAmountInfo: { ...info, depositedAmount: amountMinor } },
      amountMinor,
    ),
  ).toEqual(expected);
  for (const delta of [
    { approvedAmount: 0 },
    { totalAmount: undefined },
    { refundedAmount: amountMinor - 1 },
    { depositedAmount: 1 },
    { paymentState: 'DEPOSITED' },
  ]) {
    expect(
      observation(prior, { ...full, paymentAmountInfo: { ...info, ...delta } }, amountMinor),
    ).toBeNull();
  }
  for (const delta of [
    { orderId: randomUUID() },
    { orderStatus: 2 },
    { actionCode: 1 },
    { refunds: undefined },
    { refunds: [] },
    { refunds: [{ amount: amountMinor, actionCode: 1 }] },
    { refunds: [{ amount: amountMinor - 1, actionCode: 0 }] },
    { refunds: [...full.refunds, ...full.refunds] },
  ]) {
    expect(observation(prior, { ...full, ...delta }, amountMinor)).toBeNull();
  }
});

const host = process.env.GIFT04_TEST_SOCKET;
// Only an explicitly provisioned disposable cluster owned by gift04test on a private Unix socket.
it
  .skipIf(!host)
  .each([
    'retry',
    'callback',
    'expired',
    'noProof',
    'refundBeforeVerification',
    'refundBeforeClaim',
  ])(
  'Postgres: parallel starts, restart, outages, signed callbacks, immutable issue, refund and RLS (%s)',
  async (scenario) => {
    if (!host || !/^\/tmp\/gift04\.[a-zA-Z0-9]{8}$/.test(host)) throw Error('test socket');
    const opts = { host, port: 54904, user: 'gift04test', database: 'postgres', ssl: false };
    const admin = new Pool(opts);
    const database = 'demo_' + randomBytes(5).toString('hex');
    const owner = new Pool({ ...opts, database });
    const runtime = () => new Pool({ ...opts, database, user: 'gift04worker' });
    let pool = runtime();
    const registry = new Pool({ ...opts, database, user: 'gift04registry' });
    try {
      await admin.query('create database ' + database);
      await admin.query(`do $$ begin if not exists(select from pg_roles where rolname='gift04worker') then
 create role gift04worker login noinherit; create role gift04registry login noinherit;end if;end $$`);
      const sql = (name: string) =>
        readFileSync(new URL('../../deploy/gift04/' + name + '.sql', import.meta.url), 'utf8');
      await owner.query(sql('schema'));
      await owner.query(sql('grants'));
      await owner.query(sql('issue-on-payment'));
      await expect(owner.query(sql('issue-on-payment'))).rejects.toThrow(
        'UNEXPECTED_ISSUANCE_CONSTRAINT',
      );
      await owner.query('rollback');
      await expect(owner.query(sql('schema'))).rejects.toThrow();
      await owner.query('rollback');
      let mode = 'down',
        registrations = 0,
        posts = 0;
      const keys = new Map<string, string>();
      const receipt = 'a'.repeat(32);
      const app = () =>
        sales(
          pool,
          scenario === 'noProof'
            ? config
            : {
                ...config,
                route: { ...config.route, receiptIdempotencyProof: hash('test contract') },
              },
          async (method, fields) => {
            await new Promise((resolve) => setImmediate(resolve));
            if (method === 'register.do') {
              registrations++;
              expect(fields.get('returnUrl')).toBe(config.returnUrl);
              expect(fields.get('failUrl')).toBe(config.returnUrl);
              expect(fields.get('amount')).toBe(String(amountMinor));
              return {
                orderId: bankId,
                formUrl:
                  'https://paysecurepayment.com/payment/merchants/ecom2/payment_ru.html?mdOrder=' +
                  bankId,
              };
            }
            if (mode === 'down') throw Error('offline');
            if (mode === 'refund')
              return {
                ...bankState,
                orderStatus: 4,
                refunds: [{ actionCode: '000', amount: amountMinor }],
                paymentAmountInfo: {
                  paymentState: 'REFUNDED',
                  approvedAmount: amountMinor,
                  totalAmount: amountMinor,
                  depositedAmount: scenario === 'callback' ? 0 : amountMinor,
                  refundedAmount: amountMinor,
                },
              };
            return bankState;
          },
          async (route, body, key) => {
            await new Promise((resolve) => setImmediate(resolve));
            if (mode === 'kkt') throw Error('offline');
            if (route === 'state/get')
              return {
                Success: true,
                Model: {
                  Inn: inn,
                  DeviceNumber: shop.device,
                  FiscalNumber: shop.fn,
                  RegNumber: shop.reg,
                  Status: 1,
                  Fiscal: true,
                  IsBso: false,
                  IsReceiptProcessingBlocked: false,
                  CalculationPlace: 'offline',
                  FiscalDateEnd: '2099-01-01T00:00:00Z',
                  OfdQueueDocsCount: 0,
                },
              };
            if (route === 'receipt') {
              posts++;
              if (!key) throw Error('key');
              if (keys.has(key)) expect(keys.get(key)).toBe(JSON.stringify(body));
              keys.set(key, JSON.stringify(body));
              if (mode === 'lost') throw Error('lost');
              return { Success: true, Message: 'Queued', Model: { Id: receipt, ErrorCode: 0 } };
            }
            if (mode === 'timeout') throw Error('offline');
            if (route === 'receipt/status/get')
              return { Success: true, Model: mode === 'queued' ? 'Queued' : 'Processed' };
            const basket = income(shop, orderId, { inn, email }, amountMinor);
            return {
              Success: true,
              Model: {
                ...basket.CustomerReceipt,
                IsBso: false,
                Amounts: { Electronic: 5123.45, Cash: 0, Sum: mode === 'bad' ? 10 : 5123.45 },
                AdditionalData: {
                  Id: receipt,
                  OrganizationInn: inn,
                  InvoiceId: bankState.orderNumber,
                  CalculationPlace: basket.CustomerReceipt.CalculationPlace,
                  DeviceNumber: shop.device,
                  RegNumber: shop.reg,
                  FiscalNumber: shop.fn,
                  Amount: 5123.45,
                  Type: 'Income',
                  DocumentNumber: '9',
                  FiscalSign: '124',
                },
              },
            };
          },
          secret,
        );
      const wake = () =>
        owner.query('update gift04.orders set due_at=now() where order_id=$1', [orderId]);
      const tick = async (next: string) => {
        mode = next;
        await wake();
        return app().tick();
      };
      const parallel = (fn: () => Promise<unknown>) => Promise.all(Array.from({ length: 10 }, fn));
      const urls = await parallel(() => app().start(command));
      expect(urls.filter(Boolean).length).toBeGreaterThan(0);
      expect(registrations).toBe(1);
      await expect(app().start({ ...command, amountMinor: 600000 })).rejects.toThrow(
        'ORDER_CONFLICT',
      );
      await expect(app().start({ ...command, tenantId: randomUUID() })).rejects.toThrow(
        'ROUTE_CLOSED',
      );
      expect(await app().tick()).toBe('BANK_UNAVAILABLE');
      expect(await app().tick()).toBe('IDLE');
      expect((await owner.query('select * from gift04.certificates')).rowCount).toBe(0);
      expect(await tick('kkt')).toBe('CERTIFICATE_ISSUED');
      expect(
        (
          await owner.query(
            "select * from gift04.orders where payment_status='PAID' and receipt_status='PENDING' and issuance_status='ISSUED'",
          )
        ).rowCount,
      ).toBe(1);
      await expect(
        owner.query('update gift04.orders set redemption_reserved=true'),
      ).rejects.toThrow();
      if (scenario === 'refundBeforeClaim') {
        expect(await tick('refund')).toBe('REFUND_BEFORE_INCOME_REVIEW');
        expect(
          (
            await owner.query(
              "select * from gift04.orders where issuance_status='HOLD' and checked_at is null and isfinite(due_at)",
            )
          ).rowCount,
        ).toBe(1);
        expect(posts).toBe(0);
        return;
      }
      expect(await app().tick()).toBe('KKT_UNAVAILABLE');
      expect(posts).toBe(0);
      mode = 'lost';
      await wake();
      await parallel(() => app().tick());
      expect(posts).toBe(1);
      await pool.end();
      pool = runtime();
      const expectedPosts = scenario === 'retry' || scenario === 'refundBeforeVerification' ? 2 : 1;
      if (expectedPosts === 2) expect(await tick('queued')).toBe('RECEIPT_QUEUED');
      if (scenario === 'noProof') expect(await tick('ok')).toBe('INCOME_REVIEW');
      if (scenario === 'expired') {
        // Simulate recovery of a claim from outside the provider deduplication window.
        await owner.query(`begin; alter table gift04.orders disable trigger guard;
        update gift04.orders set claimed_at=now()-interval '2 hours'; alter table gift04.orders enable trigger guard;commit;`);
        expect(await tick('ok')).toBe('INCOME_REVIEW');
      }
      expect(posts).toBe(expectedPosts);
      expect(keys.size).toBe(1);
      const body = Buffer.from(
        new URLSearchParams({
          Type: 'Income',
          Id: receipt,
          InvoiceId: bankState.orderNumber,
        }).toString(),
      );
      const sign = (raw: Buffer) => createHmac('sha256', secret).update(raw).digest('base64');
      await expect(app().webhook(body, 'bad')).rejects.toThrow('SIGNATURE');
      await parallel(() => app().webhook(body, sign(body)));
      const conflict = Buffer.from(body.toString().replace(receipt, 'b'.repeat(32)));
      await expect(app().webhook(conflict, sign(conflict))).rejects.toThrow('RECEIPT_CONFLICT');
      if (scenario === 'refundBeforeVerification') {
        expect(await tick('refund')).toBe('REFUND_OBSERVED');
        expect(
          (
            await owner.query(
              "select * from gift04.orders where payment_status='REFUNDED' and receipt_status='VERIFIED' and certificate_id is not null and issuance_status='HOLD'",
            )
          ).rowCount,
        ).toBe(1);
        return;
      }
      expect(await tick('timeout')).toBe('KKT_UNAVAILABLE');
      expect(await tick('queued')).toBe('RECEIPT_QUEUED');
      expect(await tick('bad')).toBe('DOCUMENT_MISMATCH');
      expect((await owner.query('select * from gift04.certificates')).rowCount).toBe(1);
      mode = 'ok';
      await wake();
      expect(await parallel(() => app().tick())).toContain('DOCUMENT_VERIFIED');
      expect(await app().start(command)).toBeNull();
      expect(await tick('ok')).toBe('SETTLED');
      expect(await tick('ok')).toBe('SETTLED');
      expect((await owner.query('select * from gift04.certificates')).rowCount).toBe(1);
      expect(await tick('refund')).toBe('REFUND_OBSERVED');
      expect(
        (
          await owner.query(
            "select * from gift04.orders where issuance_status='HOLD' and checked_at is null and refunded_minor=amount_minor",
          )
        ).rowCount,
      ).toBe(1);
      expect((await registry.query('select * from gift04.events')).rowCount).toBe(0);
      await registry.query("select set_config('gift04.tenant',$1,false)", [tenantId]);
      const events = (
        await registry.query<{ payload: { version: number; reason: string } }>(
          'select payload from gift04.events order by version',
        )
      ).rows.map((r) => r.payload);
      expect(events.map((e) => e.version)).toEqual(events.map((_, i) => i + 1));
      expect(events.filter((e) => e.reason === 'CERTIFICATE_ISSUED')).toHaveLength(1);
      expect(JSON.stringify(events)).not.toContain(email);
      await expect(registry.query('select * from gift04.orders')).rejects.toThrow();
      await expect(pool.query('delete from gift04.events')).rejects.toThrow();
      await expect(pool.query('update gift04.orders set refund_hold=true')).rejects.toThrow();
      expect(posts).toBe(expectedPosts);
      await registry.query("select set_config('gift04.tenant',$1,false)", [tenantId]);
      const current = await registry.query<{
        payload: { issuanceStatus: string; paymentStatus: string; version: number };
      }>('select payload from gift04.registry where tenant_id=$1 and order_id=$2', [
        tenantId,
        orderId,
      ]);
      expect(current.rows.map((r) => r.payload)).toEqual([
        expect.objectContaining({
          issuanceStatus: 'HOLD',
          paymentStatus: 'REFUNDED',
          version: events.length,
        }),
      ]);

      // A collision on the first order must not starve the next order.
      const bad = randomUUID(),
        good = randomUUID();
      for (const o of [bad, good])
        await owner.query(
          `insert into gift04.orders(tenant_id,order_id,amount_minor,profile_sha,sealed_email,due_at)
        select tenant_id,$1,amount_minor,profile_sha,sealed_email,clock_timestamp() from gift04.orders where order_id=$2`,
          [o, orderId],
        );
      let number = '';
      const rest = sales(
        pool,
        config,
        async (_, fields) => {
          await Promise.resolve();
          number = fields.get('orderNumber') ?? number;
          return {
            ...bankState,
            orderNumber: number,
            orderId: number === bad.replaceAll('-', '') ? bankId : good,
          };
        },
        () => Promise.reject(Error('offline')),
        secret,
      );
      expect(await rest.tick()).toBe('IDENTITY_CONFLICT');
      expect(await rest.tick()).toBe('BASKET_INVALID');
      expect(await rest.tick()).toBe('IDLE');
    } finally {
      await Promise.all([pool.end(), owner.end(), admin.end(), registry.end()]);
    }
  },
  30000,
);

it('pins both browser returns and keeps an accepted risk separate from a disabled bank route', () => {
  const begin = Date.parse('2026-01-10T00:00:00Z');
  const iso = (hours: number) => new Date(begin + hours * 3600000).toISOString();
  const route = {
    ...config.route,
    merchant: 'ffc',
    bankFiscalization: 'OWNER_ACCEPTED_UNVERIFIED',
    ownerSha: hash('owner'),
    gatewayKeySha: hash('key'),
    opensAt: iso(0),
    createUntil: iso(24),
    validUntil: iso(72),
  };
  const approved = configSchema.parse({ ...config, route }).route;
  expect(canRegister(approved, begin - 1)).toBe(false);
  expect(canRegister(approved, begin)).toBe(true);
  expect(canRegister(approved, begin + 86400000)).toBe(false);
  for (const patch of [
    { createUntil: iso(25) },
    { createUntil: iso(0) },
    { merchant: 'other' },
    { validUntil: iso(24) },
    { ownerSha: undefined },
    { gatewayKeySha: undefined },
    { bankFiscalization: 'DISABLED' },
    { receiptIdempotencyProof: hash('blocked') },
  ])
    expect(configSchema.safeParse({ ...config, route: { ...route, ...patch } }).success).toBe(
      false,
    );
  for (const returnUrl of [
    'https://padlhub.ru/giftcard/return',
    'https://padlhub.su/giftcard/return?status=paid',
    'https://padlhub.su.example.test/giftcard/return',
    'http://padlhub.su/giftcard/return',
  ])
    expect(configSchema.safeParse({ ...config, returnUrl, route }).success).toBe(false);
});

it('accepts signed CUP presets only for ffc and prices receipts in RUB', async () => {
  const input = { inn, email };
  for (const n of [100, 1000, 10001, 499999]) {
    const priced = income(shop, orderId, input, n, true).CustomerReceipt;
    expect(priced.Items[0]?.Amount).toBe(n / 100);
    expect(priced.Amounts.Electronic).toBe(n / 100);
  }
  for (const n of [0, 100 - 1, 10000.1, 100000001])
    expect(() => income(shop, orderId, input, n, true)).toThrow();
  expect(() => income(shop, orderId, input, 10000)).toThrow();
  const receipt = income(shop, orderId, input, 10000, true);
  expect(receipt.CustomerReceipt.Items[0]).toMatchObject({ Amount: 100, Price: 100 });
  expect(receipt.CustomerReceipt.Amounts.Electronic).toBe(100);
  const ordinary = sales(
    {} as Pool,
    config,
    () => Promise.resolve(null),
    () => Promise.resolve(null),
    secret,
  );
  await expect(
    ordinary.start({ ...command, amountMinor: 1000, fixedDenominationId: randomUUID() }),
  ).rejects.toThrow('INVALID_DENOMINATION');
  const ffc = sales(
    {} as Pool,
    { ...config, route: { ...config.route, merchant: 'ffc' } },
    () => Promise.resolve(null),
    () => Promise.resolve(null),
    secret,
  );
  await expect(ffc.start({ ...command, amountMinor: 1000 })).rejects.toMatchObject({
    name: 'ZodError',
  });
  await expect(ffc.start({ ...command, amountMinor: 1000, fixedHundred: true })).rejects.toThrow(
    'INVALID_DENOMINATION',
  );
  await expect(
    ordinary.start({ ...command, amountMinor: 10000, fixedHundred: true }),
  ).rejects.toThrow('INVALID_DENOMINATION');
  await expect(ordinary.start({ ...command, amountMinor: 10000 })).rejects.toMatchObject({
    name: 'ZodError',
  });
});
