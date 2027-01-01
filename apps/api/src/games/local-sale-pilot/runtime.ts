import { isDeepStrictEqual } from 'node:util';
import type { Pool } from 'pg';
import { GameOrderRepository } from '../../../../../packages/database/src/game-order-repository.js';
import { holdCourt } from '../../../../../packages/database/src/local-court-capacity.js';
import { cancelGameSale, type CancellationServices } from '../game-cancellation.js';
import { assertLocalGameActor, type LocalGameActor } from '../local-actor/local-actor.js';
import { forOrderAdmission, type ReadPhoneProof } from '../local-actor/receipt-access.js';
import {
  changeLocalGame,
  prepareLocalGamePayment,
  type LocalGameServices,
} from '../local-game-lifecycle.js';
import { quoteLocalGame, yasenevoStation, type OfferSnapshot } from '../local-offers/quote.js';
import { createGameOrder, requireSale, type OrderServices } from '../local-orders/order.js';
import { startGameSaleAttempt } from '../local-orders/attempts.js';
import { profileSchema } from '../local-payments/seller-profile.js';
import { checkLive, PilotError, snapshot, type SalePilot } from './sale.js';
import { buyer, readPurchase, readReceipt } from './history.js';

type Command = Parameters<SalePilot['replay']>[0];
type Fence = Parameters<SalePilot['hold']>[1];
type Pricing = Pick<
  OfferSnapshot,
  'rates' | 'occupied' | 'closures' | 'opens' | 'closes' | 'step' | 'minLead' | 'validUntil'
>;
export interface PilotSources {
  pool: Pool;
  // Pinned by the server, not by the price publication being checked.
  yasenevoStation?: Readonly<{ tenantId: string; stationId: string }>;
  binding: SalePilot['binding'];
  readRights: SalePilot['readRights'];
  // One immutable server view, scoped to this payer. The original quote UUID
  // is stable across reads. Occupancy excludes only this buyer's exact hold.
  catalog(
    actor: LocalGameActor,
    target: Parameters<SalePilot['snapshot']>[1],
  ): Promise<{ row: unknown; pricing: Pricing }>;
  current(actor: LocalGameActor): boolean;
  covered: LocalGameServices['covered'];
  cancellations: Omit<CancellationServices, 'pool'>;
  phone?: ReadPhoneProof;
  emulator: OrderServices['port'];
  holdSeconds: number;
}

export function createSalePilot(source: PilotSources): SalePilot {
  const { pool } = source;
  const yasenevo = yasenevoStation.optional().parse(source.yasenevoStation);
  const store = new GameOrderRepository(pool);
  function active(actor: LocalGameActor) {
    assertLocalGameActor(actor);
    requireSale(source.current(actor) === true, 'FORBIDDEN');
  }
  function live({ actor }: Command, f: Fence) {
    checkLive(port, actor, f);
    requireSale(actor.tenantId === f.binding.tenantId, 'FORBIDDEN');
  }
  function subject(cmd: Command, location: { stationId: string; courtId: string }) {
    return {
      ...buyer(cmd.actor, cmd.correlationId),
      stationId: location.stationId,
      courtId: location.courtId,
    };
  }
  function lifecycle(cmd: Command, f: Fence): LocalGameServices {
    return {
      pool,
      authorized(scope, action) {
        live(cmd, f);
        return (
          (action === 'draft' || action === 'prepare') &&
          isDeepStrictEqual(scope, subject(cmd, f.binding))
        );
      },
      covered(scope, b) {
        live(cmd, f);
        return (
          b.intervalId === f.binding.intervalId &&
          b.poolVersion === f.binding.poolVersion &&
          b.mappingVersion === f.binding.mappingVersion &&
          b.startsAt.getTime() === Date.parse(f.quote.startsAt) &&
          b.endsAt.getTime() === Date.parse(f.quote.endsAt) &&
          b.blockedUntil.getTime() === b.endsAt.getTime() &&
          source.covered(scope, b) === true
        );
      },
    };
  }
  function orders(cmd: Command, f: Fence): OrderServices {
    let beforeDispatch: (() => void) | undefined;
    const emulator = source.emulator;
    return {
      store,
      port: {
        route: emulator.route,
        request(method, params, signal) {
          if (method === 'register.do') {
            // A claim committed before a stop remains for read-only reconciliation.
            const check = beforeDispatch;
            beforeDispatch = undefined;
            requireSale(check && !signal.aborted, 'SALE_PROTECTION_UNVERIFIED');
            check();
          }
          return emulator.request(method, params, signal);
        },
      },
      verifiedContact: forOrderAdmission(cmd.actor, source.phone),
      allows(a, op, station) {
        active(cmd.actor);
        return (
          op === 'pay' &&
          a.actorId === cmd.actor.userId &&
          a.tenantId === cmd.actor.tenantId &&
          station === f.binding.stationId
        );
      },
      admit(b, proof) {
        live(cmd, f);
        const holdUntil = b.holdExpiresAt.getTime(),
          proofUntil = proof.validUntil.getTime();
        beforeDispatch = () => {
          live(cmd, f);
          requireSale(Date.now() < holdUntil, 'SALE_HOLD_EXPIRED');
          requireSale(
            Date.now() < proofUntil &&
              source.covered(subject(cmd, f.binding), {
                intervalId: b.intervalId,
                poolVersion: b.poolVersion,
                mappingVersion: b.mappingVersion,
                startsAt: b.startsAt,
                endsAt: b.endsAt,
                blockedUntil: b.endsAt,
              }) === true,
            'SALE_PROTECTION_UNVERIFIED',
          );
        };
        const q = f.quote;
        const p = profileSchema.parse(b.profile);
        requireSale(
          b.intervalId === f.binding.intervalId &&
            b.courtId === q.courtId &&
            b.mappingVersion === f.binding.mappingVersion &&
            b.poolVersion === f.binding.poolVersion &&
            b.startsAt.getTime() === Date.parse(q.startsAt) &&
            b.endsAt.getTime() === Date.parse(q.endsAt) &&
            proof.revision === f.proofRevision &&
            proof.evidenceId === f.evidenceId &&
            source.covered(subject(cmd, f.binding), { ...b, blockedUntil: b.endsAt }) === true,
          'SALE_PROTECTION_UNVERIFIED',
        );
        requireSale(
          b.priceVersion === q.priceVersion &&
            b.amountMinor === q.amountMinor &&
            b.termsVersion === q.termsVersion &&
            b.serviceId === q.serviceId &&
            b.serviceVersion === q.serviceVersion &&
            b.quoteExpiresAt.getTime() === Date.parse(q.expiresAt),
          'SALE_PRICE_CHANGED',
        );
        requireSale(
          isDeepStrictEqual(
            { ...p, validFrom: Date.parse(p.validFrom), validUntil: Date.parse(p.validUntil) },
            {
              ...f.profile,
              validFrom: Date.parse(f.profile.validFrom),
              validUntil: Date.parse(f.profile.validUntil),
            },
          ),
          'SALE_PROFILE_INACTIVE',
        );
      },
    };
  }
  const port: SalePilot = {
    environment: 'test',
    assertActive: active,
    binding: () => source.binding(),
    readRights: (scope) => source.readRights(scope),
    async snapshot(actor, target, tariff) {
      active(actor);
      const { row, pricing } = await source.catalog(actor, target);
      active(actor);
      const s = snapshot.parse(row),
        q = s.offer;
      const atYasenevo = yasenevo?.stationId === q.stationId;
      if (
        atYasenevo !== (tariff !== undefined) ||
        (atYasenevo && yasenevo.tenantId !== actor.tenantId)
      )
        throw new PilotError('SALE_PRICE_CHANGED');
      const day = new Intl.DateTimeFormat('sv-SE', { timeZone: q.timeZone }).format(
        new Date(q.startsAt),
      );
      // Exact preblocked windows only. A turnover buffer needs its own
      // confirmed coverage, never extend the window on the buyer's behalf.
      const quote = quoteLocalGame(
        {
          ...pricing,
          tenantId: actor.tenantId,
          schedule: s.schedule,
          protection: s.protection,
          termsVersion: q.termsVersion,
          mappingVersion: s.protection.mappingVersion,
          buffer: 0,
          sellerDisplayName: q.sellerDisplayName,
          rights: 'eligible',
        },
        day,
        q,
        Date.now(),
        tariff,
      );
      if (!quote.ok) throw new PilotError(quote.code);
      if (
        Date.parse(q.expiresAt) > Date.parse(quote.offer.expiresAt) ||
        !isDeepStrictEqual(q, { ...quote.offer, quoteId: q.quoteId, expiresAt: q.expiresAt })
      )
        throw new PilotError('SALE_PRICE_CHANGED');
      return s;
    },
    async replay(cmd) {
      active(cmd.actor);
      const saved = await readReceipt(pool, cmd);
      active(cmd.actor);
      return saved;
    },
    async own(actor, orderId) {
      active(actor);
      const { view } = await readPurchase(pool, actor, orderId);
      active(actor);
      return view;
    },
    async hold(cmd, f) {
      live(cmd, f);
      const b = f.binding,
        q = f.quote;
      const location = subject(cmd, b);
      const interval = {
        intervalId: b.intervalId,
        poolVersion: b.poolVersion,
        mappingVersion: b.mappingVersion,
        startsAt: new Date(q.startsAt),
        endsAt: new Date(q.endsAt),
        blockedUntil: new Date(q.endsAt),
      };
      return holdCourt(
        pool,
        {
          tenantId: b.tenantId,
          actorId: cmd.actor.userId,
          correlationId: cmd.correlationId,
          grant: 'customer',
          environment: 'test',
          stationId: b.stationId,
          courtId: b.courtId,
          mappingVersion: b.mappingVersion,
          covered: { startsAt: q.startsAt, endsAt: q.endsAt, poolVersion: b.poolVersion },
          validUntil: f.until,
          bufferMinutes: 0,
          holdSeconds: source.holdSeconds,
          exclusions: [],
        },
        cmd.key,
        { quoteId: q.quoteId },
        {
          ...q,
          ...b,
          evidenceId: f.evidenceId,
          proofRevision: f.proofRevision,
          assertCurrent() {
            live(cmd, f);
            requireSale(source.covered(location, interval) === true, 'SALE_PROTECTION_UNVERIFIED');
          },
        },
      );
    },
    draft(cmd, f, input) {
      live(cmd, f);
      return changeLocalGame(lifecycle(cmd, f), subject(cmd, f.binding), cmd.key, {
        action: 'draft',
        holdId: input.holdId,
        quoteId: input.quoteId,
        expectedHoldVersion: 1,
        inviteeIds: [],
      });
    },
    attach(cmd, f, gameId, input) {
      live(cmd, f);
      return createGameOrder(
        orders(cmd, f),
        buyer(cmd.actor, cmd.correlationId),
        gameId,
        cmd.key,
        input,
      );
    },
    async preparePayment(cmd, f, orderId, expectedOrderVersion) {
      const { view, holdId, expectedGameVersion } = await readPurchase(pool, cmd.actor, orderId);
      live(cmd, f);
      requireSale(view.quoteId === f.quote.quoteId && view.intervalId === f.binding.intervalId);
      await prepareLocalGamePayment(lifecycle(cmd, f), subject(cmd, f.binding), {
        gameId: view.order.gameId,
        holdId,
        expectedGameVersion,
        orderId,
        expectedOrderVersion,
      });
    },
    attempt(cmd, f, orderId, expectedVersion) {
      live(cmd, f);
      return startGameSaleAttempt(
        orders(cmd, f),
        buyer(cmd.actor, cmd.correlationId),
        orderId,
        cmd.key,
        { expectedVersion },
      );
    },
    async cancel(actor, order, key, trace, input) {
      active(actor);
      const scope = { ...buyer(actor, trace), stationId: order.stationId, courtId: order.courtId };
      const decision = await cancelGameSale(
        {
          pool,
          evaluate: (rule, sale) => source.cancellations.evaluate(rule, sale),
          allows(a, id, grant) {
            active(actor);
            return (
              id === order.orderId &&
              grant === 'organizer' &&
              isDeepStrictEqual(a, scope) &&
              source.cancellations.allows(a, id, grant) === true
            );
          },
        },
        scope,
        order.orderId,
        key,
        input,
      );
      return decision.outcome;
    },
  };
  return port;
}
