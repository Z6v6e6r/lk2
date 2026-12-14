import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, it } from 'vitest';
import { planLk1GameMigrations } from './plan-lk1-game-migrations.js';

const dir = resolve('packages/database/migrations');
const entries = readdirSync(dir)
  .filter((name) => name.endsWith('.sql'))
  .sort()
  .map((filename) => ({
    filename,
    checksum: createHash('sha256')
      .update(readFileSync(resolve(dir, filename)))
      .digest('hex'),
  }));
const base = entries.slice(0, 125);
const additions = ['0125_legacy_game_quarters.sql', '0126_lk1_reservation_checkout.sql'];
const game = [...base, ...entries.filter((entry) => additions.includes(entry.filename))];

it('admits only the pinned 125 + Games range and an exact replay', () => {
  expect(planLk1GameMigrations(base, game)).toEqual(additions);
  expect(planLk1GameMigrations(game, game)).toEqual([]);
  for (const other of [
    [...entries, { filename: 'unrelated.sql', checksum: 'a'.repeat(64) }],
    game.slice(0, 126),
    game.slice().reverse(),
    game.concat(game[0]!),
    [...game.slice(0, -1), { ...game[126]!, checksum: '0'.repeat(64) }],
  ]) {
    expect(() => planLk1GameMigrations(base, other)).toThrow('PACKAGE_DRIFT');
    expect(() => planLk1GameMigrations(other, game)).toThrow('LEDGER_DRIFT');
  }
});
