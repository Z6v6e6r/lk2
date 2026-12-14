import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// Digest of the approved five discovery settings, in canonical key order.
export const discoveryDigest = 'b8307bcbc5b814af508cee75e57692ea23ac75304d3b595cb24286d4fc2548ab';
const application = 'cff1a3dfe5b02b933ab8e10b3ee8917711013f8e';
const tree = 'cc1f8b4fa3279f1b451bb2241f8770acb983f76d';
const predecessor = '7976243a38c21951af6ae465aae58b14298063b2';
const migrations = '09dbe7deb72b47bcee16aaf42cd561f8ebb22ef4';
const base = 'e0ed12f84b4c68a506f933c00d004d0e4a4072f9';
const repository = 'Z6v6e6r/lk2';
const services = ['api', 'web', 'worker', 'realtime', 'migrator'];

function requireMatch(condition, reason) {
  if (!condition) throw new Error('Content publication refused: ' + reason);
}

// Read only trusted Git objects on the controller checkout. Never source a PR helper here.
export function checkContentTrees(source, workflow, git) {
  requireMatch(
    source === application && /^[0-9a-f]{40}$/u.test(workflow) && source !== workflow,
    'identity',
  );
  requireMatch(git('rev-parse', 'HEAD') === workflow, 'workflow checkout');
  requireMatch(git('rev-parse', application + '^{tree}') === tree, 'application tree');
  requireMatch(git('merge-base', application, workflow) === predecessor, 'common predecessor');
  requireMatch(git('merge-base', application, base) === base, 'PR base');
  for (const sha of [predecessor, application]) {
    requireMatch(
      git('rev-parse', sha + ':packages/database/migrations') === migrations,
      'ledger 125',
    );
  }
  for (const path of [
    'deploy/timeweb/base-images.lock.json',
    '.github/workflows/pull-request.yaml',
    ...services.map((service) => 'apps/' + service + '/Dockerfile'),
  ]) {
    requireMatch(
      git('rev-parse', application + ':' + path) === git('rev-parse', workflow + ':' + path),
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
    const pr = run.pull_requests?.[0];
    requireMatch(
      id === '49377812520' &&
        sha === application &&
        run.event === 'pull_request' &&
        run.pull_requests?.length === 1 &&
        pr.number === 762 &&
        pr.head?.sha === application &&
        pr.base?.sha === base,
      'PR CI',
    );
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
    ['49377812520', application, false],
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
