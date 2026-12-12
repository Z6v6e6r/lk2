import { readFile } from 'node:fs/promises';

import { giftCertificateLegacyBitrixWebhookBaseSchema } from '@phub/config';
import { importPKCS8, SignJWT } from 'jose';
import { z } from 'zod';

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
const deal = z.object({
  ID: crmId,
  CONTACT_ID: z.unknown(),
  CATEGORY_ID: z.union([z.number(), z.string()]).transform(String),
  CURRENCY_ID: z.literal('RUB'),
  OPPORTUNITY: z.string().regex(/^\d{1,7}(?:\.\d{1,2})?$/),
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

export interface LegacyGiftCertificateSource {
  readonly tenantId: string;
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
  readonly fetch?: typeof fetch;
  readonly loadServiceAccount?: () => Promise<unknown>;
  readonly onUnavailable?: () => void;
}): LegacyGiftCertificateSource {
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

  return {
    tenantId: options.tenantId,
    async lookup(tenantId, code) {
      if (tenantId !== options.tenantId || Date.now() < retryAfter) return null;
      try {
        const response = await request(sheetUrl, {
          headers: { Authorization: `Bearer ${await googleToken()}` },
          redirect: 'error',
          signal: AbortSignal.timeout(4000),
        });
        if (response.status === 401) token = undefined;
        const ranges = sheetResponse.parse(await json(response, 3_000_000)).valueRanges;
        if (ranges.length !== sheetTabs.length) throw new Error('LEGACY_GIFT_REGISTRY_INCOMPLETE');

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
      } catch {
        retryAfter = Date.now() + 15_000;
        options.onUnavailable?.();
        return null;
      }
    },
  };
}
