import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import type { Pool } from 'pg';
import { it, expect, vi } from 'vitest';
import {
  pilotPhoneIndex,
  shortGiftCode,
  salesDigest,
} from '../packages/gift-certificates/src/verification.js';
import { verifier, verificationServer, pilotPhoneLookup } from './gift-verification.js';
import { salesLookup } from './gift-sales-lookup.js';

const tenant = randomUUID(),
  actor = 'a'.repeat(64),
  phone = '+70000000000';
const key = randomBytes(32),
  phoneKey = randomBytes(32);
const code = '23456789ABCDEFGHJKLM';
const issued = new Date('2026-01-01T12:00:00Z');
const certificate = randomUUID();
const row = { certificate, issued, paid: true, amount: 1000, held: false, refunded: 0 };

it('uses only scoped digests for a closed pilot and merges historical phone results', async () => {
  const index = pilotPhoneIndex(tenant, phone, key, phoneKey);
  const old = createHmac('sha256', key)
    .update(JSON.stringify(['gift106-phone-v1', tenant, phone]))
    .digest('hex');
  expect(index.stored).toEqual(old);
  expect(() => pilotPhoneLookup(randomUUID(), phoneKey, index)).toThrow();
  expect(() => pilotPhoneLookup(tenant, key, index)).toThrow();
  const query = vi.fn().mockResolvedValue({ rows: [row] });
  const verify = vi.fn().mockResolvedValue([]);
  const lookup = verifier({
    tenant,
    pool: { query },
    legacy: { verify, shortNamespaceFree: () => Promise.resolve(true) },
    sales: () => Promise.resolve([]),
    phoneDigest: pilotPhoneLookup(tenant, phoneKey, index),
  });
  const result = await lookup(actor, { code });
  expect(result.certificates[0]).toMatchObject({
    source: 'GIFT106',
    paymentStatus: 'PAID',
    activationStatus: 'UNKNOWN',
    bindingStatus: 'UNKNOWN',
    refundStatus: 'NONE',
  });
  expect(verify).not.toHaveBeenCalled();
  expect(query.mock.calls[0]?.[1]).toEqual([
    tenant,
    actor,
    'code',
    createHash('sha256').update(code).digest('hex'),
  ]);
  expect(await lookup(actor, { phone })).toEqual(result);
  expect(query.mock.calls[1]?.[1]).toEqual([tenant, actor, 'phone', old]);
  expect(verify).toHaveBeenCalledWith(tenant, { phone });
  expect(JSON.stringify(result)).not.toContain(old);
  for (const [changes, refundStatus] of [
    [{ held: true }, 'HOLD'],
    [{ refunded: 1 }, 'PARTIAL'],
    [{ refunded: 1000 }, 'REFUNDED'],
  ] as const) {
    query.mockResolvedValueOnce({ rows: [{ ...row, ...changes }] });
    expect((await lookup(actor, { code })).certificates[0]?.refundStatus).toEqual(refundStatus);
  }
  verify.mockResolvedValueOnce(null);
  await expect(lookup(actor, { phone })).rejects.toThrow();
  query.mockResolvedValueOnce({ rows: Array(11).fill(row) });
  await expect(lookup(actor, { code })).rejects.toThrow();
});

it('preserves canonical case, transaction scope and never retries a failed query', async () => {
  const query = vi.fn().mockResolvedValue({ rows: [] });
  const release = vi.fn();
  const sales = salesLookup(
    { connect: () => Promise.resolve({ query, release }) } as unknown as Pool,
    key,
    phoneKey,
  );
  const canonical = 'PhuL02-ABC123';
  expect(shortGiftCode('phul02-abc123')).toBe(canonical);
  await sales(tenant, { code: 'PHUL02-ABC123' });
  expect(query.mock.calls[0]?.[0]).toBe('begin read only');
  expect(query.mock.calls[1]?.[1]).toEqual([tenant]);
  expect(query.mock.calls[2]?.[1]).toEqual([
    tenant,
    true,
    createHmac('sha256', key).update(canonical).digest('hex'),
  ]);
  expect(query.mock.calls[3]?.[0]).toBe('commit');
  await sales(tenant, { phone });
  expect(query.mock.calls[6]?.[1]).toEqual([tenant, false, salesDigest(phoneKey, phone)]);
  query.mockRejectedValueOnce(new Error('fail'));
  await expect(sales(tenant, { phone })).rejects.toThrow();
  expect(query.mock.calls.at(-1)?.[0]).toBe('rollback');
  expect(release).toHaveBeenCalledTimes(3);
});

it('rejects partial, forged and ambiguous queries; fails closed when any required source is missing', async () => {
  const sales = vi.fn().mockResolvedValue([]);
  const server = verificationServer(
    verifier({
      tenant,
      pool: { query: vi.fn() },
      legacy: {
        verify: (_, input) =>
          Promise.resolve('code' in input && input.code === 'OLD-!@#$%^&()*' ? [] : null),
        shortNamespaceFree: () => Promise.resolve(true),
      },
      sales,
    }),
  );
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    async function check(query: unknown, status: number) {
      const response = await fetch(
        'http://127.0.0.1:' + (server.address() as AddressInfo).port + '/lookup',
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ actorRef: actor, query }),
        },
      );
      expect(response.status).toBe(status);
      await response.text();
    }
    await check({ phone: '123' }, 400);
    await check({ code, phone }, 400);
    await check({ code, tenant }, 400);
    await check({ code: 'PhuL02-abc123' }, 200);
    expect(sales).toHaveBeenCalledWith(tenant, { code: 'PHUL02-ABC123' });
    await check({ phone }, 503);
    await check({ code: 'OLD-123' }, 503);
    await check({ code: 'old-!@#$%^&()*' }, 200);
    await check({ code: 'OLD-?id=1' }, 400);
    await check({ code: 'PhuL02-ABC!23' }, 503);
  } finally {
    server.close();
  }
});

it('refuses short codes if historical stock is ambiguous or unavailable', async () => {
  const sales = vi.fn();
  for (const free of [false, null]) {
    const lookup = verifier({
      tenant,
      pool: { query: vi.fn() },
      sales,
      legacy: {
        verify: () => Promise.resolve([]),
        shortNamespaceFree: () => Promise.resolve(free),
      },
    });
    await expect(lookup(actor, { code: 'PHUL02-ABC123' })).rejects.toThrow(
      'CODE_NAMESPACE_UNVERIFIED',
    );
  }
  expect(sales).not.toHaveBeenCalled();
});

it('rechecks stock before trusting a previously free prefix after a minute', async () => {
  vi.useFakeTimers();
  try {
    const free = vi.fn().mockResolvedValueOnce(true).mockResolvedValue(false);
    const lookup = verifier({
      tenant,
      pool: { query: vi.fn() },
      sales: () => Promise.resolve([]),
      legacy: { verify: () => Promise.resolve([]), shortNamespaceFree: free },
    });
    const input = { code: 'PHUL02-ABC123' };
    await Promise.all([lookup(actor, input), lookup(actor, input)]);
    await lookup(actor, input);
    expect(free).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(60000);
    await expect(lookup(actor, input)).rejects.toThrow('CODE_NAMESPACE_UNVERIFIED');
  } finally {
    vi.useRealTimers();
  }
});
