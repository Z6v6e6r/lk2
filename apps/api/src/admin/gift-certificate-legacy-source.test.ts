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

describe('operator verification of historical issues', () => {
  function history(sameDeal = false, stock = 'PhuL02-ABC123', duplicates = false, fault = '') {
    const calls: string[] = [];
    const request = vi.fn<typeof fetch>((input, init) => {
      const url = fetchUrl(input);
      calls.push(url.pathname.split('/').pop() ?? '');
      if (url.hostname === 'oauth2.googleapis.com')
        return respond({ access_token: 'synthetic', expires_in: 3600 });
      if (url.hostname === 'sheets.googleapis.com' && !url.pathname.endsWith('/values:batchGet')) {
        const titles = [
          '1-3k',
          '5k',
          '5k old',
          '6k',
          '10k',
          '15k',
          '20k',
          '30k',
          '50k',
          'Кастомные',
          "new's",
        ];
        return respond({ sheets: titles.map((title) => ({ properties: { title } })) });
      }
      if (
        url.hostname === 'sheets.googleapis.com' &&
        url.searchParams.getAll('ranges').some((r) => r.endsWith('!B1:B'))
      ) {
        const ranges = url.searchParams.getAll('ranges');
        expect(ranges.at(-1)).toBe("'new''s'!B1:B");
        return respond({
          valueRanges: ranges.map((_, i) =>
            stock ? { values: [[i === 10 ? stock : 'DEMO-OLD']] } : {},
          ),
        });
      }
      if (url.hostname === 'sheets.googleapis.com')
        return respond({
          valueRanges: [
            {
              values: [
                [1, code, 11],
                [2, 'OTHER-OLD', sameDeal ? 11 : 12, '', '80000000000'],
                [3, 'PhuL02-ABC123'],
              ],
            },
            ...Array.from({ length: 9 }, () => ({})),
          ],
        });
      expect(url.href).not.toContain('70000000000');
      if (url.pathname.endsWith('crm.duplicate.findbycomm')) {
        expect(init?.method).toBe('POST');
        return respond({
          result: {
            CONTACT: duplicates
              ? Array.from({ length: 20 }, (_, i) => String(21 + i))
              : ['21', '22'],
          },
        });
      }
      if (url.pathname.endsWith('crm.contact.list')) {
        const { filter, start } = JSON.parse(init?.body as string) as {
          filter: Record<string, string[] | string>;
          start: number;
        };
        expect(init?.method).toBe('POST');
        if (filter.PHONE) {
          if (start === 0)
            return respond({
              result: [{ ID: '22', PHONE: [{ VALUE: '+70000000001' }] }],
              next: fault === 'stalled' ? 0 : 1,
              total: 2,
            });
          expect(start).toBe(1);
          return respond({
            result: [
              { ID: fault === 'duplicate' ? '22' : '99', PHONE: [{ VALUE: '8 (000) 000-00-00' }] },
            ],
            total: 2,
          });
        }
        const ids = filter['@ID'];
        if (!Array.isArray(ids)) throw Error('Missing id scope');
        return respond({
          result: (fault === 'missing' ? ids.slice(0, -1) : ids).map((ID) => ({
            ID,
            PHONE: [{ VALUE: ID === '21' ? '+70000000000' : '+70000000001' }],
          })),
        });
      }
      if (url.pathname.endsWith('crm.deal.list')) {
        const { filter, start } = JSON.parse(init?.body as string) as {
          filter: Record<string, string[]>;
          start: number;
        };
        expect(filter['@CONTACT_ID']?.slice().sort()).toEqual(duplicates ? ['21', '99'] : ['21']);
        expect(filter['@CATEGORY_ID']).toEqual(['9']);
        if (duplicates && !start)
          return respond({
            result: [{ ID: '13', CONTACT_ID: '99', CATEGORY_ID: '9' }],
            next: 1,
            total: 2,
          });
        return respond({
          result: [
            {
              ID: '11',
              CONTACT_ID: '21',
              CATEGORY_ID: '9',
              ...(fault === 'draft'
                ? { STAGE_SEMANTIC_ID: 'P', CURRENCY_ID: 'RUB', OPPORTUNITY: '0.0000' }
                : {}),
            },
          ],
        });
      }
      expect(url.pathname.endsWith('crm.deal.get')).toBe(true);
      return respond({
        result: {
          ID: url.searchParams.get('id'),
          CONTACT_ID: fault === 'moved' ? '22' : '21',
          CATEGORY_ID: '9',
          CURRENCY_ID: 'RUB',
          OPPORTUNITY: '5000.00',
          UF_CRM_PAID: 'Y',
          UF_CRM_DATE: '2026-01-02T03:04:05+03:00',
        },
      });
    });
    const source = createLegacyGiftCertificateSource({
      tenantId,
      spreadsheetId: 'synthetic-spreadsheet',
      serviceAccountFile: '/unused',
      bitrixWebhookBase: 'https://example.bitrix24.ru/rest/1/synthetic/',
      bitrixCategoryIds: ['9'],
      fields: { paid: 'UF_CRM_PAID', issuedAt: 'UF_CRM_DATE' },
      loadServiceAccount: () =>
        Promise.resolve({ client_email: 'sheets@example.test', private_key: privateKey }),
      fetch: request,
    });
    return { source, calls };
  }
  it('joins exact CRM and sheet phone matches without exposing identifiers or claiming activation', async () => {
    const { source, calls } = history();
    const records = await source.verify(tenantId, { phone: '+70000000000' });
    expect(records).toHaveLength(2);
    expect(records?.[0]).toMatchObject({
      amountMinor: 500000,
      source: 'BITRIX',
      issuedAt: '2026-01-02T00:04:05.000Z',
      paymentStatus: 'PAID',
      bindingStatus: 'UNKNOWN',
      refundStatus: 'UNKNOWN',
      activationStatus: 'UNKNOWN',
    });
    expect(records?.[1]?.status).toBe('LEGACY_MARK_RECORDED');
    expect(JSON.stringify(records)).not.toMatch(/70000000000|DEMO-OLD|OTHER-OLD|CONTACT/);
    expect(calls.filter((v) => v === 'crm.deal.list')).toHaveLength(1);
    expect(await source.verify(tenantId, { code })).toHaveLength(1);
    expect(await source.verify(tenantId, { code: 'PHUL02-ABC123' })).toEqual([]);
    expect(await source.shortNamespaceFree(tenantId)).toBe(false);
  });
  it('checks extra stock and refuses empty monetary tabs', async () => {
    expect(await history(false, '').source.shortNamespaceFree(tenantId)).toBe(false);
    expect(await history(false, 'OLD-ABC').source.shortNamespaceFree(tenantId)).toBe(true);
  });
  it('checks duplicate contacts in batches, paginates and counts a multi-code deal only once by phone', async () => {
    const { source, calls } = history(true, 'OLD', true);
    const found = await source.verify(tenantId, { phone: '+70000000000' });
    expect(found).toHaveLength(1);
    expect(found?.[0]).toMatchObject({
      source: 'BITRIX',
      amountMinor: 500000,
      status: 'UNKNOWN',
      bindingStatus: 'UNKNOWN',
      activationStatus: 'UNKNOWN',
      issuedAt: null,
    });
    expect(calls.filter((v) => v === 'crm.deal.get')).toHaveLength(1);
    expect(calls.filter((v) => v === 'crm.deal.list')).toHaveLength(2);
    expect(JSON.stringify(found)).not.toMatch(/70000000000|DEMO-OLD|OTHER-OLD|CONTACT/);
  });
  it.each(['missing', 'duplicate', 'stalled'])(
    'rejects %s contacts without returning partial history',
    async (fault) => {
      const { source, calls } = history(false, 'OLD', true, fault);
      expect(await source.verify(tenantId, { phone: '+70000000000' })).toBeNull();
      expect(calls).not.toContain('crm.deal.list');
    },
  );
  it('does not count zero-value pending drafts as purchases and still checks direct sheet hits', async () => {
    const { source, calls } = history(false, 'OLD', false, 'draft');
    expect(await source.verify(tenantId, { phone: '+70000000000' })).toHaveLength(1);
    expect(calls.filter((method) => method === 'crm.deal.get')).toHaveLength(1);
  });
  it('rejects a multi-code deal reassigned after the phone match', async () => {
    expect(
      await history(true, 'OLD', true, 'moved').source.verify(tenantId, { phone: '+70000000000' }),
    ).toBeNull();
  });
  it('never counts a full deal twice for different certificates', async () => {
    expect(await history(true).source.verify(tenantId, { code })).toBeNull();
  });
});
