import type { FastifyInstance, FastifyRequest, preHandlerHookHandler } from 'fastify';
import { z } from 'zod';
import { GameFactError } from '../game-service-facts.js';
import { GameSalePaymentError } from '../local-payments/seller-profile.js';
import { LocalGameError } from '../local-game-lifecycle.js';
import { LocalCourtError } from '../../../../../packages/database/src/local-court-capacity.js';
import {
  LocalGameAccessError,
  resolveLocalGameActor,
  type LocalGameActor,
} from '../local-actor/local-actor.js';
import {
  type SalePilot,
  PilotError,
  offers,
  query,
  holdQuoted,
  reserve,
  place,
  create,
  attempt,
  start,
  checkout,
  cancel,
  cancellation,
  keySchema,
  orderPath,
} from './sale.js';

export function registerSalePilot(
  app: FastifyInstance,
  options: {
    port: SalePilot;
    auth: Parameters<typeof resolveLocalGameActor>[1];
    audience: Parameters<typeof resolveLocalGameActor>[2];
    readHandlers: preHandlerHookHandler[];
    commandHandlers: preHandlerHookHandler[];
  },
) {
  const { port, auth, audience } = options;
  const root = '/user/api/v1/:tenantKey/game-sales';
  function mount(
    method: 'GET' | 'POST',
    path: string,
    prepare: (request: FastifyRequest, key: string) => (actor: LocalGameActor) => Promise<unknown>,
  ) {
    app.route({
      method,
      url: root + path,
      preHandler: method === 'GET' ? options.readHandlers : options.commandHandlers,
      onRequest: async (_request, reply) => {
        reply.header('Cache-Control', 'private, no-store');
      },
      async handler(request, reply) {
        let parsing = true;
        try {
          if (path !== '/offers') z.strictObject({}).parse(request.query);
          const execute = prepare(
            request,
            method === 'POST' ? keySchema.parse(request.headers['idempotency-key']) : '',
          );
          parsing = false;
          const actor = await resolveLocalGameActor(request, auth, audience);
          const result = await execute(actor);
          if ((await auth.isAccessSessionActive(actor)) !== true)
            throw new LocalGameAccessError('AUTH_REQUIRED');
          port.assertActive?.(actor);
          return result;
        } catch (error) {
          const domain =
            error instanceof GameFactError ||
            error instanceof GameSalePaymentError ||
            error instanceof LocalGameError ||
            error instanceof LocalCourtError;
          const invalid =
            (parsing && error instanceof z.ZodError) ||
            (domain && error.code === 'INVALID_COMMAND');
          const code = invalid
            ? 'INVALID_REQUEST'
            : domain || error instanceof PilotError || error instanceof LocalGameAccessError
              ? error.code
              : 'GAME_ACCESS_UNAVAILABLE';
          const status = invalid
            ? 400
            : code === 'AUTH_REQUIRED'
              ? 401
              : code === 'GAME_PERMISSION_REQUIRED' || code === 'FORBIDDEN'
                ? 403
                : code === 'GAME_SALE_NOT_FOUND'
                  ? 404
                  : domain || error instanceof PilotError
                    ? 409
                    : 503;
          return reply.code(status).send({
            code,
            correlationId: request.id,
            message: 'Проверьте состояние заказа в личном кабинете.',
          });
        }
      },
    });
  }
  mount('GET', '/offers', (r) => {
    const input = query.parse(r.query);
    return (actor) => offers(port, actor, input);
  });
  mount('POST', '/holds', (r, key) => {
    const input = reserve.parse(r.body);
    return (actor) => holdQuoted(port, actor, input, key, r.id);
  });
  mount('POST', '/orders', (r, key) => {
    const input = create.parse(r.body);
    return (actor) => place(port, actor, input, key, r.id);
  });
  // The tenant key is resolved by the existing tenant hook.
  const params = (r: FastifyRequest) => orderPath.extend({ tenantKey: z.string() }).parse(r.params);
  mount('GET', '/orders/:orderId', (r) => {
    const { orderId } = params(r);
    return (actor) => checkout(port, actor, orderId);
  });
  mount('POST', '/orders/:orderId/attempts', (r, key) => {
    const { orderId } = params(r);
    const input = start.parse(r.body);
    return (actor) => attempt(port, actor, orderId, input, key, r.id);
  });
  mount('POST', '/orders/:orderId/cancellations', (r, key) => {
    const { orderId } = params(r);
    const input = cancellation.parse(r.body);
    return (actor) => cancel(port, actor, orderId, input, key, r.id);
  });
}
