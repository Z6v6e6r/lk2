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
  expect(role).not.toMatch(/grant\b[^;]*\bgames\b/i);
});
