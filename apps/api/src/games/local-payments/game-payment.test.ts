import type { InternalApiComponents } from '@phub/api-contracts';
import { describe, expect, it, vi } from 'vitest';

import fixture from '../../../../../packages/api-contracts/src/fixtures/game-sales-v1.json';

import type { AlfaTestPort } from './alfa.js';
import {
  type AlfaAttempt,
  type AttemptJournal,
  type PaymentOrder,
  reconcileGamePayment,
  registerGamePayment,
} from './game-payment.js';
import { applySellerProfile, type TestSettlementRoute } from './seller-profile.js';

const { profile, attempt, offer } = fixture;
const merchantId = '00000000-0000-4000-8000-000000000101';
const cashboxId = '00000000-0000-4000-8000-000000000102';
const bankId = '00000000-0000-4000-8000-000000000103';
const other = '00000000-0000-4000-8000-000000000104';
const publisher = { tenantId: profile.tenantId, stationId: profile.stationId, canPublish: true };
function inventory(inn = '0'.repeat(10)): TestSettlementRoute {
  const account = {
    tenantId: profile.tenantId,
    sellerId: profile.sellerId,
    inn,
    environment: 'test',
  } as const;
  return {
    // Independent closed registry. Changing all three account records must not
    // also change the saved tax identity of the approved version.
    matchesPublishedInn: (snapshot, value) =>
      snapshot.tenantId === profile.tenantId &&
      snapshot.sellerProfileId === profile.sellerProfileId &&
      [3, 4].includes(snapshot.sellerProfileVersion) &&
      snapshot.sellerId === profile.sellerId &&
      value === '0'.repeat(snapshot.sellerKind === 'legal_entity' ? 10 : 12),
    seller: account,
    acquiring: {
      ...account,
      bank: 'alfa',
      routeId: profile.acquiringRouteId,
      merchantId,
      issuesReceipts: false,
    },
    fiscal: {
      ...account,
      routeId: profile.fiscalRouteId,
      cashboxId,
      policyVersion: profile.fiscalPolicyVersion,
      directIssuance: true,
    },
  };
}

describe('C01 / L04 test profile publication', () => {
  it('pins the exact V1 profile and route without persisting tax numbers or allowing resurrection', () => {
    const pinned = applySellerProfile(publisher, null, profile, inventory());
    expect(pinned).toEqual({ profile, merchantId, cashboxId });
    expect(applySellerProfile(publisher, pinned, { ...profile })).toBe(pinned);
    const revoke = { ...profile, state: 'revoked' };
    const revoked = applySellerProfile(publisher, pinned, revoke);
    expect(revoked.profile.state).toBe('revoked');
    expect(pinned.profile.state).toBe('published');
    expect(applySellerProfile(publisher, revoked, revoke)).toBe(revoked);
    for (const input of [
      profile,
      { ...revoke, sellerId: other },
      { ...profile, sellerProfileVersion: 2 },
    ])
      expect(() => applySellerProfile(publisher, revoked, input, inventory())).toThrow(
        'SALE_VERSION_CONFLICT',
      );
    expect(() =>
      applySellerProfile(publisher, pinned, { ...revoke, validUntil: '2030-01-31T00:00:00Z' }),
    ).toThrow('SALE_VERSION_CONFLICT');
  });

  it.each([{ canPublish: false }, { stationId: other }, { tenantId: other }])(
    'requires a scoped publisher %j',
    (patch) => {
      expect(() =>
        applySellerProfile({ ...publisher, ...patch }, null, profile, inventory()),
      ).toThrow('FORBIDDEN');
    },
  );
  it.each([
    { environment: 'production' },
    { channel: 'counter' },
    { undeclared: true },
    { sellerProfileVersion: 0 },
    { validUntil: profile.validFrom },
    { sellerKind: 'unknown' },
    { validFrom: 'invalid' },
  ])('does not accept an invalid or live profile %j', (patch) => {
    expect(() =>
      applySellerProfile(publisher, null, { ...profile, ...patch }, inventory()),
    ).toThrow('INVALID_PROFILE');
  });

  it('requires one verified issuer for the specific merchant and tax identity', () => {
    const route = inventory();
    route.acquiring.issuesReceipts = true;
    expect(() => applySellerProfile(publisher, null, profile, route)).toThrow(
      'SALE_PROFILE_INACTIVE',
    );
    route.fiscal.directIssuance = false;
    expect(() => applySellerProfile(publisher, null, profile, route)).toThrow(
      'SALE_PROFILE_INACTIVE',
    );
    expect(
      applySellerProfile(publisher, null, { ...profile, fiscalIssuer: 'bank' }, route).merchantId,
    ).toBe(merchantId);
    const sole = { ...profile, sellerKind: 'individual_entrepreneur' };
    expect(() => applySellerProfile(publisher, null, sole, inventory())).toThrow(
      'SALE_PROFILE_INACTIVE',
    );
    expect(() => applySellerProfile(publisher, null, profile, inventory('0'.repeat(12)))).toThrow(
      'SALE_PROFILE_INACTIVE',
    );
    expect(applySellerProfile(publisher, null, sole, inventory('0'.repeat(12))).cashboxId).toBe(
      cashboxId,
    );
  });
});

const number = attempt.attemptId.replaceAll('-', '');
const registration = {
  merchantId,
  orderId: bankId,
  formUrl: 'https://alfa.rbsuat.com/payment/merchants/ecom2/payment_ru.html?mdOrder=' + bankId,
};
const captured = {
  errorCode: 0,
  merchantId,
  orderId: bankId,
  orderNumber: number,
  amount: offer.amountMinor,
  currency: 643,
  orderStatus: 2,
  actionCode: 0,
  paymentAmountInfo: {
    paymentState: 'DEPOSITED',
    totalAmount: offer.amountMinor,
    approvedAmount: offer.amountMinor,
    depositedAmount: offer.amountMinor,
    refundedAmount: 0,
  },
};

function setup() {
  const route = inventory();
  const seller = applySellerProfile(publisher, null, profile, route);
  const order: PaymentOrder = {
    orderId: attempt.orderId,
    attemptId: attempt.attemptId,
    tenantId: profile.tenantId,
    stationId: offer.stationId,
    courtId: offer.courtId,
    serviceId: offer.serviceId,
    serviceVersion: offer.serviceVersion,
    startsAt: offer.startsAt,
    endsAt: offer.endsAt,
    poolVersion: fixture.protection.poolVersion,
    mappingVersion: fixture.protection.mappingVersion,
    saleScope: 'NEW_SALE_PREBLOCKED',
    amountMinor: offer.amountMinor,
    currency: 'RUB',
    seller,
  };
  const gate = {
    order: structuredClone(order),
    heads: [seller],
    protection: {
      ...fixture.protection,
      protectionMode: 'PREBLOCKED',
      protectionState: 'VERIFIED',
    } satisfies InternalApiComponents['schemas']['GameSaleProtection'],
    holdExpiresAt: fixture.hold.expiresAt,
    payable: true,
    now: Date.parse(fixture.protection.verifiedAt),
  };
  // Only test code has an in-memory implementation. This models one serially locked order,
  // with a new copy returned after each commit (including restart after an ambiguous call).
  let row: AlfaAttempt | null = null;
  const journal: AttemptJournal = {
    transact(key, decide) {
      expect(key).toEqual({ tenantId: profile.tenantId, orderId: attempt.orderId });
      const change = decide(structuredClone(row), gate);
      if (change.save) row = structuredClone(change.save);
      return Promise.resolve(structuredClone(change.result));
    },
  };
  const request = vi.fn<AlfaTestPort['request']>((method) => {
    expect(row).not.toBeNull();
    return Promise.resolve(method === 'register.do' ? registration : captured);
  });
  const port = { route, request };
  return {
    order,
    gate,
    route,
    request,
    start: (sale = order) => registerGamePayment(journal, port, sale),
    recover: () => reconcileGamePayment(journal, port, order),
  };
}

describe('L04 one registration per game payment attempt', () => {
  it('rejects extended protection without consuming a registration or extending the hold', async () => {
    const { gate, request, start } = setup();
    const verified = gate.now;
    const at = (ms: number) => new Date(verified + ms).toISOString();
    gate.protection.validUntil = at(300_001);
    await expect(start()).rejects.toThrow('SALE_PROTECTION_UNVERIFIED');
    gate.protection.validUntil = at(900_000);
    gate.now = verified + 300_000;
    await expect(start()).rejects.toThrow('SALE_PROTECTION_UNVERIFIED');
    gate.protection.verifiedAt = at(300_000);
    gate.protection.validUntil = at(600_000);
    gate.holdExpiresAt = at(300_000);
    await expect(start()).rejects.toThrow('SALE_HOLD_EXPIRED');
    expect(request).not.toHaveBeenCalled();
  });

  it.each(['2030-02-31T12:00:00Z', '2030-02-01T12:00:00', '2030-01-16', '2030-01-15T24:00:00Z'])(
    'does not normalize invalid or unzoned expiry %s',
    async (value) => {
      const invalidProof = setup();
      invalidProof.gate.protection.validUntil = value;
      await expect(invalidProof.start()).rejects.toThrow('SALE_PROTECTION_UNVERIFIED');
      expect(invalidProof.request).not.toHaveBeenCalled();
      const invalidHold = setup();
      invalidHold.gate.holdExpiresAt = value;
      await expect(invalidHold.start()).rejects.toThrow('SALE_HOLD_EXPIRED');
      expect(invalidHold.request).not.toHaveBeenCalled();
    },
  );

  it.each([
    { courtId: '' },
    { courtId: '00000000-0000-0000-0000-000000000000' },
    { mappingVersion: undefined },
    { poolVersion: 0 },
    { poolVersion: 1.5 },
    { mappingVersion: 2147483648 },
    { serviceVersion: 0 },
    { startsAt: '2030-01-16T15:00:00' },
    { endsAt: '2030-01-16T16:30:00' },
  ])('rejects invalid scope even on matching snapshots %j', async (patch) => {
    const { gate, order, start, request } = setup();
    Object.assign(gate.protection, patch);
    Object.assign(gate.order, patch);
    await expect(start({ ...order, ...patch } as PaymentOrder)).rejects.toThrow(
      'SALE_VERSION_CONFLICT',
    );
    expect(request).not.toHaveBeenCalled();
  });

  it.each([
    { evidenceId: '' },
    { expectedVersion: -1 },
    { mappingVersion: 0 },
    { verifiedAt: '2030-01-14' },
    { startsAt: '2030-01-15' },
    { endsAt: '2030-02-31T12:00:00Z' },
  ])('rejects malformed protection evidence %j', async (patch) => {
    const { gate, start, request } = setup();
    Object.assign(gate.protection, patch);
    await expect(start()).rejects.toThrow('SALE_PROTECTION_UNVERIFIED');
    expect(request).not.toHaveBeenCalled();
  });

  it('requires the private tax identity of the pinned version despite matching account records', async () => {
    const first = setup();
    const second = setup();
    await second.start();
    for (const { route } of [first, second]) {
      for (const account of [route.seller, route.acquiring, route.fiscal])
        account.inn = '1'.repeat(10);
    }
    await expect(first.start()).rejects.toThrow('SALE_PROFILE_INACTIVE');
    await expect(second.recover()).rejects.toThrow('SALE_PROFILE_INACTIVE');
    expect(first.request).not.toHaveBeenCalled();
    expect(second.request).toHaveBeenCalledTimes(1);
  });

  it('fails closed without disclosing registry errors or issuing an attempt', async () => {
    const { route, start, request } = setup();
    route.matchesPublishedInn = () => {
      throw new Error('test registry offline');
    };
    await expect(start()).rejects.toThrow(/^SALE_PROFILE_INACTIVE$/);
    Reflect.deleteProperty(route, 'matchesPublishedInn');
    await expect(start()).rejects.toThrow(/^SALE_PROFILE_INACTIVE$/);
    expect(request).not.toHaveBeenCalled();
  });

  it('refuses a different price before claiming even the first registration', async () => {
    const { order, start, request } = setup();
    await expect(start({ ...order, amountMinor: 1 })).rejects.toThrow('SALE_VERSION_CONFLICT');
    expect(request).not.toHaveBeenCalled();
  });

  it('checks private route identity again between durable claim and dispatch', async () => {
    const { route, start, request } = setup();
    const pending = start();
    route.acquiring.merchantId = other;
    await expect(pending).rejects.toThrow('SALE_PROFILE_INACTIVE');
    route.acquiring.merchantId = merchantId;
    await expect(start()).resolves.toMatchObject({ paymentStatus: 'registration_unknown' });
    expect(request).not.toHaveBeenCalled();
  });

  it('preserves a capture found by the worker before a late registration reply', async () => {
    const { start, recover, request } = setup();
    let finish!: (value: unknown) => void;
    request.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const delayed = start();
    await Promise.resolve();
    const settled = await recover();
    expect(settled.paymentStatus).toBe('captured');
    finish(registration);
    await expect(delayed).resolves.toEqual(settled);
    expect(request.mock.calls.map((c) => c[0])).toEqual([
      'register.do',
      'getOrderStatusExtended.do',
      'getOrderStatusExtended.do',
    ]);
  });

  it('rechecks an observed decline without granting a second registration', async () => {
    const { start, recover, request } = setup();
    await start();
    request.mockResolvedValueOnce({
      ...captured,
      orderStatus: 6,
      actionCode: -2007,
      paymentAmountInfo: {
        ...captured.paymentAmountInfo,
        paymentState: 'DECLINED',
        approvedAmount: 0,
        depositedAmount: 0,
      },
    });
    await expect(recover()).resolves.toMatchObject({
      paymentStatus: 'declined',
      requiresReconciliation: true,
    });
    await start();
    await expect(recover()).resolves.toMatchObject({ paymentStatus: 'captured' });
    expect(request.mock.calls.filter((c) => c[0] === 'register.do')).toHaveLength(1);
  });

  it('requires exactly one matching, current profile and fresh exclusive coverage', async () => {
    const { gate, order, request, start } = setup();
    gate.heads.push(order.seller);
    await expect(start()).rejects.toThrow('SALE_PROFILE_INACTIVE');
    gate.heads.pop();
    gate.now = Date.parse(gate.protection.validUntil);
    await expect(start()).rejects.toThrow('SALE_PROTECTION_UNVERIFIED');
    gate.now = Date.parse(gate.protection.verifiedAt);
    await expect(start({ ...order, courtId: other })).rejects.toThrow('SALE_PROTECTION_UNVERIFIED');
    await expect(start({ ...order, serviceVersion: order.serviceVersion + 1 })).rejects.toThrow(
      'SALE_PROFILE_INACTIVE',
    );
    gate.payable = false;
    await expect(start()).rejects.toThrow('SALE_HOLD_EXPIRED');
    expect(request).not.toHaveBeenCalled();
  });

  it.each([
    [
      'merchant',
      (r: TestSettlementRoute) => {
        r.acquiring.merchantId = other;
      },
    ],
    [
      'cashbox',
      (r: TestSettlementRoute) => {
        r.fiscal.cashboxId = other;
      },
    ],
    [
      'cashbox owner',
      (r: TestSettlementRoute) => {
        r.fiscal.sellerId = other;
      },
    ],
    [
      'acquiring tenant',
      (r: TestSettlementRoute) => {
        r.acquiring.tenantId = other;
      },
    ],
    [
      'tax profile',
      (r: TestSettlementRoute) => {
        r.fiscal.inn = '1'.repeat(10);
      },
    ],
    [
      'policy version',
      (r: TestSettlementRoute) => {
        r.fiscal.policyVersion++;
      },
    ],
    [
      'route reference',
      (r: TestSettlementRoute) => {
        r.fiscal.routeId = other;
      },
    ],
  ] as const)('rejects a changed %s before contacting the emulator', async (_, change) => {
    const { route, request, start } = setup();
    change(route);
    await expect(start()).rejects.toThrow('SALE_PROFILE_INACTIVE');
    expect(request).not.toHaveBeenCalled();
  });

  it('pins the first claim across competing keys, lost replies and replay', async () => {
    const { order, request, start, recover } = setup();
    request.mockRejectedValueOnce(new Error('lost'));
    const [a, b] = await Promise.all([start(), start()]);
    expect(a).toEqual({
      ...attemptWithoutAction(),
      paymentStatus: 'registration_unknown',
      requiresReconciliation: true,
    });
    expect(b).toEqual(a);
    await expect(start({ ...order, amountMinor: 1 })).rejects.toThrow('SALE_VERSION_CONFLICT');
    await expect(start({ ...order, attemptId: other })).rejects.toThrow('SALE_VERSION_CONFLICT');
    expect(request).toHaveBeenCalledTimes(1);
    expect(request.mock.calls[0]?.slice(0, 2)).toEqual([
      'register.do',
      { orderNumber: number, amount: '800000', currency: '643' },
    ]);
    const verified = await recover();
    expect(verified).toEqual({
      ...attemptWithoutAction(),
      paymentStatus: 'captured',
      requiresReconciliation: false,
    });
    expect(request.mock.calls.slice(1).map((call) => call.slice(0, 2))).toEqual([
      ['getOrderStatusExtended.do', { orderNumber: number }],
      ['getOrderStatusExtended.do', { orderId: bankId }],
    ]);
    await expect(recover()).resolves.toEqual(verified);
    await expect(start()).resolves.toEqual(verified);
    expect(request).toHaveBeenCalledTimes(3);
  });

  it('does not settle a lost registration on conflicting reads by number and provider ID', async () => {
    const { request, start, recover } = setup();
    request
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(captured)
      .mockResolvedValueOnce({ ...captured, orderId: other });
    await start();
    await expect(recover()).resolves.toMatchObject({
      paymentStatus: 'unknown',
      requiresReconciliation: true,
    });
    await start();
    expect(request).toHaveBeenCalledTimes(3);
  });

  it('rejects invalid register destinations and bounds an unresponsive emulator', async () => {
    vi.useFakeTimers();
    try {
      const first = setup();
      first.request.mockResolvedValueOnce({
        ...registration,
        formUrl: registration.formUrl + '&other=true',
      });
      await expect(first.start()).resolves.toMatchObject({ paymentStatus: 'registration_unknown' });
      const second = setup();
      second.request.mockImplementationOnce(() => new Promise(() => {}));
      const pending = second.start();
      await vi.advanceTimersByTimeAsync(6000);
      await expect(pending).resolves.toMatchObject({ paymentStatus: 'registration_unknown' });
      expect(second.request.mock.calls[0]?.[2].aborted).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('reconciles an old attempt even after revocation and replacement, only on the original merchant', async () => {
    const { gate, order, route, start, request, recover } = setup();
    await start();
    const revoked = applySellerProfile(publisher, order.seller, { ...profile, state: 'revoked' });
    const replacement = applySellerProfile(
      publisher,
      revoked,
      { ...profile, sellerProfileVersion: 4 },
      inventory(),
    );
    gate.heads = [replacement];
    route.acquiring.merchantId = other;
    await expect(recover()).rejects.toThrow('SALE_PROFILE_INACTIVE');
    expect(request).toHaveBeenCalledTimes(1);
    route.acquiring.merchantId = merchantId;
    await expect(recover()).resolves.toMatchObject({ paymentStatus: 'captured' });
    const fresh = setup();
    fresh.gate.heads = [revoked];
    await expect(fresh.start()).rejects.toThrow('SALE_PROFILE_INACTIVE');
    fresh.gate.heads = [replacement];
    await expect(fresh.start()).rejects.toThrow('SALE_PROFILE_INACTIVE');
    expect(fresh.request).not.toHaveBeenCalled();
  });

  it('does not treat an authorization as capture or disclose bank details', async () => {
    const { request, start, recover } = setup();
    await expect(start()).resolves.toEqual({
      ...attemptWithoutAction(),
      paymentStatus: 'registered',
      requiresReconciliation: true,
    });
    request.mockResolvedValueOnce({
      ...captured,
      orderStatus: 1,
      paymentAmountInfo: {
        ...captured.paymentAmountInfo,
        paymentState: 'APPROVED',
        depositedAmount: 0,
      },
    });
    await expect(recover()).resolves.toMatchObject({
      paymentStatus: 'authorized',
      requiresReconciliation: true,
    });
    await expect(recover()).resolves.toMatchObject({
      paymentStatus: 'captured',
      requiresReconciliation: false,
    });
  });

  it.each([
    { merchantId: other },
    { orderId: other },
    { orderNumber: '0'.repeat(32) },
    { amount: 1 },
    { currency: '840' },
    { actionCode: 5 },
    { chargeback: true },
    { refunds: [{}] },
    { paymentAmountInfo: { ...captured.paymentAmountInfo, refundedAmount: 1 } },
    { paymentAmountInfo: { ...captured.paymentAmountInfo, depositedAmount: 1 } },
    { paymentAmountInfo: { ...captured.paymentAmountInfo, approvedAmount: 1 } },
  ])('keeps contradictory bank evidence unresolved %j', async (patch) => {
    const { request, start, recover } = setup();
    await start();
    request.mockResolvedValueOnce({ ...captured, ...patch });
    await expect(recover()).resolves.toMatchObject({
      paymentStatus: 'unknown',
      requiresReconciliation: true,
    });
    await start();
    expect(request).toHaveBeenCalledTimes(2);
  });
});

function attemptWithoutAction() {
  return { orderId: attempt.orderId, attemptId: attempt.attemptId };
}
