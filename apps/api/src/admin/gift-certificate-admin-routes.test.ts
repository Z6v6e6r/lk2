import { createHash } from 'node:crypto';

import type { GiftCertificateCatalogRepository } from '@phub/database';
import type { GiftCertificateCatalogView } from '@phub/gift-certificates';
import { loadConfig } from '@phub/config';
import { createLogger } from '@phub/observability';
import { SignJWT } from 'jose';
import type { Pool } from 'pg';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { buildAppWithActiveSession as buildApp } from '../testing/build-test-app.js';

const config = loadConfig({
  APP_ENV: 'ci',
  DATABASE_URL: 'postgresql://phub:test@localhost:5432/phub',
  REDIS_URL: 'redis://localhost:6379',
  RABBITMQ_URL: 'amqp://phub:test@localhost:5672',
  JWT_ISSUER: 'phub-identity',
  JWT_AUDIENCE: 'phub-api',
  JWT_ADMIN_AUDIENCE: 'phub-admin',
  JWT_ACCESS_SECRET: 'test-access-secret-at-least-32-characters',
  JWT_REFRESH_SECRET: 'test-refresh-secret-at-least-32-characters',
});
const tenantId = '11111111-1111-4111-8111-111111111111';
const userId = '22222222-2222-4222-8222-222222222222';
const apps: Awaited<ReturnType<typeof buildApp>>[] = [];

const draft: GiftCertificateCatalogView = {
  id: '33333333-3333-4333-8333-333333333333',
  catalogNumber: 1,
  status: 'DRAFT',
  revision: 1,
  title: 'Подарочные сертификаты',
  publicEnabled: false,
  availableFrom: null,
  availableTo: null,
  flowSteps: ['DESIGN', 'DENOMINATION', 'REVIEW'],
  policy: {
    validityStart: 'ISSUE',
    validityDays: 365,
    activationDeadlineDays: null,
    scheduledDeliveryEnabled: true,
    emailAttachmentEnabled: false,
  },
  designs: [],
  denominations: [],
  createdAt: '2026-07-19T10:00:00.000Z',
  updatedAt: '2026-07-19T10:00:00.000Z',
  publishedAt: null,
  archivedAt: null,
};

function fakePool(): Pool {
  return {
    query: (text: string) =>
      text.includes('identity.tenants')
        ? Promise.resolve({ rows: [{ id: tenantId }] })
        : Promise.reject(new Error(`Unexpected query: ${text}`)),
  } as unknown as Pool;
}

async function token(
  permissions: readonly string[],
  audience = config.JWT_ADMIN_AUDIENCE,
): Promise<string> {
  return new SignJWT({
    tenants: [tenantId],
    roles: ['admin'],
    permissions,
    sid: '55555555-5555-4555-8555-555555555555',
  })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuer(config.JWT_ISSUER)
    .setAudience(audience)
    .setSubject(userId)
    .setExpirationTime('5m')
    .sign(new TextEncoder().encode(config.JWT_ACCESS_SECRET));
}

function repository() {
  const saveDraft = vi
    .fn<GiftCertificateCatalogRepository['saveDraft']>()
    .mockResolvedValue({ outcome: 'applied', catalog: draft, replayed: false });
  return {
    value: {
      getAdminState: vi.fn().mockResolvedValue({ draft, published: null }),
      getPublic: vi.fn(),
      saveDraft,
      publishDraft: vi.fn(),
    } satisfies GiftCertificateCatalogRepository,
    saveDraft,
  };
}

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

describe('gift certificate catalog admin routes', () => {
  it('uses the digest of the complete activation code and requires access to issued certificates', async () => {
    const code = 'PHGC-ABCD-EF01-2345-6789-ABCD-EF01';
    const certificate = {
      certificateNumber: 'PH-GC-AB0123456789ABCD',
      amountMinor: 750_000,
      buyerEmail: 'buyer@example.test',
      recipientEmail: 'recipient@example.test',
      validUntil: null,
      activationDeadlineAt: '2027-01-09T12:00:00.000Z',
      validityDays: 365,
      status: 'NOT_ACTIVATED',
    };
    const findByCodeDigest = vi.fn().mockResolvedValue(certificate);
    const lookupLegacy = vi.fn().mockResolvedValue([]);
    const app = await buildApp({
      config,
      logger: createLogger('gift-check-admin-test', 'silent'),
      pool: fakePool(),
      giftCertificateCheckRepository: { findByCodeDigest },
      legacyGiftCertificateSource: { tenantId, lookup: lookupLegacy },
    });
    apps.push(app);

    async function lookup(input: string, sender: string | null, platform = 'cup-admin') {
      return app.inject({
        method: 'POST',
        url: '/admin/api/v1/local-padel/gift-certificates/lookup',
        headers: {
          ...(sender ? { authorization: `Bearer ${sender}` } : {}),
          'x-app-platform': platform,
        },
        payload: { code: input },
      });
    }

    const reader = await token(['gift_certificates.issued.read']);
    expect((await lookup(code, null)).statusCode).toBe(401);
    expect((await lookup(code, await token(['gift_certificates.catalog.read']))).statusCode).toBe(
      403,
    );
    expect((await lookup(code, reader, 'web')).statusCode).toBe(403);
    expect((await lookup('PHGC-ABCD', reader)).statusCode).toBe(400);
    expect(findByCodeDigest).not.toHaveBeenCalled();

    const response = await lookup(` ${code.replaceAll('-', '').toLowerCase()} `, reader);
    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toBe('private, no-store');
    expect(response.json()).toEqual({ certificates: [certificate] });
    expect(findByCodeDigest).toHaveBeenCalledWith(
      tenantId,
      createHash('sha256').update(code).digest('hex'),
    );
    findByCodeDigest.mockResolvedValueOnce(null);
    expect((await lookup(code, reader)).json()).toEqual({ certificates: [] });

    expect((await lookup(' PhuL02-aBc123 ', reader)).json()).toEqual({
      certificates: [certificate],
    });
    expect(findByCodeDigest).toHaveBeenLastCalledWith(
      tenantId,
      createHash('sha256').update('PHUL02-ABC123').digest('hex'),
    );
    expect((await lookup('PhuL02-aBc12', reader)).statusCode).toBe(400);
    expect(lookupLegacy).not.toHaveBeenCalled();
    expect((await lookup('PhuB10-tEsT01', reader)).json()).toEqual({ certificates: [] });
    expect(lookupLegacy).toHaveBeenCalledOnce();
    expect(lookupLegacy).toHaveBeenCalledWith(tenantId, 'PHUB10-TEST01');
    expect((await lookup('PhuL020-test01', reader)).statusCode).toBe(200);
    expect(lookupLegacy).toHaveBeenLastCalledWith(tenantId, 'PHUL020-TEST01');

    const formatted = 'PhuB-5000.50-A1-_.*9Z';
    const formattedCodeDigest = createHash('sha256').update(formatted.toUpperCase()).digest('hex');
    expect((await lookup(formatted.toLowerCase(), reader)).json()).toEqual({
      certificates: [certificate],
    });
    expect(findByCodeDigest).toHaveBeenLastCalledWith(tenantId, formattedCodeDigest);
    expect(lookupLegacy).toHaveBeenLastCalledWith(tenantId, formatted.toUpperCase());
    const legacy = { ...certificate, certificateNumber: null, status: 'LEGACY_MARK_MISSING' };
    lookupLegacy.mockResolvedValueOnce([legacy]);
    expect((await lookup(formatted, reader)).statusCode).toBe(409);
    lookupLegacy.mockResolvedValueOnce([legacy]);
    findByCodeDigest.mockResolvedValueOnce(null);
    expect((await lookup(formatted, reader)).json()).toEqual({ certificates: [legacy] });
    lookupLegacy.mockResolvedValueOnce(null);
    expect((await lookup(formatted, reader)).statusCode).toBe(503);
  });

  it('saves an audited draft with a CUP token and idempotency key', async () => {
    const giftRepository = repository();
    const app = await buildApp({
      config,
      logger: createLogger('gift-catalog-admin-test', 'silent'),
      pool: fakePool(),
      giftCertificateCatalogRepository: giftRepository.value,
    });
    apps.push(app);
    const response = await app.inject({
      method: 'PUT',
      url: '/admin/api/v1/local-padel/gift-certificate-catalog/draft',
      headers: {
        authorization: `Bearer ${await token(['gift_certificates.catalog.manage'])}`,
        'x-app-platform': 'cup-admin',
        'idempotency-key': 'gift-catalog-save-0001',
      },
      payload: {
        expectedRevision: null,
        catalog: {
          title: draft.title,
          publicEnabled: draft.publicEnabled,
          availableFrom: null,
          availableTo: null,
          flowSteps: draft.flowSteps,
          policy: draft.policy,
          codeFormat: { prefix: 'PhuB' },
          designs: [],
          denominations: [],
        },
      },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ id: draft.id, replayed: false });
    expect(giftRepository.saveDraft).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId,
        actorUserId: userId,
        expectedRevision: null,
      }),
    );
    expect(giftRepository.saveDraft.mock.calls[0]?.[0].catalog.codeFormat).toEqual({
      prefix: 'PhuB',
    });
  });

  it('does not let catalog managers publish without the publish permission', async () => {
    const giftRepository = repository();
    const app = await buildApp({
      config,
      logger: createLogger('gift-catalog-admin-test', 'silent'),
      pool: fakePool(),
      giftCertificateCatalogRepository: giftRepository.value,
    });
    apps.push(app);
    const response = await app.inject({
      method: 'POST',
      url: '/admin/api/v1/local-padel/gift-certificate-catalog/draft/publish',
      headers: {
        authorization: `Bearer ${await token(['gift_certificates.catalog.manage'])}`,
        'x-app-platform': 'cup-admin',
        'idempotency-key': 'gift-catalog-publish-denied-0001',
      },
      payload: { catalogId: draft.id, expectedRevision: draft.revision },
    });
    expect(response.statusCode).toBe(403);
    expect(response.json()).toMatchObject({
      code: 'GIFT_CERTIFICATE_CATALOG_PERMISSION_REQUIRED',
    });
    expect(giftRepository.value.publishDraft).not.toHaveBeenCalled();
  });
});

describe('gift certificate purchase journal', () => {
  it('requires a separate admin permission to view sales or copy a private PDF', async () => {
    const path = '/admin/api/v1/local-padel/gift-certificate-purchase-attempts';
    const orderId = '44444444-4444-4444-8444-444444444444';
    const artifact = {
      certificateId: '66666666-6666-4666-8666-666666666666',
      certificateNumber: 'test',
      objectKey: 'private-test-object',
    };
    const pdf = Buffer.from('%PDF-synthetic');
    const pdfPath = `${path}/${orderId}/certificate.pdf`;
    const listPurchaseAttempts = vi
      .fn()
      .mockResolvedValue({ items: [{ orderId, certificateReady: true }], nextCursor: null });
    const getArtifactForOperator = vi.fn().mockResolvedValue(artifact);
    const recordOperatorCopy = vi.fn().mockResolvedValue(undefined);
    const readPdf = vi.fn().mockResolvedValue(pdf);
    const app = await buildApp({
      config: { ...config, GIFT_CERTIFICATE_ISSUANCE_ENABLED: true },
      logger: createLogger('gift-journal-admin-test', 'silent'),
      pool: fakePool(),
      giftCertificateIssuanceRepository: {
        listPurchaseAttempts,
        getArtifactForOperator,
        recordOperatorCopy,
      } as never,
      giftCertificateArtifactStore: { readPdf },
    });
    apps.push(app);

    async function get(url: string, permissions: readonly string[], audience?: string) {
      return app.inject({
        method: 'GET',
        url,
        headers: {
          authorization: `Bearer ${await token(permissions, audience)}`,
          'x-app-platform': 'cup-admin',
        },
      });
    }
    const read = ['gift_certificates.sales.read'];
    const copy = ['gift_certificates.sales.copy'];
    expect((await app.inject({ url: path })).statusCode).toBe(401);
    expect((await get(path, ['gift_certificates.catalog.read'])).statusCode).toBe(403);
    expect((await get(path, read, config.JWT_AUDIENCE)).statusCode).toBe(401);
    expect((await get(path, copy)).statusCode).toBe(403);
    expect((await get(pdfPath, read)).statusCode).toBe(403);
    expect((await get(path + '?before=invalid', read)).statusCode).toBe(400);
    expect(listPurchaseAttempts).not.toHaveBeenCalled();
    expect(readPdf).not.toHaveBeenCalled();

    const list = await get(`${path}?before=${orderId}`, read);
    expect(list.statusCode).toBe(200);
    expect(list.headers['cache-control']).toBe('private, no-store');
    expect(list.json()).toEqual({ items: [{ orderId, certificateReady: true }], nextCursor: null });
    expect(listPurchaseAttempts).toHaveBeenCalledWith(tenantId, orderId);

    getArtifactForOperator.mockResolvedValueOnce(undefined);
    expect((await get(pdfPath, copy)).statusCode).toBe(404);
    expect(readPdf).not.toHaveBeenCalled();
    const response = await get(pdfPath, copy);
    expect(response.statusCode).toBe(200);
    expect(response.rawPayload).toEqual(pdf);
    expect(response.headers['cache-control']).toBe('private, no-store');
    expect(response.headers['content-disposition']).toContain('attachment;');
    expect(getArtifactForOperator).toHaveBeenCalledWith(tenantId, orderId);
    expect(recordOperatorCopy).toHaveBeenCalledOnce();
    expect(recordOperatorCopy).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId,
        actorUserId: userId,
        certificateId: artifact.certificateId,
      }),
    );
  });
});

it('returns only tenant-scoped aggregates with the dedicated CUP analytics permission', async () => {
  const rows = [
    {
      designKey: 'green-court',
      title: 'Зелёный корт',
      openings: 3,
      convertedOpenings: 1,
      purchases: 2,
      revenueMinor: 750000,
    },
  ];
  const readPeriod = vi.fn().mockResolvedValue(rows);
  const app = await buildApp({
    config,
    logger: createLogger('gift-analytics-admin-test', 'silent'),
    pool: fakePool(),
    giftCertificateAnalyticsRepository: { readPeriod, recordOpening: vi.fn() },
  });
  apps.push(app);

  const route = '/admin/api/v1/local-padel/gift-certificate-analytics';
  const query = '?from=2026-12-01&through=2026-12-09';
  expect((await app.inject({ url: route + query })).statusCode).toBe(401);
  const request = async (permission: string, search = query, platform = 'cup-admin') =>
    app.inject({
      url: route + search,
      headers: { authorization: `Bearer ${await token([permission])}`, 'x-app-platform': platform },
    });
  expect((await request('gift_certificates.catalog.read')).statusCode).toBe(403);
  const permission = 'gift_certificates.analytics.read';
  expect((await request(permission, query, 'web')).statusCode).toBe(403);
  for (const invalid of [
    '?from=2026-12-10&through=2026-12-09',
    '?from=2026-12-01&through=2027-12-02',
    '?from=0000-01-01&through=0000-01-01',
    '?from=2026-12-01&through=2026-12-09&tenantId=unexpected',
  ]) {
    expect((await request(permission, invalid)).statusCode).toBe(400);
  }
  expect(readPeriod).not.toHaveBeenCalled();

  const response = await request(permission);
  expect(response.statusCode).toBe(200);
  expect(response.headers['cache-control']).toBe('private, no-store');
  expect(response.json()).toEqual({ rows });
  expect(readPeriod).toHaveBeenCalledExactlyOnceWith(tenantId, '2026-12-01', '2026-12-09');
});
