import { describe, expect, it } from 'vitest';
import { checkContentCi, checkContentTrees } from './verify-timeweb-content-publication.js';

const source = '777b70896450be9ac6c78ae5b042c6578d149b76';
const main = 'a'.repeat(40);
const base = '06e61cec4a9ae9805a90b8e5937899c4bf05c8ec';
const installed = '7976243a38c21951af6ae465aae58b14298063b2';
const migrations = '09dbe7deb72b47bcee16aaf42cd561f8ebb22ef4';
const tree = '9ff0b6f482f24de0defe85a8ca4af4dffb862673';
const repository = { full_name: 'Z6v6e6r/lk2' };
const success = { status: 'completed', conclusion: 'success', run_attempt: 1 };

function ci(controller: boolean) {
  const run = {
    id: controller ? 100 : 48961685814,
    head_sha: controller ? main : source,
    repository,
    head_repository: repository,
    ...success,
    event: controller ? 'push' : 'pull_request',
    path: '.github/workflows/pull-request.yaml',
    head_branch: controller ? 'main' : 'codex/candidate',
    pull_requests: controller ? [] : [{ number: 751, head: { sha: source }, base: { sha: base } }],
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
