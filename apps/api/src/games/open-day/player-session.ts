import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import { resolveLocalGameActor } from '../local-actor/local-actor.js';
import { requireSale } from '../local-orders/order.js';
import { checkMode, principal, type OpenOptions } from '../open-seats/contract.js';
import { bindPlayerDay, type Current } from './host.js';
import { bindCreationJournal } from './journal.js';
import { bindSeatJournal } from './seat-journal.js';

type Identity = Parameters<typeof resolveLocalGameActor>;
const lifetime = z.object({ exp: z.int().positive().max(8640000000000) });

// Only after Fastify authentication and tenant resolution. A request-local
// pointer is never a session credential. Recovery after re-login must rebind.
export async function bindPlayerSession(
  options: OpenOptions,
  request: FastifyRequest,
  auth: Identity[1],
  audience: Identity[2],
): Promise<Current> {
  const expected = Object.freeze({
    JWT_AUDIENCE: audience.JWT_AUDIENCE,
    JWT_ADMIN_AUDIENCE: audience.JWT_ADMIN_AUDIENCE,
  });
  async function verify() {
    checkMode(options);
    const p = principal.safeParse(await options.authorize(request, 'user'));
    requireSale(p.success, 'FORBIDDEN');
    const expiration = lifetime.parse(request.padlHubClaims).exp;
    const actor = await resolveLocalGameActor(request, auth, expected);
    requireSale(
      actor.tenantId === p.data.tenantId &&
        actor.userId === p.data.actorId &&
        typeof options.canReadCreation === 'function' &&
        (await options.canReadCreation(Object.freeze(p.data))) === true &&
        expiration > Date.now() / 1000,
      'FORBIDDEN',
    );
    return { actor, subject: p.data, expiration };
  }
  const first = await verify();
  const grant = Object.freeze({
    ...first.subject,
    grantId: randomUUID(),
    permission: 'games.play' as const,
    expiresAt: new Date(first.expiration * 1000).toISOString(),
  });
  return async (req) => {
    requireSale(req === request && isDeepStrictEqual(await verify(), first), 'FORBIDDEN');
    return grant;
  };
}

export async function bindAuthenticatedPlayerDay(
  options: OpenOptions,
  request: FastifyRequest,
  auth: Identity[1],
  audience: Identity[2],
  day: string,
) {
  const session = await bindPlayerSession(options, request, auth, audience);
  const { journal, create, quote, seatQuote } = await bindCreationJournal(
    options,
    request,
    day,
    session,
  );
  const reader = await bindPlayerDay(options, request, day, session, journal);
  const seatJournal = await bindSeatJournal(options, request, day, session);
  return { ...reader, create, quote, seatQuote, seatJournal };
}
