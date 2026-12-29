import type { FastifyRequest } from 'fastify';
import { z } from 'zod';

import type { AccessSessionIdentity, AuthService } from '../../auth/auth-service.js';

const id = z.uuid();
const claims = z.object({
  sub: id,
  sid: id,
  tenants: z.array(id),
  aud: z.string().min(1),
  permissions: z.array(z.string()),
  exp: z.number().int().positive(),
});

type RequestContext = Pick<FastifyRequest, 'tenantId' | 'padlHubClaims' | 'cupAdminDelegated'>;
type SessionReader = Pick<AuthService, 'isAccessSessionActive' | 'getUserContext'>;

export class LocalGameAccessError extends Error {
  constructor(
    public readonly code:
      | 'AUTH_REQUIRED'
      | 'GAME_PERMISSION_REQUIRED'
      | 'GAME_SALE_NOT_FOUND'
      | 'GAME_ACCESS_UNAVAILABLE',
  ) {
    super(code);
  }
}

// Never deserialize an actor from the command. This capability belongs to a single
// authenticated request. A copied set of IDs is not a session or a bearer credential.
declare const verifiedActor: unique symbol;
export type LocalGameActor = AccessSessionIdentity & { readonly [verifiedActor]: true };
const validUntil = new WeakMap<LocalGameActor, number>();

export function assertLocalGameActor(actor: LocalGameActor): void {
  if ((validUntil.get(actor) ?? 0) <= Date.now()) throw new LocalGameAccessError('AUTH_REQUIRED');
}

/** Called after authenticate, authorizeGamesPlayer and resolveTenant on every request.
 * No external identity, Viva session, cookie or client-selected identity is consulted.
 */
export async function resolveLocalGameActor(
  request: RequestContext,
  auth: SessionReader,
  audience: { readonly JWT_AUDIENCE: string; readonly JWT_ADMIN_AUDIENCE: string },
): Promise<LocalGameActor> {
  const tenantId = request.tenantId;
  const parsed = claims.safeParse(request.padlHubClaims);
  if (
    !parsed.success ||
    !tenantId ||
    !id.safeParse(tenantId).success ||
    request.cupAdminDelegated ||
    !audience.JWT_ADMIN_AUDIENCE ||
    parsed.data.aud !== audience.JWT_AUDIENCE ||
    parsed.data.aud === audience.JWT_ADMIN_AUDIENCE ||
    parsed.data.exp <= Date.now() / 1000
  ) {
    throw new LocalGameAccessError('AUTH_REQUIRED');
  }
  const { sub: userId, sid: sessionId, tenants, permissions, exp } = parsed.data;
  if (!tenants.includes(tenantId) || !permissions.includes('games.play')) {
    throw new LocalGameAccessError('GAME_PERMISSION_REQUIRED');
  }
  const actor = Object.freeze({ tenantId, userId, sessionId }) as LocalGameActor;
  try {
    if ((await auth.isAccessSessionActive(actor)) === true) {
      const current = await auth.getUserContext(tenantId, userId);
      if (current?.tenantId === tenantId && current.id === userId && exp > Date.now() / 1000) {
        validUntil.set(actor, exp * 1000);
        return actor;
      }
    }
  } catch {
    throw new LocalGameAccessError('GAME_ACCESS_UNAVAILABLE');
  }
  throw new LocalGameAccessError('AUTH_REQUIRED');
}

/** Internal snapshot from games.games + active participations, never request JSON.
 * Game roles do not confer access to an order, a receipt or a payment attempt.
 */
export function localGameRoles(
  actor: LocalGameActor,
  game: {
    readonly tenantId: string;
    readonly organizerId: string;
    readonly activePlayerIds: readonly string[];
  },
) {
  assertLocalGameActor(actor);
  if (game.tenantId !== actor.tenantId) throw new LocalGameAccessError('GAME_SALE_NOT_FOUND');
  return {
    isOrganizer: game.organizerId === actor.userId,
    isPlayer: game.activePlayerIds.includes(actor.userId),
  };
}
