import { createHash, timingSafeEqual } from 'node:crypto';

import type {
  GameRosterCommandErrorCode,
  GameRosterCommandResult,
  GameRosterRepository,
  LegacyGameRosterBridgeRepository,
} from '@phub/database';
import type { FastifyInstance, FastifyRequest, preHandlerHookHandler } from 'fastify';
import { z } from 'zod';

import { sendApiError } from '../http-errors.js';
import {
  LegacyLkIdentityVerificationError,
  type LegacyLkIdentityVerifier,
} from './legacy-lk-identity-verifier.js';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const EXTERNAL_GAME_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/;
const commandSchema = z.discriminatedUnion('command', [
  z.object({ command: z.literal('READ_OWN_PROMOTION') }).strict(),
  z
    .object({
      command: z.literal('READ_OWN_GAME_ADMISSION'),
      clientId: z.string().regex(EXTERNAL_GAME_ID_PATTERN),
      invitationId: z.string().uuid().optional(),
      reservationId: z.string().uuid().optional(),
    })
    .strict(),
  z
    .object({
      command: z.literal('READ_PAID_JOIN_SETTLEMENT'),
      clientId: z.string().regex(EXTERNAL_GAME_ID_PATTERN),
      exerciseId: z.string().regex(EXTERNAL_GAME_ID_PATTERN),
      bookingId: z.string().regex(EXTERNAL_GAME_ID_PATTERN),
      transactionId: z.string().regex(EXTERNAL_GAME_ID_PATTERN),
      amountMinor: z.number().int().positive().safe(),
    })
    .strict(),
  z
    .object({
      command: z.enum(['JOIN_GAME', 'JOIN_WAITLIST']),
      invitationId: z.string().uuid().optional(),
    })
    .strict(),
  z
    .object({
      command: z.literal('CONFIRM_PAYMENT'),
      reservationId: z.string().uuid(),
      evidence: z
        .object({
          provider: z.literal('VIVA'),
          operationType: z.enum(['TRANSACTION', 'SUBSCRIPTION_BOOKING']),
          operationId: z.string().trim().min(1).max(200),
          bookingId: z.string().trim().min(1).max(200),
          exerciseId: z.string().trim().min(1).max(200).optional(),
          clientPhoneE164: z.string().regex(/^\+[1-9][0-9]{7,14}$/),
          status: z.literal('CONFIRMED'),
          verifiedAt: z.string().datetime({ offset: true }),
          amountMinor: z.number().int().nonnegative().optional(),
          currency: z
            .string()
            .regex(/^[A-Z]{3}$/)
            .optional(),
        })
        .strict(),
    })
    .strict(),
]);

const PUBLIC_ERROR_MESSAGES: Partial<Record<GameRosterCommandErrorCode, string>> = {
  GAME_NOT_FOUND: 'Игра не найдена.',
  GAME_REVISION_CONFLICT: 'Игра уже изменилась. Повторите запись.',
  GAME_NOT_JOINABLE: 'К этой игре сейчас нельзя присоединиться.',
  GAME_JOIN_CUTOFF_PASSED: 'Время записи на игру закончилось.',
  GAME_ALREADY_JOINED: 'Вы уже участвуете в этой игре.',
  GAME_ALREADY_RESERVED: 'Место уже зарезервировано.',
  GAME_ALREADY_WAITLISTED: 'Вы уже в листе ожидания.',
  GAME_FULL: 'В игре нет свободных мест.',
  GAME_WAITLIST_DISABLED: 'Лист ожидания отключён.',
  GAME_WAITLIST_NOT_AVAILABLE: 'Сейчас нельзя встать в лист ожидания.',
  PARTICIPATION_LEVEL_UNAVAILABLE: 'Проверка уровня временно недоступна.',
  PLAYER_LEVEL_REQUIRED: 'Укажите уровень, чтобы присоединиться.',
  PLAYER_LEVEL_UNKNOWN: 'Не удалось корректно определить ваш уровень.',
  LEVEL_NOT_ALLOWED: 'Эта игра рассчитана на другой уровень.',
  LEVEL_SPORT_MISMATCH: 'Уровень указан для другого вида спорта.',
  LEVEL_SCALE_VERSION_MISMATCH: 'Версия уровня устарела. Обновите уровень.',
  ACTIVITY_LEVEL_UNDEFINED: 'Для игры не настроен диапазон уровней.',
  ACTIVITY_LEVEL_INVALID: 'Диапазон уровней игры настроен некорректно.',
  LEVEL_POLICY_MISCONFIGURED: 'Правило допуска временно настроено некорректно.',
  GAME_NOT_CONFIRMABLE: 'Участие уже нельзя подтвердить.',
  GAME_PAYMENT_EVIDENCE_CONFLICT: 'Данные подтверждения оплаты противоречат сохранённым.',
  GAME_PAYMENT_REQUIRED: 'Для записи требуется подтверждённая оплата.',
  GAME_PAYMENT_MODE_MISMATCH: 'Платёж не соответствует способу оплаты игры.',
  GAME_PAYMENT_SNAPSHOT_MISSING: 'Не найдено исходное решение о допуске.',
  GAME_RESERVATION_EXPIRED: 'Срок резерва места истёк.',
  GAME_RESERVATION_NOT_FOUND: 'Резерв места не найден.',
};

function constantTimeEqual(expected: string, supplied: string | undefined): boolean {
  if (!supplied) return false;
  const expectedBytes = Buffer.from(expected);
  const suppliedBytes = Buffer.from(supplied);
  return (
    expectedBytes.length === suppliedBytes.length && timingSafeEqual(expectedBytes, suppliedBytes)
  );
}

function requestHash(input: {
  readonly command: 'JOIN_GAME' | 'JOIN_WAITLIST' | 'CONFIRM_PAYMENT';
  readonly gameId: string;
  readonly externalGameId: string;
  readonly invitationId?: string;
  readonly reservationId?: string;
  readonly evidence?: unknown;
}): string {
  return createHash('sha256').update(JSON.stringify(input)).digest('hex');
}

function idempotencyKey(request: FastifyRequest): string | undefined {
  const value = request.headers['idempotency-key'];
  return typeof value === 'string' ? value : undefined;
}

export function registerLegacyGameRosterBridgeRoutes(
  app: FastifyInstance,
  options: {
    readonly enabled: boolean;
    readonly integrationToken?: string;
    readonly identityVerifier?: LegacyLkIdentityVerifier;
    readonly contextRepository?: LegacyGameRosterBridgeRepository;
    readonly rosterRepository?: Pick<
      GameRosterRepository,
      'joinFromLegacyBridge' | 'joinWaitlist' | 'confirmPayment'
    > &
      Partial<Pick<GameRosterRepository, 'readLegacyJoinSettlement'>>;
    readonly commandHandlers: readonly preHandlerHookHandler[];
  },
): void {
  app.post(
    '/internal/api/v1/:tenantKey/legacy-games/:legacyGameId/roster-commands',
    { preHandler: [...options.commandHandlers] },
    async (request, reply) => {
      reply.header('Cache-Control', 'no-store');
      if (
        !options.enabled ||
        !options.integrationToken ||
        !options.identityVerifier ||
        !options.contextRepository ||
        !options.rosterRepository
      ) {
        return sendApiError(
          request,
          reply,
          503,
          'LEGACY_GAME_BRIDGE_DISABLED',
          'Legacy-маршрутизация записи отключена.',
        );
      }
      const suppliedIntegrationToken = request.headers['x-phub-legacy-roster-token'];
      if (
        typeof suppliedIntegrationToken !== 'string' ||
        !constantTimeEqual(options.integrationToken, suppliedIntegrationToken)
      ) {
        return sendApiError(
          request,
          reply,
          403,
          'LEGACY_GAME_BRIDGE_FORBIDDEN',
          'Legacy-маршрутизация записи недоступна.',
        );
      }
      const authorization = request.headers.authorization;
      if (!authorization || !/^Bearer\s+\S+$/i.test(authorization)) {
        return sendApiError(request, reply, 401, 'LEGACY_AUTH_REQUIRED', 'Требуется авторизация.');
      }
      const params = request.params as {
        readonly tenantKey?: string;
        readonly legacyGameId?: string;
      };
      const tenantKey = params.tenantKey;
      const externalGameId = params.legacyGameId;
      if (!tenantKey || !externalGameId || !EXTERNAL_GAME_ID_PATTERN.test(externalGameId)) {
        return sendApiError(
          request,
          reply,
          400,
          'LEGACY_GAME_ID_INVALID',
          'Некорректный идентификатор игры.',
        );
      }
      const tenantId = request.tenantId;
      const commandIdempotencyKey = idempotencyKey(request);
      if (!tenantId || !commandIdempotencyKey) {
        return sendApiError(
          request,
          reply,
          503,
          'LEGACY_GAME_BRIDGE_CONTEXT_UNAVAILABLE',
          'Legacy-маршрутизация записи временно недоступна.',
        );
      }
      const parsed = commandSchema.safeParse(request.body);
      if (!parsed.success) {
        return sendApiError(
          request,
          reply,
          400,
          'LEGACY_GAME_COMMAND_INVALID',
          'Некорректная команда записи.',
        );
      }

      let actor;
      try {
        actor = await options.identityVerifier.verify(authorization);
      } catch (error) {
        if (error instanceof LegacyLkIdentityVerificationError) {
          return sendApiError(
            request,
            reply,
            error.outcome === 'rejected' ? 401 : 503,
            error.outcome === 'rejected'
              ? 'LEGACY_AUTH_TOKEN_INVALID'
              : 'LEGACY_AUTH_VERIFIER_UNAVAILABLE',
            error.outcome === 'rejected'
              ? 'Сессия недействительна.'
              : 'Проверка сессии временно недоступна.',
          );
        }
        throw error;
      }
      const resolved = await options.contextRepository.resolve({
        tenantId,
        providerTenantKey: actor.tenantKey,
        issuer: actor.issuer,
        subject: actor.subject,
        externalGameId,
      });
      if (resolved.outcome === 'provider_tenant_mismatch') {
        return sendApiError(
          request,
          reply,
          403,
          'LEGACY_TENANT_ACCESS_DENIED',
          'Сессия относится к другой организации.',
        );
      }
      if (resolved.outcome === 'actor_not_linked') {
        return sendApiError(
          request,
          reply,
          409,
          'LEGACY_ACTOR_NOT_LINKED',
          'Профиль ещё не связан с PadlHub. Обновите авторизацию.',
        );
      }
      if (resolved.outcome === 'game_not_mapped') {
        if (parsed.data.command === 'READ_OWN_PROMOTION') return reply.status(204).send();
        return sendApiError(
          request,
          reply,
          409,
          'LEGACY_GAME_NOT_MAPPED',
          'Игра ещё не перенесена в канонический контур.',
        );
      }
      const projectionPlayer = {
        ...resolved.context.player,
        ...(actor.clientId && EXTERNAL_GAME_ID_PATTERN.test(actor.clientId)
          ? { legacyClientId: actor.clientId }
          : {}),
      };
      if (parsed.data.command === 'READ_OWN_GAME_ADMISSION') {
        const { clientId, invitationId, reservationId } = parsed.data;
        if (Boolean(invitationId) === Boolean(reservationId)) {
          return sendApiError(
            request,
            reply,
            400,
            'LEGACY_GAME_ADMISSION_INVALID',
            'Укажите приглашение или существующую резервацию.',
          );
        }
        if (actor.clientId !== clientId) {
          return sendApiError(
            request,
            reply,
            403,
            'LEGACY_INVITATION_ACTOR_MISMATCH',
            'Приглашение относится к другому игроку.',
          );
        }
        if (!options.contextRepository.readOwnGameAdmission) {
          return sendApiError(
            request,
            reply,
            503,
            'LEGACY_INVITATION_READ_UNAVAILABLE',
            'Проверка приглашения временно недоступна.',
          );
        }
        const valid = await options.contextRepository.readOwnGameAdmission(
          resolved.context,
          invitationId,
          reservationId,
        );
        return reply.status(200).send({
          valid,
          clientId,
          invitationId: invitationId ?? null,
          reservationId: reservationId ?? null,
          legacyGameId: externalGameId,
          tenantKey,
        });
      }
      if (parsed.data.command === 'READ_OWN_PROMOTION') {
        if (!options.contextRepository.readOwnPromotion) {
          return sendApiError(
            request,
            reply,
            503,
            'LEGACY_PROMOTION_READ_UNAVAILABLE',
            'Сверка состава временно недоступна.',
          );
        }
        const promotion = await options.contextRepository.readOwnPromotion(resolved.context);
        if (!promotion) return reply.status(204).send();
        return reply.status(200).send({
          commandId: promotion.id,
          replayed: false,
          projection: {
            legacyGameId: externalGameId,
            canonicalGameId: resolved.context.gameId,
            aggregateRevision: promotion.revision,
            relation: 'PARTICIPANT',
            player: projectionPlayer,
          },
        });
      }
      if (parsed.data.command === 'READ_PAID_JOIN_SETTLEMENT') {
        const { clientId, exerciseId, bookingId, transactionId, amountMinor } = parsed.data;
        if (actor.clientId !== clientId || bookingId === transactionId) {
          return sendApiError(
            request,
            reply,
            409,
            'GAME_PAYMENT_ACTOR_MISMATCH',
            'Платёж не соответствует исходной записи.',
          );
        }
        if (!options.rosterRepository.readLegacyJoinSettlement) {
          return sendApiError(
            request,
            reply,
            503,
            'LEGACY_PAID_JOIN_UNAVAILABLE',
            'Сверка оплаты участия временно недоступна.',
          );
        }
        const settlement = await options.rosterRepository.readLegacyJoinSettlement({
          tenantId,
          gameId: resolved.context.gameId,
          actorUserId: resolved.context.userId,
          exerciseId,
          bookingId,
          transactionId,
          amountMinor,
        });
        if (settlement.state === 'CONFLICT') {
          return sendApiError(
            request,
            reply,
            409,
            'GAME_PAYMENT_EVIDENCE_CONFLICT',
            'Данные подтверждения оплаты противоречат исходной записи.',
          );
        }
        return reply.status(200).send({
          ...settlement,
          clientId,
          legacyGameId: externalGameId,
          exerciseId,
          bookingId,
          transactionId,
          amountMinor,
        });
      }
      if (
        parsed.data.command === 'CONFIRM_PAYMENT' &&
        parsed.data.evidence.clientPhoneE164 !== resolved.context.player.phoneE164
      ) {
        return sendApiError(
          request,
          reply,
          409,
          'GAME_PAYMENT_ACTOR_MISMATCH',
          'Платёж относится к другому игроку.',
        );
      }
      if (
        parsed.data.command === 'CONFIRM_PAYMENT' &&
        parsed.data.evidence.exerciseId === undefined
      ) {
        request.log.warn(
          {
            event: 'legacy_payment_evidence_exercise_binding_missing',
            tenantId,
            externalGameId,
            providerOperationType: parsed.data.evidence.operationType,
            correlationId: request.id,
          },
          'legacy payment evidence arrived without provider exercise binding',
        );
      }
      const actorInput = {
        tenantId,
        actorUserId: resolved.context.userId,
        gameId: resolved.context.gameId,
        idempotencyKey: commandIdempotencyKey,
        correlationId: request.id,
      };
      let result: GameRosterCommandResult;
      if (parsed.data.command === 'CONFIRM_PAYMENT') {
        const { verifiedAt, status, exerciseId, amountMinor, currency, ...providerProof } =
          parsed.data.evidence;
        const payment = {
          ...providerProof,
          ...(exerciseId !== undefined ? { exerciseId } : {}),
          ...(amountMinor !== undefined ? { amountMinor } : {}),
          ...(currency !== undefined ? { currency } : {}),
        };
        const proof = {
          command: parsed.data.command,
          gameId: actorInput.gameId,
          externalGameId,
          reservationId: parsed.data.reservationId,
        };
        // Each provider reread refreshes the observation time for the same payment.
        const paymentProofHash = requestHash({ ...proof, evidence: { ...payment, status } });
        result = await options.rosterRepository.confirmPayment({
          ...actorInput,
          requestHash: paymentProofHash,
          legacyBridge: {
            previousRequestHash: requestHash({ ...proof, evidence: parsed.data.evidence }),
          },
          reservationId: parsed.data.reservationId,
          evidence: {
            ...payment,
            evidenceHash: paymentProofHash,
            verifiedAt,
            verifiedBy: 'LEGACY_NODE_RED',
          },
        });
      } else {
        const { command, invitationId } = parsed.data;
        const joinInput = {
          ...actorInput,
          requestHash: requestHash({
            command,
            gameId: actorInput.gameId,
            externalGameId,
            ...(invitationId ? { invitationId } : {}),
          }),
          expectedRevision: resolved.context.gameRevision,
          ...(invitationId ? { invitationId } : {}),
        };
        result =
          command === 'JOIN_GAME'
            ? await options.rosterRepository.joinFromLegacyBridge({ ...joinInput, externalGameId })
            : await options.rosterRepository.joinWaitlist(joinInput);
      }
      if (result.outcome === 'idempotency_conflict') {
        return sendApiError(
          request,
          reply,
          409,
          'IDEMPOTENCY_KEY_REUSED',
          'Idempotency-Key уже использован для другой команды.',
        );
      }
      if (result.outcome === 'rejected') {
        const message = PUBLIC_ERROR_MESSAGES[result.code];
        if (!message) throw new Error('LEGACY_GAME_BRIDGE_POLICY_ERROR');
        return sendApiError(
          request,
          reply,
          result.code === 'PARTICIPATION_LEVEL_UNAVAILABLE'
            ? 503
            : result.code === 'GAME_NOT_FOUND'
              ? 404
              : 409,
          result.code,
          message,
        );
      }
      if (!UUID_PATTERN.test(result.commandId)) {
        throw new Error('LEGACY_GAME_BRIDGE_COMMAND_ID_INVALID');
      }
      return reply.status(result.viewerRelation === 'SEAT_RESERVED' ? 202 : 200).send({
        commandId: result.commandId,
        replayed: result.replayed,
        projection: {
          legacyGameId: externalGameId,
          canonicalGameId: result.gameId,
          aggregateRevision: result.revision,
          relation: result.viewerRelation,
          ...(result.reservationId ? { reservationId: result.reservationId } : {}),
          player: projectionPlayer,
        },
      });
    },
  );
}
