import { generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { previewLyubertsy } from './customer-import-preview.js';

const json = (value: unknown) => Buffer.from(JSON.stringify(value));
function sample() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const issued = Date.now() - 1000;
  const scope = {
    tenant: randomUUID(),
    station: randomUUID(),
    cupStation: 'Lyubertsy',
    account: 'club',
    studio: 'branch',
    batch: randomUUID(),
    from: issued - 9000,
    until: issued,
  };
  const policy = json({
    scope,
    verifierSpki: publicKey.export({ format: 'der', type: 'spki' }).toString('base64'),
  });
  const first = {
    origin: 'VIVA',
    studio: scope.studio,
    occurred: scope.from,
    objectId: randomUUID(),
    participant: 'PLAYER',
    clientId: 'client-A',
  };
  const second = {
    origin: 'LK1',
    studio: scope.studio,
    occurred: issued - 10,
    objectId: randomUUID(),
    participant: 'PAYER',
    actor: randomUUID(),
  };
  const profile = { clientId: first.clientId, current: 'ABSENT', activeCandidate: randomUUID() };
  const actor = { actor: second.actor, clientId: profile.clientId };
  const input = {
    purpose: 'customer.preview.lyubertsy.v1',
    scope,
    issued,
    expires: issued + 60000,
    facts: [first, second],
    actors: [actor],
    profiles: [profile],
  };
  const seal = (buf: Buffer) => sign(null, buf, privateKey);
  function run(override: Record<string, unknown> = {}) {
    const bytes = json({ ...input, ...override });
    return previewLyubertsy(policy, bytes, seal(bytes));
  }
  return { policy, seal, input, first, second, actor, profile, run };
}

describe('IMP-01, offline Lyubertsy snapshot', () => {
  it('joins attested actors, counts sources, binds order and redacts details', () => {
    const { run, input } = sample();
    const report = run();
    expect(report).toEqual({
      result: 'PREVIEW',
      rows: 2,
      viva: 1,
      lk1: 1,
      stationLinks: 1,
      withCandidates: 1,
      existing: 0,
      duplicates: 0,
      disputedSources: 0,
      snapshotSha256: report.snapshotSha256,
    });
    expect(report.snapshotSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(run()).toEqual(report);
    expect(run({ facts: [...input.facts].reverse() }).snapshotSha256).not.toBe(
      report.snapshotSha256,
    );
    expect(
      run({ profiles: [{ ...input.profiles[0], activeCandidate: null }] }).withCandidates,
    ).toBe(0);
  });
  it('fails closed on forged, malformed, duplicate-key, out-of-bounds or wrong-context inputs', () => {
    const { run, input, policy, seal, first, second, actor, profile } = sample();
    const bytes = json(input);
    const tampered = Buffer.concat([bytes, Buffer.from(' ')]);
    const duplicate = Buffer.from(JSON.stringify(input).replace('{', '{"purpose":"unknown",'));
    const invalid = 'CUSTOMER_PREVIEW_INVALID';
    for (const [b, sig] of [
      [bytes, sample().seal(bytes)],
      [tampered, seal(bytes)],
      [duplicate, seal(duplicate)],
      [bytes, Buffer.alloc(63)],
    ] as const)
      expect(() => previewLyubertsy(policy, b, sig)).toThrow(invalid);
    const { scope } = input;
    for (const changes of [
      { station: randomUUID() },
      { studio: 'another' },
      { account: 'another' },
      { tenant: randomUUID() },
      { cupStation: 'other' },
      { batch: randomUUID() },
      { from: scope.from - 1 },
    ])
      expect(() => run({ scope: { ...scope, ...changes } })).toThrow(invalid);
    for (const override of [
      { issued: Date.now() + 60000 },
      { expires: Date.now() - 10 },
      { expires: input.issued + 86400001 },
      { purpose: 'customer.link.evidence.v1' },
      { actors: [] },
      { profiles: [] },
      { facts: [] },
      { actors: [actor, actor] },
      { actors: [actor, { ...actor, actor: randomUUID() }] },
      { profiles: [profile, profile] },
      { profiles: [profile, { ...profile, clientId: 'extra' }] },
      { profiles: [{ ...profile, activeCandidate: 'untrusted' }] },
      { facts: Array(10001).fill(first) },
      { facts: [first, { ...second, clientId: first.clientId }] },
      { facts: [first, { ...second, actor: randomUUID() }] },
      { facts: [first, { ...second, participant: 'OWNER' }] },
      { facts: [first, { ...second, occurred: scope.until }] },
      { facts: [first, { ...second, studio: 'other' }] },
      { facts: [{ ...first, origin: 'LUNDA' }, second] },
      { facts: [{ ...first, phone: 'private' }, second] },
      { email: 'private' },
      { facts: [{ ...first, clientId: 'other' }, second] },
    ])
      expect(() => run(override)).toThrow(invalid);
    for (const clientId of ['00000000000', 'ref-0000-000-0000', 'abc@example.invalid']) {
      expect(() =>
        run({
          facts: [{ ...first, clientId }, second],
          actors: [{ ...actor, clientId }],
          profiles: [{ ...profile, clientId }],
        }),
      ).toThrow(invalid);
    }
  });
  it('quarantines the entire snapshot on existing links, collisions and duplicate source facts', () => {
    const { run, first, second, profile } = sample();
    for (const current of ['GUEST', 'REVIEW', 'LINKED', 'REVOKED']) {
      const report = run({ profiles: [{ ...profile, current }] });
      expect(report).toMatchObject({ result: 'HOLD', existing: 1 });
      expect(report).not.toHaveProperty('snapshotSha256');
    }
    expect(run({ facts: [first, second, first] })).toMatchObject({ result: 'HOLD', duplicates: 1 });
    const extra = { ...first, clientId: 'client-B' };
    const alt = { ...profile, clientId: extra.clientId };
    expect(
      run({
        facts: [first, second, extra],
        profiles: [profile, { ...alt, activeCandidate: null }],
      }),
    ).toMatchObject({ result: 'HOLD', disputedSources: 2 });
    expect(
      run({
        facts: [first, second, { ...extra, objectId: randomUUID() }],
        profiles: [profile, alt],
      }),
    ).toMatchObject({ result: 'HOLD', disputedSources: 2 });
  });
  it('executes a pure dry-run from private files; CLI emits closed errors', () => {
    const { policy, seal, input, run, first } = sample();
    const base = mkdtempSync(join(tmpdir(), 'imp01-'));
    try {
      const config = join(base, 'scope'),
        payload = join(base, 'snapshot'),
        signature = join(base, 'signature');
      const write = (value: unknown) => {
        const bytes = json(value);
        writeFileSync(payload, bytes, { mode: 0o600 });
        writeFileSync(signature, seal(bytes), { mode: 0o600 });
      };
      writeFileSync(config, policy, { mode: 0o600 });
      write(input);
      const cli = (file = payload) =>
        spawnSync(
          process.execPath,
          ['--import', 'tsx', 'scripts/customer-import-preview.ts', config, file, signature],
          { encoding: 'utf8', env: { PATH: process.env.PATH }, timeout: 5000 },
        );
      expect(cli()).toMatchObject({ status: 0, stdout: JSON.stringify(run()) + '\n', stderr: '' });
      write({ ...input, facts: [...input.facts, first] });
      expect(cli()).toMatchObject({
        status: 2,
        stdout: JSON.stringify(run({ facts: [...input.facts, first] })) + '\n',
        stderr: '',
      });
      const rejected = { status: 1, stdout: '', stderr: 'CUSTOMER_PREVIEW_INVALID\n' };
      write({ ...input, email: 'private' });
      expect(cli()).toMatchObject(rejected);
      write(input);
      const link = join(base, 'link');
      symlinkSync(payload, link);
      expect(cli(link)).toMatchObject(rejected);
      chmodSync(payload, 0o644);
      expect(cli()).toMatchObject(rejected);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  }, 20000);
});
