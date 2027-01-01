import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { expect, it } from 'vitest';

it('keeps customer directory admission and inventory pinned to the same complete ledger', () => {
  const root = 'packages/database/migrations/';
  const ledger = readdirSync(root)
    .filter((name) => name.endsWith('.sql'))
    .sort()
    .map(
      (name) =>
        name +
        ':' +
        createHash('sha256')
          .update(readFileSync(root + name))
          .digest('hex'),
    );
  const digest = createHash('sha256').update(ledger.join('\n')).digest('hex');
  const role = readFileSync('deploy/postgresql/customer-directory-role.sql', 'utf8');
  const inventory = readFileSync('deploy/postgresql/customer-directory-inventory.sql', 'utf8');
  const last = ledger.at(-1)!.slice(0, 4);
  expect(role).toContain("is distinct from '" + digest + "'");
  expect(inventory).toContain('when files=' + ledger.length + " and digest='" + digest + "'");
  expect(inventory).toContain("then 'SCHEMA_" + last + "'");
  // Numbering alone cannot identify the ledger: two independent 0146 files
  // are required. Neither the old pilot ledger nor a main-only tail is enough.
  const counters = '0146_profile_player_counters.sql';
  const sales = '0146_game_sales.sql';
  for (const required of [counters, sales, '0152_open_seat_intents.sql']) {
    const partial = ledger.filter((entry) => !entry.startsWith(required + ':'));
    expect(partial).toHaveLength(ledger.length - 1);
    const stale = createHash('sha256').update(partial.join('\n')).digest('hex');
    expect(inventory).not.toContain(stale);
    expect(role).not.toContain(stale);
  }
  expect(role).not.toMatch(/grant[^;]*\bprofile\.player_counters\b/i);
  expect(role).not.toMatch(/grant\b[^;]*\bgames\b/i);
});
