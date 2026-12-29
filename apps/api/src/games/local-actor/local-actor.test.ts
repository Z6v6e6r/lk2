import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { describe, expect, it, vi } from 'vitest';

import { localGameRoles, resolveLocalGameActor } from './local-actor.js';
import { forOrderAdmission, resolveOwnSaleRead, resolveReceiptContact } from './receipt-access.js';
import { readSaleRights, type LegacyRightsSnapshot, type SaleRightScope } from './legacy-rights.js';

const tenantId = randomUUID();
const userId = randomUUID();
const other = randomUUID();
const sessionId = randomUUID();
const audience = { JWT_AUDIENCE: 'client', JWT_ADMIN_AUDIENCE: 'admin' };
const claims = {
  sub: userId,
  tenants: [tenantId],
  roles: ['client'],
  permissions: ['games.play'],
  sid: sessionId,
  aud: 'client',
  exp: Math.floor(Date.now() / 1000) + 3600,
};
const request = { tenantId, padlHubClaims: claims };
const auth = {
  isAccessSessionActive: () => Promise.resolve(true),
  getUserContext: () => Promise.resolve({ tenantId, id: userId, displayName: 'synthetic' }),
};
const resolve = () => resolveLocalGameActor(request, auth, audience);
const mockClient = (...rows: unknown[]) => {
  const query = vi
    .fn<(sql: string, args: unknown[]) => Promise<{ rows: unknown[] }>>()
    .mockResolvedValue({ rows });
  return { client: { query } as unknown as PoolClient, query };
};

describe('local game actor', () => {
  it('uses the verified local session without delegation, raw identity or request overrides', async () => {
    const active = vi.fn(auth.isAccessSessionActive);
    const input = { ...request, body: { userId: other, tenantId: other } };
    const actor = await resolveLocalGameActor(
      input,
      { ...auth, isAccessSessionActive: active },
      audience,
    );
    expect(actor).toEqual({ tenantId, userId, sessionId });
    expect(active).toHaveBeenCalledWith(actor);
    expect(Object.isFrozen(actor)).toBe(true);
    const repeated = await resolveLocalGameActor(
      {
        ...request,
        padlHubClaims: { ...claims, sid: randomUUID() },
      },
      auth,
      audience,
    );
    expect(repeated.userId).toBe(actor.userId);
  });

  it.each([
    { aud: 'admin' },
    { exp: 0 },
    { sid: '' },
    { tenants: [other] },
    { permissions: ['profile.read'] },
  ])('refuses invalid context %o', async (patch) => {
    await expect(
      resolveLocalGameActor({ tenantId, padlHubClaims: { ...claims, ...patch } }, auth, audience),
    ).rejects.toThrow(/AUTH_REQUIRED|GAME_PERMISSION_REQUIRED/);
  });

  it('denies delegated staff, ambiguous audience, revoked sessions and inconsistent accounts', async () => {
    await expect(
      resolveLocalGameActor({ ...request, cupAdminDelegated: true }, auth, audience),
    ).rejects.toThrow('AUTH_REQUIRED');
    await expect(
      resolveLocalGameActor(request, auth, { ...audience, JWT_ADMIN_AUDIENCE: 'client' }),
    ).rejects.toThrow('AUTH_REQUIRED');
    await expect(
      resolveLocalGameActor(
        request,
        {
          ...auth,
          isAccessSessionActive: () => Promise.resolve(false),
        },
        audience,
      ),
    ).rejects.toThrow('AUTH_REQUIRED');
    await expect(
      resolveLocalGameActor(
        request,
        {
          ...auth,
          getUserContext: async () => ({ ...(await auth.getUserContext()), id: other }),
        },
        audience,
      ),
    ).rejects.toThrow('AUTH_REQUIRED');
    await expect(
      resolveLocalGameActor(
        request,
        {
          ...auth,
          isAccessSessionActive: () => {
            throw new Error('private data');
          },
        },
        audience,
      ),
    ).rejects.toThrow(/^GAME_ACCESS_UNAVAILABLE$/);
  });

  it('does not equate organizers and players or allow serialized credentials', async () => {
    const actor = await resolve();
    const game = { tenantId, organizerId: userId, activePlayerIds: [other] };
    expect(localGameRoles(actor, game)).toEqual({ isOrganizer: true, isPlayer: false });
    expect(
      localGameRoles(actor, { ...game, organizerId: other, activePlayerIds: [userId] }),
    ).toEqual({ isOrganizer: false, isPlayer: true });
    expect(() => localGameRoles(actor, { ...game, tenantId: other })).toThrow(
      'GAME_SALE_NOT_FOUND',
    );
    expect(() => localGameRoles({ ...actor }, game)).toThrow('AUTH_REQUIRED');
  });
});

describe('private receipt and order scope', () => {
  const contactId = randomUUID();
  const choice = { contactId, version: 3 };
  const binding = { tenantId, payerId: userId, ...choice };
  it('accepts the exact L08 binding only on the original actor and transaction', async () => {
    const { client, query } = mockClient({ ...row, type: 'PHONE', current_phone: true });
    const proof = vi.fn(() =>
      Promise.resolve({
        ...binding,
        active: true as const,
        expiresAt: new Date(Date.now() + 60000),
      }),
    );
    const actor = await resolve();
    const verify = forOrderAdmission(actor, proof);
    for (const patch of [{ tenantId: other }, { payerId: other }, { verified: true }]) {
      expect(await verify(client, { ...binding, ...patch })).toBeNull();
    }
    expect(await resolveReceiptContact(client, actor, binding, proof)).toBeNull();
    expect(query).not.toHaveBeenCalled();
    expect(await verify(client, Object.freeze(binding))).toEqual(binding);
    expect(proof).toHaveBeenCalledWith(client, binding);
    expect(query).toHaveBeenCalledOnce();
  });
  const row = {
    tenant_id: tenantId,
    user_id: userId,
    id: contactId,
    version: 3,
    type: 'EMAIL',
    verified_email: true,
    current_phone: false,
    unambiguous: true,
  };
  it('binds only the current challenge-confirmed email and filters out every private field', async () => {
    const { client, query } = mockClient({ ...row, normalized_value: 'sensitive' });
    expect(await resolveReceiptContact(client, await resolve(), choice)).toEqual(binding);
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining('s.profile_verified_email = c.normalized_value'),
      [tenantId, userId, contactId, 3],
    );
    expect(query.mock.calls[0]?.[0]).toContain('other.user_id <> c.user_id');
    expect(query.mock.calls[0]?.[0]).toContain('for share of c, s');
  });
  it.each([
    { id: other },
    { tenant_id: other },
    { user_id: other },
    { version: 4 },
    { verified_email: false },
    { unambiguous: false },
    { type: 'PHONE', current_phone: true },
  ])('requires separate proof and an exact owner and version %o', async (patch) => {
    const { client } = mockClient({ ...row, ...patch });
    expect(await resolveReceiptContact(client, await resolve(), choice)).toBeNull();
  });
  it('rejects duplicate records, body-supplied proofs, owner substitutions and stale phone proof', async () => {
    const actor = await resolve();
    const { client, query } = mockClient({ ...row, type: 'PHONE', current_phone: true });
    expect(await resolveReceiptContact(client, actor, { ...choice, verified: true })).toBeNull();
    expect(query).not.toHaveBeenCalled();
    expect(await resolveReceiptContact(mockClient(row, row).client, actor, choice)).toBeNull();
    const proof = { ...binding, active: true as const, expiresAt: new Date(Date.now() + 60000) };
    for (const patch of [
      { payerId: other },
      { tenantId: other },
      { contactId: other },
      { version: 2 },
      { expiresAt: new Date(0) },
      { expiresAt: new Date(NaN) },
    ]) {
      expect(
        await resolveReceiptContact(client, actor, choice, () =>
          Promise.resolve({ ...proof, ...patch }),
        ),
      ).toBeNull();
    }
    const reader = vi.fn(() => Promise.resolve(proof));
    expect(await resolveReceiptContact(client, actor, choice, reader)).toEqual(binding);
    expect(reader).toHaveBeenCalledWith(client, binding);
    await expect(
      resolveReceiptContact(client, actor, choice, () => {
        throw new Error('sensitive');
      }),
    ).rejects.toThrow(/^GAME_ACCESS_UNAVAILABLE$/);
  });
  const orderId = randomUUID();
  const documentId = randomUUID();
  const receipt = { kind: 'receipt', orderId, documentId };
  const order = { kind: 'order', orderId };
  const owned = { tenant_id: tenantId, payer_id: userId, id: orderId, document_id: documentId };
  it('binds an exact order and its own document to the payer', async () => {
    const { client, query } = mockClient(owned);
    const actor = await resolve();
    expect(await resolveOwnSaleRead(client, actor, receipt)).toEqual({
      tenantId,
      payerId: userId,
      ...receipt,
    });
    expect(query).toHaveBeenCalledWith(expect.stringContaining('d.order_id = o.id'), [
      tenantId,
      userId,
      orderId,
      documentId,
    ]);
    expect(
      await resolveOwnSaleRead(mockClient({ ...owned, document_id: null }).client, actor, order),
    ).toEqual({ tenantId, payerId: userId, ...order });
  });
  it('does not reveal a foreign order or receipt even to the organizer or player', async () => {
    const actor = await resolve();
    const { client } = mockClient({ ...owned, payer_id: other, document_id: null });
    await expect(resolveOwnSaleRead(client, actor, order)).rejects.toThrow('GAME_SALE_NOT_FOUND');
    for (const rows of [
      [],
      [owned, owned],
      [{ ...owned, id: other }],
      [{ ...owned, tenant_id: other }],
      [{ ...owned, payer_id: other }],
      [{ ...owned, document_id: other }],
    ]) {
      await expect(resolveOwnSaleRead(mockClient(...rows).client, actor, receipt)).rejects.toThrow(
        'GAME_SALE_NOT_FOUND',
      );
    }
    await expect(resolveOwnSaleRead(client, actor, { ...receipt, payerId: other })).rejects.toThrow(
      'GAME_SALE_NOT_FOUND',
    );
  });
});

describe('existing rights before price consent', () => {
  const sale = {
    intervalId: randomUUID(),
    stationId: randomUUID(),
    serviceId: randomUUID(),
    serviceVersion: 4,
    startsAt: '2031-01-11T21:15:00Z',
    timeZone: 'Europe/Moscow',
  };
  const snapshot = (scope: SaleRightScope): LegacyRightsSnapshot => ({
    scope,
    complete: true,
    observedAt: new Date(Date.now() - 60000).toISOString(),
    expiresAt: new Date(Date.now() + 60000).toISOString(),
    rights: [],
  });
  const right = {
    instanceId: randomUUID(),
    issuedPolicyVersion: 2,
    applicability: 'applicable' as const,
    expiresOn: '2031-01-12',
    product: { variant: 'BY_VISITS' as const, visitsLeft: 3 },
  };

  it('allows a verified empty local inventory without Viva, never an unavailable read', async () => {
    const actor = await resolve();
    expect(
      await readSaleRights(actor, sale, (scope) => Promise.resolve(snapshot(scope))),
    ).toMatchObject({
      route: 'local',
      rights: [],
    });
    expect(
      await readSaleRights(actor, sale, () => {
        throw new Error('private');
      }),
    ).toEqual({ route: 'review' });
  });
  it('preserves issued policy, separate units, inclusive station date and unsupported certificates', async () => {
    const products = [
      { ...right },
      {
        ...right,
        instanceId: randomUUID(),
        product: { variant: 'BY_TIME', availableMinutes: 45 },
        expiresOn: '2031-01-12T21:10:00Z',
      },
      {
        ...right,
        instanceId: randomUUID(),
        product: { variant: 'BY_DURATION', availableDays: null },
      },
      {
        ...right,
        instanceId: randomUUID(),
        product: { variant: 'CERTIFICATE', amountMinor: 600, currency: 'RUB' },
      },
      { ...right, instanceId: randomUUID(), product: { variant: 'BY_UNITS', unitsLeft: 2 } },
      { ...right, instanceId: randomUUID(), product: { variant: 'RESIDENCY' } },
    ];
    const before = structuredClone(products);
    const read = vi.fn((scope: SaleRightScope) =>
      Promise.resolve({ ...snapshot(scope), rights: products }),
    );
    const result = await readSaleRights(await resolve(), sale, read);
    expect(result).toMatchObject({
      route: 'legacy',
      rights: [
        { unit: 'visits', remaining: 3, issuedPolicyVersion: 2, validThrough: '2031-01-12' },
        { unit: 'minutes', remaining: 45, validThrough: '2031-01-13' },
        { unit: 'days', remaining: null },
        { unit: 'rub_minor', remaining: 600 },
        { unit: 'units', remaining: 2 },
        { unit: 'residency', remaining: null },
      ],
    });
    expect(read).toHaveBeenCalledOnce();
    expect(read).toHaveBeenCalledWith({ tenantId, userId, ...sale });
    expect(products).toEqual(before);
  });
  it('keeps non-applicable contracts visible, never makes the decision by balance alone', async () => {
    expect(
      await readSaleRights(await resolve(), sale, (scope) =>
        Promise.resolve({
          ...snapshot(scope),
          rights: [{ ...right, applicability: 'not_applicable' }],
        }),
      ),
    ).toMatchObject({ route: 'local', rights: [{ instanceId: right.instanceId }] });
  });
  it('stops on stale, incomplete, duplicate, foreign, malformed or ambiguous evidence', async () => {
    const actor = await resolve();
    const scope = { tenantId, userId, ...sale };
    const data = snapshot(scope);
    for (const patch of [
      { complete: false },
      { expiresAt: '2020-01-01T00:00:00Z' },
      { observedAt: '2100-01-01T00:00:00Z' },
      { scope: { ...scope, userId: other } },
      { scope: { ...scope, tenantId: other } },
      { scope: { ...scope, stationId: other } },
      { scope: { ...scope, serviceVersion: 3 } },
      { rights: [right, { ...right, instanceId: right.instanceId.toUpperCase() }] },
      { rights: [{ ...right, applicability: 'unknown' }] },
      { rights: [{ ...right, issuedPolicyVersion: 0 }] },
      { rights: [{ ...right, product: { variant: 'BY_TIME', visitsLeft: 1 } }] },
      { rights: [{ ...right, expiresOn: '2031-02-31' }] },
      { rights: [{ ...right, expiresOn: '2031-01-11' }] },
      { rights: [{ ...right, expiresOn: sale.startsAt }] },
    ]) {
      expect(
        await readSaleRights(actor, sale, () => Promise.resolve({ ...data, ...patch })),
      ).toEqual({
        route: 'review',
      });
    }
    expect(
      await readSaleRights(actor, { ...sale, timeZone: 'Bad/Zone' }, () => Promise.resolve(data)),
    ).toEqual({ route: 'review' });
  });
});
