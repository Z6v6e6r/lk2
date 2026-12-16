import { randomBytes, randomUUID, createHmac } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import {
  parseGiftAmount,
  storefrontAmounts,
  storefrontCatalog,
  storefrontOrder,
  storefrontStatus,
} from '../../packages/gift-certificates/src/storefront.js';
import { storefrontServer } from './server.js';
import { hash, type Sale } from './checkout.js';
import { message, signedRequest } from './runtime.js';

import { giftMailCampaign } from '../../packages/gift-certificates/src/mailCampaign.js';

it('accepts only campaign fragments on the initial gift storefront', () => {
  const link =
    'https://padlhub.su/giftcard/#utm_source=unisender&utm_medium=email&utm_campaign=ph_202612_gifts&utm_content=gift_cup';
  expect(giftMailCampaign(new URL(link))).toBe('ph_202612_gifts');
  for (const bad of [
    link + '&utm_medium=email',
    link.replace('gift_cup', 'gift_bitrix'),
    link.replace('gifts', 'customer1'),
    link.replace('#', '?orderId=x#'),
    link.replace('.su', '.ru'),
  ])
    expect(giftMailCampaign(new URL(bad))).toBeUndefined();
});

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
  expect(['5000', '5000.01', '5123,45', '1000000'].map(parseGiftAmount)).toEqual([
    500000, 500001, 512345, 100000000,
  ]);
  for (const value of ['4999.99', '1e4', '-5000', '5000.001', '1000000.01', '10', ''])
    expect(parseGiftAmount(value)).toBeUndefined();
  expect(
    storefrontCatalog.safeParse({ ...catalog, denominations: catalog.denominations.slice(1) })
      .success,
  ).toBe(false);
  for (const change of [
    { senderPhone: '+7000' },
    { senderName: ' ' },
    { recipientName: '1' },
    { recipientEmail: 'a@' },
    { buyerEmail: 'x' },
    { publicOfferAccepted: false },
    { personalDataPolicyAccepted: false },
    { customAmountMinor: 1000 },
    { customAmountMinor: 500000.1 },
    { denominationId: randomUUID() },
    { provider: 'ALFA_TEST' },
  ])
    expect(storefrontOrder.safeParse({ ...order, ...change }).success).toBe(false);
});
it('pins exact Alfa forms, receipt proof and private mail envelope', () => {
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
  ).toBe(false);
  const key = randomBytes(32);
  const signed = signedRequest({ sample: true }, key);
  expect(signed.headers['X-Gift-Signature']).toBe(
    createHmac('sha256', key)
      .update(signed.headers['X-Gift-Time'] + '.' + signed.body)
      .digest('base64'),
  );
  const mail = message('from@example.test', orderId, order.buyerEmail, Buffer.from('demo'), '');
  expect(mail.envelope.to).toEqual([order.buyerEmail]);
  expect(mail.attachments[0]?.contentType).toBe('application/pdf');
});
it('prices all six options server-side, fails closed, keeps owned reads in drain mode', async () => {
  let active = true;
  const rows = new Map<string, Sale>();
  const start = vi.fn((row: Sale) => {
    rows.set(row.id, row);
    return Promise.resolve();
  });
  const app = await storefrontServer({
    catalog,
    allowed: () => active,
    start,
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
    expect((await post({ orderId, order })).statusCode).toBe(200);
    expect(rows.get(orderId)?.campaign).toBeUndefined();
    for (const campaign of ['ph_202612_gifts', 'ph_202613_gifts', { url: 'invalid' }]) {
      const other = randomUUID();
      expect((await post({ orderId: other, order, campaign })).statusCode).toBe(200);
      expect(rows.get(other)?.campaign).toBe(campaign === 'ph_202612_gifts' ? campaign : undefined);
      expect(rows.get(other)?.amount).toBe(order.customAmountMinor);
    }
    expect(rows.get(orderId)?.owner).toBe(hash(cookie.split('=')[1]!));
    for (const patch of [
      { customAmountMinor: 1 },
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
    expect(start).toHaveBeenCalledTimes(10);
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

it('allows exactly one additional private preset without changing custom input or accepting bad prices', async () => {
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
    { ...extra, amountMinor: 1000 },
    { ...extra, amountMinor: 10001 },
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
});
