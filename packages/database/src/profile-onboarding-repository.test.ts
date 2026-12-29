import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { describe, expect, it } from 'vitest';
import {
  createProfileOnboardingRepository,
  onboardingNames,
} from './profile-onboarding-repository.js';

it.each([
  ['Игрок ПадлхАБ', null, null],
  ['79990000001_realm', null, null],
  ['Анна', 'Анна', null],
  ['Жан-Пьер Дюпон', 'Жан-Пьер', 'Дюпон'],
])('recognizes existing fields for %s', (display_name, firstName, lastName) => {
  expect(onboardingNames({ display_name, first_name: null, last_name: null })).toEqual({
    firstName,
    lastName,
  });
});

// Only the already migrated, disposable PostgreSQL service of the CI job.
const url =
  process.env.GITHUB_ACTIONS === 'true' &&
  process.env.APP_ENV === 'ci' &&
  process.env.DATABASE_URL === 'postgresql://phub:ci-password@localhost:5432/phub'
    ? process.env.DATABASE_URL
    : undefined;
describe.skipIf(!url)('onboarding in disposable PostgreSQL', () => {
  it('serializes competing writes and publishes only one redacted change for a replay', async () => {
    const pool = new Pool({ connectionString: url, max: 3 });
    const tenantId = randomUUID(),
      userId = randomUUID();
    const repository = createProfileOnboardingRepository(pool, false);
    const command = {
      tenantId,
      userId,
      idempotencyKey: randomUUID(),
      correlationId: randomUUID(),
      fields: {
        firstName: 'Анна',
        lastName: 'Тестовая',
        email: 'synthetic@example.test',
        birthDate: '2000-01-01',
        gender: 'F' as const,
        city: 'Москва' as const,
        level: 2,
      },
    };
    try {
      await pool.query(
        "insert into identity.tenants(id,tenant_key,display_name) values ($1,$2,'Synthetic')",
        [tenantId, 'onboarding-' + tenantId],
      );
      await pool.query('insert into identity.users(tenant_id,id) values($1,$2)', [
        tenantId,
        userId,
      ]);
      await pool.query(
        "insert into profile.user_summaries(tenant_id,user_id,display_name,phone_e164) values($1,$2,'79990000001_realm','+79990000001')",
        [tenantId, userId],
      );
      expect((await repository.get(tenantId, userId)).missing).toEqual([
        'firstName',
        'lastName',
        'gender',
        'birthDate',
        'city',
        'email',
        'level',
      ]);
      const [first, replay] = await Promise.all([
        repository.save(command),
        repository.save(command),
      ]);
      expect(first).toMatchObject({
        displayName: 'Анна Тестовая',
        missing: [],
        preliminaryLevel: 2,
      });
      expect(first).toEqual(replay);
      expect(await repository.save({ ...command, fields: { level: 4 } })).toBe('conflict');
      expect(
        await repository.save({ ...command, idempotencyKey: randomUUID(), fields: { level: 4 } }),
      ).toBe('conflict');
      const events = await pool.query(
        'select payload from audit.outbox_events where tenant_id=$1',
        [tenantId],
      );
      expect(events.rows).toHaveLength(1);
      expect(JSON.stringify(events.rows)).not.toMatch(/Тестовая|2000-01|@example/);
    } finally {
      for (const table of [
        'audit.outbox_events',
        'audit.audit_log',
        'profile.user_summaries',
        'identity.users',
      ])
        await pool.query('delete from ' + table + ' where tenant_id=$1', [tenantId]);
      await pool.query('delete from identity.tenants where id=$1', [tenantId]);
      await pool.end();
    }
  });
});
