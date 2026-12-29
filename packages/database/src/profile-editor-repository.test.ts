import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { expect, it, vi } from 'vitest';
import {
  claimProfileEmail,
  createProfileEditorRepository,
  recordProfileDelivery,
} from './profile-editor-repository.js';

it('clears expired challenges even with SMTP disabled and never claims for delivery', async () => {
  const query = vi.fn().mockResolvedValue({ rows: [] });
  const pool = { connect: () => Promise.resolve({ query, release: vi.fn() }) } as unknown as Pool;
  await expect(claimProfileEmail(pool, randomUUID(), false)).resolves.toBeUndefined();
  expect(query.mock.calls.flat().join(' ')).toContain('pending_email=null,code_hash=null');
  expect(query.mock.calls.flat().join(' ')).not.toContain('claimed_at=now()');
});
it('fails closed without a recent mail worker and rejects stale versions before writes', async () => {
  const tenant = randomUUID(),
    userId = randomUUID();
  const query = vi.fn((sql: string) =>
    Promise.resolve({
      rows: sql.includes('from profile.user_summaries')
        ? [{ userId, version: 2, display_name: 'Анна Тестовая', first_name: null, last_name: null }]
        : [],
    }),
  );
  const repository = createProfileEditorRepository({
    connect: () => Promise.resolve({ query, release: vi.fn() }),
  } as unknown as Pool);
  const input = { userId, action: 'request' as const, email: 'player@example.test', version: 2 };
  await expect(repository.apply(tenant, input, randomUUID(), randomUUID())).resolves.toBe(
    'disabled',
  );
  await expect(
    repository.apply(tenant, { ...input, version: 1 }, randomUUID(), randomUUID()),
  ).resolves.toBe('conflict');
  expect(query.mock.calls.flat().join(' ')).not.toContain('insert into');
});

// Use only the disposable, pre-migrated service of the repository's existing CI job.
const url =
  process.env.GITHUB_ACTIONS === 'true' &&
  process.env.APP_ENV === 'ci' &&
  process.env.DATABASE_URL === 'postgresql://phub:ci-password@localhost:5432/phub'
    ? process.env.DATABASE_URL
    : undefined;
it.skipIf(!url)(
  'serializes competing writes, single claim, proof attempts, confirmation and replay',
  async () => {
    const pool = new Pool({ connectionString: url, max: 3 });
    const tenant = randomUUID(),
      userId = randomUUID();
    const repo = createProfileEditorRepository(pool);
    const apply = (input: Parameters<typeof repo.apply>[1], key: string = randomUUID()) =>
      repo.apply(tenant, input, key, randomUUID());
    const fields = {
      firstName: 'Анна',
      lastName: 'Тестовая',
      gender: 'F',
      birthDate: '2000-01-01',
      telegram: 'example',
      hand: 'LEFT',
      side: 'BOTH',
      style: 'BALANCED',
    } as const;
    const save = { userId, action: 'save' as const, version: 0, fields };
    try {
      await pool.query(
        "insert into identity.tenants(id,tenant_key,display_name) values ($1,$2,'Synthetic')",
        [tenant, 'editor-' + tenant],
      );
      await pool.query('insert into identity.users(tenant_id,id) values($1,$2)', [tenant, userId]);
      await pool.query(
        "insert into profile.user_summaries(tenant_id,user_id,display_name,email) values($1,$2,'Test Player','before@example.test')",
        [tenant, userId],
      );
      const results = await Promise.all([apply(save), apply(save)]);
      expect(results).toContain('conflict');
      expect(await repo.read(tenant, userId)).toMatchObject({
        ...fields,
        version: 1,
        verified: false,
      });
      await claimProfileEmail(pool, tenant, true);
      const request = {
        userId,
        version: 1,
        action: 'request' as const,
        email: 'after@example.test',
      };
      const challengeId = randomUUID();
      const requested = await apply(request, challengeId);
      expect(await apply(request, challengeId)).toEqual(requested);
      expect(await apply({ ...request, version: 2 })).toBe('limited');
      const claimed = await Promise.all([
        claimProfileEmail(pool, tenant, true),
        claimProfileEmail(pool, tenant, true),
      ]);
      const messages = claimed.filter((m) => !!m);
      expect(messages).toHaveLength(1);
      const message = messages[0]!;
      await recordProfileDelivery(pool, tenant, message, 'ACCEPTED');
      expect(await repo.read(tenant, userId)).toMatchObject({
        email: 'before@example.test',
        challengeId,
      });
      const confirm = {
        userId,
        version: 2,
        action: 'confirm' as const,
        code: message.code,
        challengeId,
      };
      const wrong = { ...confirm, code: message.code === '00000000' ? '11111111' : '00000000' };
      const wrongKey = randomUUID();
      expect(await apply(wrong, wrongKey)).toBe('invalid_code');
      expect(await apply(wrong, wrongKey)).toBe('invalid_code');
      const finalKey = randomUUID();
      const result = await apply(confirm, finalKey);
      expect(result).toMatchObject({
        version: 3,
        verified: true,
        email: 'after@example.test',
        pendingEmail: null,
        challengeId: null,
      });
      expect(await apply(confirm, finalKey)).toEqual(result);
      expect(await apply({ ...confirm, version: 3 })).toBe('invalid_code');
      const events = await pool.query(
        'select payload from audit.outbox_events where tenant_id=$1',
        [tenant],
      );
      expect(events.rows).toHaveLength(4);
      expect(JSON.stringify(events.rows)).not.toMatch(/@example|Тестовая|2000-01/);
    } finally {
      for (const table of [
        'audit.outbox_events',
        'audit.audit_log',
        'profile.editor_commands',
        'profile.editor_mail_worker',
        'profile.user_summaries',
        'identity.users',
      ])
        await pool.query('delete from ' + table + ' where tenant_id=$1', [tenant]);
      await pool.query('delete from identity.tenants where id=$1', [tenant]);
      await pool.end();
    }
  },
);
