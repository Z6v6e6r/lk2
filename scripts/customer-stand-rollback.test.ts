import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';

const base = 'cf42c4775c7bc9b48ceda6d26b60fc5f9e9dd349';
const current = 'a'.repeat(40);
const dir = 'packages/database/migrations';
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const rows = readdirSync(dir)
  .filter((f) => /^\d+.*\.sql$/.test(f))
  .sort()
  .slice(0, 145)
  .map((f) => f + ':' + sha(readFileSync(join(dir, f), 'utf8')));
const ledger = (n: number) => sha(rows.slice(0, n).join('\n'));

function rollback(digest: string, fail = false) {
  const root = mkdtempSync(join(tmpdir(), 'stand-798-'));
  const path = (name: string) => join(root, name);
  try {
    copyFileSync('deploy/test-stand/deploy.sh', path('deploy.sh'));
    mkdirSync(path('.secrets'));
    for (const f of ['generated', 'runtime-password']) writeFileSync(path('.secrets/' + f), '');
    writeFileSync(path('stand.env'), 'TEST_STAND_DOMAIN=localhost\n');
    writeFileSync(path('.deploy-current'), current);
    writeFileSync(path('.deploy-history'), base + '\n' + current + '\n');
    writeFileSync(
      path('docker'),
      `#!/bin/sh
echo "$PHUB_TAG $*" >> calls
case "$*" in
  *"exec -T postgres psql"*) cat > query; echo "$DIGEST";;
  *"up -d --wait --no-deps"*) exit "$FAIL";;
  *) exit 44;;
esac
`,
      { mode: 0o700 },
    );
    writeFileSync(path('curl'), '#!/bin/sh\necho 200\n', { mode: 0o700 });
    const result = spawnSync('bash', ['deploy.sh', '--rollback'], {
      cwd: root,
      env: { PATH: root + ':/usr/bin:/bin', DIGEST: digest, FAIL: fail ? '1' : '0' },
      timeout: 5000,
    });
    const read = (name: string) => readFileSync(path(name), 'utf8').trim();
    expect(read('query')).toContain('begin read only');
    expect(read('calls')).not.toMatch(/migrator|pull --quiet|grant-runtime|stand-runtime/);
    expect(read('.deploy-current')).toBe(result.status === 0 ? base : current);
    return { status: result.status, calls: read('calls') };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

it('restores only the previous stand applications on the two reviewed ledgers', () => {
  for (const n of [132, 145]) {
    const result = rollback(ledger(n));
    expect(result.status).toBe(0);
    expect(result.calls).toContain(
      base + ' compose -f compose.yaml up -d --wait --no-deps --pull never api worker realtime web',
    );
  }
  expect(rollback(ledger(145), true).status).toBe(1);
  for (const digest of [ledger(139), '', sha('other')]) {
    const result = rollback(digest);
    expect(result.status).toBe(1);
    expect(result.calls).not.toContain(' up ');
  }
});
