import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { z } from 'zod';
import {
  withTenantTransaction,
  queryOne,
} from '../../../../../packages/database/src/connection.js';
import { GameOrderTransaction } from '../../../../../packages/database/src/game-order-repository.js';
import { assertLocalGameActor, type LocalGameActor } from '../local-actor/local-actor.js';
import { resolveOwnSaleRead } from '../local-actor/receipt-access.js';
import { command, lockedStatus, pinned, requireSale, id } from '../local-orders/order.js';
import type { SalePilot } from './sale.js';

export function buyer(actor: LocalGameActor, correlationId: string) {
  assertLocalGameActor(actor);
  return {
    tenantId: actor.tenantId,
    actorId: actor.userId,
    correlationId,
    audience: 'user' as const,
  };
}
// Keep the order lock through projection. A receipt, cancellation and a refund
// must describe this payer's original sale even if new admissions have stopped.
export function readPurchase(pool: Pool, actor: LocalGameActor, orderId: string) {
  return withTenantTransaction(pool, actor.tenantId, async (client) => {
    const tx = new GameOrderTransaction(client, buyer(actor, randomUUID()));
    requireSale(await tx.activePayer(), 'FORBIDDEN');
    const { tenantId, payerId } = await resolveOwnSaleRead(client, actor, {
      kind: 'order',
      orderId,
    });
    const row = await tx.lockOrder(orderId);
    requireSale(row && row.payerId === payerId && row.orderId === orderId, 'FORBIDDEN');
    const sale = pinned(row);
    requireSale(
      sale.order.tenantId === tenantId && sale.order.seller.profile.environment === 'test',
      'FORBIDDEN',
    );
    const order = await lockedStatus(tx, row, sale);
    const values = [tenantId, orderId, payerId];
    const binding = await queryOne<{
      quoteId: string;
      intervalId: string;
      holdId: string;
      expectedGameVersion: number;
      heldUntil: Date | null;
      gameState: string;
    }>(
      client,
      `select o.quote_id "quoteId", b.interval_id "intervalId", b.hold_id "holdId",
      case when b.state='held' and b.expires_at>clock_timestamp() then b.expires_at end "heldUntil",
      g.revision::integer "expectedGameVersion",g.lifecycle_state "gameState"
      from games.sale_orders o join games.sale_bookings b
      on b.tenant_id=o.tenant_id and b.id=o.booking_id and b.payer_id=o.payer_id and b.quote_id=o.quote_id
      join games.games g on g.tenant_id=o.tenant_id and g.id=o.game_id and g.booking_id=b.id
      where o.tenant_id=$1 and o.id=$2 and o.payer_id=$3 and b.source='customer'
      for share of g,b`,
      values,
    );
    requireSale(binding);
    const { quoteId, intervalId, holdId, expectedGameVersion, gameState } = binding;
    const receipts = await client.query(
      `select d.id "documentId",d.order_id "orderId",d.kind,d.state status,
      case when d.kind='refund' then f.amount_minor else o.amount_minor end "amountMinor",'RUB' currency
      from games.sale_orders o join games.sale_documents d on d.tenant_id=o.tenant_id and d.order_id=o.id
      left join games.sale_refunds f on f.tenant_id=d.tenant_id and f.order_id=d.order_id and f.id=d.refund_id
      where o.tenant_id=$1 and o.id=$2 and o.payer_id=$3 order by d.id limit 65`,
      values,
    );
    const refunds = await client.query(
      `select f.id "refundId",f.order_id "orderId",f.revision version,f.amount_minor "amountMinor",'RUB' currency,
      case when f.state='confirmed' and not exists(select from games.sale_commands k where
          k.tenant_id=f.tenant_id and k.aggregate_id=f.id and k.aggregate_version=f.revision
          and k.operation='closeGameSaleRefund') then 'pending' else f.state end status
      from games.sale_orders o join games.sale_refunds f on f.tenant_id=o.tenant_id and f.order_id=o.id
      where o.tenant_id=$1 and o.id=$2 and o.payer_id=$3 order by f.id limit 65`,
      values,
    );
    assertLocalGameActor(actor);
    return {
      holdId,
      expectedGameVersion,
      view: {
        tenantId,
        payerId,
        order,
        quoteId,
        intervalId,
        profile: sale.order.seller.profile,
        heldUntil: binding.heldUntil?.toISOString() ?? null,
        gameState:
          gameState === 'FINISHED'
            ? 'COMPLETED'
            : gameState === 'IN_PROGRESS'
              ? 'SCHEDULED'
              : gameState,
        receipts: receipts.rows,
        refunds: refunds.rows,
      },
    };
  });
}

export function readReceipt(pool: Pool, cmd: Parameters<SalePilot['replay']>[0]) {
  const { actor, operation, key, correlationId } = cmd;
  const { tenantId, userId: payerId } = actor;
  return withTenantTransaction(pool, tenantId, async (client) => {
    const tx = new GameOrderTransaction(client, buyer(actor, correlationId));
    requireSale(await tx.activePayer(), 'FORBIDDEN');
    const stored = await tx.receipt(command(operation, key, []));
    if (!stored) return null;
    const { aggregateId, payloadDigest, outcome } = stored;
    const base = { tenantId, payerId, payloadDigest };
    if (operation === 'holdQuotedSlot') {
      const location = await queryOne<{ stationId: string; courtId: string }>(
        client,
        `select i.station_id "stationId", b.court_id "courtId" from games.sale_bookings b
        join games.sale_intervals i on i.tenant_id=b.tenant_id and i.id=b.interval_id
        join games.sale_quotes q on q.tenant_id=b.tenant_id and q.id=b.quote_id
        join games.sale_profiles p on p.tenant_id=q.tenant_id and p.profile_id=q.profile_id and p.profile_version=q.profile_version
        where b.tenant_id=$1 and b.id=$2 and b.payer_id=$3 and b.source='customer' and p.environment='test'
        and b.hold_id=$4 and b.quote_id=$5`,
        [
          tenantId,
          aggregateId,
          payerId,
          z.object({ holdId: id }).parse(outcome).holdId,
          z.object({ quoteId: id }).parse(outcome).quoteId,
        ],
      );
      requireSale(location, 'FORBIDDEN');
      return { ...base, ...location, response: outcome };
    }
    const row = await tx.lockOrder(aggregateId);
    requireSale(row && row.payerId === payerId && row.orderId === aggregateId, 'FORBIDDEN');
    const { stationId, courtId, seller, tenantId: owner } = pinned(row).order;
    requireSale(owner === tenantId && seller.profile.environment === 'test', 'FORBIDDEN');
    const response =
      operation === 'createGameOrder'
        ? { orderId: aggregateId }
        : {
            orderId: aggregateId,
            attemptId: z.object({ attemptId: id }).parse(outcome).attemptId,
            nextAction: 'wait',
          };
    return { ...base, stationId, courtId, gameId: row.gameId, response };
  });
}
