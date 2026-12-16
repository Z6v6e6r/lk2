import { readFile } from 'node:fs/promises';

import { giftCertificateLegacyBitrixWebhookBaseSchema } from '@phub/config';
import { importPKCS8, SignJWT } from 'jose';
import { z } from 'zod';

import { normalizeGiftPhone } from '../../../../packages/gift-certificates/src/verification.js';

const sheetTabs = ['1-3k', '5k', '5k old', '6k', '10k', '15k', '20k', '30k', '50k', 'Кастомные'];
const tokenUrl = 'https://oauth2.googleapis.com/token';
const googleScope = 'https://www.googleapis.com/auth/spreadsheets.readonly';
const maxMatches = 10;

const sheetResponse = z.object({
  valueRanges: z.array(
    z.object({
      values: z.array(z.array(z.union([z.string(), z.number(), z.boolean()]))).optional(),
    }),
  ),
});
const serviceAccount = z.object({
  client_email: z.string().email(),
  private_key: z.string(),
});
const accessToken = z.object({
  access_token: z.string().min(1),
  expires_in: z.number().int().positive(),
});
const crmId = z
  .union([z.string(), z.number()])
  .transform(String)
  .pipe(z.string().regex(/^[1-9]\d{0,14}$/));
const verificationDeal = z.looseObject({
  ID: crmId,
  CONTACT_ID: z.unknown(),
  CATEGORY_ID: z.union([z.number(), z.string()]).transform(String),
  CURRENCY_ID: z.literal('RUB'),
  OPPORTUNITY: z.string().regex(/^\d{1,7}(?:\.\d{1,2})?$/),
});
const deal = verificationDeal.extend({
  UF_CRM_1738166394332: z.unknown(),
});
const contact = z.object({
  ID: crmId,
  PHONE: z.array(z.object({ VALUE: z.string().max(80) })).optional(),
  EMAIL: z.array(z.object({ VALUE: z.string().max(320) })).optional(),
});

export interface LegacyGiftCertificate {
  readonly certificateNumber: null;
  readonly amountMinor: number;
  readonly buyerEmail: string | null;
  readonly buyerPhone: string | null;
  readonly recipientEmail: string | null;
  readonly validUntil: null;
  readonly activationDeadlineAt: null;
  readonly validityDays: null;
  readonly status: 'LEGACY_MARK_RECORDED' | 'LEGACY_MARK_MISSING';
}

export type VerificationQuery = { code: string } | { phone: string };
export const legacyFields = z.strictObject({
  issuedAt: z
    .string()
    .regex(/^UF_CRM_[A-Z0-9_]+$/)
    .optional(),
  paid: z
    .string()
    .regex(/^UF_CRM_[A-Z0-9_]+$/)
    .optional(),
  activated: z
    .string()
    .regex(/^UF_CRM_[A-Z0-9_]+$/)
    .optional(),
  refunded: z
    .string()
    .regex(/^UF_CRM_[A-Z0-9_]+$/)
    .optional(),
  bound: z
    .string()
    .regex(/^UF_CRM_[A-Z0-9_]+$/)
    .optional(),
});

function flag(value: unknown, yes: string, no: string) {
  if (value === 'Y' || value === '1' || value === true || value === 1) return yes;
  if (value === 'N' || value === '0' || value === false || value === 0) return no;
  return 'UNKNOWN';
}

export interface LegacyGiftCertificateSource {
  lookup(tenantId: string, code: string): Promise<readonly LegacyGiftCertificate[] | null>;
}

function isPresent(value: string | number | boolean | undefined): boolean {
  return value !== undefined && String(value).trim() !== '';
}

function email(value: unknown): string | null {
  const parsed = z.string().trim().max(320).email().safeParse(value);
  return parsed.success ? parsed.data : null;
}

async function json(response: Response, maxBytes: number): Promise<unknown> {
  if (!response.ok || !response.body) throw new Error('LEGACY_GIFT_SOURCE_UNAVAILABLE');
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > maxBytes) {
        await reader.cancel();
        throw new Error('LEGACY_GIFT_SOURCE_RESPONSE_TOO_LARGE');
      }
      chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
  } finally {
    reader.releaseLock();
  }
}

export function createLegacyGiftCertificateSource(options: {
  readonly tenantId: string;
  readonly spreadsheetId: string;
  readonly serviceAccountFile: string;
  readonly bitrixWebhookBase: string;
  readonly bitrixCategoryIds: readonly string[];
  readonly fields?: z.infer<typeof legacyFields>;
  readonly fetch?: typeof fetch;
  readonly loadServiceAccount?: () => Promise<unknown>;
  readonly onUnavailable?: () => void;
}) {
  const request = options.fetch ?? fetch;
  const bitrixBase = new URL(
    giftCertificateLegacyBitrixWebhookBaseSchema.parse(options.bitrixWebhookBase),
  );
  const sheetUrl = new URL(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(options.spreadsheetId)}/values:batchGet`,
  );
  const loadAccount =
    options.loadServiceAccount ??
    (async () => JSON.parse(await readFile(options.serviceAccountFile, 'utf8')) as unknown);
  let token: { value: string; validUntil: number } | undefined;
  let tokenRefresh: Promise<string> | undefined;
  let retryAfter = 0;

  for (const tab of sheetTabs) sheetUrl.searchParams.append('ranges', `'${tab}'!A1:F`);
  sheetUrl.searchParams.set('valueRenderOption', 'UNFORMATTED_VALUE');
  sheetUrl.searchParams.set('fields', 'valueRanges(values)');

  async function refreshToken(): Promise<string> {
    const account = serviceAccount.parse(await loadAccount());
    const assertion = await new SignJWT({ scope: googleScope })
      .setProtectedHeader({ alg: 'RS256' })
      .setIssuer(account.client_email)
      .setAudience(tokenUrl)
      .setIssuedAt()
      .setExpirationTime('5m')
      .sign(await importPKCS8(account.private_key, 'RS256'));
    const response = await request(tokenUrl, {
      method: 'POST',
      body: new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
        assertion,
      }),
      redirect: 'error',
      signal: AbortSignal.timeout(3500),
    });
    const result = accessToken.parse(await json(response, 16_384));
    token = {
      value: result.access_token,
      validUntil: Date.now() + (result.expires_in - 30) * 1000,
    };
    return result.access_token;
  }

  async function googleToken(): Promise<string> {
    if (token && token.validUntil > Date.now()) return token.value;
    tokenRefresh ??= refreshToken().finally(() => {
      tokenRefresh = undefined;
    });
    return tokenRefresh;
  }

  async function bitrix(method: 'crm.deal.get' | 'crm.contact.get', id: string): Promise<unknown> {
    const url = new URL(method, bitrixBase);
    url.searchParams.set('id', id);
    const response = await request(url, { redirect: 'error', signal: AbortSignal.timeout(3000) });
    return z
      .object({ result: z.unknown().refine((value) => value != null) })
      .parse(await json(response, 128_000)).result;
  }

  async function registry(url = sheetUrl, expected = sheetTabs.length) {
    const response = await request(url, {
      headers: { Authorization: `Bearer ${await googleToken()}` },
      redirect: 'error',
      signal: AbortSignal.timeout(4000),
    });
    if (response.status === 401) token = undefined;
    const ranges = sheetResponse.parse(await json(response, 3_000_000)).valueRanges;
    if (ranges.length !== expected) throw new Error('LEGACY_GIFT_REGISTRY_INCOMPLETE');

    return ranges;
  }

  // Verify exact contact membership again after Bitrix's fuzzy duplicate search.
  async function buyerDeals(phone: string) {
    async function search(method: 'crm.duplicate.findbycomm' | 'crm.deal.list', payload: object) {
      const result = await request(new URL(method, bitrixBase), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        redirect: 'error',
        signal: AbortSignal.timeout(3000),
      });
      return z
        .object({ result: z.unknown(), next: z.never().optional() })
        .parse(await json(result, 128000)).result;
    }
    const matches = await search('crm.duplicate.findbycomm', {
      entity_type: 'CONTACT',
      type: 'PHONE',
      values: [phone],
    });
    if (Array.isArray(matches) && matches.length === 0) return new Map<string, string>();
    const contacts =
      z.object({ CONTACT: z.array(crmId).max(5).optional() }).parse(matches).CONTACT ?? [];
    const orders = new Map<string, string>();
    await Promise.all(
      contacts.map(async (id) => {
        const buyer = contact.parse(await bitrix('crm.contact.get', id));
        if (buyer.ID !== id || !buyer.PHONE?.some((p) => normalizeGiftPhone(p.VALUE) === phone))
          return;
        const deals = await search('crm.deal.list', {
          filter: { '=CONTACT_ID': id, '@CATEGORY_ID': options.bitrixCategoryIds },
          select: ['ID', 'CONTACT_ID', 'CATEGORY_ID'],
        });
        for (const row of z
          .array(
            z.object({
              ID: crmId,
              CONTACT_ID: crmId,
              CATEGORY_ID: z.union([z.string(), z.number()]),
            }),
          )
          .max(50)
          .parse(deals)) {
          if (row.CONTACT_ID === id && options.bitrixCategoryIds.includes(String(row.CATEGORY_ID)))
            orders.set(row.ID, id);
        }
      }),
    );
    return orders;
  }

  async function guarded<T>(tenant: string, read: () => Promise<T>): Promise<T | null> {
    if (tenant !== options.tenantId || Date.now() < retryAfter) return null;
    try {
      return await read();
    } catch {
      retryAfter = Date.now() + 15_000;
      options.onUnavailable?.();
      return null;
    }
  }

  return {
    // Includes unassigned stock. The legacy producer must reserve the entire new namespace.
    async shortNamespaceFree(tenant: string) {
      return guarded(tenant, async () => {
        const metadata = new URL(sheetUrl);
        metadata.pathname = metadata.pathname.replace('/values:batchGet', '');
        metadata.search = '?fields=sheets(properties(title))';
        const response = await request(metadata, {
          headers: { Authorization: `Bearer ${await googleToken()}` },
          redirect: 'error',
          signal: AbortSignal.timeout(3000),
        });
        if (response.status === 401) token = undefined;
        const titles = z
          .object({
            sheets: z
              .array(z.object({ properties: z.object({ title: z.string().min(1) }) }))
              .max(64),
          })
          .parse(await json(response, 64000))
          .sheets.map((s) => s.properties.title);
        if (!sheetTabs.every((t) => titles.includes(t)) || new Set(titles).size !== titles.length)
          throw new Error('LEGACY_GIFT_REGISTRY_INCOMPLETE');
        // Scan only the code column, including unused stock and non-monetary tabs.
        const stock = new URL(sheetUrl);
        stock.searchParams.delete('ranges');
        for (const t of titles)
          stock.searchParams.append('ranges', `'${t.replaceAll("'", "''")}'!B1:B`);
        const ranges = await registry(stock, titles.length);
        return ranges.every(({ values = [] }, i) => {
          const numbers = values.map(([value]) => String(value ?? '').trim()).filter(Boolean);
          if (
            sheetTabs.includes(titles[i] ?? '') &&
            !numbers.some((n) => /^[a-z0-9][a-z0-9*_.!@#$%^&()-]{4,39}$/i.test(n))
          )
            return false;
          return !numbers.some((number) => /^PHUL02-[A-Z0-9]{6}$/i.test(number));
        });
      });
    },
    async verify(tenant: string, query: VerificationQuery) {
      return guarded(tenant, async () => {
        const [ranges, buyers] = await Promise.all([
          registry(),
          'phone' in query ? buyerDeals(query.phone) : Promise.resolve(new Map<string, string>()),
        ]);
        const codes = new Map<string, string>();
        const found = new Map<string, { id: string; marked: boolean; direct: boolean }>();
        for (const { values = [] } of ranges) {
          for (const [, number, order, client, phone, credited] of values) {
            const id = crmId.safeParse(order).data;
            if (!id || !isPresent(number)) continue;
            const code = String(number).trim().toUpperCase();
            if (codes.has(id) && codes.get(id) !== code) codes.set(id, '');
            else codes.set(id, code);
            const direct =
              'code' in query ? code === query.code : normalizeGiftPhone(phone) === query.phone;
            if (!direct && !buyers.has(id)) continue;
            const key = id + '|' + code;
            const prev = found.get(key);
            found.set(key, {
              id,
              marked: prev?.marked || [client, phone, credited].some(isPresent),
              direct: direct || !!prev?.direct,
            });
            if (found.size > maxMatches) throw new Error('AMBIGUOUS');
          }
        }
        if ([...found.values()].some(({ id }) => !codes.get(id)))
          throw new Error('AMBIGUOUS_NOMINAL');
        const fields = options.fields ?? {};
        return Promise.all(
          [...found.values()].map(async ({ id, marked, direct }) => {
            const purchase = verificationDeal.parse(await bitrix('crm.deal.get', id));
            const amountMinor = Math.round(Number(purchase.OPPORTUNITY) * 100);
            if (
              purchase.ID !== id ||
              !options.bitrixCategoryIds.includes(purchase.CATEGORY_ID) ||
              amountMinor <= 0 ||
              (!direct && crmId.safeParse(purchase.CONTACT_ID).data !== buyers.get(id))
            )
              throw new Error('MISMATCH');
            const field = (name: keyof typeof fields) =>
              fields[name] ? purchase[fields[name]] : undefined;
            const issued = z.iso.datetime({ offset: true }).safeParse(field('issuedAt')).data;
            return {
              source: 'BITRIX',
              certificateNumber: null,
              amountMinor,
              currency: 'RUB',
              issuedAt: issued ? new Date(issued).toISOString() : null,
              paymentStatus: flag(field('paid'), 'PAID', 'UNPAID'),
              activationStatus: flag(field('activated'), 'ACTIVATED', 'NOT_ACTIVATED'),
              refundStatus: flag(field('refunded'), 'REFUNDED', 'NONE'),
              bindingStatus: flag(field('bound'), 'BOUND', 'UNBOUND'),
              status: marked ? 'LEGACY_MARK_RECORDED' : 'LEGACY_MARK_MISSING',
            };
          }),
        );
      });
    },
    async lookup(tenantId: string, code: string) {
      return guarded(tenantId, async () => {
        const ranges = await registry();
        const orders = new Map<string, boolean>();
        for (const { values = [] } of ranges) {
          // Legacy issuance assigns the code in column B to the Bitrix deal written in column C.
          // Empty column C is unused stock. The configured CRM funnel scopes contact enrichment.
          for (const [, number, order, client, phone, creditedAmount] of values) {
            if (typeof number !== 'string' || number.trim().toUpperCase() !== code) continue;
            const orderId = crmId.safeParse(order);
            if (!orderId.success) continue;
            const hasMark = [client, phone, creditedAmount].some(isPresent);
            orders.set(orderId.data, (orders.get(orderId.data) ?? false) || hasMark);
          }
        }
        if (orders.size > maxMatches) throw new Error('LEGACY_GIFT_LOOKUP_TOO_MANY_MATCHES');

        return await Promise.all(
          [...orders].map(async ([orderId, marked]): Promise<LegacyGiftCertificate> => {
            const purchase = deal.parse(await bitrix('crm.deal.get', orderId));
            const amountMinor = Math.round(Number(purchase.OPPORTUNITY) * 100);
            if (
              purchase.ID !== orderId ||
              !options.bitrixCategoryIds.includes(purchase.CATEGORY_ID) ||
              amountMinor <= 0
            ) {
              throw new Error('LEGACY_GIFT_DEAL_MISMATCH');
            }
            const contactId = crmId.safeParse(purchase.CONTACT_ID).data;
            const buyer = contactId
              ? contact.parse(await bitrix('crm.contact.get', contactId))
              : null;
            if (buyer && buyer.ID !== contactId) throw new Error('LEGACY_GIFT_CONTACT_MISMATCH');
            return {
              certificateNumber: null,
              amountMinor,
              buyerPhone: (buyer && buyer.PHONE?.[0]?.VALUE) || null,
              buyerEmail: buyer ? email(buyer.EMAIL?.[0]?.VALUE) : null,
              recipientEmail: email(purchase.UF_CRM_1738166394332),
              validUntil: null,
              activationDeadlineAt: null,
              validityDays: null,
              status: marked ? 'LEGACY_MARK_RECORDED' : 'LEGACY_MARK_MISSING',
            };
          }),
        );
      });
    },
  };
}
