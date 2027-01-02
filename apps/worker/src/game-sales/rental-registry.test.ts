import { it, expect } from 'vitest';
import fixture from '../../../../packages/api-contracts/src/fixtures/game-sales-v1.json';
import { checkPolicy, type FiscalPolicy } from './fiscal-adapter.js';
import { rentalRegistry } from './rental-registry.js';
const id = (n: number) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');

function setup() {
  const merchantId = id(201),
    cashboxId = id(202),
    bank = false;
  const policy: FiscalPolicy = {
    seller: {
      profile: {
        ...fixture.profile,
        state: 'published',
        environment: 'test',
        sellerKind: 'legal_entity',
        channel: 'lk2_web',
        fiscalIssuer: bank ? 'bank' : 'direct',
      },
      merchantId,
      cashboxId,
    },
    approvalId: id(210),
    bankIssues: bank,
    directIssues: !bank,
    ofdId: id(211),
    registerId: id(212),
    serviceName: 'Тестовая аренда корта',
    online: true,
    settlementAddress: 'https://games.invalid',
    ffd: '1.2',
    taxSystemCode: 1,
    vatCode: 0,
    prepayment: id(213),
    settlement: id(214),
    refundAdvance: id(215),
    refundSettled: id(216),
    protectionSeconds: 60,
  };

  const { validFrom, validUntil } = policy.seller.profile;
  const tax = '0'.repeat(10);
  const record = {
    category: 'court_rental',
    acquiring: 'alfa',
    issuer: 'cloudkassir',
    policy: structuredClone(policy),
    sellerIdentity: tax,
    merchantIdentity: tax,
    registerIdentity: tax,
    merchantProof: id(310),
    registerProof: id(311),
    ofdProof: id(312),
    validFrom,
    validUntil,
  };
  return { policy, record, now: Date.parse(validFrom) };
}
it('pins the exact revision and checks revocation for each issue without publishing evidence', () => {
  const { policy, record, now } = setup();
  let active = true;
  const reg = rentalRegistry(
    policy,
    () => (active ? record : null),
    () => now,
  );
  const initial = structuredClone(policy);
  policy.vatCode++;
  expect(checkPolicy(reg, initial.seller)).toEqual(initial);
  expect(reg.approved(policy)).toBe(false);
  active = false;
  expect(() => checkPolicy(reg, initial.seller)).toThrow('FISCAL_TEMPLATE_BLOCKED');
});
it('rejects another seller, register, item, expiry, reused evidence or policy revision', () => {
  const { policy, record, now } = setup();
  for (const delta of [
    { merchantIdentity: '1'.repeat(10) },
    { registerIdentity: '1'.repeat(10) },
    { category: 'gift' },
    { issuer: 'bank' },
    { acquiring: 'other' },
    { validUntil: record.validFrom },
    { ofdProof: record.registerProof },
    { policy: { ...policy, registerId: id(999) } },
    { extra: true },
  ]) {
    expect(() =>
      checkPolicy(
        rentalRegistry(
          policy,
          () => ({ ...record, ...delta }),
          () => now,
        ),
        policy.seller,
      ),
    ).toThrow('FISCAL_TEMPLATE_BLOCKED');
  }
  const reg = rentalRegistry(
    policy,
    () => record,
    () => now,
  );
  expect(() => checkPolicy(reg, { ...policy.seller, merchantId: id(999) })).toThrow();
  expect(() =>
    checkPolicy(
      rentalRegistry(
        policy,
        () => record,
        () => Date.parse(record.validUntil),
      ),
      policy.seller,
    ),
  ).toThrow();
});
it('requires four different rental templates and a single direct issuer even for matched copies', () => {
  const { policy, record, now } = setup();
  for (const delta of [
    { settlement: null },
    { refundAdvance: policy.prepayment },
    { bankIssues: true },
    { serviceName: 'Подарочный сертификат' },
    {
      seller: { ...policy.seller, profile: { ...policy.seller.profile, sellerProfileVersion: 0 } },
    },
  ]) {
    const item = { ...policy, ...delta };
    expect(() =>
      checkPolicy(
        rentalRegistry(
          item,
          () => ({ ...record, policy: item }),
          () => now,
        ),
        item.seller,
      ),
    ).toThrow();
  }
});
