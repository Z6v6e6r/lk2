import { randomUUID as uuid } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { queryOne } from '../../../../../packages/database/src/connection.js';
import { command, id, requireSale } from '../local-orders/order.js';
import { GameSalePaymentError } from '../local-payments/seller-profile.js';
import { execute, readRoster } from './commands.js';
import {
  checkMode,
  invitation,
  keySchema,
  Missing,
  mutations,
  principal,
  Unauthorized,
  type Mutation,
  type OpenOptions,
  type Principal,
  type Scope,
} from './contract.js';
import { inStore } from './store.js';

export { readOpenTopUpReview } from './topup-review.js';
export { runOpenCancellations } from './cancellations.js';
export {
  observeOpenSeat,
  expireOpenInvites,
  refundOpenSeat,
  refundLateInvite,
  recordLateTopUpRefund,
} from './settlement.js';
export type { OpenOptions, Principal } from './contract.js';

async function authenticate(
  options: OpenOptions,
  request: FastifyRequest,
  scope: Scope,
  tenantKey: string,
) {
  const result = principal.safeParse(await options.authorize(request, scope));
  if (!result.success) throw new Unauthorized();
  requireSale(result.data.tenantKey === tenantKey, 'FORBIDDEN');
  if (scope === 'game_sales.roster.invite') {
    const read = principal.safeParse(await options.authorize(request, 'game_sales.roster.read'));
    requireSale(read.success && isDeepStrictEqual(result.data, read.data), 'FORBIDDEN');
  }
  return result.data;
}
// Recover the original creation after a lost response. Match the entire original
// command, including both the hold and the receipt recipient. No new order here.
export async function readOpenCreation(
  options: OpenOptions,
  actor: Principal,
  body: unknown,
  key: string,
) {
  const p = principal.parse(actor);
  const input = mutations.parse({ op: 'create', body });
  const proof = command('open.create', keySchema.parse(key), [JSON.stringify(input)]);
  requireSale((await options.canReadCreation(p)) === true, 'FORBIDDEN');
  return inStore(options, p, async (db) => {
    await db.active();
    const prior = await db.prior(proof);
    requireSale((await options.canReadCreation(p)) === true, 'FORBIDDEN');
    return prior ? z.object({ gameId: id }).parse(prior) : null;
  });
}

// Internal read for the trusted shift composition after rechecking both permissions.
// It never resends an invitation or exposes player orders.
export async function readOpenInvite(
  options: OpenOptions,
  actor: Principal,
  gameId: string,
  key: string,
) {
  const p = principal.parse(actor);
  const digest = command('open.invite', keySchema.parse(key), []).keyDigest;
  requireSale((await options.canReadInvite(p)) === true, 'FORBIDDEN');
  return inStore(options, p, async (db) => {
    const r = await queryOne<{ invitation: unknown; revision: number }>(
      db.db,
      `
 select r.invitation,c.aggregate_version revision from games.open_command_results r
 join games.sale_commands c on c.tenant_id=r.tenant_id and c.id=r.command_id and c.actor_id=r.actor_id
 where r.tenant_id=$1 and r.actor_id=$2 and r.station_id=$3 and r.game_id=$4 and c.operation='open.invite'
 and c.key_digest=$5 and c.aggregate_id=r.game_id`,
      [p.tenantId, p.actorId, p.stationId, id.parse(gameId), digest],
    );
    requireSale((await options.canReadInvite(p)) === true, 'FORBIDDEN');
    return r ? { ...invitation.parse(r.invitation), rosterVersion: r.revision } : null;
  });
}

// Explicit registration by the synthetic stand only. No app.ts bootstrap, production
// grants, API keys, callbacks, live providers or fallbacks to another identity.
export function registerOpenSeats(app: FastifyInstance, options: OpenOptions) {
  checkMode(options);
  z.string().trim().min(1).max(160).parse(options.sellerName);
  const user = '/user/api/v1/:tenantKey/game-sales/open-games';
  const admin = '/admin/api/v1/:tenantKey/game-sales/open-games';
  const params = z.strictObject({
    tenantKey: z.string().min(1).max(128),
    gameId: id.optional(),
    orderId: id.optional(),
  });
  function route(scope: Scope, suffix: string, op?: Mutation['op']) {
    const method = op ? 'POST' : 'GET';
    app.route({
      method,
      url: (scope === 'user' ? user : admin) + suffix,
      onRequest: async (_req, reply) => {
        reply.header('Cache-Control', 'private, no-store');
      },
      async handler(request, reply) {
        const correlationId =
          id.safeParse(request.headers['x-correlation-id'] ?? request.id).data ?? uuid();
        reply.header('X-Correlation-ID', correlationId);
        let parsing = true;
        try {
          z.strictObject({}).parse(request.query);
          const { tenantKey, gameId, orderId } = params.parse(request.params);
          const input = op
            ? mutations.parse({ op, ...(gameId ? { gameId } : {}), body: request.body })
            : null;
          const key = op ? keySchema.parse(request.headers['idempotency-key']) : '';
          parsing = false;
          const p = await authenticate(options, request, scope, tenantKey);
          const recheck = async () =>
            requireSale(
              isDeepStrictEqual(p, await authenticate(options, request, scope, tenantKey)),
              'FORBIDDEN',
            );
          return await inStore(options, p, async (db) => {
            const result = input
              ? await execute(db, input, key, correlationId)
              : await readRoster(db, gameId!, scope !== 'user', orderId);
            await recheck();
            return result;
          });
        } catch (e) {
          const conflict =
            typeof e === 'object' &&
            e !== null &&
            'code' in e &&
            ['23505', '23514', '23P01', '40001', '40P01'].includes(String(e.code));
          const code =
            parsing && e instanceof z.ZodError
              ? 'INVALID_REQUEST'
              : e instanceof Unauthorized
                ? 'AUTH_REQUIRED'
                : e instanceof Missing
                  ? 'GAME_SALE_NOT_FOUND'
                  : e instanceof GameSalePaymentError
                    ? e.code
                    : conflict
                      ? 'SALE_VERSION_CONFLICT'
                      : 'GAME_ACCESS_UNAVAILABLE';
          const status =
            code === 'INVALID_REQUEST'
              ? 400
              : code === 'AUTH_REQUIRED'
                ? 401
                : code === 'FORBIDDEN'
                  ? 403
                  : code === 'GAME_SALE_NOT_FOUND'
                    ? 404
                    : code === 'GAME_ACCESS_UNAVAILABLE'
                      ? 503
                      : 409;
          return reply.code(status).send({
            code,
            correlationId,
            message: 'Проверьте актуальный состав игры и статус заказа.',
          });
        }
      },
    });
  }
  route('user', '', 'create');
  route('user', '/:gameId');
  route('user', '/:gameId/applications', 'apply');
  route('user', '/:gameId/departures', 'leave');
  route('user', '/:gameId/acceptances', 'acceptInvite');
  route('user', '/:gameId/top-ups', 'acceptTopUp');
  route('user', '/:gameId/declines', 'declineTopUp');
  route('user', '/:gameId/orders/:orderId');
  route('game_sales.roster.read', '/:gameId');
  route('game_sales.roster.invite', '/:gameId/invitations', 'invite');
}
