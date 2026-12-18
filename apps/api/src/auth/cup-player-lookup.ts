import { randomUUID } from 'node:crypto';
import type { VivaProfilePhoneLinkLookup } from './auth-service.js';
import {
  authentic,
  digest,
  exactObject,
  lifetimeMs,
  phonePattern,
  route,
  signature,
  uuid,
} from './player-card-protocol.js';

export interface VerifiedPlayerLookup {
  readonly phoneE164: string;
  readonly correlationId: string;
  readonly requireActive: true;
  readonly tenantId: string;
  readonly actorId: string;
  readonly familyId: string;
  readonly challengeId: string;
  readonly expiresAt: string;
}

const unavailable = () => new Error('CUP_PLAYER_LOOKUP_UNAVAILABLE');

async function send(
  step: 'challenge' | 'resolve',
  id: string,
  body: object,
  signal: AbortSignal,
): Promise<unknown> {
  const response = await fetch('https://padlhub.su' + route + '/' + step, {
    method: 'POST',
    redirect: 'error',
    signal,
    headers: {
      'X-Correlation-ID': id,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify(body),
  });
  if (response.status !== 200) throw unavailable();
  return response.json();
}

// No caller-selected host, target identity or provider credentials. Only the
// verified PLAYER_ID challenge path creates this request. Never fall back.
export function createCupPlayerLookup(
  secret: string,
  metric: (outcome: string, ms: number, requestId: string) => void,
) {
  let failures = 0;
  let openUntil = 0;
  return async (input: VerifiedPlayerLookup): Promise<VivaProfilePhoneLinkLookup> => {
    const started = Date.now();
    const id = randomUUID();
    if (started < openUntil) {
      metric('CIRCUIT_OPEN', 0, id);
      throw unavailable();
    }
    const expires = Math.min(Date.parse(input.expiresAt), started + lifetimeMs);
    if (!Number.isFinite(expires) || expires <= started || !phonePattern.test(input.phoneE164))
      throw unavailable();
    const signal = AbortSignal.timeout(Math.min(8000, expires - started));
    const binding = signature(
      secret,
      'binding',
      input.tenantId,
      input.actorId,
      input.familyId,
      input.challengeId,
      input.phoneE164,
    );
    try {
      const ticket = await send(
        'challenge',
        id,
        { binding, expires, proof: signature(secret, 'challenge', id, binding, expires) },
        signal,
      );
      if (
        !exactObject(ticket, ['nonce', 'proof']) ||
        typeof ticket.nonce !== 'string' ||
        !digest.test(ticket.nonce) ||
        !authentic(ticket.proof, signature(secret, 'ticket', id, binding, expires, ticket.nonce)) ||
        Date.now() >= expires ||
        signal.aborted
      )
        throw unavailable();
      const { nonce } = ticket;
      const card = await send(
        'resolve',
        id,
        {
          nonce,
          phone: input.phoneE164,
          proof: signature(secret, 'resolve', id, binding, expires, nonce, input.phoneE164),
        },
        signal,
      );
      if (
        !exactObject(card, ['kind', 'proof', 'providerClientId']) &&
        !exactObject(card, ['kind', 'proof'])
      )
        throw unavailable();
      const kind = card.kind;
      let result: VivaProfilePhoneLinkLookup;
      if (
        kind === 'MATCHED' &&
        typeof card.providerClientId === 'string' &&
        uuid.test(card.providerClientId)
      ) {
        result = { kind, providerClientId: card.providerClientId };
      } else if ((kind === 'NOT_FOUND' || kind === 'AMBIGUOUS') && !('providerClientId' in card)) {
        result = { kind };
      } else throw unavailable();
      if (
        !authentic(
          card.proof,
          signature(
            secret,
            'result',
            id,
            binding,
            expires,
            nonce,
            result.kind,
            result.kind === 'MATCHED' ? result.providerClientId : '',
          ),
        ) ||
        Date.now() >= expires ||
        signal.aborted
      )
        throw unavailable();
      failures = 0;
      metric(result.kind, Date.now() - started, id);
      return result;
    } catch {
      if (++failures >= 3) openUntil = Date.now() + 60000;
      metric('UNAVAILABLE', Date.now() - started, id);
      throw unavailable();
    }
  };
}
