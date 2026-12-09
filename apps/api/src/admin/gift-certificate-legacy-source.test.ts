import { generateKeyPairSync } from 'node:crypto';

import { decodeJwt } from 'jose';
import { describe, expect, it, vi } from 'vitest';

import { createLegacyGiftCertificateSource } from './gift-certificate-legacy-source.js';

const tenantId = '11111111-1111-4111-8111-111111111111';
const code = 'DEMO-OLD-ABC';
const privateKey = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({
  type: 'pkcs8',
  format: 'pem',
});

function fetchUrl(input: Parameters<typeof fetch>[0]): URL {
  if (input instanceof URL) return input;
  return new URL(typeof input === 'string' ? input : input.url);
}

function respond(body: unknown, status = 200): Promise<Response> {
  return Promise.resolve(Response.json(body, { status }));
}

function setup(sheetStatus = 200, category = '9') {
  const fetchRequest = vi.fn<typeof fetch>((input, init) => {
    const url = fetchUrl(input);
    if (url.hostname === 'oauth2.googleapis.com') {
      const assertion = (init?.body as URLSearchParams).get('assertion') as string;
      expect(decodeJwt(assertion).scope).toBe(
        'https://www.googleapis.com/auth/spreadsheets.readonly',
      );
      return respond({ access_token: 'synthetic-oauth-token', expires_in: 3600 });
    }
    if (url.hostname === 'sheets.googleapis.com') {
      expect(url.searchParams.getAll('ranges')).toHaveLength(10);
      expect(init?.headers).toEqual({ Authorization: 'Bearer synthetic-oauth-token' });
      return respond(
        {
          valueRanges: [
            {
              values: [
                [1, code, 11],
                [2, code, 12],
                [3, code],
                [4, code + '-OTHER', 13],
              ],
            },
            { values: [[1, code.toLowerCase(), 11, 'test-user', '', 7500]] },
            ...Array.from({ length: 8 }, () => ({})),
          ],
        },
        sheetStatus,
      );
    }
    const id = url.searchParams.get('id');
    if (url.pathname.endsWith('/crm.deal.get')) {
      expect(id === '11' || id === '12').toBe(true);
      return respond({
        result: {
          ID: id,
          CONTACT_ID: '21',
          CATEGORY_ID: category,
          OPPORTUNITY: '7500.00',
          CURRENCY_ID: 'RUB',
          UF_CRM_1738166394332: 'recipient@example.test',
        },
      });
    }
    expect(url.pathname.endsWith('/crm.contact.get')).toBe(true);
    expect(id).toBe('21');
    return respond({
      result: {
        ID: '21',
        EMAIL: [{ VALUE: 'buyer@example.test' }],
        PHONE: [{ VALUE: 'synthetic phone' }],
      },
    });
  });
  const source = createLegacyGiftCertificateSource({
    tenantId,
    spreadsheetId: 'synthetic-spreadsheet',
    serviceAccountFile: '/unused',
    bitrixWebhookBase: 'https://example.bitrix24.ru/rest/1/synthetic/',
    bitrixCategoryIds: ['9'],
    loadServiceAccount: () =>
      Promise.resolve({ client_email: 'sheets@example.test', private_key: privateKey }),
    fetch: fetchRequest,
  });
  return { source, fetchRequest };
}

describe('lookup of old certificates from the registry', () => {
  it('joins exact matches to their deals and contacts and reports registry marks without inventing expiry', async () => {
    const { source, fetchRequest } = setup();
    expect(await source.lookup('22222222-2222-4222-8222-222222222222', code)).toBeNull();
    expect(fetchRequest).not.toHaveBeenCalled();
    const results = await source.lookup(tenantId, code);
    expect(results).toEqual([
      expect.objectContaining({
        certificateNumber: null,
        amountMinor: 750_000,
        buyerEmail: 'buyer@example.test',
        buyerPhone: 'synthetic phone',
        recipientEmail: 'recipient@example.test',
        status: 'LEGACY_MARK_RECORDED',
        validityDays: null,
        validUntil: null,
      }),
      expect.objectContaining({ certificateNumber: null, status: 'LEGACY_MARK_MISSING' }),
    ]);
    expect(fetchRequest).toHaveBeenCalledTimes(6);
    expect(JSON.stringify(results)).not.toContain(code);
  });

  it('reports an unavailable registry and bounds retries after the provider fails', async () => {
    const { source, fetchRequest } = setup(503);
    expect(await source.lookup(tenantId, code)).toBeNull();
    expect(await source.lookup(tenantId, code)).toBeNull();
    expect(fetchRequest).toHaveBeenCalledTimes(2);
  });

  it('does not request contact details for a deal outside the configured certificate CRM funnel', async () => {
    const { source, fetchRequest } = setup(200, '10');
    expect(await source.lookup(tenantId, code)).toBeNull();
    expect(
      fetchRequest.mock.calls.some(([url]) => fetchUrl(url).pathname.endsWith('/crm.contact.get')),
    ).toBe(false);
  });
});
