// Fixed API-only operation of the standard controller. The retained #816 API always
// has support off. There is no operation to change Web, CUP, a secret file or SQL data.
import { createHash, randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { isDeepStrictEqual as same } from 'node:util';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseStrictJson } from './strict-json.js';
import {
  STATION_API821_SCHEMA,
  WEB831_SCHEMA,
  upgradeDocker as docker,
  upgradeGit as git,
  readUpgradeFile as read,
  writeUpgradeAtomic as write,
  secureUpgradePath,
  validateUpgradeCandidateAuthority,
  assertUpgradeImagePresent,
  apiWebArtifactSmokeArgs,
} from './timeweb-api-web-upgrade.js';
import {
  ci,
  requestBytes,
  removeLock,
  runCriticalWebTransition,
  observeCriticalWeb,
  validate820Capture,
  validateCriticalWebOperation,
  validateCriticalWebSource,
  validateCriticalWebPlanBinding,
  validateCriticalWebReceipt,
} from './timeweb-critical-web.js';
import {
  WEB831,
  publication831,
  attest820Approval,
  verify820Decision,
  guardRetainedHost,
  matchingHostConfig,
  backup820,
  verify820Backend,
  snapshot820Backend,
  restored820Files,
  smoke820,
  probe820,
} from './timeweb-web-820.js';

const root = '/opt/phub/timeweb-beta';
const source = root + '/standard/source';
const lock = root + '/standard/active';
const controllerBase = '4c72c4ffc92a7a739c53448797376794b3b7d553';
const operation = 'station-api-821-after-832';
const prefix = root + '/operator/' + operation;
const baseUrl = 'https://padlhub.su/api/support/lk2';
const image =
  'ghcr.io/z6v6e6r/phub-api@sha256:1181e821f5de6b1f2b8eba99450b65ac0d45ea10b7deb77a31a93084cbb9422a';
const runtime = 'sha256:da49222bd011b1a3cc6fdbd906de03cbe8530e9c3edd9d83dcf1eadd61b50b4d';
const oldRuntime = 'sha256:2f4260629535749423c791c7a29b59f4d8ba36726c3f5ff62c3def53eb5d7618';
const net = 'phub-timeweb-beta';
const live = '/phub-api',
  retained = '/phub-api-816-retained',
  staged = '/phub-api-821';
const hash = (b) => createHash('sha256').update(b).digest('hex');
const hex = (v) => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
const encode = (v) => Buffer.from(JSON.stringify(v) + '\n');
function requireOk(ok, code) {
  if (!ok) throw new Error('STATION_API_821_' + code);
}
export const station821 = Object.freeze({
  schema: STATION_API821_SCHEMA,
  operationId: operation,
  component: 'api',
  target: 'lk2.padlhub.su',
  projectId: 262717,
  serverId: 8886471,
  candidateSha: 'ec31c27ba249d05f94a3f9646c0df5e2e5e9c95d',
  candidateTree: '2a1e56d161ba0ea93d119c1fdaea3f00b983df1d',
  sourceCiRunId: '52270025854',
  publicationRunId: '52272219721',
  artifactId: '18042070131',
  artifactDigest: 'sha256:84d24cae9cb610f6ef5689a1ee619c495bdf345dea36b2f5dc2138f7c0757b01',
  manifestSha256: '6df880cdc176b931dfb3d2047926bdf09b9fe2b27bd10b900922f1468fd820a0',
  confirmation: 'UPGRADE_API_821_AFTER_832_KEEP_WEB_831_ENABLE_13_STATIONS',
});
const release = station821.candidateSha + '-' + station821.publicationRunId + '-1';
const dir = root + '/backups/' + release + '-station-api';
const prior =
  root + '/backups/' + WEB831.runtimeSource + '-' + publication831.publicationRunId + '-1-web';
const fields = [
  'apiId',
  'stagedApiId',
  'webId',
  'excludedSha256',
  'restoreSha256',
  'priorReceiptSha256',
  'cupReceiptSha256',
];
export function validateStationRequest(op) {
  requireOk(
    same(
      Object.keys(op).sort(),
      [
        ...Object.keys(station821),
        ...fields,
        'controllerSha',
        'controllerSourceCiRunId',
        'expiresAt',
      ].sort(),
    ) &&
      Object.entries(station821).every(([k, v]) => op[k] === v) &&
      fields.every((k) => hex(op[k])) &&
      new Set([op.apiId, op.webId, op.stagedApiId]).size === 3 &&
      typeof op.controllerSha === 'string' &&
      /^[0-9a-f]{40}$/.test(op.controllerSha) &&
      op.controllerSha !== controllerBase &&
      typeof op.controllerSourceCiRunId === 'string' &&
      /^[1-9][0-9]*$/.test(op.controllerSourceCiRunId) &&
      Number.isFinite(Date.parse(op.expiresAt)) &&
      new Date(op.expiresAt).toISOString() === op.expiresAt,
    'REQUEST',
  );
  return op;
}
function env(row) {
  const set = new Map();
  for (const entry of row.Config.Env) {
    const i = entry.indexOf('='),
      name = entry.slice(0, i);
    requireOk(i > 0 && !set.has(name), 'ENV');
    set.set(name, entry.slice(i + 1));
  }
  return set;
}
const running = (v) =>
  v.State.Running && v.State.Status === 'running' && !v.State.Restarting && v.RestartCount === 0;
const ordered = (r) => [...r.Mounts].sort((a, b) => a.Destination.localeCompare(b.Destination));
export function verifyStationPair(old, next, op, recovery = false) {
  for (const [row, id, ref, rev, digest, names] of [
    [old, op.apiId, WEB831.apiImage, WEB831.apiSource, oldRuntime, [live, retained]],
    [next, op.stagedApiId, image, op.candidateSha, runtime, [live, staged]],
  ]) {
    const networks = row.NetworkSettings.Networks;
    requireOk(
      row.Id === id &&
        names.includes(row.Name) &&
        row.Config.Image === ref &&
        row.ImageManifestDescriptor?.digest === digest &&
        row.Config.Labels['org.opencontainers.image.revision'] === rev &&
        same(
          Object.keys(row.Config.Labels).sort(),
          ['revision', 'source', 'version'].map((k) => 'org.opencontainers.image.' + k),
        ) &&
        row.Config.Labels['org.opencontainers.image.source'] === 'https://github.com/Z6v6e6r/lk2' &&
        row.HostConfig.NetworkMode === net &&
        !row.HostConfig.Privileged &&
        !row.HostConfig.AutoRemove &&
        !row.HostConfig.PublishAllPorts &&
        !Object.keys(row.HostConfig.PortBindings ?? {}).length &&
        same(Object.keys(networks), [net]) &&
        networks[net].IPAMConfig?.IPv4Address === '172.30.26.12' &&
        same([...(networks[net].Aliases ?? [])].sort(), ['api', 'phub-api']) &&
        (!row.State.Running || row.Name === live) &&
        (['running', 'created', 'exited'].includes(row.State.Status) ||
          (recovery && row === next && ['dead', 'restarting'].includes(row.State.Status))),
      'PAIR',
    );
  }
  const config = ({ Config: { Image, Env, Labels, ...rest } }) => rest;
  requireOk(
    !(old.State.Running && next.State.Running) &&
      same(config(old), config(next)) &&
      matchingHostConfig(old, next, true, existsSync('/sys/fs/cgroup/cgroup.controllers')) &&
      same(ordered(old), ordered(next)) &&
      same(
        old.NetworkSettings.Networks[net].IPAMConfig,
        next.NetworkSettings.Networks[net].IPAMConfig,
      ),
    'CONFIG',
  );
  const a = env(old),
    b = env(next),
    secret = b.get('SUPPORT_STATIONS_TOKEN');
  requireOk(
    a.get('SUPPORT_STATIONS_ENABLED') === 'false' &&
      [...a.keys()].every((k) => !k.startsWith('SUPPORT_') || k === 'SUPPORT_STATIONS_ENABLED') &&
      /^[A-Za-z0-9_-]{1,120}$/.test(a.get('TENANT_KEY') ?? '') &&
      typeof secret === 'string' &&
      /^[A-Za-z0-9_-]{43,128}$/.test(secret) &&
      ![...a.values()].includes(secret) &&
      same(
        b,
        new Map([
          ...a,
          ['SUPPORT_STATIONS_ENABLED', 'true'],
          ['SUPPORT_STATIONS_TOKEN', secret],
          ['SUPPORT_STATIONS_MEDIA_HOST', 's3.twcstorage.ru'],
          ['SUPPORT_LEGACY_BASE_URL', baseUrl],
          ['SUPPORT_STATIONS_TENANT_KEY', a.get('TENANT_KEY')],
        ]),
      ),
    'CHAT_CONFIG',
  );
}
export function switchStationApi(pair, run, rollback) {
  const from = rollback ? 1 : 0,
    to = 1 - from;
  const act = (verb, row, ...args) => run([verb, row.Id, ...args]);
  const initial = pair()[from];
  if (initial.State.Running || initial.State.Restarting) act('stop', initial);
  const stopped = pair()[from];
  requireOk(!stopped.State.Running && !stopped.State.Restarting, 'STOP');
  if (stopped.Name === live) act('rename', stopped, (rollback ? staged : retained).slice(1));
  const target = pair()[to];
  if (target.Name !== live) act('rename', target, 'phub-api');
  const rows = pair();
  requireOk(rows[to].Name === live && !rows[from].State.Running, 'NAME');
  if (!rows[to].State.Running) act('start', rows[to]);
}

// Only sorted, one-to-one, synced chat mappings for the complete approved tenant
// match this fingerprint. A game mapping can never fill a missing chat row.
export function checkStationDirectory(tenant, pgId, run = docker) {
  requireOk(
    typeof tenant === 'string' && /^[A-Za-z0-9_-]{1,120}$/.test(tenant) && hex(pgId),
    'TENANT',
  );
  const result = run(
    [
      'exec',
      '-i',
      '-e',
      'PGOPTIONS=-c default_transaction_read_only=on -c statement_timeout=6000 -c lock_timeout=1500',
      pgId,
      'psql',
      '-XqAtw',
      '-U',
      'phub_admin',
      '-d',
      'phub_beta',
      '-v',
      'ON_ERROR_STOP=1',
    ],
    {
      stdio: ['pipe', 'pipe', 'pipe'],
      timeout: 12000,
      input: `BEGIN READ ONLY;
SELECT set_config('app.tenant_id',id::text,true) is not null FROM identity.tenants WHERE active AND tenant_key='${tenant}';
WITH pub AS (SELECT id FROM locations.profiles WHERE tenant_id=current_setting('app.tenant_id')::uuid
 AND publication_status='PUBLISHED' AND slug NOT IN ('games-verify-station','games-load-station')),
 m AS (SELECT * FROM integration.external_entity_map WHERE tenant_id=current_setting('app.tenant_id')::uuid
 AND external_system='CUP' AND entity_type='support_station')
SELECT m.tenant_id,pub.id,CASE WHEN m.sync_status='synced' AND m.sync_error_code IS NULL
 AND m.external_id ~ '^[A-Za-z0-9_-]{1,120}$' THEN m.external_id ELSE NULL END
 FROM pub FULL JOIN m ON pub.id=m.internal_id ORDER BY pub.id;
ROLLBACK;
`,
    },
  );
  requireOk(
    result.startsWith('t\n') &&
      result.endsWith('\n') &&
      result.split('\n').length === 15 &&
      hash(result.slice(2, -1)) ===
        '0f729cebe53523e7fbdc208f7b5c240f179ce5d844d52616fd07ea026124d4cc',
    'DIRECTORY',
  );
}

// The first main CI for #832 failed in the backup custody test. The next
// checkout must have the reviewed correction, and no unrelated main changes.
export function webController831(run = git) {
  const parent = run(['rev-parse', 'HEAD^1']);
  requireOk(
    /^[0-9a-f]{40}$/.test(parent) &&
      parent !== controllerBase &&
      run(['rev-parse', parent + '^1']) === controllerBase &&
      run(['rev-parse', parent + '^{tree}']) === '66436c33d7545810daeb53350b9e8247cc002998',
    'WEB_CONTROLLER',
  );
  return parent;
}

export function stationSource(op, run = git) {
  const predecessor = webController831(run);
  const paths = [
    'M\tdocs/runbooks/timeweb-standard-delivery.md',
    'M\tscripts/run-timeweb-standard-delivery.js',
    'M\tscripts/timeweb-api-web-upgrade.js',
    'M\tscripts/timeweb-critical-web.js',
    'A\tscripts/timeweb-station-api-821.js',
    'A\tscripts/timeweb-station-api-821.test.ts',
    'M\tscripts/timeweb-web-820-runtime.py',
    'M\tscripts/timeweb-web-820.js',
  ];
  requireOk(
    run(['rev-parse', 'HEAD']) === op.controllerSha &&
      run(['rev-parse', op.candidateSha + '^{tree}']) === op.candidateTree &&
      run(['diff', '--no-renames', '--name-status', predecessor, 'HEAD', '--']) ===
        paths.join('\n') &&
      run([
        'diff',
        '--name-only',
        op.candidateSha,
        predecessor,
        '--',
        'packages',
        'apps/api',
        'package-lock.json',
        'package.json',
      ]) === '',
    'SOURCE',
  );
  return predecessor;
}
function currentMain(op) {
  requireOk(
    git([
      '-C',
      '/',
      '-c',
      'protocol.https.allow=always',
      '-c',
      'http.followRedirects=false',
      'ls-remote',
      'https://github.com/Z6v6e6r/lk2.git',
      'refs/heads/main',
    ]) ===
      op.controllerSha + '\trefs/heads/main',
    'MAIN',
  );
}
const compose = source + '/deploy/timeweb/compose.beta.yaml';
const composeHash = () => hash(read(compose, secureUpgradePath(compose).mode & 0o777));
const inspect = (ids) => JSON.parse(docker(['inspect', '--type', 'container', ...ids]));
function activeRows() {
  const ids = docker(['ps', '--no-trunc', '-q']).trim().split('\n').sort();
  requireOk(ids.length >= 7 && ids.every(hex), 'SERVICES');
  return inspect(ids);
}
export function checkExcluded(rows, op) {
  const excluded = rows.filter((v) => ![op.apiId, op.stagedApiId].includes(v.Id));
  const web = excluded.find((v) => v.Name === '/phub-web');
  requireOk(
    same(
      excluded.map((v) => v.Name).sort(),
      ['clamav', 'pg', 'rabbit', 'realtime', 'redis', 'web', 'worker'].map((n) => '/phub-' + n),
    ) &&
      excluded.every(
        // The retained RabbitMQ already has a historical restart. Its original
        // count and StartedAt are sealed in both snapshots and must stay unchanged.
        (r) =>
          (running(r) ||
            (r.Name === '/phub-rabbit' &&
              r.RestartCount === 1 &&
              r.State.Running &&
              !r.State.Restarting &&
              r.State.Status === 'running')) &&
          (!r.State.Health || r.State.Health.Status === 'healthy'),
      ) &&
      web.Id === op.webId &&
      web.Config.Image === WEB831.nextImage &&
      web.ImageManifestDescriptor?.digest === WEB831.platformDigest &&
      snapshot820Backend(excluded, WEB831_SCHEMA) === op.excludedSha256,
    'EXCLUDED',
  );
  return excluded.find((v) => v.Name === '/phub-pg').Id;
}

function previous(op, decision, predecessor) {
  const get = (name) => read(prior + '/' + name, 0o600, 4194304, false);
  const bytes = get('rollout-receipt.json'),
    req = get('operation.json'),
    planBytes = get('plan.json');
  const plan = parseStrictJson(planBytes),
    receipt = parseStrictJson(bytes);
  const old = validateCriticalWebOperation(parseStrictJson(req));
  validateCriticalWebReceipt(receipt, hash(planBytes), hash(req), get, true);
  validateCriticalWebPlanBinding(plan, old, hash(req));
  const installed = parseStrictJson(get('observation.json')).installedWeb;
  const rows = activeRows(),
    api = rows.find((v) => v.Id === op.apiId),
    web = rows.find((v) => v.Id === op.webId);
  checkExcluded(rows, op);
  requireOk(
    receipt.status === 'SUCCESS' &&
      hash(bytes) === op.priorReceiptSha256 &&
      old.schema === WEB831_SCHEMA &&
      old.controllerSha === predecessor &&
      old.stagedWebId === op.webId &&
      old.expectedApi.id === op.apiId &&
      installed.id === op.webId &&
      installed.image === WEB831.nextImage &&
      installed.startedAt === web.State.StartedAt &&
      plan.previous.api.id === api.Id &&
      plan.previous.api.startedAt === api.State.StartedAt &&
      same(plan.secrets, restored820Files()) &&
      plan.composeSha256 === composeHash() &&
      Date.parse(decision.receivedAt) > Date.parse(receipt.observedAt),
    'PREDECESSOR',
  );
  validateCriticalWebSource(old);
  verify820Backend(
    rows.filter((v) => v.Id !== op.webId),
    old,
  );
  validate820Capture(
    {
      restoreSha256: op.restoreSha256,
      controllerSha: op.controllerSha,
      stagedWebId: op.stagedApiId,
    },
    receipt.observedAt,
    old.restoreSha256,
    get('D2-verified.json'),
    read(dir + '/D1.json'),
    read(dir + '/D2-verified.json'),
    Number(read(dir + '/started')),
  );
  backup820(dir, op);
  return old;
}

export function verifyCupReceipt(bytes, op, now) {
  const proof = parseStrictJson(bytes);
  const seen = Date.parse(proof.checkedAt);
  requireOk(
    hash(bytes) === op.cupReceiptSha256 &&
      same(
        Object.keys(proof).sort(),
        'academy accept base checkedAt completedPasses generation historyConflicts legacyFilters manifest remainingPayments renew routes schema target unverified verified watch'.split(
          ' ',
        ),
      ) &&
      proof.accept === 'verified' &&
      proof.remainingPayments === 0 &&
      typeof proof.generation === 'string' &&
      /^[a-f0-9]{32}$/.test(proof.generation) &&
      Number.isFinite(seen) &&
      new Date(seen).toISOString() === proof.checkedAt &&
      proof.schema === 'PHUB_STATION_CUP_370_CHAT_V1' &&
      proof.target === 'lk-primary-147' &&
      proof.base === 'a320d79971601249e57a6c7868723e201ac11f56' &&
      proof.manifest === '7aafc2f52f157f2ff687e2e7abe57ed59c89fa9075590715abb45ed75717ae6d' &&
      proof.verified === true &&
      proof.renew === 'success' &&
      proof.watch === 'success' &&
      proof.completedPasses >= 2 &&
      Number.isSafeInteger(proof.completedPasses) &&
      proof.unverified === 0 &&
      proof.routes === 13 &&
      proof.academy === 4 &&
      proof.legacyFilters === 5 &&
      proof.historyConflicts === 0 &&
      seen <= now &&
      now - seen < 480000,
    'CUP_RECEIPT',
  );
}
async function bridge(row) {
  const response = await fetch(baseUrl + '/dialogs', {
    headers: {
      'X-LK2-Stations-Token': env(row).get('SUPPORT_STATIONS_TOKEN'),
      'X-LK2-Viewer': randomBytes(32).toString('hex'),
      'X-Correlation-ID': randomBytes(16).toString('hex'),
    },
    signal: AbortSignal.timeout(8000),
    redirect: 'error',
    cache: 'no-store',
  });
  requireOk(response.status === 200 && same(await response.json(), { dialogs: [] }), 'BRIDGE');
}

export function checkStationGeneration(row, startedAt) {
  requireOk(
    typeof startedAt === 'string' &&
      Number.isFinite(Date.parse(startedAt)) &&
      row.State.StartedAt === startedAt,
    'RESTARTED',
  );
}
const planPath = dir + '/plan.json';
export function stationLock(bytes, plan) {
  return encode({
    schema: 'PHUB_STATION_API_821_LOCK_V1',
    planPath,
    planSha256: hash(encode(plan)),
    request: bytes.toString('base64'),
    plan,
  });
}
// Create the exclusive lock first. A crash before either secondary copy is
// durable can only abort an untouched pair. Never reconstruct activation intent.
export function readStationLock(pointer) {
  const sealed = parseStrictJson(pointer);
  const bytes = Buffer.from(sealed.request, 'base64');
  const plan = sealed.plan;
  requireOk(
    plan.schema === 'PHUB_STATION_API_821_PLAN_V1' &&
      plan.operationSha256 === hash(bytes) &&
      pointer.equals(stationLock(bytes, plan)),
    'PLAN',
  );
  return { bytes, plan };
}
export function checkStationRunway(op, now) {
  requireOk(Date.parse(op.expiresAt) - now >= 1200000, 'APPROVAL_WINDOW');
}
// The lock pins the immutable plan. No staged environment, credentials, response
// body or command output is copied into either the plan or the journal.
export async function runStationApi(mode, path) {
  requireOk(
    ['deploy', 'recover', 'reconcile'].includes(mode) &&
      path === prefix + '.json' &&
      process.getuid?.() === 0 &&
      process.execPath === source + '/node_modules/.web-820-node' &&
      process.version === 'v22.24.0' &&
      process.platform === 'linux' &&
      process.arch === 'x64' &&
      fileURLToPath(import.meta.url) === source + '/scripts/timeweb-station-api-821.js',
    'ENTRY',
  );
  guardRetainedHost();
  secureUpgradePath(dir, 0o700);
  const journal = dir + '/rollout-receipt.json',
    evidence = dir + '/observation.json';
  const deploy = mode === 'deploy';
  const sealed = deploy ? null : readStationLock(read(lock));
  const bytes = deploy ? requestBytes(path) : sealed.bytes;
  const op = validateStationRequest(parseStrictJson(bytes));
  const predecessor = stationSource(op);
  const approval = () =>
    attest820Approval(
      parseStrictJson(requestBytes(prefix + '-direct.json')),
      bytes,
      op,
      requestBytes(prefix + '-owner.txt'),
      Date.now(),
    );
  const pair = (recover = false) => {
    const rows = inspect([op.apiId, op.stagedApiId]);
    requireOk(rows.length === 2, 'PAIR');
    verifyStationPair(...rows, op, recover);
    return rows;
  };
  const before = () => {
    const [old, next] = pair();
    requireOk(
      old.Name === live &&
        running(old) &&
        old.State.Health?.Status === 'healthy' &&
        next.Name === staged &&
        next.State.Status === 'created' &&
        next.RestartCount === 0 &&
        !docker(['diff', next.Id]).trim() &&
        !docker(['ps', '-a', '--format', '{{.Names}}']).split('\n').includes(retained.slice(1)),
      'STAGE',
    );
    return [old, next];
  };
  let startedAt,
    phase = 'PREPARED',
    decision,
    plan,
    pointer,
    observationSha256;
  if (deploy) {
    requireOk(
      ![lock, planPath, journal, evidence, dir + '/operation.json'].some((p) => existsSync(p)),
      'PENDING',
    );
    decision = approval();
    checkStationRunway(op, Date.now());
    await ci(op.controllerSourceCiRunId, op.controllerSha);
    await ci(op.sourceCiRunId, op.candidateSha);
    currentMain(op);
    const manifest = await validateUpgradeCandidateAuthority(op, root + '/releases/' + release);
    const match = manifest.images.find((x) => x.component === 'api');
    requireOk(
      match.repository + '@' + match.digest === image && match.runtimeDigest === runtime,
      'DIGEST',
    );
    assertUpgradeImagePresent(WEB831.apiImage, WEB831.apiSource);
    assertUpgradeImagePresent(image, op.candidateSha);
    before();
    const webOperation = previous(op, decision, predecessor);
    await ci(webOperation.controllerSourceCiRunId, predecessor);
    plan = {
      schema: 'PHUB_STATION_API_821_PLAN_V1',
      operationSha256: hash(bytes),
      decision,
      compose: composeHash(),
      secrets: restored820Files(),
    };
    pointer = stationLock(bytes, plan);
    write(lock, pointer, true);
    write(dir + '/operation.json', bytes, true);
    write(planPath, encode(plan), true);
  } else {
    plan = sealed.plan;
    pointer = stationLock(bytes, plan);
    const data = encode(plan);
    decision = verify820Decision(plan.decision, bytes, op);
    if (!existsSync(planPath) || !existsSync(dir + '/operation.json')) {
      requireOk(
        mode === 'recover' &&
          !existsSync(journal) &&
          !existsSync(evidence) &&
          read(lock).equals(pointer),
        'PREPARATION',
      );
      before();
      checkExcluded(activeRows(), op);
      for (const [file, expected] of [
        [dir + '/operation.json', bytes],
        [planPath, data],
      ]) {
        if (!existsSync(file)) write(file, expected, true);
        requireOk(read(file).equals(expected), 'PREPARATION');
      }
    }
    if (existsSync(journal)) {
      const last = parseStrictJson(read(journal));
      requireOk(
        last.schema === 'PHUB_STATION_API_821_RECEIPT_V1' && last.planSha256 === hash(data),
        'JOURNAL',
      );
      phase = last.status;
      if (phase === 'RECONCILED') phase = last.reconciledStatus;
      if (phase === 'SUCCESS') {
        observationSha256 = last.observationSha256;
        requireOk(hex(observationSha256) && hash(read(evidence)) === observationSha256, 'EVIDENCE');
      }
    }
  }
  const guard = () => {
    guardRetainedHost();
    requireOk(
      read(lock).equals(pointer) &&
        read(planPath).equals(encode(plan)) &&
        read(dir + '/operation.json').equals(bytes),
      'LOCK',
    );
  };
  function excluded() {
    guard();
    requireOk(
      same(plan.secrets, restored820Files()) && plan.compose === composeHash(),
      'INPUT_DRIFT',
    );
    return checkExcluded(activeRows(), op);
  }
  const assertLive = (next) => {
    const rows = pair(true),
      v = rows[Number(next)],
      other = rows[Number(!next)];
    requireOk(
      v.Name === live &&
        running(v) &&
        v.State.Health?.Status === 'healthy' &&
        v.NetworkSettings.Networks[net].IPAddress === '172.30.26.12' &&
        !other.State.Running &&
        other.Name === (next ? retained : staged),
      'LIVE',
    );
    return v;
  };
  const probes = async () => {
    for (const service of ['api', 'web'])
      for (const external of [false, true]) await probe820(service, external);
  };
  async function wait(next) {
    const start = Date.now();
    for (;;) {
      const row = pair(true)[Number(next)];
      requireOk(running(row) && row.State.Health?.Status !== 'unhealthy', 'START');
      if (row.State.Health?.Status === 'healthy') break;
      requireOk(Date.now() - start < 90000, 'HEALTH_TIMEOUT');
      await sleep(1000);
    }
    assertLive(next);
    await probes();
  }
  function authority() {
    guard();
    requireOk(same(approval(), decision) && requestBytes(path).equals(bytes), 'APPROVAL');
  }
  function change(rollback) {
    switchStationApi(
      () => {
        guard();
        return pair(rollback);
      },
      docker,
      rollback,
    );
  }
  const result = await runCriticalWebTransition(
    {
      attestBackend: excluded,
      attestPrevious: async () => {
        assertLive(false);
        await probes();
      },
      preflight: async () => {
        excluded();
        await smoke820(WEB831.runtimeSource);
      },
      // The exact image must already be staged without starting it.
      pull: () => assertUpgradeImagePresent(image, op.candidateSha),
      artifactSmoke: () => docker(apiWebArtifactSmokeArgs('api', image)),
      authorizeActivation: async () => {
        currentMain(op);
        previous(op, decision, predecessor);
        const [, candidate] = before();
        await bridge(candidate);
        checkStationDirectory(env(candidate).get('TENANT_KEY'), excluded());
        verifyCupReceipt(requestBytes(prefix + '-cup.json'), op, Date.now());
        authority();
      },
      journal: (status, reconciledStatus) => {
        guard();
        write(
          journal,
          encode({
            schema: 'PHUB_STATION_API_821_RECEIPT_V1',
            status,
            planSha256: hash(encode(plan)),
            observedAt: new Date().toISOString(),
            reconciledStatus,
            observationSha256,
          }),
          !existsSync(journal),
        );
      },
      activate: async (mark) => {
        authority();
        excluded();
        before();
        checkStationRunway(op, Date.now());
        verifyCupReceipt(requestBytes(prefix + '-cup.json'), op, Date.now());
        mark();
        change(false);
        await wait(true);
        startedAt = assertLive(true).State.StartedAt;
      },
      rollback: async () => {
        change(true);
        await wait(false);
      },
      observe: async () => {
        const observation = await observeCriticalWeb(
          {
            now: Date.now,
            sleep,
            probe: probe820,
            attest: () => {
              authority();
              excluded();
              checkStationGeneration(assertLive(true), startedAt);
            },
          },
          true,
        );
        const data = encode({
          ...observation,
          schema: 'PHUB_STATION_API_821_OBSERVATION_V1',
          apiId: op.stagedApiId,
          apiStartedAt: startedAt,
          webId: op.webId,
        });
        write(evidence, data, true);
        observationSha256 = hash(data);
      },
      attestCandidate: async () => {
        if (deploy) authority();
        const row = assertLive(true);
        requireOk(
          hex(observationSha256) && hash(read(evidence)) === observationSha256,
          'OBSERVATION',
        );
        const observed = parseStrictJson(read(evidence));
        requireOk(
          observed.apiId === op.stagedApiId &&
            observed.webId === op.webId &&
            observed.samples.length === 61,
          'OBSERVATION',
        );
        checkStationGeneration(row, observed.apiStartedAt);
        checkStationDirectory(env(row).get('TENANT_KEY'), excluded());
        await bridge(row);
        await probes();
        checkStationGeneration(assertLive(true), observed.apiStartedAt);
      },
      unlock: () => {
        guard();
        removeLock(pointer);
      },
    },
    mode,
    phase,
  );
  return { status: result, operation, receipt: journal };
}
