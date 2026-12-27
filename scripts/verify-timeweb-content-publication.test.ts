import { describe, expect, it } from 'vitest';
import { checkContentCi, checkContentTrees } from './verify-timeweb-content-publication.js';

const source = 'cff1a3dfe5b02b933ab8e10b3ee8917711013f8e';
const main = 'a'.repeat(40);
const base = 'e0ed12f84b4c68a506f933c00d004d0e4a4072f9';
const installed = '7976243a38c21951af6ae465aae58b14298063b2';
const migrations = '09dbe7deb72b47bcee16aaf42cd561f8ebb22ef4';
const tree = 'cc1f8b4fa3279f1b451bb2241f8770acb983f76d';
const repository = { full_name: 'Z6v6e6r/lk2' };
const success = { status: 'completed', conclusion: 'success', run_attempt: 1 };

function ci(controller: boolean) {
  const run = {
    id: controller ? 100 : 49377812520,
    head_sha: controller ? main : source,
    repository,
    head_repository: repository,
    ...success,
    event: controller ? 'push' : 'pull_request',
    path: '.github/workflows/pull-request.yaml',
    head_branch: controller ? 'main' : 'codex/candidate',
    pull_requests: controller ? [] : [{ number: 762, head: { sha: source }, base: { sha: base } }],
  };
  const jobs = [
    'ci-plan',
    'source-quality',
    'quality-full',
    'quality',
    'dependency-security',
    'secret-scan',
    'deployment-contract',
    'docker-build',
    'pr-gate',
    ...['web', 'api', 'realtime', 'migrator', 'worker'].map(
      (name) => 'docker-build (' + name + ')',
    ),
  ].map((name) => ({ name, run_id: run.id, head_sha: run.head_sha, ...success }));
  return { run, jobs };
}

describe('LK2 content publisher admission', () => {
  it('pins the application, ancestry, ledger, Dockerfiles and base lock', () => {
    const git = (command: string, ref: string, other?: string) => {
      if (command === 'merge-base') return other === base ? base : installed;
      if (ref === 'HEAD') return main;
      if (ref.endsWith('^{tree}')) return tree;
      if (ref.endsWith(':packages/database/migrations')) return migrations;
      return ref.split(':')[1] ?? '';
    };
    expect(() => checkContentTrees(source, main, git)).not.toThrow();
    expect(() => checkContentTrees(base, main, git)).toThrow();
    expect(() => checkContentTrees(source, source, git)).toThrow();
    for (const input of [
      'HEAD',
      source + '^{tree}',
      source + ':packages/database/migrations',
      installed + ':packages/database/migrations',
      source + ':apps/api/Dockerfile',
      main + ':deploy/timeweb/base-images.lock.json',
      main + ':.github/workflows/pull-request.yaml',
      'merge-base',
    ]) {
      expect(() =>
        checkContentTrees(source, main, (cmd, ref = '', other) =>
          cmd === input || ref === input ? 'drift' : git(cmd, ref, other),
        ),
      ).toThrow();
    }
  });
  it.each([true, false])(
    'requires independent complete, first-attempt CI (main = %s)',
    (controller) => {
      const { run, jobs } = ci(controller);
      const check = (patch: Record<string, unknown> = {}, rows = jobs, total = rows.length) =>
        checkContentCi(
          { ...run, ...patch },
          { jobs: rows, total_count: total },
          String(run.id),
          run.head_sha,
          controller,
        );
      expect(() => check()).not.toThrow();
      for (const patch of [
        { id: 1 },
        { head_sha: base },
        { event: 'workflow_dispatch' },
        { run_attempt: 2 },
        { conclusion: 'failure' },
        { head_repository: {} },
        controller ? { head_branch: 'codex/candidate' } : { pull_requests: [] },
      ]) {
        expect(() => check(patch)).toThrow();
      }
      expect(() => check({}, jobs, jobs.length + 1)).toThrow();
      expect(() => check({}, [...jobs, ...jobs])).toThrow();
      expect(() => check({}, jobs.slice(1))).toThrow();
      for (const patch of [
        { run_id: 1 },
        { head_sha: base },
        { run_attempt: 2 },
        { conclusion: 'skipped' },
      ]) {
        expect(() =>
          check(
            {},
            jobs.map((job) => (job.name === 'pr-gate' ? { ...job, ...patch } : job)),
          ),
        ).toThrow();
      }
      if (!controller) expect(() => check({}, jobs.slice(0, -1))).toThrow();
    },
  );
});

describe('Games #760 publication after #762', () => {
  const games = '922e2347ba76b4520fb1a9cf655cbd700ff356ba';
  const dir = 'packages/database/migrations';
  const diff =
    'A\t' +
    dir +
    '/0125_legacy_game_quarters.sql\nA\t' +
    dir +
    '/0126_lk1_reservation_checkout.sql';
  const lock = 'd5dc89dd65279f4a865a74feb0fc71d7e3b235a7';
  it('only admits both additions on the exact installed tree and dependencies', () => {
    const refs: Record<string, string> = {
      HEAD: main,
      [games + '^{tree}']: '0827254e728e415a2c1549198d983d0447b4a006',
      [games + '^2']: source,
      [source + '^{tree}']: tree,
      [installed + ':' + dir]: migrations,
      [source + ':' + dir]: migrations,
      [games + ':' + dir]: '1cb81d21c757ddf2592f7893a3aad76542e437f2',
      [source + ':package-lock.json']: lock,
      [games + ':package-lock.json']: lock,
    };
    const check = (changed = '', delta = diff) =>
      checkContentTrees(games, main, (cmd: string, ref: string, ...args: string[]) => {
        if (cmd === 'diff') {
          expect(args.slice(-4)).toEqual([source, games, '--', dir]);
          return delta;
        }
        if (cmd === 'merge-base') return args[0] === source ? source : installed;
        if (ref === changed) return 'drift';
        return refs[ref] ?? ref.split(':')[1] ?? '';
      });
    expect(() => check()).not.toThrow();
    for (const ref of [
      ...Object.keys(refs),
      games + ':apps/worker/Dockerfile',
      main + ':.github/workflows/pull-request.yaml',
    ]) {
      expect(() => check(ref)).toThrow();
    }
    for (const delta of [diff.split('\n')[0], diff.replace('A', 'M'), diff + '\nA\tother.sql'])
      expect(() => check('', delta)).toThrow();
  });

  it('rejects a successful run from any other PR, base or retry', () => {
    const { run, jobs } = ci(false);
    const id = 49463380627;
    const pr = { number: 760, head: { sha: games }, base: { sha: source } };
    const check = (patch: Record<string, unknown> = {}, rows = jobs) =>
      checkContentCi(
        { ...run, id, head_sha: games, pull_requests: [pr], ...patch },
        {
          total_count: rows.length,
          jobs: rows.map((j) => ({ ...j, run_id: id, head_sha: games })),
        },
        String(id),
        games,
        false,
      );
    expect(() => check()).not.toThrow();
    for (const patch of [
      { id: run.id },
      { run_attempt: 2 },
      { pull_requests: [{ ...pr, number: 762 }] },
      { pull_requests: [{ ...pr, base: { sha: base } }] },
      { pull_requests: [{ ...pr, head: { sha: source } }] },
      { pull_requests: [pr, pr] },
    ])
      expect(() => check(patch)).toThrow();
    expect(() =>
      check(
        {},
        jobs.filter((j) => j.name !== 'docker-build (worker)'),
      ),
    ).toThrow();
  });
});

describe('Profile #813 on the #812 production baseline', () => {
  const sha = '96afbe8b4ddf14d88dc378a1e96080853c59fcfe';
  const baseline = '85aa5d3f84505f102bb8d63be88a15b0d0a79a01';
  const merged = '5bff69c8d92ce1f42ac6200f1e14a936dd7b52c8';
  it('selects only the second parent, with unchanged migrations, runtime and build inputs', () => {
    const refs: Record<string, string> = {
      HEAD: main,
      [sha + '^{tree}']: 'a2fe9ffcba5ef2190153ba958830d908e7c6f7d0',
      [merged + '^2']: sha,
      [sha + '~2']: baseline,
    };
    for (const ref of [baseline, sha]) {
      refs[ref + ':packages/database/migrations'] = 'de0c08e3a36afa07c76e5d59f48e59bbab23afce';
      refs[ref + ':package-lock.json'] = 'd5dc89dd65279f4a865a74feb0fc71d7e3b235a7';
    }
    refs[main + ':package-lock.json'] = refs[sha + ':package-lock.json']!;
    const check = (changed = '', candidate = sha) =>
      checkContentTrees(candidate, main, (cmd, ref, other) => {
        if (ref === changed) return 'drift';
        if (cmd === 'merge-base') return ref === merged && other === main ? merged : 'unexpected';
        return refs[ref] ?? ref.split(':')[1] ?? '';
      });
    expect(() => check()).not.toThrow();
    for (const ref of [
      ...Object.keys(refs),
      merged,
      sha + ':deploy/timeweb',
      main + ':scripts/verify-timeweb-base-images.js',
      main + ':apps/api/Dockerfile',
    ])
      expect(() => check(ref)).toThrow();
    for (const other of [merged, baseline, main]) expect(() => check('', other)).toThrow();
  });

  it('binds the merged PR to its original suite even when GitHub clears the PR list', () => {
    const { run, jobs } = ci(false);
    const inventory = [
      ...jobs,
      { ...jobs[0]!, name: 'docker-selection' },
      ...['quality-docs', 'quality-web', 'timeweb-provenance-probe (${{ matrix.service }})'].map(
        (name) => ({ ...jobs[0]!, name, conclusion: 'skipped' }),
      ),
    ];
    const id = 52088683073;
    const pr = { number: 813, head: { sha }, base: { sha: baseline } };
    const check = (patch: Record<string, unknown> = {}, rows = inventory) =>
      checkContentCi(
        {
          ...run,
          id,
          head_sha: sha,
          head_branch: 'codex/lk2-profile-metrics',
          check_suite_id: 140828527309,
          workflow_id: 312217097,
          pull_requests: [],
          ...patch,
        },
        { total_count: rows.length, jobs: rows.map((j) => ({ ...j, run_id: id, head_sha: sha })) },
        String(id),
        sha,
        false,
      );
    expect(() => check()).not.toThrow();
    expect(() => check({}, [...inventory, jobs[0]!])).toThrow();
    expect(() =>
      check(
        {},
        inventory.map((j) => ({ ...j, conclusion: 'success' })),
      ),
    ).toThrow();
    expect(() => check({ pull_requests: [pr] })).not.toThrow();
    for (const patch of [
      { id: 1 },
      { head_sha: merged },
      { event: 'push' },
      { check_suite_id: 1 },
      { workflow_id: 1 },
      { head_branch: 'main' },
      { run_attempt: 2 },
      { pull_requests: undefined },
      { pull_requests: [pr, pr] },
      { pull_requests: [{ ...pr, number: 817 }] },
      { pull_requests: [{ ...pr, base: { sha: merged } }] },
    ])
      expect(() => check(patch)).toThrow();
    expect(() => check({}, inventory.slice(1))).toThrow();
  });
});
