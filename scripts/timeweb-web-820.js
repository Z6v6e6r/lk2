// Fixed runtime adapter for the retained non-Compose Web containers from #816 and #820.
// The enrolled critical Web controller still owns custody, the lock, journal and recovery.
import { createHash } from 'node:crypto';
import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  lstatSync,
  openSync,
  readFileSync,
} from 'node:fs';
import { isDeepStrictEqual as same } from 'node:util';
import { hostname } from 'node:os';
import { parseStrictJson } from './strict-json.js';
import {
  WEB820_DIRECT_SCHEMA,
  WEB770_SCHEMA,
  WEB831_SCHEMA,
  STATION_API821_SCHEMA,
  upgradeDocker as docker,
  secureUpgradePath,
  readUpgradeFile,
  hashUpgradeDescriptor,
  assertUpgradeImagePresent,
} from './timeweb-api-web-upgrade.js';

export const WEB820_SCHEMA = 'PHUB_TIMEWEB_CRITICAL_WEB_820_OVER_816_V1';
const previous = 'fcab7c1346e080b91109d9a6298cc995f90f929f';
const release = previous + '-52102156917-1';
const candidate = '8cd1b6057d05eeb95be76438bb8e2bbcc5487141';
const apiImage =
  'ghcr.io/z6v6e6r/phub-api@sha256:ff30d566bc0fd4e6c43f6fe2c0c18025ad5cc5c2d290bf31b70f85186888c488';
const webImage =
  'ghcr.io/z6v6e6r/phub-web@sha256:9add1e5bfe561fe76c9aaf19e53bdb77267e6b7fa88ee98892099aa65f5900bc';
const nextImage =
  'ghcr.io/z6v6e6r/phub-web@sha256:df7cf74bf12e50507ab4b1faff77e856f8aebc56f93ebb1106482fb81db7615e';
const ledger = '710ff084ac7e12b16b6a9a3b8d0edb1700b9110cb37a81857502552a218f97d5';
export const WEB820 = Object.freeze({
  baselineSource: previous,
  baselineTree: '34aada2b572056ef3db5fcc0b787ae69ffb81a32',
  apiReleaseId: release,
  webReleaseId: release,
  apiImage,
  webImage,
  runtimeSource: candidate,
  runtimeTree: '608cf14d6def97eba7e2ba747002c3633cc13b9f',
  runtimeDeltaSha256: '03219de572a6edc95d3dd68650c7d12073d0c5d30727da6fb1bad70fefeaee97',
  nextImage,
});
export const publication820 = Object.freeze({
  candidateSha: candidate,
  candidateTree: WEB820.runtimeTree,
  sourceCiRunId: '52116579056',
  publicationRunId: '52163065600',
  artifactId: '17997358914',
  artifactDigest: 'sha256:d740d92a24bccee94689c9d06d03c2f7a12dec8b1191eabbd0c30d2c7c8ff9d3',
  manifestSha256: 'fb2098f2089356ae2ac500c314666d7758693768846a274431ed7c94aeb3c2c1',
});
// #770 changes only the Web image. Its predecessor and the API have distinct releases.
export const WEB770 = Object.freeze({
  apiSource: previous,
  apiReleaseId: release,
  apiImage,
  baselineSource: WEB820.runtimeSource,
  baselineTree: WEB820.runtimeTree,
  webReleaseId: candidate + '-52163065600-1',
  webImage: WEB820.nextImage,
  runtimeSource: '40af2a65b85c02816875a9b150935897d653d992',
  runtimeTree: 'c667b620b23d2a4049ad2fffee84f391175bfacc',
  runtimeDeltaSha256: '89c3217d5b369103d88c7faf1db61c1b1f7e416f1e3bedea07b01fefcee003bb',
  nextImage:
    'ghcr.io/z6v6e6r/phub-web@sha256:6f81408b398335d693bac81566a0c9835d0ba34a928bbc95eeccfb04e602f82b',
  platformDigest: 'sha256:d8e5cd33366cfb53a72219aa8cf66f4180aaac7e428c8f6ed757df6972f93d33',
});
export const publication770 = Object.freeze({
  candidateSha: WEB770.runtimeSource,
  candidateTree: WEB770.runtimeTree,
  sourceCiRunId: '52472070921',
  publicationRunId: '52474494360',
  artifactId: '18125518268',
  artifactDigest: 'sha256:d9d8e8efd36cb571b732334c520f632ca0c5134ab9039c8d2448ed2ccfc37266',
  manifestSha256: 'c6d3bb743ee84037d2d324560ff098b8268fded0db462ff14264faa0b5b75f41',
});
export const WEB831 = Object.freeze({
  apiSource: previous,
  apiReleaseId: release,
  apiImage,
  baselineSource: WEB770.runtimeSource,
  baselineTree: WEB770.runtimeTree,
  webReleaseId: WEB770.runtimeSource + '-52474494360-1',
  webImage: WEB770.nextImage,
  runtimeSource: '2a4c2834ac4bc0e893598230e25c37187226e42b',
  runtimeTree: '44c4842653f75eff83bdb7eb8c9ae5bd6fe11714',
  runtimeDeltaSha256: 'dcb143d1159f1d39f6df29a91eccd150e038d4356524b2b6939325889424c061',
  nextImage:
    'ghcr.io/z6v6e6r/phub-web@sha256:f34d3266fb18e374fdf0f9bca2518e9a2fc901953a6ec469b3dd942eac2970bd',
  platformDigest: 'sha256:1c64662b5a6912bf770a1c1195b10635118689e3913c4a1aebddafd457176f47',
});
export const publication831 = Object.freeze({
  candidateSha: WEB831.runtimeSource,
  candidateTree: WEB831.runtimeTree,
  sourceCiRunId: '52525249115',
  publicationRunId: '52527393560',
  artifactId: '18148668875',
  artifactDigest: 'sha256:dda0bcdd4c248c09a67a55c442c99aebf06df474ffadc3cc0dfc03aab2c52a95',
  manifestSha256: '70eb61d7e6e840d76cf41af722d468957d1e3c45b5056826d140a48661a0ce94',
});
const portable = (schema) => [WEB820_DIRECT_SCHEMA, WEB770_SCHEMA, WEB831_SCHEMA].includes(schema);
const profile = (schema) =>
  schema === WEB831_SCHEMA ? WEB831 : schema === WEB770_SCHEMA ? WEB770 : WEB820;
const publication = (schema) =>
  schema === WEB831_SCHEMA
    ? publication831
    : schema === WEB770_SCHEMA
      ? publication770
      : publication820;
const hash = (x) => createHash('sha256').update(x).digest('hex');
const hex = (x) => typeof x === 'string' && /^[a-f0-9]{64}$/.test(x);
function check(ok, code) {
  if (!ok) throw new Error('CRITICAL_WEB_820_' + code);
}
export function verify820Request(op) {
  check(
    Object.entries(publication(op.schema)).every(([k, v]) => op[k] === v) &&
      op.controllerSha !== op.candidateSha &&
      /^[1-9][0-9]*$/.test(op.controllerSourceCiRunId) &&
      typeof op.controllerSourceCiRunId === 'string' &&
      op.controllerSourceCiRunId !== op.sourceCiRunId &&
      [
        op.expectedApi.id,
        op.expectedWeb.id,
        op.stagedWebId,
        op.restoreSha256,
        op.backendSha256,
      ].every(hex) &&
      new Set([op.expectedApi.id, op.expectedWeb.id, op.stagedWebId]).size === 3,
    'REQUEST',
  );
}
export function verify820Restore(report, started, now, dump, seal) {
  check(
    Number.isFinite(started) &&
      Number.isFinite(report.completed) &&
      started < report.completed &&
      report.completed <= now &&
      now - started < 3600 &&
      hex(dump) &&
      hex(seal) &&
      report.dump === dump &&
      report.seal === seal &&
      report.afterLedger === ledger &&
      report.ledgerCount === 149 &&
      report.checks === 2 &&
      report.aggregates === 19 &&
      report.reviewedSchemaPairs === 19,
    'RESTORE',
  );
}
export const archiveNames820 = Object.freeze(
  `database.pgcustom archive-toc.txt roles.sql controls.sql source-schema.sql source-identity.txt source-pg-container source-pg-image source-api-worker.txt phub-api-repo-digests.json phub-worker-repo-digests.json source-snapshot-id source-snapshot-utc source-ledger.txt source-aggregates.txt fence-check.sql source-fence.txt started-at backup-completed-at access-v1.json`.split(
    ' ',
  ),
);
export function verify820Seal(seal, digestFile) {
  const lines = seal.toString().split('\n');
  check(lines.pop() === '' && lines.length === archiveNames820.length, 'SEAL');
  let dump;
  for (const [index, name] of archiveNames820.entries()) {
    const digest = digestFile(name);
    check(hex(digest) && lines[index] === digest + '  ' + name, 'SEAL');
    if (name === 'database.pgcustom') dump = digest;
  }
  return dump;
}
function archiveDigest(path) {
  const before = secureUpgradePath(path, 0o600);
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const current = fstatSync(fd);
    check(current.ino === before.ino && current.dev === before.dev, 'DUMP');
    return hashUpgradeDescriptor(fd);
  } finally {
    closeSync(fd);
  }
}
export function verify820Ledger(pgId, run = docker) {
  check(hex(pgId), 'POSTGRES');
  const data = run(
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
      input: `BEGIN READ ONLY;
SELECT current_database()='phub_beta' AND current_user='phub_admin' AND current_setting('transaction_read_only')='on' AND NOT pg_is_in_recovery();
SELECT filename,checksum FROM public.schema_migrations ORDER BY filename COLLATE "C";
ROLLBACK;
`,
      stdio: ['pipe', 'pipe', 'pipe'],
      timeout: 12000,
    },
  );
  check(data.startsWith('t\n') && hash(data.slice(2)) === ledger, 'LEDGER');
}
export function backup820(dir, op) {
  const path = dir + '/D2-verified.json';
  const bytes = readUpgradeFile(path);
  check(hash(bytes) === op.restoreSha256, 'D2');
  const archive = dir + '/archive/';
  const seal = readUpgradeFile(archive + 'SHA256SUMS');
  const source = new Map();
  const digest = verify820Seal(seal, (name) => {
    if (name === 'source-pg-container' || name === 'source-pg-image') {
      const bytes = readUpgradeFile(archive + name);
      source.set(name, bytes.toString().trim());
      return hash(bytes);
    }
    return archiveDigest(archive + name);
  });
  verify820Restore(
    parseStrictJson(bytes),
    Number(readUpgradeFile(dir + '/started')),
    Date.now() / 1000,
    digest,
    hash(seal),
  );
  const pg = JSON.parse(docker(['inspect', '--type', 'container', 'phub-pg']))[0];
  check(
    pg.Id === source.get('source-pg-container') &&
      pg.Image === source.get('source-pg-image') &&
      pg.State.Running,
    'POSTGRES',
  );
  verify820Ledger(pg.Id);
  return { path, sha256: hash(bytes) };
}
const net = 'phub-timeweb-beta';
const live = '/phub-web',
  retained = (schema) =>
    schema === WEB831_SCHEMA
      ? '/phub-web-770-retained'
      : schema === WEB770_SCHEMA
        ? '/phub-web-820-retained'
        : '/phub-web-816-retained',
  staged = (schema) =>
    schema === WEB831_SCHEMA
      ? '/phub-web-831'
      : schema === WEB770_SCHEMA
        ? '/phub-web-770'
        : schema === WEB820_DIRECT_SCHEMA
          ? '/phub-web-820-after-828'
          : '/phub-web-820';
const revision = (row) => row.Config.Labels['org.opencontainers.image.revision'];
const stable = (row) =>
  row.State.Status === 'running' &&
  row.RestartCount === 0 &&
  (!row.State.Health || row.State.Health.Status === 'healthy');
// On cgroup v2 Docker reports false at create and null once started.
// Never normalize true, missing fields, or any difference after the first start.
export function matchingHostConfig(old, next, direct, unified) {
  const a = old.HostConfig,
    b = next.HostConfig;
  if (
    direct &&
    ![a, b].every(
      (v) =>
        Object.hasOwn(v, 'OomKillDisable') &&
        (v.OomKillDisable === null || v.OomKillDisable === false),
    )
  )
    return false;
  if (same(a, b)) return true;
  return (
    direct &&
    unified &&
    next.State.Status === 'created' &&
    !next.State.Running &&
    a.OomKillDisable === null &&
    b.OomKillDisable === false &&
    same(a, { ...b, OomKillDisable: null })
  );
}

const webLabels = new Set([
  'maintainer',
  'org.opencontainers.image.revision',
  'org.opencontainers.image.source',
  'org.opencontainers.image.version',
]);
export function verify820Pair(
  old,
  next,
  op,
  recovery = false,
  unified = existsSync('/sys/fs/cgroup/cgroup.controllers'),
) {
  const direct = portable(op.schema);
  const target = profile(op.schema);
  const levelPlatform = 'sha256:12c0724f2aef81abb9169ca64661767989e5a1bea36f7bd2aac868f6a85fa24b';
  for (const [row, id, image, rev, runtime, allowed] of [
    [
      old,
      op.expectedWeb.id,
      target.webImage,
      target.baselineSource,
      target === WEB831
        ? WEB770.platformDigest
        : target === WEB770
          ? levelPlatform
          : 'sha256:f1e99230289f3421cf6870b4dcbe47932b4d34bba59fc7aef959a3c6b9531f24',
      [live, retained(op.schema)],
    ],
    [
      next,
      op.stagedWebId,
      target.nextImage,
      target.runtimeSource,
      target.platformDigest ?? levelPlatform,
      [staged(op.schema), live],
    ],
  ]) {
    const networks = row.NetworkSettings.Networks;
    check(
      row.Id === id &&
        allowed.includes(row.Name) &&
        row.Config.Image === image &&
        revision(row) === rev &&
        (!direct || Object.keys(row.Config.Labels).every((key) => webLabels.has(key))) &&
        row.ImageManifestDescriptor?.digest === runtime &&
        row.Mounts.length === 0 &&
        row.HostConfig.Privileged === false &&
        !row.HostConfig.AutoRemove &&
        !row.HostConfig.PublishAllPorts &&
        !Object.keys(row.HostConfig.PortBindings ?? {}).length &&
        row.HostConfig.NetworkMode === net &&
        same(Object.keys(networks), [net]) &&
        networks[net].IPAMConfig?.IPv4Address === '172.30.26.11' &&
        same([...(networks[net].Aliases ?? [])].sort(), ['phub-web', 'web']) &&
        (['exited', 'created', 'running'].includes(row.State.Status) ||
          (recovery && row === next && ['restarting', 'dead'].includes(row.State.Status))) &&
        (!row.State.Running || row.Name === live),
      'PAIR',
    );
  }
  const config = ({ Config: { Image, Labels, Hostname, ...rest } }) => rest;
  check(
    !(old.State.Running && next.State.Running) &&
      same(config(old), config(next)) &&
      matchingHostConfig(old, next, direct, unified) &&
      same(
        old.NetworkSettings.Networks[net].IPAMConfig,
        next.NetworkSettings.Networks[net].IPAMConfig,
      ),
    'CONFIG',
  );
}
export function switch820(pair, command, rollback, schema = WEB820_SCHEMA) {
  const from = rollback ? 1 : 0,
    to = 1 - from;
  const park = rollback ? staged(schema) : retained(schema);
  const act = (verb, row, ...args) => command([verb, row.Id, ...args]);
  const current = pair()[from];
  if (current.State.Running || current.State.Restarting) act('stop', current);
  const stopped = pair()[from];
  check(!stopped.State.Running && !stopped.State.Restarting, 'STOP');
  if (stopped.Name === live) act('rename', stopped, park.slice(1));
  const target = pair()[to];
  if (target.Name !== live) act('rename', target, live.slice(1));
  const ready = pair()[to];
  check(ready.Name === live && !pair()[from].State.Running, 'NAME');
  if (!ready.State.Running) act('start', ready);
}

// Docker enumerates mount points from a map. Bind every field, including RW and
// propagation, but never let map iteration order block recovery of the retained Web.
function orderedMounts(mounts) {
  check(
    Array.isArray(mounts) &&
      mounts.every((m) => typeof m?.Destination === 'string' && m.Destination.startsWith('/')) &&
      new Set(mounts.map((m) => m.Destination)).size === mounts.length,
    'MOUNTS',
  );
  return [...mounts].sort((a, b) =>
    a.Destination < b.Destination ? -1 : a.Destination > b.Destination ? 1 : 0,
  );
}

export function snapshot820Backend(rows, schema) {
  const direct = portable(schema);
  if (direct)
    check(
      rows.every((v, i) => hex(v.Id) && (!i || rows[i - 1].Id < v.Id)),
      'BACKEND_ORDER',
    );
  return hash(
    JSON.stringify(
      rows.map((v) => [
        v.Id,
        v.Name,
        v.Image,
        v.State.StartedAt,
        v.RestartCount,
        v.Config,
        v.HostConfig,
        direct ? orderedMounts(v.Mounts) : v.Mounts,
        v.NetworkSettings.Networks,
      ]),
    ),
  );
}

export function verify820Backend(rows, op) {
  for (const name of ['api', 'worker', 'realtime', 'pg']) {
    const row = rows.find((v) => v.Name === '/phub-' + name);
    check(row && stable(row), 'BACKEND');
    if (name === 'api')
      check(
        row.Id === op.expectedApi.id && row.Config.Image === apiImage && revision(row) === previous,
        'API',
      );
    if (name === 'worker')
      check(
        revision(row) === previous &&
          row.Config.Image ===
            'ghcr.io/z6v6e6r/phub-worker@sha256:f515e80ee929aabed5417d652afb122f300013cfd3f87c86f5a33295638f1f8a',
        'WORKER',
      );
  }
  check(!rows.some((v) => /migrator/i.test(v.Name + ' ' + v.Config.Image)), 'MIGRATOR');
  const digest = snapshot820Backend(rows, op.schema);
  check(digest === op.backendSha256, 'BACKEND_DRIFT');
  return digest;
}
export function assert770RollbackSlot(run = docker, schema = WEB770_SCHEMA) {
  const names = run(['ps', '-a', '--format', '{{.Names}}']).trim().split('\n');
  check(!names.includes(retained(schema).slice(1)), 'RETENTION');
}
export function guardRetainedHost() {
  const file = lstatSync('/run/lock/phub-level-p0-backup.lock');
  const fd = fstatSync(9);
  check(
    hostname() === 'msk-1-vm-319v' &&
      file.isFile() &&
      file.uid === 0 &&
      file.gid === 0 &&
      file.nlink === 1 &&
      (file.mode & 0o7777) === 0o600 &&
      file.dev === fd.dev &&
      file.ino === fd.ino &&
      /lock:.*FLOCK\s+ADVISORY\s+WRITE/.test(readFileSync('/proc/self/fdinfo/9', 'utf8')) &&
      !existsSync('/opt/phub/timeweb-beta/.lease.json'),
    'HOST_LOCK',
  );
}
export function web820Host(op, run = docker) {
  const target = profile(op.schema);
  const nextRun = publication(op.schema).publicationRunId;
  const read = (...ids) => JSON.parse(run(['inspect', '--type', 'container', ...ids]));
  const pair = (recovery = false) => {
    const rows = read(op.expectedWeb.id, op.stagedWebId);
    check(rows.length === 2, 'PAIR');
    verify820Pair(...rows, op, recovery);
    return rows;
  };
  const guard = guardRetainedHost;
  function backend() {
    guard();
    const ids = run(['ps', '--no-trunc', '-q'])
      .trim()
      .split('\n')
      .filter((id) => id !== op.expectedWeb.id && id !== op.stagedWebId)
      .sort();
    check(ids.length >= 4 && ids.every(hex), 'BACKEND');
    const rows = read(...ids);
    return verify820Backend(rows, op);
  }
  function inspect(service) {
    const row = read('phub-' + service)[0];
    const isNext = row.Id === op.stagedWebId;
    if (isNext) {
      const [old, active] = pair();
      check(
        old.Name === retained(op.schema) &&
          old.State.Status === 'exited' &&
          stable(active) &&
          active.Id === row.Id,
        'RETENTION',
      );
    }
    check(
      stable(row) &&
        row.Name === '/phub-' + service &&
        revision(row) ===
          (isNext ? target.runtimeSource : service === 'api' ? previous : target.baselineSource) &&
        (service === 'api' ? row.Id === op.expectedApi.id : isNext || row.Id === op.expectedWeb.id),
      'SERVICE',
    );
    // No synthetic Docker labels. The release identity is derived from the exact digest + revision.
    check(
      row.Config.Image ===
        (isNext ? target.nextImage : service === 'api' ? apiImage : target.webImage),
      'DIGEST',
    );
    return {
      id: row.Id,
      image: row.Config.Image,
      imageId: row.Image,
      releaseId: isNext
        ? target.runtimeSource + '-' + nextRun + '-1'
        : service === 'api'
          ? release
          : target.webReleaseId,
      revision: revision(row),
      restarts: row.RestartCount,
      startedAt: row.State.StartedAt,
    };
  }
  function preflight() {
    backend();
    if (target === WEB770 || target === WEB831) assert770RollbackSlot(run, op.schema);
    const [old, next] = pair();
    check(
      stable(old) &&
        next.State.Status === 'created' &&
        next.Name === staged(op.schema) &&
        !run(['diff', next.Id]).trim(),
      'STAGE',
    );
    assertUpgradeImagePresent(apiImage, previous);
    assertUpgradeImagePresent(target.webImage, target.baselineSource);
    assertUpgradeImagePresent(target.nextImage, target.runtimeSource);
  }
  return {
    inspect,
    backend,
    pair,
    preflight,
    change: (rollback) => {
      guard();
      switch820(() => pair(rollback), run, rollback, op.schema);
    },
  };
}

// A synchronous Docker switch can leave a closed socket in the Node connection
// pool until the next event-loop turn. Never carry a socket across Web identities.
const freshWeb = { connection: 'close' };
const transient = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'UND_ERR_SOCKET',
  'ETIMEDOUT',
  'UND_ERR_CONNECT_TIMEOUT',
]);

// Only the private readiness GET may retry a transport error. A response from
// the wrong release, redirects, bad HTTP status and invalid JSON fail immediately.
export async function wait820Ready(
  expected,
  fetcher = fetch,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
) {
  check(
    [previous, candidate, WEB770.runtimeSource, WEB831.runtimeSource].includes(expected),
    'RELEASE',
  );
  for (let attempt = 0; attempt < 6; attempt++) {
    try {
      const response = await fetcher('http://172.30.26.11:8080/manifest.json', {
        headers: freshWeb,
        redirect: 'error',
        cache: 'no-store',
        signal: AbortSignal.timeout(1500),
      });
      check(response.status === 200, 'HTTP');
      const manifest = parseStrictJson(Buffer.from(await response.arrayBuffer()));
      check(manifest.release === expected, 'RELEASE');
      return;
    } catch (error) {
      if (attempt === 5 || !(transient.has(error?.cause?.code) || error?.name === 'TimeoutError'))
        throw error;
      await sleep(250);
    }
  }
}

const diagnosticSteps = new Set([
  'PREPARE',
  'SWITCH',
  'READY',
  'SMOKE',
  'OBSERVE',
  'FINAL',
  'RESTORE',
  'RESTORE_READY',
  'RESTORE_SMOKE',
]);
const knownFailures = new Set([
  'HTTP',
  'RELEASE',
  'ASSET',
  'HISTORY',
  'PAIR',
  'CONFIG',
  'BACKEND_DRIFT',
  'PROBE_RESPONSE',
  'READINESS',
  'LATENCY_THRESHOLD',
  'OBSERVATION_WINDOW',
  'WEB_RESTART',
  'WEB_DRIFT',
  'SUCCESS_WEB_DRIFT',
  'DIRECT_AUTHORITY',
  'BACKUP_DRIFT',
  'EXPIRY',
  'DIGEST',
  'STOP',
  'NAME',
  'PATH',
  'HOST_LOCK',
  'SERVICE',
  'RETENTION',
]);

// Never serialize raw error text, URLs, response bodies, Docker stderr or stack traces.
export function diagnostic820(step, error) {
  const code = error?.cause?.code;
  const name =
    typeof error?.message === 'string' ? error.message.replace(/^CRITICAL_WEB_(?:820_)?/, '') : '';
  return {
    step: diagnosticSteps.has(step) ? step : 'UNKNOWN',
    reason: transient.has(code)
      ? code
      : error?.name === 'TimeoutError'
        ? 'TIMEOUT'
        : knownFailures.has(name)
          ? name
          : 'OTHER',
  };
}

const sri = (body) => 'sha384-' + createHash('sha384').update(body).digest('base64');
export async function smoke820(expected, fetcher = fetch) {
  let entry;
  for (const origin of ['http://172.30.26.11:8080', 'https://lk2.padlhub.su']) {
    const get = async (path) => {
      const response = await fetcher(origin + path, {
        headers: freshWeb,
        redirect: 'error',
        signal: AbortSignal.timeout(10000),
        cache: 'no-store',
      });
      check(response.status === 200, 'HTTP');
      return Buffer.from(await response.arrayBuffer());
    };
    const manifest = parseStrictJson(await get('/manifest.json'));
    check(
      manifest.release === expected &&
        /^\/assets\/app-[\w-]+\.js$/.test(manifest.entry) &&
        (await get('/profile/level-history')).includes(manifest.entry),
      'RELEASE',
    );
    const vite = parseStrictJson(await get('/vite-manifest.json'));
    if (expected === WEB770.runtimeSource || expected === WEB831.runtimeSource) {
      const index = vite['index.html'];
      const shell = await get('/');
      entry ??= manifest.entry;
      const home = index.imports
        .map((key) => vite[key])
        .filter((item) =>
          item?.css?.some((file) => /^assets\/HomeDashboardPage-[\w-]+\.css$/.test(file)),
        );
      const style = index.css.filter((file) => /^assets\/index-[\w-]+\.css$/.test(file));
      check(
        '/' + index.file === manifest.entry &&
          entry === manifest.entry &&
          shell.includes(manifest.entry) &&
          home.length === 1 &&
          /^assets\/[\w-]+\.js$/.test(home[0].file) &&
          style.length === 1 &&
          shell.includes('/' + style[0]) &&
          manifest.styles.includes('/' + style[0]),
        'RELEASE',
      );
      const homeStyle = home[0].css.find((file) =>
        /^assets\/HomeDashboardPage-[\w-]+\.css$/.test(file),
      );
      const layout = await get('/' + homeStyle);
      const script = await get('/' + home[0].file);
      const css = await get('/' + style[0]);
      check(
        layout.length > 0 &&
          !/^\s*</.test(layout.toString()) &&
          layout.includes('.booking-recommendation-ad') &&
          sri(css) === manifest.integrity?.['/' + style[0]] &&
          script.includes('fh-directory-switch') &&
          script.includes('fh-all-clubs') &&
          css.includes('.fh-directory-switch') &&
          css.includes('.fh-club-card'),
        'ASSET',
      );
      if (expected === WEB831.runtimeSource) {
        const profiles = index.imports
          .map((key) => vite[key])
          .filter((item) =>
            item?.css?.some((file) => /^assets\/ProfilePage-[\w-]+\.css$/.test(file)),
          );
        check(profiles.length === 1 && /^assets\/[\w-]+\.js$/.test(profiles[0].file), 'ASSET');
        const settings = await get('/' + profiles[0].file);
        const styles = await get(
          '/' + profiles[0].css.find((file) => /^assets\/ProfilePage-[\w-]+\.css$/.test(file)),
        );
        check(
          settings.includes('lk2:appearance:v1') &&
            settings.includes('appearance-skins') &&
            styles.includes('.appearance-colors') &&
            script.includes('fh-primary') &&
            css.includes('[data-skin=padlhub]') &&
            css.includes('--app-accent'),
          'ASSET',
        );
      }
    }
    const page = vite['src/ProfileLevelHistoryPage.tsx'];
    const historyRequired =
      expected === candidate ||
      expected === WEB770.runtimeSource ||
      expected === WEB831.runtimeSource;
    const files = [manifest.entry.slice(1), page.file, ...page.css, ...(page.assets ?? [])];
    check(
      page.css.length &&
        (!historyRequired ||
          page.assets?.some((v) => /^assets\/level-court-[\w-]+\.webp$/.test(v))),
      'HISTORY',
    );
    for (const file of files) {
      check(/^assets\/[\w-]+\.(js|css|webp)$/.test(file), 'PATH');
      const body = await get('/' + file);
      if (entry === '/' + file) check(sri(body) === manifest.integrity?.[entry], 'ASSET');
      check(
        body.length > 0 &&
          !body.subarray(0, 100).toString().toLowerCase().includes('<!doctype') &&
          (file !== page.file || !historyRequired || body.includes('PadlHub-Level.png')),
        'ASSET',
      );
    }
  }
  return entry;
}

// The root-only decision covers the exact request bytes, including both live IDs, staged
// Web, backend snapshot, D2, target, publication, controller CI, confirmation and deadline.
export function verify820Decision(decision, operationBytes, op) {
  const received = Date.parse(decision?.receivedAt);
  const expiry = Date.parse(op.expiresAt);
  check(
    decision &&
      same(Object.keys(decision).sort(), [
        'alertTest',
        'controllerSha',
        'expiresAt',
        'messageRef',
        'operationSha256',
        'owner',
        'ownerMessageSha256',
        'providerMonitoring',
        'receivedAt',
        'schema',
      ]) &&
      decision.schema ===
        (op.schema === STATION_API821_SCHEMA
          ? 'PHUB_STATION_API_821_DECISION_V1'
          : op.schema === WEB831_SCHEMA
            ? 'PHUB_WEB_831_DIRECT_DECISION_V1'
            : op.schema === WEB770_SCHEMA
              ? 'PHUB_WEB_770_DIRECT_DECISION_V1'
              : 'PHUB_WEB_820_DIRECT_DECISION_V2') &&
      typeof decision.owner === 'string' &&
      /^[a-zA-Z0-9._-]{1,64}$/.test(decision.owner) &&
      typeof decision.messageRef === 'string' &&
      /^[A-Za-z0-9._:/-]{1,256}$/.test(decision.messageRef) &&
      hex(decision.ownerMessageSha256) &&
      Number.isFinite(received) &&
      new Date(received).toISOString() === decision.receivedAt &&
      received < expiry &&
      expiry - received <= 86400000 &&
      decision.providerMonitoring === 'DIRECT_API_WEB_900_SECONDS' &&
      decision.alertTest === 'NO_INDUCED_INCIDENT' &&
      decision.controllerSha === op.controllerSha &&
      decision.expiresAt === op.expiresAt &&
      decision.operationSha256 === hash(operationBytes),
    'DECISION',
  );
  return decision;
}

// Only deploy reads this live approval. Recovery relies on the sealed plan and must
// remain possible after the approval expires or is withdrawn.
export function attest820Approval(decision, operationBytes, op, message, now) {
  verify820Decision(decision, operationBytes, op);
  check(
    Number.isFinite(now) &&
      Date.parse(decision.receivedAt) <= now &&
      now < Date.parse(op.expiresAt) &&
      message.toString('utf8').trim().length > 0 &&
      hash(message) === decision.ownerMessageSha256,
    'OWNER_MESSAGE',
  );
  return decision;
}

// The restored #816 containers carry their effective configuration in the sealed Docker
// snapshot. Record absent legacy Compose files explicitly, and detect appearance or loss.
export function restored820Files(stat = lstatSync, read = readUpgradeFile) {
  const snapshot = {};
  for (const name of [
    'api.env',
    'worker.env',
    'realtime.env',
    'migrator.env',
    '.release-identity.json',
  ]) {
    const path = '/etc/phub/timeweb-beta/' + name;
    snapshot[name] =
      stat(path, { throwIfNoEntry: false }) === undefined
        ? null
        : hash(read(path, 0o600, 131072, false));
  }
  return snapshot;
}

// Both readiness responses must describe an actual ready API. A proxy error page
// with HTTP 200 must not satisfy the direct observation window.
export async function probe820(service, external, fetcher = fetch, expectedEntry) {
  check(['api', 'web'].includes(service), 'PROBE_SERVICE');
  const api = service === 'api';
  const base = external
    ? 'https://lk2.padlhub.su'
    : api
      ? 'http://172.30.26.12:3000'
      : 'http://172.30.26.11:8080';
  const started = performance.now();
  const response = await fetcher(base + (api ? '/health/ready' : '/'), {
    ...(!api ? { headers: freshWeb } : {}),
    signal: AbortSignal.timeout(10000),
    redirect: 'error',
    cache: 'no-store',
  });
  const body = await response.text();
  check(
    response.status === 200 &&
      (api
        ? JSON.parse(body)?.status === 'ready'
        : body.includes('<div id="phub-app"></div>') &&
          (expectedEntry === undefined || body.includes(expectedEntry))),
    'PROBE_RESPONSE',
  );
  return performance.now() - started;
}
