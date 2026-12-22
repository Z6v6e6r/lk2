import { randomUUID, randomBytes, createHmac } from 'node:crypto';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { request as httpRequest, createServer } from 'node:http';
import { once } from 'node:events';
import { orderServer } from './socket.js';
import { declineReader } from './decline.js';
import { requestDecline, signedRequest } from '../gift-storefront/runtime.js';
import { Pool } from 'pg';
import { expect, it, vi } from 'vitest';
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
it('reads only a matching terminal Alfa decline, without starting an order or sending a receipt', async () => {
  const request = { action: 'decline', tenantId, orderId, bankId, amountMinor };
  const raw = {
    ...bankState,
    orderStatus: 6,
    actionCode: '-2009',
    paymentAmountInfo: {
      paymentState: 'DECLINED',
      approvedAmount: 0,
      depositedAmount: 0,
      refundedAmount: 0,
    },
    actionCodeDescription: 'untrusted text',
  };
  let match = false;
  const release = vi.fn();
  const query = vi.fn((sql: string, args?: unknown[]) => {
    if (sql.startsWith('select 1 from gift04.orders')) {
      expect(args?.slice(0, 4)).toEqual([tenantId, orderId, bankId, amountMinor]);
      expect(sql).toContain("payment_status='DECLINED'");
      return Promise.resolve({ rowCount: match ? 1 : 0 });
    }
    expect(sql).toMatch(/^(begin|set local |select set_config|commit|rollback)/);
    return Promise.resolve({});
  });
  const pool = { connect: () => Promise.resolve({ query, release }) } as unknown as Pool;
  const bank = vi.fn((method: string, params: URLSearchParams) => {
    expect(release).toHaveBeenCalled();
    expect(method).toBe('getOrderStatusExtended.do');
    expect(Object.fromEntries(params)).toEqual({ orderId: bankId, language: 'ru' });
    return Promise.resolve(raw);
  });
  const cloud = vi.fn(() => Promise.reject(Error('unexpected')));
  const app = sales(pool, config, bank, cloud, secret);
  await expect(app.decline({ ...request, tenantId: randomUUID() })).rejects.toThrow('TENANT');
  await expect(app.decline(command)).rejects.toThrow();
  await expect(app.start(request)).rejects.toThrow();
  expect(query).not.toHaveBeenCalled();
  expect((await app.decline(request)).code).toBeNull();
  expect(bank).not.toHaveBeenCalled();
  match = true;
  const expected = { orderId, bankId, code: -2009 };
  expect(await Promise.all([app.decline(request), app.decline(request)])).toEqual([
    expected,
    expected,
  ]);
  expect(await app.decline(request)).toEqual(expected);
  expect(bank).toHaveBeenCalledTimes(1);
  expect(cloud).not.toHaveBeenCalled();
  const route = { ...config.route, merchant: 'ffc' };
  const previousRoute = {
    ...route,
    bankFiscalization: 'OWNER_ACCEPTED_UNVERIFIED',
    ownerSha: hash('test-owner'),
    gatewayKeySha: hash('test-key'),
    opensAt: '2026-01-01T00:00:00Z',
    createUntil: '2026-01-01T01:00:00Z',
  };
  const oldProfile = sales(pool, { ...config, route, previousRoute }, bank, cloud, secret);
  expect(await oldProfile.decline(request)).toEqual(expected);
  const historicQuery = query.mock.calls
    .filter(([sql]) => sql.startsWith('select 1 from gift04.orders'))
    .at(-1)!;
  expect(historicQuery[0]).toContain('profile_sha in ($5,$6)');
  expect(historicQuery[1]?.[5]).toMatch(/^[0-9a-f]{64}$/);
  expect(historicQuery[1]?.[5]).not.toEqual(historicQuery[1]?.[4]);
  expect(() => sales(pool, { ...config, previousRoute }, bank, cloud, secret)).toThrow();
  for (const change of [
    { orderStatus: 2 },
    { orderId: randomUUID() },
    { orderNumber: 'foreign' },
    { currency: 840 },
    { amount: amountMinor + 1 },
    { actionCode: 'private' },
    { actionCode: -100 },
    { actionCode: 0 },
    { paymentAmountInfo: { ...raw.paymentAmountInfo, paymentState: 'CREATED' } },
    { paymentAmountInfo: { ...raw.paymentAmountInfo, approvedAmount: amountMinor } },
  ]) {
    const isolated = sales(
      pool,
      config,
      () => Promise.resolve({ ...raw, ...change }),
      cloud,
      secret,
    );
    expect((await isolated.decline(request)).code).toBeNull();
  }
  const offline = sales(pool, config, () => Promise.reject(Error('timeout')), cloud, secret);
  expect((await offline.decline(request)).code).toBeNull();
});

it('bounds concurrent and distinct diagnostic reads, pauses on outages and recovers', async () => {
  const input = { action: 'decline' as const, tenantId, orderId, bankId, amountMinor };
  const other = () => ({ ...input, orderId: randomUUID(), bankId: randomUUID() });
  const clock = vi.spyOn(Date, 'now').mockReturnValue(100000);
  const bank = vi.fn((): Promise<unknown> => Promise.reject(Error('offline')));
  try {
    const read = declineReader(bank);
    await Promise.all([read(input), read(input), read(other()), read(other())]);
    expect(bank).toHaveBeenCalledTimes(2);
    await read(other());
    await read(other());
    expect(bank).toHaveBeenCalledTimes(3);
    clock.mockReturnValue(160001);
    bank.mockResolvedValue({
      ...bankState,
      actionCode: -2007,
      orderStatus: 6,
      paymentAmountInfo: {
        paymentState: 'DECLINED',
        approvedAmount: 0,
        depositedAmount: 0,
        refundedAmount: 0,
      },
    });
    expect(await read(input)).toBe(-2007);
    for (let i = 0; i < 25; i++) await read(other());
    expect(bank).toHaveBeenCalledTimes(23);
  } finally {
    clock.mockRestore();
  }
});

it('authenticates decline requests on a private socket, isolates routes and binds replies', async () => {
  const key = randomBytes(32);
  const input = { action: 'decline' as const, tenantId, orderId, bankId, amountMinor };
  const bank = vi.fn(() =>
    Promise.resolve({
      ...bankState,
      orderStatus: 6,
      actionCode: -2007,
      paymentAmountInfo: {
        paymentState: 'DECLINED',
        approvedAmount: 0,
        depositedAmount: 0,
        refundedAmount: 0,
      },
    }),
  );
  const pool = {
    connect: () =>
      Promise.resolve({ query: () => Promise.resolve({ rowCount: 1 }), release: () => {} }),
  } as unknown as Pool;
  const app = sales(pool, config, bank, vi.fn(), secret);
  const dir = mkdtempSync('/tmp/gift-detail-'),
    socketPath = dir + '/orders.sock';
  const server = orderServer(app, key);
  const send = (path: string, signed: ReturnType<typeof signedRequest>) =>
    new Promise<number | undefined>((resolve, reject) => {
      const req = httpRequest(
        { socketPath, path, headers: signed.headers, method: 'POST', agent: false },
        (res) => {
          res.resume();
          res.on('end', () => resolve(res.statusCode));
        },
      );
      req.on('error', reject);
      req.end(signed.body);
    });
  let reply = '';
  const invalid = createServer((req, res) => {
    req.resume();
    res.end(reply);
  });
  try {
    server.listen(socketPath);
    await once(server, 'listening');
    const stale = signedRequest(input, key);
    const at = String(Date.now() - 90000);
    stale.headers['X-Gift-Time'] = at;
    stale.headers['X-Gift-Signature'] = createHmac('sha256', key)
      .update(at + '.' + stale.body)
      .digest('base64');
    expect(await send('/decline', stale)).toBe(503);
    expect(await send('/decline', signedRequest(input, randomBytes(32)))).toBe(503);
    expect(await send('/decline', signedRequest(command, key))).toBe(503);
    expect(await send('/orders', signedRequest(input, key))).toBe(503);
    expect(bank).not.toHaveBeenCalled();
    expect(await requestDecline(input, key, socketPath)).toBe(-2007);
    expect(bank).toHaveBeenCalledTimes(1);
    const badPath = dir + '/bad.sock';
    invalid.listen(badPath);
    await once(invalid, 'listening');
    for (const change of [
      { orderId: randomUUID() },
      { bankId: randomUUID() },
      { code: 0 },
      { extra: 1 },
    ]) {
      reply = JSON.stringify({ orderId, bankId, code: -2009, ...change });
      expect(await requestDecline(input, key, badPath)).toBeNull();
    }
    reply = 'x'.repeat(513);
    await expect(requestDecline(input, key, badPath)).rejects.toThrow('DECLINE_SIZE');
  } finally {
    server.close();
    invalid.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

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
  for (const n of [1000, 1001, 10001, 499999]) {
    const priced = income(shop, orderId, input, n, true).CustomerReceipt;
    expect(priced.Items[0]?.Amount).toBe(n / 100);
    expect(priced.Amounts.Electronic).toBe(n / 100);
  }
  for (const n of [0, 999, 10000.1, 100000001])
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

it('accepts a custom certificate from 790 rubles and rejects the amount below it', async () => {
  const reached = new Error('DB_REACHED');
  const unavailablePool = {
    connect: () => Promise.reject(reached),
  } as unknown as Pool;
  const custom = sales(
    unavailablePool,
    config,
    () => Promise.resolve(null),
    () => Promise.resolve(null),
    secret,
  );
  await expect(custom.start({ ...command, amountMinor: 78999 })).rejects.toMatchObject({
    name: 'ZodError',
  });
  await expect(custom.start({ ...command, amountMinor: 79000 })).rejects.toBe(reached);
  expect(income(shop, orderId, { inn, email }, 79000).CustomerReceipt.Amounts.Electronic).toBe(790);
  expect(() => income(shop, orderId, { inn, email }, 78999)).toThrow();
  const ffc = sales(
    unavailablePool,
    { ...config, route: { ...config.route, merchant: 'ffc' } },
    () => Promise.resolve(null),
    () => Promise.resolve(null),
    secret,
  );
  await expect(
    ffc.start({ ...command, amountMinor: 79000, fixedDenominationId: randomUUID() }),
  ).rejects.toThrow('INVALID_DENOMINATION');
  await expect(
    ffc.start({ ...command, amountMinor: 78999, fixedDenominationId: randomUUID() }),
  ).rejects.toBe(reached);
});
