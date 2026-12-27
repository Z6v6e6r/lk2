import { randomUUID } from 'node:crypto';
import { withTenantTransaction } from '@phub/database';
import { createBotNotificationRepository } from '@phub/database/bot-notifications';
import { Pool } from 'pg';
import { describe, it, expect, vi } from 'vitest';
import { dispatchBotNotification } from './bot-notifications.js';

// Only the CI job that applies all migrations to its own disposable PostgreSQL instance.
const enabled =
  process.env.GITHUB_ACTIONS === 'true' &&
  process.env.APP_ENV === 'ci' &&
  !!process.env.DATABASE_URL;
describe.skipIf(!enabled)('personal bot consent on PostgreSQL', () => {
  it('isolates ownership, invalidates a changed binding and fences dispatch against opt-out', async () => {
    const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 5 });
    const repo = createBotNotificationRepository(pool);
    const tenantId = randomUUID(),
      userId = randomUUID(),
      inboxId = randomUUID();
    const sender = { tenantId, provider: 'MAX', token: 'synthetic-fixture' } as const;
    const command = {
      tenantId,
      userId,
      provider: 'MAX',
      enabled: true,
      idempotencyKey: randomUUID(),
      correlationId: randomUUID(),
    } as const;
    const run = (sql: string, args: string[] = []) =>
      withTenantTransaction(pool, tenantId, (c) => c.query(sql, [tenantId, ...args]));
    try {
      await pool.query(
        'insert into identity.tenants(id,tenant_key,display_name) values($1,$2,$3)',
        [tenantId, 'bot-' + tenantId, 'Synthetic'],
      );
      await run("insert into identity.users(tenant_id,id,status) values($1,$2,'ACTIVE')", [userId]);
      await run(
        'insert into notifications.tenant_runtime_settings(tenant_id,in_app_enabled,web_push_enabled) values($1,true,false)',
      );
      await run(
        "insert into notifications.bot_senders(tenant_id,provider,ready_until) values($1,'MAX',now()+interval '10 minutes')",
      );
      expect(await repo.change(command)).toBe('conflict');
      const link = (subject: string) =>
        run(
          "insert into integration.external_identity_map(tenant_id,user_id,provider,issuer,subject) values($1,$2,'MAX','padlhub-bot:max',$3)",
          [userId, subject],
        );
      await link('123');
      expect(await repo.list({ tenantId: randomUUID(), userId })).toEqual([]);
      expect(await repo.list({ tenantId, userId: randomUUID() })).toEqual([]);
      const result = await repo.change(command);
      expect(result).toContainEqual({
        provider: 'MAX',
        enabled: true,
        available: true,
        linked: true,
      });
      expect(await repo.change({ ...command, provider: 'TELEGRAM' })).toBe('conflict');
      expect(await repo.change(command)).toEqual(result);
      expect(
        (await run('select * from notifications.bot_commands where tenant_id=$1')).rowCount,
      ).toBe(1);
      await link('456');
      expect((await repo.list(command))[0]).toMatchObject({ linked: false, enabled: false });
      await run(
        "delete from integration.external_identity_map where tenant_id=$1 and subject='123'",
      );
      expect((await repo.list(command))[0]).toMatchObject({ linked: true, enabled: false });
      expect(await repo.change({ ...command, idempotencyKey: randomUUID() })).toEqual(result);
      await run(
        `insert into notifications.templates(tenant_id,id,template_key,version,category,channels,title_template,body_template)
    values($1,$2,'personal.bot',1,'GAME',array['IN_APP'],'Synthetic','Private')`,
        [inboxId],
      );
      await run(
        `insert into notifications.intents(tenant_id,id,recipient_user_id,source_event_id,template_id,dedupe_key,rendered_title,rendered_body)
    values($1,$2,$3,$2,$2,'synthetic-bot-event','Synthetic','Private')`,
        [inboxId, userId],
      );
      await run(
        `insert into notifications.inbox_items(tenant_id,id,intent_id,user_id,category,title,body,read_at)
     values($1,$2,$2,$3,'GAME','Synthetic','Private',now())`,
        [inboxId, userId],
      );
      const request = vi.fn<typeof fetch>();
      expect(await dispatchBotNotification(pool, sender, request)).toBeUndefined();
      await run('update notifications.inbox_items set read_at=null where tenant_id=$1');
      let release!: () => void;
      const pending = new Promise<void>((resolve) => {
        release = resolve;
      });
      let started!: () => void;
      const sending = new Promise<void>((resolve) => {
        started = resolve;
      });
      request.mockImplementationOnce(async (url) => {
        expect(url).toContain('user_id=456&');
        started();
        await pending;
        return Response.json({ message: { body: { mid: 'receipt' } } });
      });
      const first = dispatchBotNotification(pool, sender, request);
      await Promise.race([
        sending,
        first.then(() => {
          throw new Error('Expected a send');
        }),
      ]);
      const revoke = { ...command, enabled: false, idempotencyKey: randomUUID() };
      let revoked = false;
      const disable = repo.change(revoke).then((v) => {
        revoked = true;
        return v;
      });
      try {
        expect(await dispatchBotNotification(pool, sender, request)).toBeUndefined();
        await expect(
          withTenantTransaction(pool, tenantId, async (client) => {
            await client.query("set local lock_timeout='150ms'");
            await client.query(
              "insert into integration.external_identity_map(tenant_id,user_id,provider,issuer,subject) values($1,$2,'MAX','padlhub-bot:max','789')",
              [tenantId, userId],
            );
          }),
        ).rejects.toMatchObject({ code: '55P03' });
        expect(revoked).toBe(false);
      } finally {
        release();
      }
      expect(await first).toBe('SENT');
      expect(await disable).toContainEqual({
        provider: 'MAX',
        enabled: false,
        available: true,
        linked: true,
      });
      await repo.change(command);
      expect((await repo.list(command))[0]?.enabled).toBe(false);
      expect(request).toHaveBeenCalledOnce();
      await link('789');
      expect((await repo.list(command))[0]?.linked).toBe(false);
    } finally {
      try {
        for (const table of [
          'notifications.bot_dispatches',
          'notifications.bot_commands',
          'notifications.bot_subscriptions',
          'notifications.bot_senders',
          'notifications.inbox_items',
          'notifications.intents',
          'notifications.templates',
          'notifications.tenant_runtime_settings',
          'audit.outbox_events',
          'audit.audit_log',
          'integration.external_identity_map',
          'identity.users',
        ]) {
          await run('delete from ' + table + ' where tenant_id=$1');
        }
        await pool.query('delete from identity.tenants where id=$1', [tenantId]);
      } finally {
        await pool.end();
      }
    }
  }, 20000);
});
