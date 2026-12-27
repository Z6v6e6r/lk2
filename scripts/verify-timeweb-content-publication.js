import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// Digest of the approved five discovery settings, in canonical key order.
export const discoveryDigest = 'b8307bcbc5b814af508cee75e57692ea23ac75304d3b595cb24286d4fc2548ab';
const installed = 'cff1a3dfe5b02b933ab8e10b3ee8917711013f8e';
const installedTree = 'cc1f8b4fa3279f1b451bb2241f8770acb983f76d';
const predecessor = '7976243a38c21951af6ae465aae58b14298063b2';
const migrations = '09dbe7deb72b47bcee16aaf42cd561f8ebb22ef4';
const priorBase = 'e0ed12f84b4c68a506f933c00d004d0e4a4072f9';
const games = '922e2347ba76b4520fb1a9cf655cbd700ff356ba';
const gamesTree = '0827254e728e415a2c1549198d983d0447b4a006';
const metrics = '96afbe8b4ddf14d88dc378a1e96080853c59fcfe';
const metricsBase = '85aa5d3f84505f102bb8d63be88a15b0d0a79a01';
const metricsMerge = '5bff69c8d92ce1f42ac6200f1e14a936dd7b52c8';
function profile(source) {
  if (source === metrics)
    return {
      tree: 'a2fe9ffcba5ef2190153ba958830d908e7c6f7d0',
      base: metricsBase,
      ci: '52088683073',
      pr: 813,
    };
  if (source === installed)
    return { tree: installedTree, base: priorBase, ci: '49377812520', pr: 762 };
  if (source === games) return { tree: gamesTree, base: installed, ci: '49463380627', pr: 760 };
  throw new Error('Content publication refused: source');
}
const repository = 'Z6v6e6r/lk2';
const services = ['api', 'web', 'worker', 'realtime', 'migrator'];

function requireMatch(condition, reason) {
  if (!condition) throw new Error('Content publication refused: ' + reason);
}

// Read only trusted Git objects on the controller checkout. Never source a PR helper here.
export function checkContentTrees(source, workflow, git) {
  const { tree, base } = profile(source);
  requireMatch(/^[0-9a-f]{40}$/u.test(workflow) && source !== workflow, 'identity');
  requireMatch(git('rev-parse', 'HEAD') === workflow, 'workflow checkout');
  requireMatch(git('rev-parse', source + '^{tree}') === tree, 'application tree');
  if (source === metrics) {
    // The PR head precedes the #813 merge. The merge itself also contains #814 and #817.
    requireMatch(
      git('merge-base', metricsMerge, workflow) === metricsMerge &&
        git('rev-parse', metricsMerge + '^2') === source &&
        git('rev-parse', source + '~2') === base,
      'profile ancestry',
    );
    for (const helper of [
      'verify-timeweb-base-images.js',
      'timeweb-buildkit-bootstrap-readiness.sh',
      'assert-timeweb-publication-tag-absent.js',
      'verify-timeweb-provenance-materials.js',
    ]) {
      requireMatch(
        git('rev-parse', source + ':scripts/' + helper) ===
          git('rev-parse', workflow + ':scripts/' + helper),
        'profile build helper',
      );
    }
    // The publisher may contain later migrations. Only the pinned source is built.
    for (const ref of [base, source]) {
      requireMatch(
        git('rev-parse', ref + ':packages/database/migrations') ===
          'de0c08e3a36afa07c76e5d59f48e59bbab23afce' &&
          git('rev-parse', ref + ':package-lock.json') ===
            'd5dc89dd65279f4a865a74feb0fc71d7e3b235a7',
        'profile ledger or lock',
      );
    }
    requireMatch(
      git('rev-parse', workflow + ':package-lock.json') ===
        git('rev-parse', source + ':package-lock.json'),
      'publisher lock',
    );
    requireMatch(
      git('rev-parse', source + ':deploy/timeweb') === git('rev-parse', base + ':deploy/timeweb'),
      'profile runtime',
    );
  } else {
    requireMatch(git('merge-base', source, workflow) === predecessor, 'common predecessor');
    requireMatch(git('merge-base', source, base) === base, 'PR base');
    for (const sha of [predecessor, installed]) {
      requireMatch(
        git('rev-parse', sha + ':packages/database/migrations') === migrations,
        'ledger 125',
      );
    }
  }
  if (source === games) {
    requireMatch(
      git('rev-parse', games + '^2') === installed &&
        git('rev-parse', installed + '^{tree}') === installedTree,
      'installed parent',
    );
    for (const ref of [installed, games]) {
      requireMatch(
        git('rev-parse', ref + ':package-lock.json') === 'd5dc89dd65279f4a865a74feb0fc71d7e3b235a7',
        'package lock',
      );
    }
    const dir = 'packages/database/migrations';
    requireMatch(
      git('rev-parse', games + ':' + dir) === '1cb81d21c757ddf2592f7893a3aad76542e437f2' &&
        git(
          'diff',
          '--name-status',
          '--no-renames',
          '--no-ext-diff',
          '--no-textconv',
          installed,
          games,
          '--',
          dir,
        ) ===
          'A\t' +
            dir +
            '/0125_legacy_game_quarters.sql\nA\t' +
            dir +
            '/0126_lk1_reservation_checkout.sql',
      'ledger 127',
    );
  }
  for (const path of [
    'deploy/timeweb/base-images.lock.json',
    '.github/workflows/pull-request.yaml',
    ...services.map((service) => 'apps/' + service + '/Dockerfile'),
  ]) {
    requireMatch(
      git('rev-parse', source + ':' + path) === git('rev-parse', workflow + ':' + path),
      'build inputs',
    );
  }
}

export function checkContentCi(run, inventory, id, sha, isMain) {
  requireMatch(
    /^[1-9][0-9]*$/u.test(id) &&
      String(run.id) === id &&
      run.head_sha === sha &&
      run.repository?.full_name === repository &&
      run.head_repository?.full_name === repository &&
      run.path === '.github/workflows/pull-request.yaml' &&
      run.run_attempt === 1 &&
      run.status === 'completed' &&
      run.conclusion === 'success',
    'run identity',
  );
  if (isMain) {
    requireMatch(run.event === 'push' && run.head_branch === 'main', 'main CI');
  } else {
    const { ci, pr: number, base } = profile(sha);
    const pr = run.pull_requests?.[0];
    const linked =
      run.pull_requests?.length === 1 &&
      pr?.number === number &&
      pr.head?.sha === sha &&
      pr.base?.sha === base;
    // GitHub dropped the PR association after merge. Pin the original run and suite
    // alongside the Git ancestry check above. Never infer a PR from a branch alone.
    if (sha === metrics) {
      requireMatch(
        run.check_suite_id === 140828527309 &&
          run.workflow_id === 312217097 &&
          run.head_branch === 'codex/lk2-profile-metrics' &&
          Array.isArray(run.pull_requests) &&
          (run.pull_requests.length === 0 || linked),
        'profile PR CI',
      );
    }
    requireMatch(id === ci && run.event === 'pull_request' && (sha === metrics || linked), 'PR CI');
  }
  requireMatch(
    Array.isArray(inventory.jobs) && inventory.total_count === inventory.jobs.length,
    'incomplete jobs',
  );
  const required = [
    'ci-plan',
    'source-quality',
    'quality-full',
    'quality',
    'dependency-security',
    'secret-scan',
    'deployment-contract',
    'docker-build',
    'pr-gate',
  ];
  if (!isMain) required.push(...services.map((service) => 'docker-build (' + service + ')'));
  if (!isMain && sha === metrics) {
    required.push('docker-selection');
    const skipped = [
      'quality-docs',
      'quality-web',
      'timeweb-provenance-probe (${{ matrix.service }})',
    ];
    requireMatch(inventory.jobs.length === required.length + skipped.length, 'profile job count');
    for (const name of skipped) {
      requireMatch(
        inventory.jobs.some(
          (job) =>
            job.name === name &&
            job.conclusion === 'skipped' &&
            job.status === 'completed' &&
            job.run_id === run.id &&
            job.run_attempt === 1 &&
            job.head_sha === sha,
        ),
        'profile skipped job',
      );
    }
  }
  for (const name of required) {
    const matches = inventory.jobs.filter((job) => job.name === name);
    const job = matches[0];
    requireMatch(
      matches.length === 1 &&
        job.run_id === run.id &&
        job.run_attempt === 1 &&
        job.head_sha === sha &&
        job.status === 'completed' &&
        job.conclusion === 'success',
      name,
    );
  }
}

export function checkLocalContentTrees(source, workflow) {
  const git = (...args) =>
    execFileSync(
      'git',
      ['--no-replace-objects', '-C', fileURLToPath(new URL('..', import.meta.url)), ...args],
      { encoding: 'utf8' },
    ).trim();
  checkContentTrees(source, workflow, git);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const {
    EXPECTED_SOURCE_SHA: source,
    REQUEST_SHA: workflow,
    CONTENT_MAIN_CI: mainRun,
  } = process.env;
  checkLocalContentTrees(source, workflow);
  requireMatch(/^[1-9][0-9]*$/u.test(mainRun ?? ''), 'main run ID');
  for (const [id, sha, isMain] of [
    [mainRun, workflow, true],
    [profile(source).ci, source, false],
  ]) {
    const get = (suffix) =>
      JSON.parse(
        execFileSync('gh', ['api', 'repos/' + repository + '/actions/runs/' + id + suffix], {
          encoding: 'utf8',
          maxBuffer: 8 * 1024 * 1024,
        }),
      );
    checkContentCi(get(''), get('/attempts/1/jobs?per_page=100'), id, sha, isMain);
  }
  console.log(
    'Content source, predecessor, migration tree and both CI runs verified. No deploy authority.',
  );
}
