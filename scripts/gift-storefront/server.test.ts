import { randomBytes, randomUUID, createHash, createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Pool } from 'pg';
import sharp from 'sharp';
import { expect, it, vi } from 'vitest';
import {
  parseGiftAmount,
  previewMediaType,
  storefrontAmounts,
  storefrontCatalog,
  storefrontOrder,
  storefrontStatus,
} from '../../packages/gift-certificates/src/storefront.js';
import { storefrontServer } from './server.js';
import { hash, type Sale } from './checkout.js';
import { storefront } from './journal.js';
import { configSchema, sales } from '../gift04/sales.js';
import { makeRenderer, message, signedRequest } from './runtime.js';

const catalog = storefrontCatalog.parse({
  id: randomUUID(),
  documents: {
    seller: 'Пример',
    offerUrl: 'https://padlhub.ru/example-offer',
    offerVersion: 'v1',
    privacyUrl: 'https://padlhub.ru/example-privacy',
    privacyVersion: 'v2',
  },
  designs: [
    {
      id: randomUUID(),
      key: 'sample',
      title: 'Пример',
      alt: 'Корт',
      imageUrl: '/public/api/v1/padel/gift-certificate-media/' + randomUUID(),
      amountXPercent: 60,
      amountYPercent: 90,
    },
  ],
  denominations: storefrontAmounts.map((amountMinor) => ({
    amountMinor,
    id: randomUUID(),
    currency: 'RUB',
  })),
});
const order = {
  catalogId: catalog.id,
  designId: catalog.designs[0]!.id,
  customAmountMinor: 555555,
  buyerEmail: 'buyer@example.test',
  recipientEmail: 'gift@example.test',
  senderName: 'Пример',
  recipientName: 'Получатель',
  senderPhone: '+70000000000',
  message: '',
  publicOfferAccepted: true,
  personalDataPolicyAccepted: true,
  documents: catalog.documents,
};
it('validates minor units and does not round invalid text', () => {
  expect(
    ['790', '790.00', '790.01', '5000', '5000.01', '5123,45', '1000000'].map(parseGiftAmount),
  ).toEqual([79000, 79000, 79001, 500000, 500001, 512345, 100000000]);
  for (const value of ['789.99', '1e4', '-5000', '5000.001', '1000000.01', '10', ''])
    expect(parseGiftAmount(value)).toBeUndefined();
  expect(
    storefrontCatalog.safeParse({ ...catalog, denominations: catalog.denominations.slice(1) })
      .success,
  ).toBe(true);
  expect(storefrontCatalog.safeParse({ ...catalog, denominations: [] }).success).toBe(false);
  expect(storefrontOrder.safeParse({ ...order, customAmountMinor: 79000 }).success).toBe(true);
  for (const change of [
    { senderPhone: '+7000' },
    { senderName: ' ' },
    { recipientName: '1' },
    { recipientEmail: 'a@' },
    { buyerEmail: 'x' },
    { publicOfferAccepted: false },
    { personalDataPolicyAccepted: false },
    { customAmountMinor: 1000 },
    { customAmountMinor: 78999 },
    { customAmountMinor: 500000.1 },
    { denominationId: randomUUID() },
    { provider: 'ALFA_TEST' },
  ])
    expect(storefrontOrder.safeParse({ ...order, ...change }).success).toBe(false);
});
it('pins exact Alfa forms, independent receipt status and private mail envelope', () => {
  const orderId = randomUUID();
  const formUrl =
    'https://paysecurepayment.com/payment/merchants/ecom2/payment_ru.html?mdOrder=' + orderId;
  const base = { id: randomUUID(), amountMinor: 500000, currency: 'RUB', status: 'PENDING' };
  expect(storefrontStatus.safeParse({ ...base, form: { orderId, formUrl } }).success).toBe(true);
  for (const url of [
    formUrl + '&redirect=1',
    formUrl.replace('https', 'http'),
    formUrl.replace(orderId, randomUUID()),
    formUrl.replace('.com', '.com.example.test'),
  ])
    expect(storefrontStatus.safeParse({ ...base, form: { orderId, formUrl: url } }).success).toBe(
      false,
    );
  expect(
    storefrontStatus.safeParse({ ...base, status: 'READY', receipt: 'PENDING', delivery: 'SENT' })
      .success,
  ).toBe(true);
  const key = randomBytes(32);
  const signed = signedRequest({ sample: true }, key);
  expect(signed.headers['X-Gift-Signature']).toBe(
    createHmac('sha256', key)
      .update(signed.headers['X-Gift-Time'] + '.' + signed.body)
      .digest('base64'),
  );
  const mail = message(
    'from@example.test',
    orderId,
    order.buyerEmail,
    Buffer.from('demo'),
    '<img onerror=alert(1)>',
    'PhuL02-ABC123',
    Buffer.from('image'),
    true,
  );
  expect(mail.text).toContain('код сертификата: PhuL02-ABC123');
  for (const text of [
    '6 месяцев',
    '110-77-35',
    'https://max.ru/id7722810381_bot',
    'https://padlhub.ru/lk',
    'с доплатой',
  ])
    expect(mail.html).toContain(text);
  expect(mail.html).not.toContain('<img onerror');
  expect(mail.html).toContain('cid:' + mail.attachments[1]!.cid!);
  expect(mail.envelope.to).toEqual([order.buyerEmail]);
  expect(mail.attachments[0]?.contentType).toBe('application/pdf');
});
it('prices all six options server-side, fails closed, keeps owned reads in drain mode', async () => {
  let active = true;
  const opened = vi.fn(async () => {});
  const rows = new Map<string, Sale>();
  const start = vi.fn((row: Sale) => {
    rows.set(row.id, row);
    return Promise.resolve();
  });
  const app = await storefrontServer({
    catalog,
    allowed: () => active,
    start,
    opened,
    status: (id, owner) => {
      const row = rows.get(id);
      return Promise.resolve(
        row?.owner === owner
          ? { id, amountMinor: row.amount, currency: 'RUB', status: 'PAID', receipt: 'PENDING' }
          : undefined,
      );
    },
    download: () => Promise.resolve(undefined),
  });
  try {
    const url = '/giftcard/api/v1';
    const res = await app.inject({ url: url + '/catalog' });
    expect(res.headers['set-cookie']).toMatch(/HttpOnly; Secure; SameSite=Lax/);
    const cookie = String(res.headers['set-cookie']).split(';')[0]!;
    expect(opened).not.toHaveBeenCalled();
    const event = randomUUID();
    const send = (origin = 'https://padlhub.su', extra = {}) =>
      app.inject({
        method: 'POST',
        url: url + '/catalog',
        headers: { origin, cookie, 'idempotency-key': event },
        payload: { catalogId: catalog.id, designId: order.designId, ...extra },
      });
    expect((await send('https://example.test')).statusCode).toBe(422);
    expect((await send(undefined, { designId: randomUUID() })).statusCode).toBe(422);
    expect((await send(undefined, { email: 'buyer@example.test' })).statusCode).toBe(422);
    expect((await send()).statusCode).toBe(204);
    expect(opened).toHaveBeenCalledTimes(1);
    let i = 0;
    const post = (payload: unknown, origin = 'https://padlhub.su') =>
      app.inject({
        method: 'POST',
        url: url + '/orders',
        headers: {
          'content-type': 'application/json',
          origin,
          cookie,
          'idempotency-key': randomUUID(),
          'x-real-ip': '192.0.2.' + ++i,
        },
        payload: JSON.stringify(payload),
      });
    for (const d of catalog.denominations) {
      const orderId = randomUUID();
      const response = await post({
        orderId,
        order: { ...order, customAmountMinor: undefined, denominationId: d.id },
      });
      expect(response.statusCode).toBe(200);
      expect(rows.get(orderId)?.amount).toBe(d.amountMinor);
    }
    const orderId = randomUUID();
    expect((await post({ orderId, order, openingId: event })).statusCode).toBe(200);
    expect(rows.get(orderId)?.openingHash).toBe(opened.mock.calls[0]?.at(0));
    expect(rows.get(orderId)?.owner).toBe(hash(cookie.split('=')[1]!));
    const floorOrderId = randomUUID();
    expect(
      (
        await post({
          orderId: floorOrderId,
          order: { ...order, customAmountMinor: 79000 },
        })
      ).statusCode,
    ).toBe(200);
    expect(rows.get(floorOrderId)?.amount).toBe(79000);
    for (const patch of [
      { customAmountMinor: 1 },
      { customAmountMinor: 78999 },
      { documents: { ...catalog.documents, offerVersion: 'v0' } },
      { designId: randomUUID() },
      { personalDataPolicyAccepted: false },
      { publicOfferAccepted: false },
    ]) {
      expect((await post({ orderId, order: { ...order, ...patch } })).statusCode).toBe(422);
    }
    expect((await post({ orderId, order }, 'https://example.test')).statusCode).toBe(422);
    active = false;
    expect((await post({ orderId, order })).statusCode).toBe(422);
    expect(start).toHaveBeenCalledTimes(8);
    expect((await app.inject({ url: url + '/catalog' })).statusCode).toBe(503);
    const path = url + '/orders/' + orderId;
    expect((await app.inject({ url: path })).statusCode).toBe(404);
    const status = await app.inject({ url: path, headers: { cookie } });
    expect(status.statusCode).toBe(200);
    expect(status.body).not.toContain('example.test');
    expect(status.headers['cache-control']).toContain('no-store');
    expect((await app.inject({ url: path + '/pdf', headers: { cookie } })).statusCode).toBe(404);
  } finally {
    await app.close();
  }
});

it('requires a fresh path-specific owner grant even on the private socket', async () => {
  const gate = { key: randomBytes(32), ownerSha: hash('owner') };
  const start = vi.fn(() => Promise.resolve());
  const app = await storefrontServer(
    {
      catalog,
      allowed: () => true,
      start,
      status: () => Promise.resolve(undefined),
      download: () => Promise.resolve(undefined),
    },
    gate,
  );
  const url = '/giftcard/api/v1/catalog';
  const at = Date.now();
  const grant = (time: number, pin = gate.ownerSha) =>
    String(time) +
    '.' +
    createHmac('sha256', gate.key).update([time, pin, 'GET', url, '', ''].join('\n')).digest('hex');
  try {
    for (const value of [
      '',
      grant(at - 15000),
      grant(at + 30000),
      grant(at, hash('other')),
      grant(at) + ',other',
    ]) {
      const denied = await app.inject({ url, headers: { 'x-gift-grant': value } });
      expect(denied.statusCode).toBe(403);
      expect(denied.headers['set-cookie']).toBeUndefined();
    }
    const headers = { 'x-gift-grant': grant(at) };
    expect((await app.inject({ url, headers })).statusCode).toBe(200);
    expect(
      (await app.inject({ method: 'POST', url: '/giftcard/api/v1/orders', headers, payload: {} }))
        .statusCode,
    ).toBe(403);
    expect(
      (await app.inject({ url: '/giftcard/api/v1/orders/' + randomUUID() + '/pdf', headers }))
        .statusCode,
    ).toBe(403);

    const op = randomUUID(),
      buyer = randomBytes(32).toString('base64url'),
      path = '/giftcard/api/v1/orders';
    const signed =
      String(at) +
      '.' +
      createHmac('sha256', gate.key)
        .update([at, gate.ownerSha, 'POST', path, op, buyer].join('\n'))
        .digest('hex');
    const test = (key: string, cookie: string) =>
      app.inject({
        method: 'POST',
        url: path,
        headers: {
          'x-gift-grant': signed,
          'idempotency-key': key,
          cookie: '__Host-gift-buyer=' + cookie,
        },
        payload: {},
      });
    expect((await test(randomUUID(), buyer)).statusCode).toBe(403);
    expect((await test(op, 'other')).statusCode).toBe(403);
    expect((await test(op, buyer)).statusCode).toBe(422);
    expect(start).not.toHaveBeenCalled();
  } finally {
    await app.close();
  }
});

it('keeps small static presets private and rejects invalid fixed prices', async () => {
  const extra = { id: randomUUID(), amountMinor: 10000, currency: 'RUB' as const };
  const controlled = storefrontCatalog.parse({
    ...catalog,
    denominations: [extra, ...catalog.denominations],
  });
  expect(parseGiftAmount('100')).toBeUndefined();
  expect(storefrontOrder.safeParse({ ...order, customAmountMinor: 10000 }).success).toBe(false);
  expect(
    storefrontStatus.safeParse({
      id: randomUUID(),
      amountMinor: 10000,
      currency: 'RUB',
      status: 'PAID',
      receipt: 'PENDING',
    }).success,
  ).toBe(true);
  for (const d of [
    { ...extra, amountMinor: 0 },
    { ...extra, amountMinor: 1000.1 },
    { ...extra, amountMinor: 500000 },
    { ...extra, id: catalog.denominations[0]!.id },
  ]) {
    expect(
      storefrontCatalog.safeParse({ ...catalog, denominations: [...catalog.denominations, d] })
        .success,
    ).toBe(false);
  }
  await expect(
    storefrontServer({
      catalog: controlled,
      allowed: () => true,
      start: async () => {},
      status: () => Promise.resolve(undefined),
      download: () => Promise.resolve(undefined),
    }),
  ).rejects.toThrow('OWNER_GATE_REQUIRED');
  const belowFloor = storefrontCatalog.parse({
    ...catalog,
    denominations: [
      ...catalog.denominations,
      { id: randomUUID(), amountMinor: 78999, currency: 'RUB' as const },
    ],
  });
  await expect(
    storefrontServer({
      catalog: belowFloor,
      allowed: () => true,
      start: async () => {},
      status: () => Promise.resolve(undefined),
      download: () => Promise.resolve(undefined),
    }),
  ).rejects.toThrow('OWNER_GATE_REQUIRED');
  const atFloor = storefrontCatalog.parse({
    ...catalog,
    denominations: [
      ...catalog.denominations,
      { id: randomUUID(), amountMinor: 79000, currency: 'RUB' as const },
    ],
  });
  const floorServer = await storefrontServer({
    catalog: atFloor,
    allowed: () => true,
    start: async () => {},
    status: () => Promise.resolve(undefined),
    download: () => Promise.resolve(undefined),
  });
  await floorServer.close();
});

it('keeps Alfa diagnostics in the private detail and still returns the ID when lookup fails', async () => {
  const tenantId = randomUUID(),
    orderId = randomUUID(),
    bankId = randomUUID();
  const row = {
    order_id: orderId,
    bank_id: bankId,
    total: 555555,
    payment_status: 'DECLINED',
    issuance_status: 'HOLD',
  };
  const pool = {
    connect: () =>
      Promise.resolve({ query: () => Promise.resolve({ rows: [row] }), release: () => {} }),
  } as unknown as Pool;
  const decline = vi.fn(() => Promise.resolve(-2007));
  const shop = storefront({
    config: {
      tenantId,
      shop: {},
      returnUrl: 'https://padlhub.su/giftcard/return',
      encryptionKey: randomBytes(32).toString('hex'),
      lookupKey: randomBytes(32).toString('hex'),
      route: {
        merchant: 'fixture',
        issuer: 'CLOUDKASSIR_DIRECT',
        bankFiscalization: 'DISABLED',
        evidenceSha: hash('test'),
        shortNamespaceFree: true,
        validUntil: '2099-01-01T00:00:00Z',
      },
    },
    pool,
    catalog,
    decline,
    checkoutKey: randomBytes(32),
    artwork: [],
    enabled: () => true,
    start: vi.fn(),
    mail: vi.fn(),
    render: vi.fn(),
  });
  const auth = { tenant: tenantId, actorRef: hash('actor') };
  const detail = { ...auth, action: 'detail', order: orderId };
  await expect(shop.registry({ ...detail, tenant: randomUUID() })).rejects.toThrow(
    'REGISTRY_SCOPE',
  );
  expect((await shop.registry({ ...auth, action: 'issued' })).items[0]).not.toHaveProperty('alfa');
  expect(decline).not.toHaveBeenCalled();
  expect((await shop.registry(detail)).items[0]?.alfa).toEqual({
    id: bankId,
    declined: true,
    code: -2007,
  });
  expect(decline).toHaveBeenCalledWith({
    action: 'decline',
    tenantId,
    orderId,
    bankId,
    amountMinor: row.total,
  });
  decline.mockRejectedValueOnce(Error('offline'));
  expect((await shop.registry(detail)).items[0]?.alfa).toEqual({
    id: bankId,
    declined: true,
    code: null,
  });
  row.payment_status = 'PAID';
  expect((await shop.registry(detail)).items[0]?.alfa).toEqual({
    id: bankId,
    declined: false,
    code: null,
  });
  expect(decline).toHaveBeenCalledTimes(2);
});

const host = process.env.GIFT04_TEST_SOCKET;
it.skipIf(!host).each(['both', 'same', 'legacy', 'partial', 'hundred', 'preset', 'floor'])(
  'Postgres: protected preview and PDF precede fiscal and SMTP completion (%s)',
  async (scenario) => {
    if (!host || !/^\/tmp\/gift04\.[a-zA-Z0-9]{8}$/.test(host)) throw Error('test socket');
    const opts = { host, port: 54904, user: 'gift04test', database: 'postgres', ssl: false };
    const admin = new Pool(opts);
    const database = 'store_' + randomBytes(5).toString('hex');
    const owner = new Pool({ ...opts, database });
    const pool = new Pool({ ...opts, database, user: 'gift06' });
    try {
      await admin.query('create database ' + database);
      await admin.query(
        "do $$ begin if not exists(select from pg_roles where rolname='gift06') then create role gift06 login noinherit; end if; end $$",
      );
      for (const file of [
        '../../deploy/gift04/schema',
        '../../deploy/gift04/issue-on-payment',
        'journal',
        'grants',
      ])
        await owner.query(readFileSync(new URL(file + '.sql', import.meta.url), 'utf8'));
      if (scenario === 'hundred' || scenario === 'preset' || scenario === 'floor') {
        const migration = readFileSync(new URL('control-100.sql', import.meta.url), 'utf8');
        await owner.query(
          migration.replace(
            "current_database() <> 'gift04'",
            "current_database() <> '" + database + "'",
          ),
        );
      }
      await owner.query(
        readFileSync(new URL('../../deploy/gift04/operator.sql', import.meta.url), 'utf8'),
      );
      await owner.query(
        "do $$ begin if not exists(select from pg_roles where rolname='giftoperator') then create role giftoperator; end if; end $$",
      );
      await owner.query(readFileSync(new URL('service.sql', import.meta.url), 'utf8'));
      for (let i = 0; i < 2; i++)
        await owner.query(readFileSync(new URL('analytics.sql', import.meta.url), 'utf8'));
      if (scenario === 'preset' || scenario === 'floor') {
        const upgrade = readFileSync(
          new URL('approved-prices.sql', import.meta.url),
          'utf8',
        ).replace("current_database() <> 'gift04'", "current_database() <> '" + database + "'");
        await owner.query(upgrade);
      }
      const inn = '0'.repeat(12);
      const config = configSchema.parse({
        tenantId: randomUUID(),
        inn,
        shop: {
          site: '1234567',
          publicIdSha: hash('fixture'),
          device: '123',
          reg: '345',
          fn: '456',
          registeredPlaceSha: hash('offline'),
          profile: { innSha: hash(inn) },
        },
        returnUrl: 'https://padlhub.su/giftcard/return',
        encryptionKey: randomBytes(32).toString('hex'),
        lookupKey: randomBytes(32).toString('hex'),
        route: {
          merchant: 'ffc',
          issuer: 'CLOUDKASSIR_DIRECT',
          bankFiscalization: 'DISABLED',
          evidenceSha: hash('offline'),
          shortNamespaceFree: true,
          validUntil: '2099-01-01T00:00:00Z',
        },
      });
      const hundred = { id: randomUUID(), amountMinor: 10000, currency: 'RUB' as const };
      const activeCatalog =
        scenario === 'hundred'
          ? { ...catalog, denominations: [hundred, ...catalog.denominations] }
          : catalog;
      const published = {
        ...catalog,
        id: randomUUID(),
        denominations: [{ id: randomUUID(), amountMinor: 1000, currency: 'RUB' as const }],
      };
      const amount =
          scenario === 'hundred'
            ? 10000
            : scenario === 'preset'
              ? 1000
              : scenario === 'floor'
                ? 79000
                : order.customAmountMinor,
        bankId = randomUUID();
      let number = '';
      const fiscal = vi.fn(() => Promise.reject(Error('offline')));
      const worker = sales(
        owner,
        config,
        async (method, fields) => {
          await new Promise((resolve) => setImmediate(resolve));
          if (method === 'register.do') {
            number = fields.get('orderNumber')!;
            return {
              orderId: bankId,
              formUrl: 'https://pay.alfabank.ru/payment/merchants/ffc/pay.html?mdOrder=' + bankId,
            };
          }
          return {
            errorCode: 0,
            orderId: bankId,
            orderNumber: number,
            orderStatus: 2,
            actionCode: 0,
            amount,
            currency: 643,
            paymentAmountInfo: {
              paymentState: 'DEPOSITED',
              depositedAmount: amount,
              refundedAmount: 0,
            },
          };
        },
        fiscal,
        randomUUID(),
      );
      const image = await sharp({
        create: { width: 842, height: 542, channels: 3, background: '#131368' },
      })
        .png()
        .toBuffer();
      const artwork = [
        { id: order.designId, x: 5, y: 87, sha: createHash('sha256').update(image).digest('hex') },
      ];
      const checkoutKey = randomBytes(32);
      const render = vi.fn(
        await makeRenderer(
          {
            catalog: scenario === 'preset' ? published : activeCatalog,
            artwork,
            checkoutKey: checkoutKey.toString('hex'),
            validityDays: 365,
            validityStart: 'ISSUE',
            activationDeadlineDays: null,
          },
          () => image,
        ),
      );
      const id = randomUUID(),
        cookie = randomBytes(32).toString('base64url'),
        buyer = hash(cookie);
      const mail = vi.fn(
        async (
          _id: string,
          address: string,
          pdf: Buffer,
          greeting: string,
          code: string,
          picture: Buffer,
          sixMonths: boolean,
        ) => {
          expect(sixMonths).toBe(true);
          expect(greeting).toBe(order.message);
          expect(code).toBe(render.mock.calls[0]![2]);
          expect((await sharp(picture).metadata()).format).toBe('jpeg');
          expect(await shop.download(id, buyer)).toEqual(pdf);
          expect(await shop.status(id, buyer, true)).toMatchObject({
            status: 'READY',
            receipt: 'PENDING',
            delivery: 'PENDING',
          });
          return scenario !== 'partial' || address !== order.recipientEmail;
        },
      );
      const retry = scenario === 'preset' || scenario === 'hundred';
      let visible = scenario === 'preset' ? published : activeCatalog;
      const send = vi.fn((command: unknown) => worker.start(command));
      if (retry) send.mockResolvedValueOnce(null);
      const shop = storefront({
        config,
        pool,
        start: send,
        catalog: activeCatalog,
        ...(retry
          ? {
              published: () => visible,
              historical: () => ({ catalog: scenario === 'preset' ? published : catalog, artwork }),
            }
          : {}),
        artwork,
        checkoutKey,
        render,
        mail,
        enabled: () => true,
      });
      const report = { action: 'analytics', tenant: config.tenantId, actorRef: 'b'.repeat(64) };
      const visit = hash(randomUUID());
      await Promise.all([
        shop.opened!(visit, catalog.designs[0]!),
        shop.opened!(visit, catalog.designs[0]!),
      ]);
      await shop.opened!(hash(randomUUID()), catalog.designs[0]!);
      expect((await shop.analytics(report)).rows).toMatchObject([
        { openings: 2, convertedOpenings: 0, purchases: 0 },
      ]);
      await shop.start({
        openingHash: visit,
        id,
        amount,
        owner: buyer,
        operation: randomUUID(),
        order: storefrontOrder.parse({
          ...order,
          ...(scenario === 'preset'
            ? {
                catalogId: published.id,
                customAmountMinor: undefined,
                denominationId: published.denominations[0]!.id,
              }
            : {}),
          ...(scenario === 'hundred'
            ? { customAmountMinor: undefined, denominationId: hundred.id }
            : {}),
          ...(scenario === 'floor' ? { customAmountMinor: 79000 } : {}),
          sendToRecipient: scenario === 'legacy' ? undefined : true,
          recipientEmail:
            scenario === 'same' ? order.buyerEmail.toUpperCase() : order.recipientEmail,
        }),
      });
      if (retry) {
        const prior = visible;
        visible = { ...catalog, id: randomUUID() };
        await owner.query(
          "update gift06.checkout set dispatch_at=clock_timestamp()-interval '1 second'",
        );
        await shop.recover();
        await shop.recover();
        expect(send).toHaveBeenCalledTimes(2);
        expect(send.mock.calls[0]).toEqual(send.mock.calls[1]);
        expect(send.mock.calls[1]![0]).toMatchObject({
          amountMinor: amount,
          fixedDenominationId: scenario === 'preset' ? published.denominations[0]!.id : hundred.id,
        });
        visible = prior;
      }
      expect(await shop.deliver()).toBe('IDLE');
      expect(await worker.tick()).toBe('CERTIFICATE_ISSUED');
      expect(fiscal).not.toHaveBeenCalled();
      if (scenario === 'hundred') expect(await worker.tick()).toBe('KKT_UNAVAILABLE');
      expect(await shop.status(id, buyer, true)).toMatchObject({ status: 'PAID' });
      const outcome = scenario === 'partial' ? 'UNKNOWN' : 'SENT';
      expect((await Promise.all([shop.deliver(), shop.deliver()])).sort()).toEqual([
        'IDLE',
        outcome,
      ]);
      expect(render).toHaveBeenCalledTimes(1);
      const stats = await shop.analytics(report);
      expect(stats.rows).toMatchObject([
        {
          orders: 1,
          issued: 1,
          openings: 2,
          purchases: 1,
          convertedOpenings: 1,
          revenueMinor: amount,
        },
      ]);
      expect(JSON.stringify(stats)).not.toMatch(/example.test|70000000000|owner_hash|PhuL02/);
      expect(
        (await shop.analytics({ ...report, from: '2001-01-01', through: '2001-01-01' })).rows,
      ).toHaveLength(0);
      await expect(shop.analytics({ ...report, tenant: randomUUID() })).rejects.toThrow(
        'REGISTRY_SCOPE',
      );
      await expect(
        shop.analytics({ ...report, from: '2026-02-31', through: '2026-03-01' }),
      ).rejects.toThrow();
      const both =
        scenario === 'both' ||
        scenario === 'partial' ||
        scenario === 'hundred' ||
        scenario === 'preset' ||
        scenario === 'floor';
      expect(mail.mock.calls.map((c) => c[1])).toEqual(
        both ? [order.buyerEmail, order.recipientEmail] : [order.buyerEmail],
      );
      expect(new Set(mail.mock.calls.map((c) => c[0])).size).toBe(mail.mock.calls.length);
      expect(await shop.deliver()).toBe('IDLE');
      const auth = { tenant: config.tenantId, actorRef: 'b'.repeat(64) };
      await expect(
        shop.registry({ ...auth, tenant: randomUUID(), action: 'issued' }),
      ).rejects.toThrow('REGISTRY_SCOPE');
      const list = await shop.registry({ ...auth, action: 'issued' });
      expect(list.items).toHaveLength(1);
      expect(JSON.stringify(list)).not.toContain('PhuL02');
      const item = list.items[0]!;
      expect(item).toMatchObject({
        buyer: order.senderName,
        buyerPhone: order.senderPhone,
        recipient: order.recipientName,
      });
      expect(item.targets).toEqual([
        { address: order.buyerEmail, status: 'SENT' },
        ...(both ? [{ address: order.recipientEmail, status: outcome }] : []),
      ]);
      expect(item.validUntil!.getTime() - item.issued!.getTime()).toBeLessThan(185 * 86400000);
      expect(
        (await shop.registry({ ...auth, action: 'issued', before: item.order })).items,
      ).toHaveLength(0);
      const detail = { ...auth, action: 'detail', order: item.order };
      expect((await shop.registry(detail)).items[0]).toMatchObject({
        code: render.mock.calls[0]![2],
        copy: mail.mock.calls[0]![2].toString('base64'),
      });
      if (scenario === 'both') {
        await owner.query(
          `insert into gift04.orders(tenant_id,order_id,amount_minor,profile_sha,sealed_email,created_at)
          select $1,gen_random_uuid(),500000,'sample','example','2026-12-17T21:00:00Z' from generate_series(1,105)`,
          [config.tenantId],
        );
        const nextDay = await shop.analytics({
          ...report,
          from: '2026-12-18',
          through: '2026-12-18',
        });
        expect(nextDay.rows.find((r) => r.designKey === '_legacy')).toMatchObject({
          orders: 105,
          purchases: 0,
        });
        const priorDay = await shop.analytics({
          ...report,
          from: '2026-12-17',
          through: '2026-12-17',
        });
        expect(priorDay.rows.some((r) => r.designKey === '_legacy')).toBe(false);
      }
      const api = await storefrontServer(shop);
      try {
        const url = '/giftcard/api/v1/orders/' + id;
        const headers = { cookie: '__Host-gift-buyer=' + cookie, accept: previewMediaType };
        const response = await api.inject({ url, headers });
        expect(response.statusCode).toBe(200);
        expect(response.headers['cache-control']).toContain('no-store');
        expect(response.body).not.toContain('example.test');
        expect(response.json()).toMatchObject({
          status: 'READY',
          preview: { id: order.designId, code: render.mock.calls[0]![2] },
          bothAddresses: both,
          delivery: outcome,
          receipt: 'PENDING',
        });
        const legacy = await api.inject({ url, headers: { cookie: headers.cookie } });
        expect(legacy.json()).toMatchObject({ status: 'PAID' });
        expect(legacy.body).not.toContain('PhuL02-');
        const pdf = await api.inject({ url: url + '/pdf', headers });
        expect(pdf.rawPayload).toEqual(mail.mock.calls[0]![2]);
        expect(pdf.rawPayload.subarray(0, 5).toString()).toBe('%PDF-');
        for (const suffix of ['', '/pdf']) {
          expect(
            (
              await api.inject({
                url: url + suffix,
                headers: {
                  ...headers,
                  cookie: '__Host-gift-buyer=' + randomBytes(32).toString('base64url'),
                },
              })
            ).statusCode,
          ).toBe(404);
        }
        await owner.query("update gift04.orders set checked_at=now()-interval '61 seconds'");
        expect(await shop.download(id, buyer)).toBeUndefined();
        expect((await shop.registry(detail)).items[0]).not.toHaveProperty('code');
        expect((await api.inject({ url, headers })).body).not.toContain('PhuL02-');
        await owner.query(
          "update gift04.orders set payment_status='REFUNDED',refunded_minor=amount_minor,issuance_status='HOLD' where payment_status='PAID'",
        );
        expect((await api.inject({ url, headers })).json()).toMatchObject({ status: 'HELD' });
        const refunded = (await shop.analytics(report)).rows;
        expect(refunded.find((r) => r.designKey === 'sample')).toMatchObject({
          orders: 1,
          openings: 2,
          purchases: 0,
          convertedOpenings: 0,
          refunds: amount,
        });
        expect(refunded.reduce((sum, r) => sum + r.orders, 0)).toBe(scenario === 'both' ? 106 : 1);
        const held = (await shop.registry(detail)).items[0];
        expect(held).not.toHaveProperty('copy');
        expect(held).not.toHaveProperty('code');
        expect((await api.inject({ url: url + '/pdf', headers })).statusCode).toBe(404);
      } finally {
        await api.close();
      }
    } finally {
      await Promise.all([admin.end(), owner.end(), pool.end()]);
    }
  },
  30000,
);
