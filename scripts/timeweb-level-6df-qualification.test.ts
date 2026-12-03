import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { classifyTimewebLevelLedger } from './timeweb-level-6df-qualification.js';

const temp: string[] = [];
afterEach(() => {
  for (const dir of temp.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function floorLedger() {
  const root = 'packages/database/migrations';
  const filenames = readdirSync(root)
    .filter((name) => name.endsWith('.sql'))
    .sort()
    .slice(0, 125);
  return filenames.map((name) => {
    const digest = createHash('sha256')
      .update(readFileSync(join(root, name)))
      .digest('hex');
    return `${name}:${digest}`;
  });
}

describe('exact LEVEL controller preflight', () => {
  it('recognizes the predecessor ledger with either retained export convention', () => {
    const ledger = floorLedger().join('\n');
    for (const text of [ledger, `${ledger}\n`]) {
      expect(classifyTimewebLevelLedger(Buffer.from(text))).toMatchObject({
        rows: 125,
        state: 'BEFORE_DDL',
      });
    }
  });

  it('holds a damaged or unrecognized ledger regardless of the row count', () => {
    const ledger = floorLedger();
    const damaged = [...ledger];
    damaged[1] = damaged[1]!.replace(/:[a-f0-9]+$/u, `:${'0'.repeat(64)}`);
    for (const rows of [damaged, ledger.slice(1), [...ledger, ledger[1]!], [...ledger].reverse()]) {
      expect(classifyTimewebLevelLedger(Buffer.from(rows.join('\n'))).state).toBe('LEDGER_DRIFT');
    }
  });

  it('fails closed for missing evidence, unpinned evidence and execution commands', () => {
    const directory = mkdtempSync(join(tmpdir(), 'timeweb-level-plan-'));
    temp.push(directory);
    const invoke = (mode: string[]) => {
      const output = spawnSync(
        process.execPath,
        ['scripts/lk2-deploy.js', 'plan-level-6df', ...mode],
        { encoding: 'utf8' },
      );
      expect(output.status).toBe(1);
      expect(output.stderr).toBe('');
      const report: unknown = JSON.parse(output.stdout);
      return report;
    };
    expect(invoke([directory])).toMatchObject({
      status: 'STOP',
      code: 'TIMEWEB_LEVEL_6DF_INPUT_UNAVAILABLE',
      replayAllowed: false,
    });
    writeFileSync(join(directory, 'oci.json'), '{}');
    expect(invoke([directory])).toMatchObject({
      status: 'STOP',
      code: 'TIMEWEB_LEVEL_6DF_EVIDENCE_HASH',
      replayAllowed: false,
    });
    expect(invoke([directory, 'ledger', 'unexpected'])).toMatchObject({
      status: 'STOP',
      code: 'TIMEWEB_LEVEL_6DF_PLAN_ENTRY',
      replayAllowed: false,
    });
  });
});
