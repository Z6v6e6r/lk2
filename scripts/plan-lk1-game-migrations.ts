import { createHash } from 'node:crypto';
import type { MigrationLedgerEntry } from '../packages/database/src/migration-ledger-policy.js';

// Offline admission for the Games-only rehearsal. It cannot publish a manifest,
// connect to a host, or authorize the existing API/Web-only controller.
const baseline = '3f28ea74a5ac53c90203f5e62dda85f1bd0662b3d1992b0f311919293f21b663';
const target = '117b25b95962c1e1dc6fecaaac529273224fb94d406822d8dabc12871b9d5acc';

function fingerprint(entries: readonly MigrationLedgerEntry[]) {
  const names = entries.map(({ filename, checksum }) => ({ filename, checksum }));
  return createHash('sha256').update(JSON.stringify(names)).digest('hex');
}

export function planLk1GameMigrations(
  applied: readonly MigrationLedgerEntry[],
  packaged: readonly MigrationLedgerEntry[],
) {
  if (packaged.length !== 127 || fingerprint(packaged) !== target)
    throw Error('LK1_GAMES_PACKAGE_DRIFT');
  if (applied.length === 127 && fingerprint(applied) === target) return [];
  // A partial install needs reconciliation, never an automatic continuation.
  if (applied.length !== 125 || fingerprint(applied) !== baseline)
    throw Error('LK1_GAMES_LEDGER_DRIFT');
  return packaged.slice(125).map(({ filename }) => filename);
}
