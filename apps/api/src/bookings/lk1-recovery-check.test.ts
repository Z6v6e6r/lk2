import { createHash, generateKeyPairSync, randomUUID } from 'node:crypto';
import { jwtVerify } from 'jose';
import { describe, expect, it, vi } from 'vitest';
import { SubscriptionRuntimeActorDelegationIssuer } from '../subscriptions/subscription-runtime-actor-delegation-issuer.js';
import { createRecoveryCheck } from './lk1-recovery-check.js';

const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const issuer = new SubscriptionRuntimeActorDelegationIssuer({
  privateKeyPem: privateKey.export({ format: 'pem', type: 'pkcs8' }).toString(),
  keyId: 'fixture',
  issuer: 'synthetic-api',
  audience: 'synthetic-lk1',
  ttlSeconds: 60,
});
const input = {
  correlationId: randomUUID(),
  phoneE164: '+70000000000',
  providerClientId: randomUUID(),
};
const path = '/lk/integrations/v1/viva-profile-recovery-checks';
const json = { 'content-type': 'application/json; charset=utf-8' };

describe('LK1 private recovery read', () => {
  it.each(['CLEAR', 'CONFLICT', 'INCOMPLETE'])(
    'binds one offline read to a fresh operation and returns %s',
    async (verdict) => {
      const ids = new Set<string>();
      const check = createRecoveryCheck(issuer, async (url, init) => {
        expect(url).toBe('https://padlhub.su' + path);
        expect(init).toMatchObject({
          method: 'POST',
          redirect: 'error',
        });
        expect(init?.signal).toBeInstanceOf(AbortSignal);
        const headers = new Headers(init?.headers);
        expect(headers.get('x-correlation-id')).toBe(input.correlationId);
        const { protectedHeader, payload } = await jwtVerify(
          (headers.get('authorization') ?? '').slice(7),
          publicKey,
          {
            issuer: 'synthetic-api',
            audience: 'synthetic-lk1',
            algorithms: ['RS256'],
            subject: 'lk2-api',
          },
        );
        expect(protectedHeader).toEqual({
          alg: 'RS256',
          kid: 'fixture',
          typ: 'phub-viva-profile-recovery+jwt',
        });
        if (typeof init?.body !== 'string') throw Error('Expected JSON');
        const body = init.body;
        expect(JSON.parse(body)).toEqual({
          contractVersion: 1,
          operationId: payload.jti,
          phoneE164: input.phoneE164,
          providerClientId: input.providerClientId,
        });
        expect(payload).toMatchObject({
          scope: 'viva.profile.recovery.check',
          method: 'POST',
          path,
          contract_version: 1,
          tenant_key: 'local-padel',
          provider_tenant: 'iSkq6G',
          correlation_id: input.correlationId,
          request_sha256: createHash('sha256').update(body).digest('hex'),
        });
        expect(Number(payload.exp) - Number(payload.iat)).toBe(30);
        expect(payload.nbf).toBe(payload.iat);
        ids.add(String(payload.jti));
        return new Response(
          JSON.stringify({ contractVersion: 1, operationId: payload.jti, verdict }),
          { headers: json },
        );
      });
      expect(await check(input)).toBe(verdict);
      expect(await check(input)).toBe(verdict);
      expect(ids.size).toBe(2);
    },
  );
  it('rejects invalid proof before transport', async () => {
    const send = vi.fn();
    const check = createRecoveryCheck(issuer, send);
    for (const delta of [
      { phoneE164: 'bad' },
      { providerClientId: 'bad' },
      { correlationId: 'bad' },
    ]) {
      await expect(check({ ...input, ...delta })).rejects.toThrow('LK1_RECOVERY_UNAVAILABLE');
    }
    expect(send).not.toHaveBeenCalled();
  });
  it('fails closed on redirect, wrong operation, overflow, diagnostic responses and duplicate keys', async () => {
    for (const mode of [
      'redirect',
      'wrong',
      'large',
      'unknown',
      'duplicate',
      'disconnect',
      'html',
    ]) {
      const check = createRecoveryCheck(issuer, (_url, init) => {
        if (mode === 'disconnect') throw new Error(input.phoneE164);
        if (typeof init?.body !== 'string') throw Error('Expected JSON');
        const request = JSON.parse(init.body) as { operationId: string };
        const ok = JSON.stringify({
          contractVersion: 1,
          operationId: mode === 'wrong' ? randomUUID() : request.operationId,
          verdict: 'CLEAR',
        });
        return Promise.resolve(
          new Response(
            mode === 'large'
              ? ' '.repeat(513) + ok
              : mode === 'unknown'
                ? JSON.stringify({ ...request, verdict: 'CLEAR' })
                : mode === 'duplicate'
                  ? ok.replace('{', '{"verdict":"CONFLICT",')
                  : ok,
            { headers: mode === 'html' ? {} : json, status: mode === 'redirect' ? 302 : 200 },
          ),
        );
      });
      await expect(check(input)).rejects.toThrow('LK1_RECOVERY_UNAVAILABLE');
    }
  });
  it.each([401, 403, 429, 503])(
    'surfaces status %i once without logging the body',
    async (status) => {
      const send = vi
        .fn()
        .mockResolvedValue(
          new Response(input.phoneE164, { status, headers: { 'retry-after': '650' } }),
        );
      await expect(createRecoveryCheck(issuer, send)(input)).rejects.toMatchObject({
        status,
        backoffSeconds: 650,
        message: 'LK1_RECOVERY_UNAVAILABLE',
      });
      expect(send).toHaveBeenCalledTimes(1);
    },
  );
});
