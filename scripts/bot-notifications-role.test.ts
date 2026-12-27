import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { expect, it } from 'vitest';

const sql = readFileSync('deploy/postgresql/bot-notifications-role.sql', 'utf8');
it('pins the bot grant to the reviewed production target and 0145 migration prefix', () => {
  const root = 'packages/database/migrations/';
  const ledger = readdirSync(root)
    .filter((name) => name.endsWith('.sql') && name <= '0145_bot_notifications.sql')
    .sort()
    .map(
      (name) =>
        name +
        ':' +
        createHash('sha256')
          .update(readFileSync(root + name))
          .digest('hex'),
    );
  expect(ledger).toHaveLength(149);
  expect(sql).toContain(createHash('sha256').update(ledger.join('\n')).digest('hex'));
  expect(sql).toContain("current_database() <> 'phub_beta'");
  expect(sql).toContain('system_identifier from pg_control_system()');
  expect(sql).toContain("lock_timeout='2s'");
  expect(sql).toContain("statement_timeout='30s'");
});

it('guards the full catalog, tenant policy and ACL before granting only the shared role union', () => {
  for (const guard of [
    'pg_get_constraintdef',
    'attnum',
    'BOT_ACL_CATALOG',
    'relforcerowsecurity',
    'pg_get_expr(polqual,polrelid)=tenant_check',
    'pg_get_expr(polwithcheck,polrelid)=tenant_check',
    "polroles='{0}'",
    'attacl is not null',
    'a.grantee<>runtime',
    'a.is_grantable',
  ]) {
    expect(sql).toContain(guard);
    expect(sql.indexOf(guard)).toBeLessThan(sql.indexOf("format('grant "));
  }
  expect(sql).toContain("permitted := array['INSERT','SELECT']");
  expect(sql).toMatch(
    /if target <> 'notifications.bot_commands'::regclass then\s+permitted := array_append\(permitted,'UPDATE'\);\s+end if;/,
  );
  expect(sql).toContain('grant %s on table %s to phub_runtime');
  expect(sql).toContain('actual is distinct from permitted');
  expect(sql).not.toMatch(/\b(delete|revoke|truncate|public\s*;|with grant option)\b/i);
});
