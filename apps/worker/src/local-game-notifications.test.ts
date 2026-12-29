import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { it, expect } from 'vitest';
import { projectGameNotice } from './local-game-notifications.js';

const tenantId = randomUUID(),
  recipient = randomUUID(),
  order = randomUUID(),
  booking = randomUUID(),
  refund = randomUUID();
const grant = {
  tenantId,
  grant: 'game_sales.project_inbox' as const,
  expiresAt: '2099-01-01T00:00:00Z',
};
function fixture(type = 'booking.confirmed', result = 'confirmed') {
  const aggregateId =
    type === 'booking.cancelled' ? booking : type === 'refund.updated' ? refund : order;
  const fact = {
    tenantId,
    eventId: randomUUID(),
    type,
    aggregateId,
    aggregateVersion: 3,
    commandId: randomUUID(),
    schemaVersion: 1,
    occurredAt: '2025-01-01T00:00:00Z',
  };
  const row = {
    recipient,
    tenant_id: tenantId,
    order_id: order as string | null,
    booking_id: booking,
    refund_id: type === 'refund.updated' ? refund : null,
    result,
  };
  const control = { eligible: true, fail: '', extra: {}, rows: 1 };
  const inbox: unknown[][] = [];
  const seen = new Set<string>(),
    sqls: string[] = [];
  let writes: unknown[][] = [],
    pending: string | undefined;
  const one = (value: unknown) => ({ rows: [value], rowCount: 1 }),
    none = { rows: [], rowCount: 0 };
  const db = {
    release() {},
    query(sql: string, args: unknown[] = []) {
      sqls.push(sql);
      if (sql.toLowerCase() === 'rollback') {
        pending = undefined;
        writes = [];
      }
      if (sql.toLowerCase() === 'commit') {
        if (pending) seen.add(pending);
        inbox.push(...writes);
        pending = undefined;
        writes = [];
      }
      if (control.fail && sql.includes(control.fail)) throw Error('offline');
      if (sql.startsWith('select payload'))
        return one({
          payload: { ...fact, ...control.extra },
          correlation_id: type === 'booking.cancelled' ? 'host-123:game.cancel' : randomUUID(),
          event_type: type,
          aggregate_id: aggregateId,
        });
      if (sql.includes('join games.sale_commands')) {
        expect(args).toEqual([tenantId, aggregateId, 3, fact.commandId]);
        expect(sql).toContain('for share');
        if (type === 'booking.cancelled') {
          expect(sql).toContain('i.source_event_id=c.event_id');
          expect(sql).toContain("r.source_event_type='game.cancelled.v1'");
          expect(sql).toContain("'IN_APP'=any(coalesce(r.channel_override,t.channels))");
        }
        return { rows: [row], rowCount: control.rows };
      }
      if (sql.includes('from notifications.templates')) {
        expect(args.slice(0, 2)).toEqual([tenantId, recipient]);
        expect(sql).toContain('user_preferences');
        expect(sql).toContain("u.status='ACTIVE'");
        return control.eligible ? one({ id: randomUUID() }) : none;
      }
      if (sql.startsWith('insert into notifications.intents')) {
        expect(sql).toContain('on conflict(tenant_id,dedupe_key) do nothing');
        if (seen.has(String(args[4]))) return none;
        pending = String(args[4]);
      }
      if (sql.startsWith('insert into notifications.inbox_items')) writes.push(args);
      if (sql.startsWith('insert into audit.outbox_events')) {
        expect(sql).toContain('notifications.intent.created.v1');
        return { rows: [], rowCount: 3 };
      }
      return one({ id: randomUUID() });
    },
  };
  const pool = { connect: () => Promise.resolve(db) } as unknown as Pool;
  return {
    inbox,
    fact,
    row,
    control,
    sqls,
    run: (worker = grant) => projectGameNotice(pool, worker, fact.eventId),
  };
}
it.each([
  ['booking.confirmed', 'confirmed', 'Бронь подтверждена'],
  ['booking.cancelled', 'released', 'Бронь отменена'],
  ['refund.updated', 'confirmed', 'Возврат подтверждён'],
  ['refund.updated', 'rejected', 'Заявка на возврат отклонена'],
])('delivers only one authorized inbox entry for %s / %s', async (type, result, title) => {
  const ctx = fixture(type, result);
  expect(await ctx.run()).toBe('delivered');
  expect(await ctx.run()).toBe('duplicate');
  ctx.fact.eventId = randomUUID();
  expect(await ctx.run()).toBe('duplicate');
  expect(ctx.inbox).toEqual([
    [tenantId, expect.any(String), recipient, title, expect.any(String), '/games?order=' + order],
  ]);
});
it('skips the secondary notice when the paired cancellation belongs to the general projector', async () => {
  const ctx = fixture('booking.cancelled', 'released');
  ctx.control.rows = 0;
  expect(await ctx.run()).toBe('ignored');
  expect(ctx.inbox).toEqual([]);
});
it('does not link to a fictitious order after pre-checkout cancellation', async () => {
  const ctx = fixture('booking.cancelled', 'released');
  ctx.row.order_id = null;
  expect(await ctx.run()).toBe('delivered');
  expect(ctx.inbox[0]?.at(-1)).toBe('/games');
});
it.each([
  'notifications.deliveries',
  'notifications.inbox_items',
  'insert into audit.outbox_events',
  'insert into audit.audit_log',
])('rolls back %s failure, leaves payment alone and permits retry', async (failure) => {
  const ctx = fixture();
  ctx.control.fail = failure;
  expect(await ctx.run()).toBe('retry');
  expect(ctx.inbox).toEqual([]);
  ctx.control.fail = '';
  expect(await ctx.run()).toBe('delivered');
  expect(ctx.inbox).toHaveLength(1);
  expect(ctx.sqls.join(' ')).not.toMatch(/(insert into|update|delete from) games\./i);
});
it.each([
  { tenantId: randomUUID() },
  { recipient: randomUUID() },
  { orderId: randomUUID() },
  { url: 'external' },
  { eventId: randomUUID() },
  { schemaVersion: 2 },
  { type: 'booking.cancelled' },
  { aggregateId: randomUUID() },
])('rejects forged or misrouted payload %#', async (extra) => {
  const ctx = fixture();
  ctx.control.extra = extra;
  expect(await ctx.run()).toBe('ignored');
  expect(ctx.inbox).toEqual([]);
});
it('denies inactive worker, opted out user, ambiguous owner, wrong tenant and pending refunds', async () => {
  const ctx = fixture();
  expect(await ctx.run({ ...grant, expiresAt: '2020-01-01T00:00:00Z' })).toBe('ignored');
  expect(ctx.sqls).toEqual([]);
  ctx.control.eligible = false;
  expect(await ctx.run()).toBe('ignored');
  ctx.control.eligible = true;
  ctx.control.rows = 2;
  expect(await ctx.run()).toBe('ignored');
  ctx.control.rows = 1;
  ctx.row.tenant_id = randomUUID();
  expect(await ctx.run()).toBe('ignored');
  expect(await fixture('refund.updated', 'pending').run()).toBe('ignored');
  expect(ctx.inbox).toEqual([]);
});
