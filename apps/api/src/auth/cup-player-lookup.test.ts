import { randomBytes, randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createCupPlayerLookup } from './cup-player-lookup.js';
import { signature } from './player-card-protocol.js';

const key = randomBytes(32).toString('base64url');
const input = {
  tenantId: randomUUID(),
  actorId: randomUUID(),
  familyId: randomUUID(),
  challengeId: randomUUID(),
  correlationId: 'caller-correlation',
  phoneE164: '+79990000001',
  requireActive: true as const,
  expiresAt: new Date(Date.now() + 60000).toISOString(),
};
const clientId = randomUUID();

function fixture(
  mode:
    | 'MATCHED'
    | 'NOT_FOUND'
    | 'AMBIGUOUS'
    | 'tampered'
    | 'extra'
    | 'timeout'
    | 'wrongSession'
    | 'invalidTicket'
    | 'redirect',
) {
  const metric = vi.fn();
  const lookup = createCupPlayerLookup(key, metric);
  const nonce = randomBytes(32).toString('hex');
  let expires = 0;
  let id = '';
  const binding = signature(
    key,
    'binding',
    input.tenantId,
    input.actorId,
    input.familyId,
    input.challengeId,
    input.phoneE164,
  );
  const transport = vi.fn((url: string, init: RequestInit) => {
    expect(init).toMatchObject({ method: 'POST', redirect: 'error' });
    expect(init.signal).toBeDefined();
    const correlation = new Headers(init.headers).get('x-correlation-id');
    const raw = init.body as string;
    expect(raw).not.toContain(key);
    for (const value of [input.actorId, input.familyId, input.tenantId, input.challengeId])
      expect(raw).not.toContain(value);
    if (mode === 'timeout') throw Error('DO_NOT_LOG ' + input.phoneE164);
    if (mode === 'redirect') return Response.redirect('https://example.invalid/');
    if (url.endsWith('/challenge')) {
      expect(url).toBe('https://padlhub.su/api/internal/lk2/player-card/v1/challenge');
      id = correlation ?? '';
      expect(id).not.toBe(input.correlationId);
      expires = (JSON.parse(raw) as { expires: number }).expires;
      expect(JSON.parse(raw)).toEqual({
        binding,
        expires,
        proof: signature(key, 'challenge', id, binding, expires),
      });
      return Response.json({
        nonce,
        proof: signature(
          key,
          'ticket',
          id,
          binding,
          expires,
          mode === 'invalidTicket' ? 'wrong' : nonce,
        ),
      });
    }
    expect(url).toBe('https://padlhub.su/api/internal/lk2/player-card/v1/resolve');
    expect(correlation).toBe(id);
    expect(JSON.parse(raw)).toEqual({
      nonce,
      phone: input.phoneE164,
      proof: signature(key, 'resolve', id, binding, expires, nonce, input.phoneE164),
    });
    const kind = mode === 'NOT_FOUND' || mode === 'AMBIGUOUS' ? mode : 'MATCHED';
    return Response.json({
      kind,
      ...(kind === 'MATCHED'
        ? { providerClientId: mode === 'tampered' ? randomUUID() : clientId }
        : {}),
      ...(mode === 'extra' ? { phone: input.phoneE164 } : {}),
      proof: signature(
        key,
        'result',
        id,
        mode === 'wrongSession' ? 'other' : binding,
        expires,
        nonce,
        kind,
        kind === 'MATCHED' ? clientId : '',
      ),
    });
  });
  vi.stubGlobal('fetch', transport);
  return { lookup, transport, metric };
}

afterEach(() => vi.unstubAllGlobals());
describe('CUP verified player lookup', () => {
  it.each(['MATCHED', 'AMBIGUOUS', 'NOT_FOUND'] as const)(
    'accepts only a request-bound %s',
    async (kind) => {
      const { lookup, transport, metric } = fixture(kind);
      await expect(lookup(input)).resolves.toEqual({
        kind,
        ...(kind === 'MATCHED' ? { providerClientId: clientId } : {}),
      });
      expect(transport).toHaveBeenCalledTimes(2);
      expect(metric).toHaveBeenCalledExactlyOnceWith(kind, expect.any(Number), expect.any(String));
    },
  );
  it.each(['tampered', 'extra', 'wrongSession', 'invalidTicket', 'redirect', 'timeout'] as const)(
    'fails closed without fallback after %s',
    async (mode) => {
      const { lookup, metric, transport } = fixture(mode);
      await expect(lookup(input)).rejects.toThrow('CUP_PLAYER_LOOKUP_UNAVAILABLE');
      expect(transport).toHaveBeenCalledTimes(
        ['invalidTicket', 'redirect', 'timeout'].includes(mode) ? 1 : 2,
      );
      expect(metric).toHaveBeenCalledExactlyOnceWith(
        'UNAVAILABLE',
        expect.any(Number),
        expect.any(String),
      );
    },
  );
  it('rejects expired challenges and stops contacting a failing peer', async () => {
    const { lookup, transport } = fixture('timeout');
    await expect(lookup({ ...input, expiresAt: new Date(0).toISOString() })).rejects.toThrow();
    expect(transport).not.toHaveBeenCalled();
    for (let i = 0; i < 4; i++) await expect(lookup(input)).rejects.toThrow();
    expect(transport).toHaveBeenCalledTimes(3);
  });
});

// Fixed vectors calculated independently from the wire contract. Keep in both repositories.
it('matches the LK2 / CUP v1 signature vectors', () => {
  const fixtureKey = Buffer.from(Array.from({ length: 32 }, (_, i) => i)).toString('base64url');
  const id = '11111111-1111-4111-8111-111111111111';
  const expires = 1700000000000;
  const nonce = 'a'.repeat(64);
  const number = '+79990000001';
  const binding = signature(fixtureKey, 'binding', 'tenant', 'actor', 'session', 'otp', number);
  const actual = [
    binding,
    signature(fixtureKey, 'challenge', id, binding, expires),
    signature(fixtureKey, 'ticket', id, binding, expires, nonce),
    signature(fixtureKey, 'resolve', id, binding, expires, nonce, number),
    signature(fixtureKey, 'result', id, binding, expires, nonce, 'MATCHED', id),
    signature(fixtureKey, 'result', id, binding, expires, nonce, 'AMBIGUOUS', ''),
    signature(fixtureKey, 'result', id, binding, expires, nonce, 'NOT_FOUND', ''),
  ];
  expect(actual).toEqual([
    'af1b24d9033d722a24cf67bcd34aeed51343921dfb8c5a45ad5b49c36810f4a3',
    '8a29cfe3d973c9f1f1ea7af0ca8905354dfe1d5af4cebab0c16eed10429fa823',
    'ef217ac0d7c9a1c17fd0bd8a205877160d4f55174958506f1ad07bf87aeba734',
    'ce43861f67945b81568c7024408b64f042db5fe1089f8e640abdbd3d15dcb2ef',
    '1aa72211dec9405ddb4fb950b2caa7e86326cc1b8205bd2f97d18fef43884262',
    'd8e8ae321c57af3ecf06c9a45c1378b3f3fa1fdfe80a6e77a421c9acdde140bf',
    'b56a4a13116f062e9dfa7e9fd3b8b2566fc3d5aaf6f849bb93b347dfa85b6cc5',
  ]);
});
