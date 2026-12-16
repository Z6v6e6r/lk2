import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { it, expect, vi } from 'vitest';
import { publications, validateSource, activeSale } from './catalog.js';
import { publisher } from './publish.js';
import { storefrontServer } from './server.js';
import { makeRenderer } from './runtime.js';
import type { Sale } from './checkout.js';

const docs = {
  seller: 'Клуб',
  offerUrl: 'https://padlhub.ru/docs',
  privacyUrl: 'https://padlhub.ru/privacy',
  offerVersion: '1',
  privacyVersion: '2',
};
const sample = (n: number) => ({
  id: randomUUID(),
  title: 'Каталог ' + n,
  catalogNumber: n,
  publishedAt: new Date().toISOString(),
  availableFrom: null,
  availableTo: null,
  flowSteps: ['DESIGN', 'DENOMINATION', 'REVIEW'],
  policy: {
    validityStart: 'ISSUE',
    validityDays: 365,
    activationDeadlineDays: null,
    scheduledDeliveryEnabled: false,
    emailAttachmentEnabled: true,
  },
  designs: [
    {
      id: randomUUID(),
      key: 'winter',
      audience: 'UNIVERSAL',
      title: 'Зима',
      description: null,
      imageUrl: '/public/api/v1/local-padel/gift-certificate-media/' + randomUUID(),
      alt: 'Снег',
      codeXPercent: 5,
      codeYPercent: 90,
      amountXPercent: 44,
      amountYPercent: 90,
      active: true,
      sortOrder: 1,
    },
  ],
  denominations: [
    { id: randomUUID(), amountMinor: 750000 + n, currency: 'RUB', active: true, sortOrder: 1 },
  ],
});
it('rejects inactive, external and below-floor CUP entries', () => {
  const s = sample(1);
  for (const d of [
    { ...s.designs[0], active: false },
    { ...s.designs[0], imageUrl: 'https://example.test/asset' },
  ])
    expect(() => validateSource({ ...s, designs: [d] })).toThrow();
  expect(() =>
    validateSource({ ...s, denominations: [{ ...s.denominations[0], amountMinor: 10000 }] }),
  ).toThrow();
});
it('publishes atomically, rejects stale checkout and preserves the purchased design across restarts', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cup-catalog-'));
  const first = sample(1),
    second = sample(2);
  first.designs[0]!.alt = 'Тестовый сертификат с рисунком корта';
  let src: typeof first | null = first;
  const webp = await sharp({ create: { width: 640, height: 400, channels: 3, background: 'navy' } })
    .webp()
    .toBuffer();
  let bad = false;
  const update = publisher(dir, (url, init) => {
    if (typeof url !== 'string') throw Error('URL');
    expect(init?.redirect).toBe('error');
    if (url.endsWith('/gift-certificate-catalog'))
      return Promise.resolve(src ? Response.json(src) : new Response(null, { status: 404 }));
    expect(url).toMatch(/^http:\/\/127\.0\.0\.1:15574\/giftcard-preview\/public\//);
    return Promise.resolve(
      new Response(bad ? 'bad' : new Uint8Array(webp), {
        headers: { 'content-type': 'image/webp' },
      }),
    );
  });
  const feed = publications(dir, docs);
  try {
    expect(feed.current()).toBeUndefined();
    expect(await update()).toBe(first.id);
    const original = feed.current()!;
    expect(original.catalog.title).toBe(first.title);
    expect(original.catalog.designs[0]!.alt).toBe(first.designs[0]!.title);
    const fixed = { id: randomUUID(), amountMinor: 10000, currency: 'RUB' as const };
    const base = {
      ...original.catalog,
      id: randomUUID(),
      denominations: [fixed, ...original.catalog.denominations],
    };
    expect(activeSale(original.catalog, original.catalog, true)).toBeUndefined();
    expect(activeSale(original.catalog, base, true)?.denominations).toEqual(base.denominations);
    expect(activeSale(original.catalog, base, false)).toEqual(original.catalog);
    expect(feed.current(Date.now() + 61000)).toBeUndefined();
    const start = vi.fn<(sale: Sale) => Promise<void>>().mockResolvedValue(undefined);
    const app = await storefrontServer({
      catalog: original.catalog,
      allowed: () => true,
      published: () => feed.current()?.catalog,
      artwork: feed.artwork,
      start,
      status: (id) =>
        Promise.resolve({
          id,
          amountMinor: src!.denominations[0]!.amountMinor,
          currency: 'RUB',
          status: 'PAID',
          receipt: 'PENDING',
        }),
      download: () => Promise.resolve(undefined),
    });
    try {
      const url = '/giftcard/api/v1';
      const cookie = String(
        (await app.inject({ url: url + '/catalog' })).headers['set-cookie'],
      ).split(';')[0]!;
      const post = (c: typeof first) =>
        app.inject({
          method: 'POST',
          url: url + '/orders',
          headers: { cookie, origin: 'https://padlhub.su', 'idempotency-key': randomUUID() },
          payload: {
            orderId: randomUUID(),
            order: {
              catalogId: c.id,
              designId: c.designs[0]!.id,
              denominationId: c.denominations[0]!.id,
              documents: docs,
              buyerEmail: 'one@example.test',
              recipientEmail: 'two@example.test',
              senderName: 'Имя',
              recipientName: 'Имя',
              senderPhone: '+70000000000',
              message: '',
              publicOfferAccepted: true,
              personalDataPolicyAccepted: true,
            },
          },
        });
      expect((await post(first)).statusCode).toBe(200);
      const sale = start.mock.calls[0]![0];
      expect(sale.amount).toBe(750001);
      src = second;
      bad = true;
      await expect(update()).rejects.toThrow();
      expect(feed.current()?.catalog.id).toBe(first.id);
      bad = false;
      await update();
      expect((await post(first)).statusCode).toBe(422);
      expect((await post(second)).statusCode).toBe(200);
      expect(
        (await app.inject({ url: '/giftcard/artwork/' + first.designs[0]!.id })).statusCode,
      ).toBe(404);
      expect(
        (await app.inject({ url: '/giftcard/artwork/' + second.designs[0]!.id })).rawPayload,
      ).toEqual(webp);
      const pinned = publications(dir, docs).historical(sale.order.catalogId);
      expect(pinned.catalog.id).toBe(first.id);
      const render = await makeRenderer({ ...pinned, checkoutKey: '0'.repeat(64) }, () => webp);
      expect((await render(sale, 'EXAMPLE', 'PhuL02-ABCDEF')).subarray(0, 5).toString()).toBe(
        '%PDF-',
      );
      writeFileSync(join(dir, second.id, second.designs[0]!.id + '.webp'), 'broken');
      await expect(update()).rejects.toThrow('IMAGE_CHANGED');
      expect((await post(second)).statusCode).toBe(503);
      expect(start).toHaveBeenCalledTimes(2);
      src = null;
      await update();
      expect(feed.current()).toBeUndefined();
      expect((await app.inject({ url: url + '/catalog' })).statusCode).toBe(503);
      expect(feed.historical(first.id)).toEqual(original);
    } finally {
      await app.close();
    }
  } finally {
    rmSync(dir, { recursive: true });
  }
});
