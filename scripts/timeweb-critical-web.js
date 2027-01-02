// Closed, explicit Web-only mode of the enrolled controller. No publication, token, candidate code
// execution, API activation, migration, secret provisioning or installed-backend descriptor write.
import {
  WEB820,
  WEB770,
  WEB831,
  verify820Decision,
  attest820Approval,
  restored820Files,
  probe820,
  WEB820_SCHEMA,
  verify820Request,
  backup820,
  web820Host,
  smoke820,
  wait820Ready,
  diagnostic820,
} from './timeweb-web-820.js';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import {
  constants,
  closeSync,
  fstatSync,
  fsyncSync,
  lstatSync,
  openSync,
  readFileSync,
  unlinkSync,
  existsSync,
} from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseStrictJson } from './strict-json.js';
import { verifySourceCi } from './verify-source-ci.js';
import { standardWebComposeArgs } from './timeweb-standard-policy.js';
import { GAME_INVITATIONS_0120 } from './timeweb-game-invitations-migration.js';
import {
  WEB820_DIRECT_SCHEMA,
  WEB770_SCHEMA,
  WEB831_SCHEMA,
  secureUpgradePath,
  readUpgradeFile,
  upgradeGit as git,
  upgradeDocker as docker,
  inspectUpgradeService as inspect,
  inspectUpgradeExcluded as excluded,
  upgradeSecretHashes as secrets,
  validateUpgradeCandidateAuthority as candidateAuthority,
  assertUpgradeImagePresent as imagePresent,
  probeUpgradeService as probe,
  validateUpgradeBackup as backupProof,
  readInstalledApiBaseline,
  validateUpgradeMonitoring,
  githubPublic,
  writeUpgradeAtomic as durable,
  apiWebArtifactSmokeArgs,
} from './timeweb-api-web-upgrade.js';

const ROOT = '/opt/phub/timeweb-beta';
const SOURCE = `${ROOT}/standard/source`;
const REQUEST = `${ROOT}/operator/web-upgrade.json`;
const LOCK = `${ROOT}/standard/active`;
const REQUEST820 = `${ROOT}/operator/web-820-after-828.json`;
const REQUEST831 = `${ROOT}/operator/web-831-over-770.json`;
const REQUEST770 = `${ROOT}/operator/web-770-over-820.json`;
const DECISION820 = `${ROOT}/operator/web-820-after-828-direct.json`;
const CONFIG = '/etc/phub/timeweb-beta-standard-delivery.json';
const COMPOSE = `${SOURCE}/deploy/timeweb/compose.beta.yaml`;
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const fail = (code) => {
  throw new Error(`CRITICAL_WEB_${code}`);
};
const SHA = /^[a-f0-9]{40}$/;
const HASH = /^[a-f0-9]{64}$/;
const DIGEST = /^sha256:[a-f0-9]{64}$/;
const NUMBER = /^[1-9][0-9]*$/;
export const WEB_COMPATIBILITY = Object.freeze({
  baselineSource: '0d6078be7a50ed3f5761d66071527be003bd568f',
  baselineTree: '5e50be3cb680e0c9db5faf3fcf3fca57ccdedaa4',
  runtimeSource: '8960afe24211372320006fc4c5b18905923672f5',
  runtimeTree: 'bf0988012cfce0f14811491a14ae46fa57fe5541',
  runtimeDeltaSha256: 'c71dcfeb564b648ff78305680af3d3a37477a2d54e1db8101662c2b1d6e11fec',
});
// Closed mixed-runtime release re-anchored on merged main after PR #451 (trigger communications)
// and the later reviewed Web merges. The whole-runtime anchor advances with current main; the
// containing compatibility merge may change only API8158_WEB_CONTROLLER_FILES. Original V1 pins
// and automatic eligibility stay unchanged.
export const API8158_WEB_COMPATIBILITY = Object.freeze({
  baselineSource: '0d6078be7a50ed3f5761d66071527be003bd568f',
  baselineTree: '5e50be3cb680e0c9db5faf3fcf3fca57ccdedaa4',
  webReleaseId: '0d6078be7a50ed3f5761d66071527be003bd568f-37038298584-1',
  apiSource: '8158ac445c9ff3e4b4bcee95bbd8e10c564b9a8d', // gitleaks:allow public immutable Git source
  apiReleaseId: '8158ac445c9ff3e4b4bcee95bbd8e10c564b9a8d-39366813227-1', // gitleaks:allow public Git/OCI release identity
  apiImage:
    'ghcr.io/z6v6e6r/phub-api@sha256:47bce1fab22cb47d99fa5391764dd20c8c1f53a31550eab2a759b512a4411839',
  webImage:
    'ghcr.io/z6v6e6r/phub-web@sha256:af11244292c1e0d50308eff3794fc643a97c551ceb263a05a58ead4e22f04127',
  ledgerSha256: 'b9bfd91a3985de51b323d9955325b5edabc22b42cfc350bddebe811ca42c2f85',
  runtimeSource: 'af25d36a7d6dc81247215192c5bc3263b9eef62a',
  runtimeTree: '4ad17fbb9313787049633362af8d88b7ec84857e',
  runtimeDeltaSha256: 'dab37af6a0c7c7db4f9bb0a452cce57ecb4dcf14315978b5de08998f8d3a6e37',
});
export const API8158_WEB_SCHEMA = 'PHUB_TIMEWEB_CRITICAL_API8158_WEB_OPERATION_V1';
export const WEB712_SCHEMA = 'PHUB_TIMEWEB_CRITICAL_WEB_712_DIRECT_OPERATION_V1';
const WEB712_BACKUP_SCHEMA = 'PHUB_TIMEWEB_WEB_712_FRESH_BACKUP_V1';
const WEB712_RECEIPT_SCHEMA = 'PHUB_TIMEWEB_WEB_712_FRESH_DUMP_V1';
const WEB712_BACKUP_POLICY = 'WEB_712_INTEGRITY_ONLY_V1';
const WEB712_MONITORING_MESSAGE_SHA256 =
  '046669d9dc36f7b299a114331dd333ac485b149727f0b37a13a4980dfb4d55e8';
const DIRECT_MONITORING_STATUS = Object.freeze({
  providerMonitoringStatus: 'NOT_COLLECTED_EXPLICIT_OVERRIDE',
  alertTestStatus: 'NOT_TESTED_EXPLICIT_OVERRIDE',
});
const WEB712_DUMP_LIMIT = 4 * 1024 ** 3;
const WEB712_FRESH_TERMINAL = 'FRESH_DUMP_INTEGRITY_VERIFIED.json';
const WEB712_BACKUP_EVIDENCE = [
  'snapshot-witness.json',
  'restore-admission-reference.json',
  'owner-restore-decision.json',
];
const WEB712_PREDECESSOR = '492937113c0f8a7a4c6a3ebf14a512f81f50d873';
const WEB712_PREVIOUS_RELEASE = `${WEB712_PREDECESSOR}-45892594868-1`;
export const WEB712_COMPATIBILITY = Object.freeze({
  baselineSource: WEB712_PREDECESSOR,
  baselineTree: '37a72be0e3b55e3057eaec3f87186e3769e17658',
  apiReleaseId: WEB712_PREVIOUS_RELEASE,
  webReleaseId: WEB712_PREVIOUS_RELEASE,
  apiImage:
    'ghcr.io/z6v6e6r/phub-api@sha256:a7204807e9d3c75f465f3dfe0eda4b823a77a36464c9a76423d5a3aee9c575c4',
  webImage:
    'ghcr.io/z6v6e6r/phub-web@sha256:8e85ff357aea88eb3ab739c1c2ffac720a882cc51f72fcd7365ad0da318c5e96',
  runtimeSource: '323afc7c83cf43764940c7562c54c5ad21fc20c0',
  runtimeTree: 'f4f6b975cea29fb1ca437235c2ee2bb34eeea9fd',
  runtimeDeltaSha256: '8b8fac740725f2be32f3dd2d3e16d6276ec3741cac152006bd2463d401205a9d',
});
// The reviewed tail is only the compatibility re-anchor itself; the backup producer and its
// tests belong to the reviewed runtime anchor and stay frozen.
export const API8158_WEB_CONTROLLER_FILES = new Set([
  'scripts/timeweb-critical-web.js',
  'scripts/timeweb-critical-web.test.ts',
  'docs/runbooks/timeweb-standard-delivery.md',
]);
export const WEB712_CONTROLLER_FILES = new Set([
  ...API8158_WEB_CONTROLLER_FILES,
  'scripts/control-timeweb-database-backup.py',
  'scripts/test-timeweb-database-backup.py',
]);
function isPortable(op) {
  return [WEB820_DIRECT_SCHEMA, WEB770_SCHEMA, WEB831_SCHEMA].includes(op?.schema);
}
function usesRetainedWeb(op) {
  return op?.schema === WEB820_SCHEMA || isPortable(op);
}
function compatibilityFor(op) {
  if (op?.schema === WEB831_SCHEMA) return WEB831;
  if (op?.schema === WEB770_SCHEMA) return WEB770;
  if (usesRetainedWeb(op)) return WEB820;
  if (op?.schema === 'PHUB_TIMEWEB_CRITICAL_WEB_OPERATION_V1') return WEB_COMPATIBILITY;
  if (op?.schema === API8158_WEB_SCHEMA) return API8158_WEB_COMPATIBILITY;
  if (op?.schema === WEB712_SCHEMA) return WEB712_COMPATIBILITY;
  fail('IDENTITY');
}
export function criticalWebDirectories(op) {
  const compatibility = compatibilityFor(op);
  const suffix = op.schema === WEB820_DIRECT_SCHEMA ? '-after-828' : '';
  const transaction = `${ROOT}/backups/${op.candidateSha}-${op.publicationRunId}-1${suffix}-web`;
  return {
    transaction,
    backupDirectory:
      compatibility === WEB_COMPATIBILITY || usesRetainedWeb(op)
        ? transaction
        : compatibility === WEB712_COMPATIBILITY
          ? `${ROOT}/backups/${op.candidateSha}-${op.publicationRunId}-1-api-web`
          : `${ROOT}/backups/${op.controllerSha}-${op.controllerSourceCiRunId}-1-web`,
  };
}
export function validateCriticalWebPlanBinding(plan, op, operationSha256) {
  if (
    !HASH.test(operationSha256 ?? '') ||
    plan?.operationSha256 !== operationSha256 ||
    !equal(plan?.compatibility, compatibilityFor(op)) ||
    plan?.backup?.path !==
      `${criticalWebDirectories(op).backupDirectory}/${usesRetainedWeb(op) ? 'D2-verified.json' : 'database-backup-receipt.json'}`
  )
    fail('PLAN_BINDING');
  if (
    usesRetainedWeb(op) &&
    (plan.candidate?.image !== compatibilityFor(op).nextImage ||
      plan.backup.sha256 !== op.restoreSha256 ||
      plan.excluded !== op.backendSha256)
  )
    fail('PLAN_BINDING');
  if (op.schema === WEB712_SCHEMA) {
    const { backupDirectory } = criticalWebDirectories(op);
    if (
      plan.backup.operationPath !== `${backupDirectory}/backup-operation.json` ||
      plan.backup.operationSha256 !== op.backupOperationSha256 ||
      plan.backup.terminalPath !== `${backupDirectory}/${WEB712_FRESH_TERMINAL}` ||
      !HASH.test(plan.backup.terminalSha256 ?? '') ||
      !HASH.test(plan.backup.dumpSha256 ?? '') ||
      !equal(Object.keys(plan.backup.evidence ?? {}), WEB712_BACKUP_EVIDENCE) ||
      !Object.values(plan.backup.evidence).every((value) => HASH.test(value))
    )
      fail('PLAN_BINDING');
  }
}
export function validateWeb712RestoreBinding({ op, operationBytes, receipt, api, postgres, now }) {
  const backup = parseStrictJson(operationBytes);
  const completed = Date.parse(receipt?.completedAt);
  if (
    op.schema !== WEB712_SCHEMA ||
    op.backupOperationSha256 !== hash(operationBytes) ||
    backup.schema !== WEB712_BACKUP_SCHEMA ||
    backup.profile !== 'production' ||
    !equal(backup.target, op.target) ||
    !equal(backup.expectedApi, api) ||
    !equal(backup.expectedPostgres, postgres) ||
    !['id', 'image', 'releaseId'].every(
      (key) => backup.expectedWeb?.[key] === op.expectedWeb[key],
    ) ||
    backup.controllerSha !== op.controllerSha ||
    backup.controllerTree !== op.candidateTree ||
    backup.toolCommit !== op.controllerSha ||
    backup.candidateSha !== op.candidateSha ||
    backup.publicationRunId !== op.publicationRunId ||
    backup.releaseId !== `${op.candidateSha}-${op.publicationRunId}-1` ||
    receipt?.schema !== WEB712_RECEIPT_SCHEMA ||
    receipt.operationSha256 !== op.backupOperationSha256 ||
    receipt.baselineReleaseId !== op.expectedApi.releaseId ||
    receipt.freshDumpRestored !== false ||
    receipt.freshDumpIntegrityStatus !== 'PG16_TOC_PARSE_VERIFIED' ||
    receipt.restoreAdmissionPolicy !== WEB712_BACKUP_POLICY ||
    receipt.backupFile !== `${criticalWebDirectories(op).backupDirectory}/database.pgcustom` ||
    !HASH.test(receipt.backupSha256 ?? '') ||
    receipt.dumpLimitBytes !== WEB712_DUMP_LIMIT ||
    !Number.isSafeInteger(receipt.dumpBytes) ||
    receipt.dumpBytes <= 0 ||
    receipt.dumpBytes > WEB712_DUMP_LIMIT ||
    !(Date.parse(backup.expiresAt) >= Date.parse(op.expiresAt)) ||
    !Number.isFinite(completed) ||
    completed > now ||
    now - completed > 3600000
  )
    fail('BACKUP_INTEGRITY');
  return backup;
}

function web712DumpIdentity(path) {
  const info = secureUpgradePath(path, 0o600);
  if (!info.isFile() || info.nlink !== 1 || info.size <= 0 || info.size > WEB712_DUMP_LIMIT)
    fail('BACKUP_INTEGRITY');
  return Object.fromEntries(
    ['dev', 'ino', 'size', 'mtimeMs', 'ctimeMs'].map((key) => [key, info[key]]),
  );
}

function web712Evidence(directory, read) {
  return Object.fromEntries(
    WEB712_BACKUP_EVIDENCE.map((name) => [name, hash(read(`${directory}/${name}`))]),
  );
}

export function web712Backup(
  directory,
  api,
  op,
  {
    read = readUpgradeFile,
    readPostgres = () => inspect('postgres', 'phub-timeweb-beta-dependencies'),
    now = Date.now,
    runPython = execFileSync,
    readDumpIdentity = web712DumpIdentity,
    heldProof,
  } = {},
) {
  const path = `${directory}/database-backup-receipt.json`;
  const operationPath = `${directory}/backup-operation.json`;
  const terminalPath = `${directory}/${WEB712_FRESH_TERMINAL}`;
  const dumpPath = `${directory}/database.pgcustom`;
  const receiptBytes = read(path);
  const operationBytes = read(operationPath);
  const terminalBytes = read(terminalPath);
  const receipt = parseStrictJson(receiptBytes);
  const dumpIdentity = readDumpIdentity(dumpPath);
  const evidence = web712Evidence(directory, read);
  validateWeb712RestoreBinding({
    op,
    operationBytes,
    receipt,
    api,
    postgres: readPostgres(),
    now: now(),
  });
  const proof = {
    path,
    sha256: hash(receiptBytes),
    operationPath,
    operationSha256: hash(operationBytes),
    terminalPath,
    terminalSha256: hash(terminalBytes),
    dumpIdentity,
    dumpSha256: receipt.backupSha256,
    evidence,
  };
  if (dumpIdentity.size !== receipt.dumpBytes || (heldProof && !equal(proof, heldProof)))
    fail('BACKUP_DRIFT');
  // Verify full terminal custody before acquiring the Web lease. Once held, rebind the
  // same files and current database identity without requiring the shared lease to be absent.
  const program = `import importlib.util,sys,time
spec=importlib.util.spec_from_file_location('backup','${SOURCE}/scripts/control-timeweb-database-backup.py')
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
raw=sys.stdin.buffer.read();op=m.strict(raw)
m.validate_operation(op,time.time(),op['toolFileSha256'],allow_expired=True)
m.tool_custody(op)
m.attest_integrity_only_restore_message(op)
${heldProof ? '' : 'm.validate_fresh_terminal(op,raw)'}
pg=op['expectedPostgres']['id']
target=m.strict(m.source_query(m.SOURCE_CUTOVER_TARGET,pg))
ledger=m.ledger_bytes(m.source_query(m.SOURCE_LEDGER,pg))
rows=m.strict(ledger)
versioned=''.join(name+'\\t'+checksum+'\\n' for name,checksum in rows).encode('utf8')
if target!={**op['expectedDatabaseTarget'],'inRecovery':False} or m.digest(ledger)!=op['expectedLedgerSha256'] or m.digest(versioned)!='${GAME_INVITATIONS_0120.after}':
 raise ValueError('WEB712_DATABASE_DRIFT')
sys.stdout.write('WEB712_FRESH_DUMP_VERIFIED')`;
  let checked;
  try {
    checked = runPython('/usr/bin/python3', ['-I', '-S', '-B', '-c', program], {
      env: { PATH: '/usr/bin:/bin', HOME: '/root', LANG: 'C.UTF-8' },
      input: operationBytes,
      encoding: 'utf8',
      timeout: 120000,
      maxBuffer: 8192,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
  } catch {
    fail('BACKUP_INTEGRITY');
  }
  if (checked !== 'WEB712_FRESH_DUMP_VERIFIED') fail('BACKUP_INTEGRITY');
  if (
    !read(path).equals(receiptBytes) ||
    !read(operationPath).equals(operationBytes) ||
    !read(terminalPath).equals(terminalBytes) ||
    !equal(web712Evidence(directory, read), evidence) ||
    !equal(readDumpIdentity(dumpPath), dumpIdentity)
  )
    fail('BACKUP_DRIFT');
  return proof;
}

// Keep the closed Web route strict even when shared helpers default to the beta profile.
export function criticalWebBackup(directory, api, op) {
  if (usesRetainedWeb(op)) return backup820(directory, op);
  if (op.schema === WEB712_SCHEMA) return web712Backup(directory, api, op);
  const proof = backupProof(directory, api, 'production');
  if (compatibilityFor(op) === API8158_WEB_COMPATIBILITY) {
    const receipt = parseStrictJson(readUpgradeFile(proof.path));
    if (
      receipt.sourceLedgerSha256 !== API8158_WEB_COMPATIBILITY.ledgerSha256 ||
      receipt.restoredLedgerSha256 !== API8158_WEB_COMPATIBILITY.ledgerSha256
    )
      fail('BACKUP_LEDGER');
  }
  if (compatibilityFor(op) !== API8158_WEB_COMPATIBILITY) return proof;
  const operationPath = `${directory}/backup-operation.json`;
  const bytes = readUpgradeFile(operationPath);
  const backup = parseStrictJson(bytes);
  if (
    ![
      'PHUB_TIMEWEB_BACKUP_WEB_API8158_V1',
      'PHUB_TIMEWEB_BACKUP_WEB_API8158_DISK_NAMESPACE_V1',
    ].includes(backup.schema) ||
    backup.profile !== 'production' ||
    !equal(backup.expectedApi, api) ||
    backup.controllerSha !== op.controllerSha ||
    backup.toolCommit !== op.controllerSha ||
    backup.controllerTree !== op.candidateTree ||
    backup.controllerSourceCiRunId !== op.sourceCiRunId ||
    backup.releaseId !== `${op.controllerSha}-${op.sourceCiRunId}-1` ||
    backup.expectedLedgerSha256 !== API8158_WEB_COMPATIBILITY.ledgerSha256
  )
    fail('BACKUP_OPERATION');
  return { ...proof, operationPath, operationSha256: hash(bytes) };
}
export function criticalWebMonitoring(now = Date.now(), read = readUpgradeFile) {
  const provider = read(`${ROOT}/observability/timeweb-monitor-readback.json`);
  const alerts = read(`${ROOT}/observability/alert-test-readback.json`);
  const contract = parseStrictJson(
    read(`${SOURCE}/deploy/timeweb/api-web-observability.v1.json`, 0o644),
  );
  validateUpgradeMonitoring(
    parseStrictJson(provider),
    parseStrictJson(alerts),
    contract,
    new Date(now).toISOString(),
  );
  return { provider, alerts, providerSha256: hash(provider), alertSha256: hash(alerts) };
}

function attestWeb712Monitoring(read = readUpgradeFile) {
  if (
    hash(read(`${ROOT}/operator/web-712-direct-observation.txt`)) !==
    WEB712_MONITORING_MESSAGE_SHA256
  )
    fail('MONITORING_AUTHORITY');
}
// These are not build inputs: Web npm scripts/imports do not execute these controller/test files.
// The publisher YAML is excluded by .dockerignore; its test is not executed by the Web build.
// Everything else in COPY . . is frozen to the reviewed runtime tree, including all tests/deps.
export const WEB_CONTROLLER_FILES = new Set([
  'scripts/timeweb-critical-web.js',
  'scripts/timeweb-critical-web.test.ts',
  'scripts/rehearse-timeweb-standard-compose.js',
  'scripts/run-timeweb-standard-delivery.js',
  'scripts/control-timeweb-location-photo-acl.py',
  'scripts/control-timeweb-location-photo-acl.test.ts',
  'scripts/timeweb-adopt-manual-baseline.js',
  'scripts/timeweb-adopt-manual-baseline.d.ts',
  'scripts/timeweb-adopt-manual-baseline.test.ts',
  'scripts/timeweb-api-web-upgrade.js',
  'scripts/timeweb-api-worker-contract.d.ts',
  'docs/runbooks/timeweb-standard-delivery.md',
  '.github/workflows/publish-timeweb-amd64-images.yaml',
  'scripts/timeweb-amd64-publication-workflow.test.ts',
]);
function exact(value, keys) {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    !equal(Object.keys(value).sort(), [...keys].sort())
  )
    fail('FIELDS');
}
export function validateCriticalWebOperation(op, now) {
  exact(op, [
    'schema',
    'target',
    'component',
    'controllerSha',
    'controllerSourceCiRunId',
    'candidateSha',
    'candidateTree',
    'sourceCiRunId',
    'publicationRunId',
    'artifactId',
    'artifactDigest',
    'manifestSha256',
    'expectedApi',
    'expectedWeb',
    'expiresAt',
    'confirmation',
    ...(isPortable(op) ? ['operationId'] : []),
    ...(usesRetainedWeb(op) ? ['stagedWebId', 'restoreSha256', 'backendSha256'] : []),
    ...(op?.schema === WEB712_SCHEMA ? ['backupOperationSha256'] : []),
  ]);
  const compatibility = compatibilityFor(op);
  exact(op.target, ['hostname', 'serverId', 'projectId']);
  if (
    op.component !== 'web' ||
    !equal(op.target, { hostname: 'lk2.padlhub.su', serverId: 8886471, projectId: 262717 }) ||
    ![op.controllerSha, op.candidateSha, op.candidateTree].every(
      (v) => typeof v === 'string' && SHA.test(v),
    ) ||
    (!usesRetainedWeb(op) &&
      (op.candidateSha !== op.controllerSha || op.sourceCiRunId !== op.controllerSourceCiRunId)) ||
    ![op.sourceCiRunId, op.publicationRunId, op.artifactId].every(
      (v) => typeof v === 'string' && NUMBER.test(v),
    ) ||
    !DIGEST.test(op.artifactDigest ?? '') ||
    !HASH.test(op.manifestSha256 ?? '') ||
    (op.schema === WEB712_SCHEMA && !HASH.test(op.backupOperationSha256 ?? ''))
  )
    fail('IDENTITY');
  if (usesRetainedWeb(op)) verify820Request(op);
  for (const service of ['api', 'web']) {
    const previous = service === 'api' ? op.expectedApi : op.expectedWeb;
    exact(previous, ['id', 'image', 'releaseId']);
    if (
      !HASH.test(previous.id ?? '') ||
      !new RegExp(`^ghcr.io/z6v6e6r/phub-${service}@sha256:[a-f0-9]{64}$`).test(
        previous.image ?? '',
      ) ||
      !new RegExp(
        `^${service === 'api' ? (compatibility.apiSource ?? compatibility.baselineSource) : compatibility.baselineSource}-[1-9][0-9]*-1$`,
      ).test(previous.releaseId ?? '')
    )
      fail('BASELINE');
  }
  if (
    compatibility !== WEB_COMPATIBILITY &&
    (op.expectedApi.releaseId !== compatibility.apiReleaseId ||
      op.expectedApi.image !== compatibility.apiImage ||
      op.expectedWeb.image !== compatibility.webImage ||
      op.expectedWeb.releaseId !== compatibility.webReleaseId)
  )
    fail('BASELINE');
  const expiry = Date.parse(op.expiresAt);
  if (
    !Number.isFinite(expiry) ||
    new Date(expiry).toISOString() !== op.expiresAt ||
    (now !== undefined && (expiry - now < 1200000 || expiry - now > 3600000))
  )
    fail('EXPIRY');
  if (op.schema === WEB820_DIRECT_SCHEMA && op.operationId !== 'web-820-after-828')
    fail('OPERATION_ID');
  if (op.schema === WEB770_SCHEMA && op.operationId !== 'web-770-over-820') fail('OPERATION_ID');
  if (op.schema === WEB831_SCHEMA && op.operationId !== 'web-831-over-770') fail('OPERATION_ID');
  const confirmationPrefix =
    op.schema === WEB831_SCHEMA
      ? 'UPGRADE_WEB_831_OVER_770'
      : op.schema === WEB770_SCHEMA
        ? 'UPGRADE_WEB_770_OVER_820'
        : op.schema === WEB820_DIRECT_SCHEMA
          ? 'UPGRADE_WEB_820_AFTER_828_OVER_816'
          : compatibility === WEB820
            ? 'UPGRADE_WEB_820_OVER_816'
            : op.schema === WEB712_SCHEMA
              ? 'UPGRADE_WEB_712_DIRECT'
              : compatibility === WEB_COMPATIBILITY
                ? 'UPGRADE_WEB'
                : 'UPGRADE_API8158_WEB';
  if (
    op.confirmation !==
    `${confirmationPrefix}_${op.candidateSha.slice(0, 12).toUpperCase()}_FROM_${op.expectedWeb.image.split('@')[1].slice(-12).toUpperCase()}_KEEP_API_${(compatibility.apiSource ?? compatibility.baselineSource).slice(0, 12).toUpperCase()}`
  )
    fail('CONFIRMATION');
  return op;
}
// #832 main CI exposed a procfs race in a Linux-only test. Bind the exact
// corrected test blob without allowing changes to the backup implementation.
const backupTest831 = 'scripts/test-timeweb-database-backup.py';
const backupTestBlob831 = 'fbbf18ec7a55d3c5ff19c4ee7ffdda54dabd648c';

export function validate831TestBlob(path, metadata) {
  if (path === backupTest831 && metadata !== '100644 blob ' + backupTestBlob831)
    fail('BACKUP_TEST_BLOB');
}

export function validateWebControllerDelta(
  entries,
  op = { schema: 'PHUB_TIMEWEB_CRITICAL_WEB_OPERATION_V1' },
) {
  const compatibility = compatibilityFor(op);
  if (usesRetainedWeb(op)) {
    const paths = new Map([
      ['scripts/timeweb-critical-web.js', 'M'],
      ['scripts/timeweb-critical-web.test.ts', 'M'],
      ['scripts/timeweb-web-820.js', 'A'],
      ['docs/runbooks/timeweb-standard-delivery.md', 'M'],
    ]);
    if (op.schema === WEB831_SCHEMA) paths.set(backupTest831, 'M');
    if (isPortable(op)) {
      paths.set('scripts/timeweb-api-web-upgrade.js', 'M');
      paths.set('scripts/timeweb-web-820.js', 'M');
      paths.set('scripts/timeweb-web-820-runtime.py', 'M');
    }
    for (const entry of entries) {
      if (!paths.has(entry.path) || paths.get(entry.path) !== entry.status) fail('SOURCE_DELTA');
      paths.delete(entry.path);
    }
    if (paths.size) fail('SOURCE_DELTA');
    return;
  }
  if (compatibility !== WEB_COMPATIBILITY) {
    const paths =
      compatibility === WEB712_COMPATIBILITY
        ? WEB712_CONTROLLER_FILES
        : API8158_WEB_CONTROLLER_FILES;
    if (
      entries.length !== paths.size ||
      new Set(entries.map((v) => v.path)).size !== entries.length ||
      !entries.every((v) => v.status === 'M' && paths.has(v.path))
    )
      fail('SOURCE_DELTA');
    return;
  }
  if (!entries.every((v) => ['A', 'M'].includes(v.status) && WEB_CONTROLLER_FILES.has(v.path)))
    fail('SOURCE_DELTA');
}

export function attestWeb712BackupScope(op, { runGit = git, readService = inspect } = {}) {
  if (
    op?.schema !== WEB712_BACKUP_SCHEMA ||
    op.candidateSha !== op.controllerSha ||
    !SHA.test(op.candidateSha ?? '') ||
    runGit(['rev-parse', 'HEAD']) !== op.controllerSha ||
    runGit(['rev-parse', 'HEAD^{tree}']) !== op.controllerTree ||
    runGit(['status', '--porcelain', '--untracked-files=all']) !== ''
  )
    fail('BACKUP_SOURCE');
  validateCriticalWebSource(
    { schema: WEB712_SCHEMA, candidateSha: op.candidateSha, candidateTree: op.controllerTree },
    runGit,
  );
  for (const [service, expected, image] of [
    ['api', op.expectedApi, WEB712_COMPATIBILITY.apiImage],
    ['web', op.expectedWeb, WEB712_COMPATIBILITY.webImage],
  ]) {
    const current = readService(service);
    if (
      !equal(current, expected) ||
      current.image !== image ||
      current.releaseId !== WEB712_PREVIOUS_RELEASE
    )
      fail('BACKUP_BASELINE');
  }
  return 'APP_ONLY_BACKUP_SCOPE_VERIFIED';
}
// #821 is already in main. It changed only station support and its documentation.
// Pin the full source tree instead of admitting any API path into the controller delta.
export function web820ControllerBase(controller, runGit) {
  const base = 'ec31c27ba249d05f94a3f9646c0df5e2e5e9c95d';
  if (runGit(['rev-parse', base + '^{tree}']) !== '2a1e56d161ba0ea93d119c1fdaea3f00b983df1d')
    fail('CONTROLLER_BASE');
  runGit(['merge-base', '--is-ancestor', WEB820.runtimeSource, base]);
  runGit(['merge-base', '--is-ancestor', base, controller]);
  return base;
}

export function validateCriticalWebSource(op, runGit = git) {
  const compatibility = compatibilityFor(op);
  const controller = usesRetainedWeb(op) ? op.controllerSha : op.candidateSha;
  if (usesRetainedWeb(op)) verify820Request(op);
  if (
    runGit(['rev-parse', `${op.candidateSha}^{tree}`]) !== op.candidateTree ||
    runGit(['rev-parse', `${compatibility.baselineSource}^{tree}`]) !==
      compatibility.baselineTree ||
    runGit(['rev-parse', `${compatibility.runtimeSource}^{tree}`]) !== compatibility.runtimeTree
  )
    fail('SOURCE_TREE');
  runGit([
    'merge-base',
    '--is-ancestor',
    compatibility.baselineSource,
    compatibility.runtimeSource,
  ]);
  runGit(['merge-base', '--is-ancestor', compatibility.runtimeSource, controller]);
  // git() trims output, so use a newline-safe raw representation for the exact review fixture.
  const raw = runGit([
    'diff',
    '--raw',
    '--no-abbrev',
    '--no-renames',
    '-z',
    compatibility.baselineSource,
    compatibility.runtimeSource,
  ]);
  if (hash(raw) !== compatibility.runtimeDeltaSha256) fail('RUNTIME_PROOF');
  const base =
    op.schema === WEB820_DIRECT_SCHEMA
      ? web820ControllerBase(controller, runGit)
      : compatibility.runtimeSource;
  const parts = runGit(['diff', '--no-renames', '--name-status', '-z', base, controller])
    .split('\0')
    .filter(Boolean);
  if (parts.length % 2) fail('SOURCE_DELTA');
  validateWebControllerDelta(
    Array.from({ length: parts.length / 2 }, (_, i) => ({
      status: parts[2 * i],
      path: parts[2 * i + 1],
    })),
    op,
  );
  for (let i = 1; i < parts.length; i += 2) {
    const entry = runGit(['ls-tree', controller, '--', parts[i]]).split('\t');
    if (entry.length !== 2 || !/^100644 blob [a-f0-9]{40}$/.test(entry[0]) || entry[1] !== parts[i])
      fail('CONTROLLER_FILE_MODE');
    if (op.schema === WEB831_SCHEMA) validate831TestBlob(entry[1], entry[0]);
  }
}
export function validateCriticalWebRequestStat(info, owner = 0) {
  if (
    !info.isFile() ||
    info.isSymbolicLink() ||
    info.uid !== owner ||
    info.gid !== owner ||
    info.nlink !== 1 ||
    (info.mode & 0o777) !== 0o600 ||
    info.size <= 0 ||
    info.size > 65536
  )
    fail('REQUEST_PATH');
}
export function requestBytes(path) {
  secureUpgradePath(dirname(path));
  const before = lstatSync(path);
  validateCriticalWebRequestStat(before);
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const opened = fstatSync(fd);
    validateCriticalWebRequestStat(opened);
    if (
      ['dev', 'ino', 'uid', 'gid', 'mode', 'nlink', 'size', 'mtimeMs', 'ctimeMs'].some(
        (k) => before[k] !== opened[k],
      )
    )
      fail('REQUEST_RACE');
    const bytes = readFileSync(fd);
    const after = fstatSync(fd);
    if (['dev', 'ino', 'size', 'mtimeMs', 'ctimeMs', 'nlink'].some((k) => opened[k] !== after[k]))
      fail('REQUEST_RACE');
    return bytes;
  } finally {
    closeSync(fd);
  }
}
export async function ci(id, sha) {
  const run = await githubPublic(`actions/runs/${id}`);
  const jobs = await githubPublic(`actions/runs/${id}/attempts/1/jobs?per_page=100`);
  if (jobs.total_count !== jobs.jobs?.length) fail('SOURCE_JOBS');
  verifySourceCi(run, jobs.jobs, sha);
}
export function assertCriticalWebMain(op, runGit = git) {
  const mainRef = 'refs/heads/main';
  const remote = 'https://github.com/Z6v6e6r/lk2.git';
  const args = [
    WEB712_SCHEMA,
    WEB820_SCHEMA,
    WEB820_DIRECT_SCHEMA,
    WEB770_SCHEMA,
    WEB831_SCHEMA,
  ].includes(op.schema)
    ? ['-C', '/', '-c', 'protocol.https.allow=always', '-c', 'http.followRedirects=false']
    : [];
  const response = runGit([...args, 'ls-remote', remote, mainRef]);
  if (
    [WEB712_SCHEMA, WEB820_SCHEMA, WEB820_DIRECT_SCHEMA, WEB770_SCHEMA, WEB831_SCHEMA].includes(
      op.schema,
    )
      ? response !== `${usesRetainedWeb(op) ? op.controllerSha : op.candidateSha}\t${mainRef}`
      : response.split(/\s/)[0] !== op.candidateSha
  )
    fail('MAIN_DRIFT');
}
// Stopping and starting the same retained Docker container changes StartedAt.
export function attest820Previous(actual, previous, restored) {
  if (equal(actual, previous)) return;
  if (
    !restored ||
    !(Date.parse(actual.startedAt) > Date.parse(previous.startedAt)) ||
    !equal(actual, { ...previous, startedAt: actual.startedAt })
  )
    fail('PREPARATION_DRIFT');
}

export async function runCriticalWebTransition(ops, mode, phase) {
  if (mode === 'reconcile') {
    if (!['SUCCESS', 'ROLLED_BACK', 'ABORTED'].includes(phase)) fail('RECONCILE_PHASE');
    await (phase === 'SUCCESS'
      ? ops.attestCandidate()
      : ops.attestPrevious(phase === 'ROLLED_BACK'));
    await ops.attestBackend();
    await ops.journal('RECONCILED', phase);
    await ops.unlock();
    return 'RECONCILED';
  }
  if (mode === 'recover') {
    if (['PREPARED', 'PREPARATION_FAILED'].includes(phase)) {
      await ops.attestPrevious();
      await ops.attestBackend();
      await ops.journal('ABORTED');
      return 'ABORTED';
    }
    if (!['ACTIVATING', 'OBSERVING', 'ROLLBACK_INTENT', 'ROLLBACK_FAILED'].includes(phase))
      fail('RECOVERY_PHASE');
    await ops.journal('ROLLBACK_INTENT');
    try {
      await ops.rollback();
      await ops.attestPrevious(true);
      await ops.attestBackend();
      await ops.journal('ROLLED_BACK');
    } catch (rollbackError) {
      await ops.journal('ROLLBACK_FAILED', undefined, rollbackError);
      fail('ROLLBACK_UNPROVEN');
    }
    return 'ROLLED_BACK';
  }
  if (mode !== 'deploy' || phase !== 'PREPARED') fail('DEPLOY_PHASE');
  let activated = false;
  try {
    await ops.attestPrevious();
    await ops.preflight();
    await ops.pull();
    await ops.artifactSmoke();
    await ops.authorizeActivation();
    await ops.journal('ACTIVATING');
    await ops.activate(() => {
      activated = true;
    });
    await ops.journal('OBSERVING');
    await ops.observe();
    await ops.attestCandidate();
    await ops.attestBackend();
    await ops.journal('SUCCESS');
  } catch (error) {
    if (!activated) {
      await ops.journal('PREPARATION_FAILED', undefined, error);
      throw error;
    }
    try {
      await ops.journal('ROLLBACK_INTENT', undefined, error);
      await ops.rollback();
      await ops.attestPrevious(true);
      await ops.attestBackend();
      await ops.journal('ROLLED_BACK');
    } catch (rollbackError) {
      await ops.journal('ROLLBACK_FAILED', undefined, rollbackError);
      fail('ROLLBACK_UNPROVEN');
    }
    throw error;
  }
  // An unlock/fsync failure after durable SUCCESS is reconciled; it must never trigger an extra up.
  await ops.unlock();
  return 'SUCCESS';
}
export async function observeCriticalWeb(ops, strictLatency = false) {
  const startedAt = ops.now();
  const samples = [];
  for (let round = 0; round < 61; round++) {
    await ops.attest();
    const row = { observedAt: new Date(ops.now()).toISOString() };
    for (const service of ['api', 'web']) {
      for (const access of ['private', 'public']) {
        const value = await ops.probe(service, access === 'public');
        if (!Number.isFinite(value) || value < 0) fail('PROBE_LATENCY');
        row[`${service}_${access}`] = value;
      }
    }
    samples.push(row);
    if (round < 60) await ops.sleep(15000);
  }
  await ops.attest();
  if (ops.now() - startedAt < 900000) fail('OBSERVATION_WINDOW');
  for (const service of ['api', 'web'])
    for (const access of ['private', 'public']) {
      const values = samples.map((v) => v[`${service}_${access}`]).sort((a, b) => a - b);
      const limit = service === 'api' ? 1500 : 1000;
      const p95 = values[Math.ceil(values.length * 0.95) - 1];
      if (strictLatency ? p95 >= limit : p95 > limit) fail('LATENCY_THRESHOLD');
    }
  return {
    schema: 'PHUB_TIMEWEB_CRITICAL_WEB_OBSERVATION_V1',
    startedAt: new Date(startedAt).toISOString(),
    completedAt: new Date(ops.now()).toISOString(),
    samples,
  };
}
export function validateCriticalWebReceipt(
  receipt,
  planSha256,
  operationSha256,
  readEvidence,
  direct = false,
) {
  const required = [
    'schema',
    'status',
    'planSha256',
    'operationSha256',
    'observedAt',
    'userOutcome',
    ...(direct ? Object.keys(DIRECT_MONITORING_STATUS) : []),
  ];
  const optional = [
    'observationSha256',
    ...(direct ? [] : ['providerSha256', 'alertSha256']),
    'reconciledStatus',
    'reconciledAt',
  ];
  if (
    !receipt ||
    typeof receipt !== 'object' ||
    Array.isArray(receipt) ||
    required.some((k) => !Object.hasOwn(receipt, k)) ||
    Object.keys(receipt).some((k) => ![...required, ...optional].includes(k)) ||
    receipt.schema !== 'PHUB_TIMEWEB_CRITICAL_WEB_RECEIPT_V1' ||
    receipt.planSha256 !== planSha256 ||
    receipt.operationSha256 !== operationSha256 ||
    ![
      'PREPARED',
      'ACTIVATING',
      'OBSERVING',
      'SUCCESS',
      'PREPARATION_FAILED',
      'ROLLBACK_INTENT',
      'ROLLED_BACK',
      'ROLLBACK_FAILED',
      'ABORTED',
      'RECONCILED',
    ].includes(receipt.status) ||
    !Number.isFinite(Date.parse(receipt.observedAt)) ||
    new Date(Date.parse(receipt.observedAt)).toISOString() !== receipt.observedAt ||
    (direct &&
      Object.entries(DIRECT_MONITORING_STATUS).some(([key, value]) => receipt[key] !== value)) ||
    receipt.userOutcome !== 'requires-product-feedback'
  )
    fail('RECEIPT');
  for (const field of ['observationSha256', 'providerSha256', 'alertSha256'])
    if (receipt[field] !== undefined && !HASH.test(receipt[field])) fail('RECEIPT');
  if (
    receipt.status === 'RECONCILED' &&
    (!['SUCCESS', 'ROLLED_BACK', 'ABORTED'].includes(receipt.reconciledStatus) ||
      !Number.isFinite(Date.parse(receipt.reconciledAt)) ||
      new Date(Date.parse(receipt.reconciledAt)).toISOString() !== receipt.reconciledAt)
  )
    fail('RECEIPT');
  if (
    receipt.status !== 'RECONCILED' &&
    (receipt.reconciledStatus !== undefined || receipt.reconciledAt !== undefined)
  )
    fail('RECEIPT');
  if (receipt.status === 'SUCCESS' || receipt.reconciledStatus === 'SUCCESS')
    validateCriticalWebSuccessEvidence(receipt, readEvidence, direct);
}
export function validateCriticalWebSuccessEvidence(receipt, readEvidence, direct = false) {
  for (const [field, name] of [
    ['observationSha256', 'observation.json'],
    ...(direct
      ? []
      : [
          ['providerSha256', 'provider-final.json'],
          ['alertSha256', 'alerts-final.json'],
        ]),
  ]) {
    if (!HASH.test(receipt[field] ?? '') || hash(readEvidence(name)) !== receipt[field])
      fail('SUCCESS_EVIDENCE');
  }
}
export function validateCriticalWebRecoveryImages(rows, plan) {
  if (rows.length > 1) fail('WEB_AMBIGUOUS');
  if (!rows.length) return;
  const v = rows[0];
  if (
    ![plan.candidate, plan.previous.web].some(
      (expected) =>
        v.Config.Image === expected.image &&
        v.Config.Labels['phub.release-id'] === expected.releaseId,
    )
  )
    fail('WEB_UNKNOWN');
}
function webForRecovery(plan) {
  const ids = docker([
    'ps',
    '-aq',
    '--filter',
    'label=com.docker.compose.project=phub-timeweb-beta',
    '--filter',
    'label=com.docker.compose.service=web',
  ])
    .trim()
    .split('\n')
    .filter(Boolean);
  validateCriticalWebRecoveryImages(
    ids.map((id) => JSON.parse(docker(['inspect', id]))[0]),
    plan,
  );
}

export function removeLock(pointer) {
  if (!readUpgradeFile(LOCK).equals(pointer)) fail('LOCK_DRIFT');
  unlinkSync(LOCK);
  const fd = openSync(dirname(LOCK), 'r');
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}
// Pin each successful predecessor independently. Its receipt seals the plan,
// operation and installed Web observation, including the unchanged backend.
function predecessorFor(schema) {
  if (schema === WEB831_SCHEMA)
    return {
      target: WEB831,
      suffix: '-web',
      schema: WEB770_SCHEMA,
      operation: 'web-770-over-820',
      controller: '799f9cd16a01a2465157214ac3d77d8c44f4fc49',
      receipt: '4216064228c246eb49d561a9efa261011036163e5635060b7be16363e5fe7828',
    };
  if (schema === WEB770_SCHEMA)
    return {
      target: WEB770,
      suffix: '-after-828-web',
      schema: WEB820_DIRECT_SCHEMA,
      operation: 'web-820-after-828',
      controller: 'ab7a3b1b4973e626f3e86e9fa8059b6b8ba2284e',
      receipt: '71ed00e4e4afad32dab5c557a5a479a3cc486d3c99536db20744353b2b5fdd2d',
    };
  fail('PREDECESSOR_INPUT');
}
export function validate770Attempt(op, decision, previous, plan, observation) {
  const pin = predecessorFor(op.schema);
  const installed = observation.installedWeb;
  if (
    previous.schema !== pin.schema ||
    previous.operationId !== pin.operation ||
    previous.controllerSha !== pin.controller ||
    previous.stagedWebId !== op.expectedWeb.id ||
    previous.expectedApi.id !== op.expectedApi.id ||
    previous.backendSha256 !== op.backendSha256 ||
    previous.expectedWeb.id === op.stagedWebId ||
    installed.id !== op.expectedWeb.id ||
    installed.image !== pin.target.webImage ||
    installed.releaseId !== pin.target.webReleaseId ||
    installed.revision !== pin.target.baselineSource ||
    installed.restarts !== 0 ||
    previous.restoreSha256 === op.restoreSha256 ||
    decision.ownerMessageSha256 === plan.directDecision.ownerMessageSha256 ||
    !(Date.parse(decision.receivedAt) > Date.parse(observation.completedAt))
  )
    fail('PREDECESSOR_INPUT');
}
export function validate770Baseline(prior, current) {
  if (
    !equal(prior.installedWeb, current.web) ||
    !equal(prior.plan.previous.api, current.api) ||
    !equal(prior.plan.secrets, current.secrets) ||
    prior.plan.composeSha256 !== current.composeSha256
  )
    fail('PREDECESSOR_DRIFT');
}
function verify770Predecessor(op, decision, read) {
  const pin = predecessorFor(op.schema);
  const priorPath = `${ROOT}/backups/${pin.target.webReleaseId}${pin.suffix}`;
  const prior = (name) => read(priorPath + '/' + name, 0o600, 4 * 1024 * 1024, false);
  const bytes = prior('rollout-receipt.json');
  if (hash(bytes) !== pin.receipt) fail('PREDECESSOR_RECEIPT');
  const receipt = parseStrictJson(bytes);
  const operation = prior('operation.json');
  const plan = prior('plan.json');
  const observation = prior('observation.json');
  validateCriticalWebReceipt(receipt, hash(plan), hash(operation), () => observation, true);
  if (receipt.status !== 'SUCCESS') fail('PREDECESSOR');
  const previous = validateCriticalWebOperation(parseStrictJson(operation));
  const evidence = parseStrictJson(observation);
  const previousPlan = parseStrictJson(plan);
  validate770Attempt(op, decision, previous, previousPlan, evidence);
  const dir = criticalWebDirectories(op).transaction;
  const current = (name) => read(dir + '/' + name, 0o600, 4 * 1024 * 1024, false);
  validate820Capture(
    op,
    receipt.observedAt,
    previous.restoreSha256,
    prior('D2-verified.json'),
    current('D1.json'),
    current('D2-verified.json'),
    Number(current('started')),
  );
  return { installedWeb: evidence.installedWeb, plan: previousPlan };
}
export function verify820Predecessor(op, decision, read = readUpgradeFile) {
  if (op.schema === WEB770_SCHEMA || op.schema === WEB831_SCHEMA)
    return verify770Predecessor(op, decision, read);
  const path = criticalWebDirectories({ ...op, schema: WEB820_SCHEMA }).transaction;
  const priorFile = (name) => read(path + '/' + name, 0o600, 4 * 1024 * 1024, false);
  const bytes = priorFile('rollout-receipt.json');
  if (hash(bytes) !== 'a81213635a399f102324ba55d942fa1e6ea83b51d660653daa93cb033a4a6a00')
    fail('PREDECESSOR_RECEIPT');
  const receipt = parseStrictJson(bytes);
  const old = priorFile('operation.json');
  validate820Attempt(op, decision, receipt, old, priorFile('plan.json'));
  const prior = parseStrictJson(old);
  const stopped = JSON.parse(docker(['inspect', '--type', 'container', prior.stagedWebId]));
  verify820Stopped(prior.stagedWebId, stopped);
  const dir = criticalWebDirectories(op).transaction;
  const current = (name) => read(dir + '/' + name, 0o600, 4 * 1024 * 1024, false);
  validate820Capture(
    op,
    receipt.reconciledAt,
    prior.restoreSha256,
    priorFile('D2-verified.json'),
    current('D1.json'),
    current('D2-verified.json'),
    Number(current('started')),
  );
}

export function verify820Stopped(id, rows) {
  const [row] = rows;
  if (
    rows.length !== 1 ||
    row.Id !== id ||
    row.Name !== '/phub-web-820' ||
    row.State.Status !== 'exited' ||
    row.State.Running !== false ||
    row.Config.Image !== WEB820.nextImage ||
    row.Config.Labels['org.opencontainers.image.revision'] !== WEB820.runtimeSource
  )
    fail('PREDECESSOR_WEB');
}

export function validate820Capture(
  op,
  reconciledAt,
  previousHash,
  previousBytes,
  d1Bytes,
  d2Bytes,
  started,
) {
  const prior = parseStrictJson(previousBytes);
  const d1 = parseStrictJson(d1Bytes);
  const d2 = parseStrictJson(d2Bytes);
  if (
    hash(previousBytes) !== previousHash ||
    hash(d2Bytes) !== op.restoreSha256 ||
    hash(d1Bytes) !== d2.d1 ||
    !Number.isSafeInteger(started) ||
    !(started * 1000 > Date.parse(reconciledAt)) ||
    d1.started !== started ||
    d1.release !== op.controllerSha ||
    d1.staged !== op.stagedWebId ||
    !HASH.test(d1.dump ?? '') ||
    !HASH.test(d1.seal ?? '') ||
    d1.dump !== d2.dump ||
    d1.seal !== d2.seal ||
    d1.dump === prior.dump ||
    d1.seal === prior.seal
  )
    fail('CAPTURE');
}

export function validate820Attempt(op, decision, receipt, operationBytes, planBytes) {
  if (
    receipt.status !== 'RECONCILED' ||
    receipt.reconciledStatus !== 'ROLLED_BACK' ||
    hash(operationBytes) !== receipt.operationSha256 ||
    hash(planBytes) !== receipt.planSha256
  )
    fail('PREDECESSOR');
  const prior = parseStrictJson(operationBytes);
  const plan = parseStrictJson(planBytes);
  if (
    plan.operationSha256 !== receipt.operationSha256 ||
    prior.stagedWebId === op.stagedWebId ||
    prior.restoreSha256 === op.restoreSha256 ||
    prior.controllerSha === op.controllerSha ||
    prior.expectedWeb.id !== op.expectedWeb.id ||
    prior.expectedApi.id !== op.expectedApi.id ||
    prior.backendSha256 !== op.backendSha256 ||
    !(Date.parse(decision.receivedAt) > Date.parse(receipt.reconciledAt)) ||
    decision.ownerMessageSha256 === plan.directDecision.ownerMessageSha256
  )
    fail('PREDECESSOR_INPUT');
}

export function record820Failure(transaction, planSha256, status, step, error, write = durable) {
  if (!['PREPARATION_FAILED', 'ROLLBACK_INTENT', 'ROLLBACK_FAILED'].includes(status)) return;

  // A diagnostic write must never prevent the mandatory rollback.
  try {
    write(
      `${transaction}/failure-${status}.json`,
      JSON.stringify({
        planSha256,
        status,
        ...diagnostic820(step, error),
        at: new Date().toISOString(),
      }) + '\n',
      true,
    );
  } catch {
    /* The existing receipt and lock remain authoritative. */
  }
}

export async function runCriticalWeb(mode, requestPath) {
  if (
    !['deploy', 'recover', 'reconcile'].includes(mode) ||
    ![REQUEST, REQUEST820, REQUEST770, REQUEST831].includes(requestPath) ||
    process.getuid?.() !== 0 ||
    resolve(dirname(fileURLToPath(import.meta.url)), '..') !== SOURCE
  )
    fail('ENTRY');
  secureUpgradePath(SOURCE);
  secureUpgradePath(`${SOURCE}/.git`);
  for (const path of [
    'node_modules/typescript/lib/typescript.js',
    'node_modules/postcss/lib/postcss.js',
  ])
    secureUpgradePath(`${SOURCE}/${path}`);
  for (const path of git(['ls-files', '-z']).split('\0').filter(Boolean))
    secureUpgradePath(`${SOURCE}/${path}`);
  let pointer, transaction, opBytes;
  if (mode === 'deploy') opBytes = requestBytes(requestPath);
  else {
    pointer = readUpgradeFile(LOCK);
    const lock = parseStrictJson(pointer);
    exact(lock, ['schema', 'planPath', 'planSha256']);
    if (
      lock.schema !== 'PHUB_TIMEWEB_CRITICAL_WEB_LOCK_V1' ||
      !HASH.test(lock.planSha256 ?? '') ||
      !new RegExp(
        `^${ROOT}/backups/[a-f0-9]{40}-[1-9][0-9]*-1(?:-after-828)?-web/plan\\.json$`,
      ).test(lock.planPath ?? '')
    )
      fail('LOCK');
    transaction = dirname(lock.planPath);
    secureUpgradePath(transaction, 0o700);
    opBytes = readUpgradeFile(`${transaction}/operation.json`);
    if (hash(readUpgradeFile(lock.planPath)) !== lock.planSha256) fail('PLAN_DIGEST');
  }
  const op = validateCriticalWebOperation(
    parseStrictJson(opBytes),
    mode === 'deploy' ? Date.now() : undefined,
  );
  const compatibility = compatibilityFor(op);
  const chained = op.schema === WEB770_SCHEMA || op.schema === WEB831_SCHEMA;
  const portable = isPortable(op);
  if (
    requestPath !==
    (op.schema === WEB831_SCHEMA
      ? REQUEST831
      : chained
        ? REQUEST770
        : portable
          ? REQUEST820
          : REQUEST)
  )
    fail('ENTRY');
  const legacyDirect = op.schema === WEB712_SCHEMA;
  const direct = legacyDirect || portable;
  if (
    portable !== (process.execPath === `${SOURCE}/node_modules/.web-820-node`) ||
    (portable &&
      (process.version !== 'v22.24.0' || process.platform !== 'linux' || process.arch !== 'x64'))
  )
    fail('RUNTIME');
  const readDecision = () =>
    attest820Approval(
      parseStrictJson(
        requestBytes(chained ? `${ROOT}/operator/${op.operationId}-direct.json` : DECISION820),
      ),
      opBytes,
      op,
      requestBytes(
        chained
          ? `${ROOT}/operator/${op.operationId}-owner.txt`
          : `${ROOT}/operator/web-820-after-828-owner.txt`,
      ),
      Date.now(),
    );
  // Recovery is authorized by the immutable plan under the existing lock, never by
  // a fresh deploy decision. An expired or revoked decision must not strand rollback.
  const config = portable
    ? mode === 'deploy'
      ? readDecision()
      : null
    : parseStrictJson(readUpgradeFile(CONFIG));
  const monitoring = portable
    ? () => {
        if (
          !equal(readDecision(), config) ||
          !requestBytes(requestPath).equals(opBytes) ||
          Date.now() >= Date.parse(op.expiresAt)
        )
          fail('DIRECT_AUTHORITY');
      }
    : legacyDirect
      ? attestWeb712Monitoring
      : criticalWebMonitoring;
  const snapshotSecrets = portable ? restored820Files : secrets;
  const composeDigest = () =>
    hash(
      readUpgradeFile(
        COMPOSE,
        portable && (secureUpgradePath(COMPOSE).mode & 0o777) === 0o600 ? 0o600 : 0o644,
      ),
    );
  if (
    (!portable &&
      (config.schema !== 1 ||
        config.enabled !== true ||
        !config.owner ||
        config.controllerSha !== op.controllerSha)) ||
    git(['rev-parse', 'HEAD']) !== op.controllerSha ||
    git(['status', '--porcelain', '--untracked-files=no']) !== ''
  )
    fail('CONTROLLER');
  validateCriticalWebSource(op);
  const retained = usesRetainedWeb(op) ? web820Host(op) : null;
  const serviceState = retained?.inspect ?? inspect;
  const attestPredecessor = () => {
    if (!portable) return;
    const prior = verify820Predecessor(op, config);
    if (chained)
      validate770Baseline(prior, {
        web: serviceState('web'),
        api: serviceState('api'),
        secrets: snapshotSecrets(),
        composeSha256: composeDigest(),
      });
  };
  const otherServices = retained?.backend ?? excluded;
  const id = `${op.candidateSha}-${op.publicationRunId}-1`;
  const directory = `${ROOT}/releases/${id}`;
  const { transaction: expectedTransaction, backupDirectory } = criticalWebDirectories(op);
  if (transaction && transaction !== expectedTransaction) fail('TRANSACTION');
  transaction = expectedTransaction;
  secureUpgradePath(transaction, 0o700);
  if (backupDirectory !== transaction) secureUpgradePath(backupDirectory, 0o700);
  const planPath = `${transaction}/plan.json`,
    receiptPath = `${transaction}/rollout-receipt.json`;
  const readEvidence = (name) => readUpgradeFile(`${transaction}/${name}`);
  let plan, phase;
  if (mode === 'deploy') {
    if (existsSync(LOCK) || existsSync(planPath) || existsSync(receiptPath)) fail('UNRECONCILED');
    attestPredecessor();
    if (retained) await ci(op.controllerSourceCiRunId, op.controllerSha);
    await ci(op.sourceCiRunId, op.candidateSha);
    assertCriticalWebMain(op);
    const manifest = await candidateAuthority(op, directory);
    const baseline = retained ? null : readInstalledApiBaseline(op.expectedApi.releaseId);
    if (retained) retained.preflight();
    const api = serviceState('api'),
      web = serviceState('web');
    for (const [actual, expected] of [
      [api, op.expectedApi],
      [web, op.expectedWeb],
    ]) {
      if (
        actual.id !== expected.id ||
        actual.image !== expected.image ||
        actual.releaseId !== expected.releaseId ||
        actual.restarts !== 0
      )
        fail('BASELINE_DRIFT');
    }
    if (
      !retained &&
      (baseline.values.PHUB_MIGRATOR_ENABLED !== 'false' ||
        api.image !== `ghcr.io/z6v6e6r/phub-api@${baseline.values.API_IMAGE_DIGEST}`)
    )
      fail('BASELINE_ENV');
    const image = manifest.images.find((v) => v.component === 'web');
    plan = {
      schema: 'PHUB_TIMEWEB_CRITICAL_WEB_PLAN_V1',
      operationSha256: hash(opBytes),
      owner: config.owner,
      ...(portable ? { directDecision: config } : {}),
      compatibility,
      manifestSha256: op.manifestSha256,
      artifactDigest: op.artifactDigest,
      candidate: { image: `${image.repository}@${image.digest}`, releaseId: id },
      previous: { api, web },
      baseline: retained ? null : { path: baseline.path, sha256: hash(baseline.bytes) },
      secrets: snapshotSecrets(),
      excluded: otherServices(),
      composeSha256: composeDigest(),
      backup: criticalWebBackup(backupDirectory, api, op),
    };
    validateCriticalWebPlanBinding(plan, op, hash(opBytes));
    monitoring();
    imagePresent(web.image, compatibility.baselineSource);
    durable(`${transaction}/operation.json`, opBytes, true);
    durable(planPath, JSON.stringify(plan) + '\n', true);
    pointer = Buffer.from(
      JSON.stringify({
        schema: 'PHUB_TIMEWEB_CRITICAL_WEB_LOCK_V1',
        planPath,
        planSha256: hash(readUpgradeFile(planPath)),
      }) + '\n',
    );
    durable(LOCK, pointer, true);
    phase = 'PREPARED';
  } else {
    plan = parseStrictJson(readUpgradeFile(planPath));
    if (portable && verify820Decision(plan.directDecision, opBytes, op).owner !== plan.owner)
      fail('DECISION');
    validateCriticalWebPlanBinding(plan, op, hash(opBytes));
    if (
      plan.schema !== 'PHUB_TIMEWEB_CRITICAL_WEB_PLAN_V1' ||
      plan.operationSha256 !== hash(opBytes) ||
      !equal(plan.compatibility, compatibility) ||
      plan.manifestSha256 !== op.manifestSha256 ||
      plan.artifactDigest !== op.artifactDigest ||
      plan.candidate.releaseId !== id ||
      !/^ghcr.io\/z6v6e6r\/phub-web@sha256:[a-f0-9]{64}$/.test(plan.candidate.image) ||
      ![plan.previous.api, plan.previous.web].every((v, i) =>
        ['id', 'image', 'releaseId'].every((k) => v[k] === [op.expectedApi, op.expectedWeb][i][k]),
      )
    )
      fail('PLAN');
    if (existsSync(receiptPath)) {
      const receipt = parseStrictJson(readUpgradeFile(receiptPath));
      validateCriticalWebReceipt(
        receipt,
        hash(readUpgradeFile(planPath)),
        hash(opBytes),
        readEvidence,
        direct,
      );
      phase = receipt.status === 'RECONCILED' ? receipt.reconciledStatus : receipt.status;
      if (phase === 'SUCCESS') validateCriticalWebSuccessEvidence(receipt, readEvidence, direct);
    } else phase = 'PREPARED';
  }
  const planSha256 = hash(readUpgradeFile(planPath));
  const assertBackend = () => {
    if (
      git(['rev-parse', 'HEAD']) !== op.controllerSha ||
      git(['status', '--porcelain', '--untracked-files=no']) !== '' ||
      !equal(serviceState('api'), plan.previous.api) ||
      !equal(otherServices(), plan.excluded) ||
      !equal(snapshotSecrets(), plan.secrets) ||
      (!retained && hash(readUpgradeFile(plan.baseline.path)) !== plan.baseline.sha256) ||
      composeDigest() !== plan.composeSha256 ||
      hash(readUpgradeFile(plan.backup.path)) !== plan.backup.sha256 ||
      (plan.backup.operationPath &&
        hash(readUpgradeFile(plan.backup.operationPath)) !== plan.backup.operationSha256) ||
      (legacyDirect &&
        (hash(readUpgradeFile(plan.backup.terminalPath)) !== plan.backup.terminalSha256 ||
          !equal(web712Evidence(backupDirectory, readUpgradeFile), plan.backup.evidence) ||
          !equal(
            web712DumpIdentity(`${backupDirectory}/database.pgcustom`),
            plan.backup.dumpIdentity,
          ))) ||
      !readUpgradeFile(LOCK).equals(pointer) ||
      hash(readUpgradeFile(planPath)) !== planSha256 ||
      hash(readUpgradeFile(`${transaction}/operation.json`)) !== plan.operationSha256
    )
      fail('BACKEND_DRIFT');
  };
  const attestWeb = (expected) => {
    const actual = serviceState('web');
    if (
      actual.image !== expected.image ||
      actual.releaseId !== expected.releaseId ||
      actual.restarts !== 0
    )
      fail('WEB_DRIFT');
    return actual;
  };
  const overlay = `${transaction}/web-candidate.env`,
    rollback = `${transaction}/web-previous.env`;
  const envBytes = (expected) =>
    `PHUB_RELEASE_ID=${expected.releaseId}\nWEB_IMAGE_DIGEST=${expected.image.split('@')[1]}\n`;
  if (!retained && mode === 'deploy') {
    durable(overlay, envBytes(plan.candidate), true);
    durable(rollback, envBytes(plan.previous.web), true);
  }
  const compose = (file, operation) => {
    if (
      readUpgradeFile(file).toString() !==
      envBytes(file === overlay ? plan.candidate : plan.previous.web)
    )
      fail('OVERLAY_DRIFT');
    return docker(standardWebComposeArgs(COMPOSE, plan.baseline.path, file, operation));
  };
  const waitWeb = async (expected) => {
    for (let i = 0; i < 45; i++) {
      try {
        assertBackend();
        attestWeb(expected);
        return;
      } catch {
        await new Promise((done) => setTimeout(done, 2000));
      }
    }
    fail('READINESS');
  };
  let observationSha256, activatedWeb, activeEntry;
  let step = 'PREPARE';
  const journal = async (status, reconciledStatus, error) => {
    if (portable && error) record820Failure(transaction, planSha256, status, step, error);
    const finalMonitoring = status === 'SUCCESS' ? monitoring() : undefined;
    if (finalMonitoring) {
      durable(`${transaction}/provider-final.json`, finalMonitoring.provider);
      durable(`${transaction}/alerts-final.json`, finalMonitoring.alerts);
    }
    const previousReceipt = existsSync(receiptPath)
      ? parseStrictJson(readUpgradeFile(receiptPath))
      : {};
    durable(
      receiptPath,
      JSON.stringify({
        ...previousReceipt,
        schema: 'PHUB_TIMEWEB_CRITICAL_WEB_RECEIPT_V1',
        status,
        planSha256,
        operationSha256: plan.operationSha256,
        observedAt: status === 'RECONCILED' ? previousReceipt.observedAt : new Date().toISOString(),
        ...(status === 'RECONCILED' ? { reconciledAt: new Date().toISOString() } : {}),
        ...(observationSha256 ? { observationSha256 } : {}),
        ...(reconciledStatus ? { reconciledStatus } : {}),
        ...(direct ? DIRECT_MONITORING_STATUS : {}),
        ...(finalMonitoring
          ? {
              providerSha256: finalMonitoring.providerSha256,
              alertSha256: finalMonitoring.alertSha256,
            }
          : {}),
        userOutcome: 'requires-product-feedback',
      }) + '\n',
    );
  };
  assertBackend();
  if (mode === 'deploy') {
    if (!equal(serviceState('web'), plan.previous.web)) fail('PREVIOUS_WEB_DRIFT');
    await journal('PREPARED');
  } else if (retained) retained.pair(mode === 'recover');
  else webForRecovery(plan);
  const verifyBackup = () => {
    const proof = legacyDirect
      ? web712Backup(backupDirectory, plan.previous.api, op, { heldProof: plan.backup })
      : criticalWebBackup(backupDirectory, plan.previous.api, op);
    if (!equal(proof, plan.backup)) fail('BACKUP_DRIFT');
  };
  const activationAuthority = async () => {
    attestPredecessor();
    validateCriticalWebOperation(op, Date.now());
    assertBackend();
    verifyBackup();
    if (retained) retained.preflight();
    assertCriticalWebMain(op);
    monitoring();
    if (!equal(serviceState('web'), plan.previous.web)) fail('PREVIOUS_WEB_DRIFT');
  };
  const status = await runCriticalWebTransition(
    {
      preflight: async () => {
        validateCriticalWebOperation(op, Date.now());
        assertBackend();
        verifyBackup();
        monitoring();
        assertCriticalWebMain(op);
        if (retained) {
          retained.preflight();
          await smoke820(compatibility.baselineSource);
          if (portable) for (const external of [false, true]) await probe820('api', external);
          return;
        }
        if (JSON.parse(compose(overlay, 'config')).services.web.image !== plan.candidate.image)
          fail('COMPOSE');
      },
      pull: async () => {
        if (!retained) compose(overlay, 'pull');
        imagePresent(plan.candidate.image, op.candidateSha);
      },
      artifactSmoke: async () => {
        docker(apiWebArtifactSmokeArgs('web', plan.candidate.image));
      },
      authorizeActivation: activationAuthority,
      activate: async (markMutating) => {
        await activationAuthority();
        step = 'SWITCH';
        markMutating();
        if (retained) retained.change(false);
        else compose(overlay, 'up');
        step = 'READY';
        await waitWeb(plan.candidate);
        if (portable) await wait820Ready(op.candidateSha);
        activatedWeb = attestWeb(plan.candidate);
        step = 'SMOKE';
        if (retained) activeEntry = await smoke820(op.candidateSha);
      },
      observe: async () => {
        step = 'OBSERVE';
        const evidence = await observeCriticalWeb(
          {
            now: () => Date.now(),
            sleep: (ms) => new Promise((done) => setTimeout(done, ms)),
            probe: chained
              ? (service, external) => probe820(service, external, fetch, activeEntry)
              : portable
                ? probe820
                : probe,
            attest: async () => {
              if (
                (retained || op.schema === WEB712_SCHEMA) &&
                Date.now() >= Date.parse(op.expiresAt)
              )
                fail('EXPIRY');
              assertBackend();
              if (!equal(attestWeb(plan.candidate), activatedWeb)) fail('WEB_RESTART');
              monitoring();
            },
          },
          portable,
        );
        const bytes = Buffer.from(
          JSON.stringify({ ...evidence, installedWeb: activatedWeb }) + '\n',
        );
        durable(`${transaction}/observation.json`, bytes, true);
        observationSha256 = hash(bytes);
      },
      attestCandidate: async () => {
        step = 'FINAL';
        if (retained) await smoke820(op.candidateSha);
        const actual = attestWeb(plan.candidate);
        if (
          !equal(
            actual,
            parseStrictJson(readUpgradeFile(`${transaction}/observation.json`)).installedWeb,
          )
        )
          fail('SUCCESS_WEB_DRIFT');
      },
      attestPrevious: async (restored = false) => {
        const actual = attestWeb(plan.previous.web);
        if (portable) return attest820Previous(actual, plan.previous.web, restored);
        if (
          (mode === 'deploy' || mode === 'recover') &&
          ['PREPARED', 'PREPARATION_FAILED'].includes(phase) &&
          !equal(actual, plan.previous.web)
        )
          fail('PREPARATION_DRIFT');
      },
      attestBackend: async () => {
        assertBackend();
      },
      rollback: async () => {
        step = 'RESTORE';
        assertBackend();
        if (!retained) webForRecovery(plan);
        imagePresent(plan.previous.web.image, compatibility.baselineSource);
        if (retained) retained.change(true);
        else compose(rollback, 'up');
        step = 'RESTORE_READY';
        await waitWeb(plan.previous.web);
        if (portable) await wait820Ready(compatibility.baselineSource);
        step = 'RESTORE_SMOKE';
        if (retained) await smoke820(compatibility.baselineSource);
      },
      journal,
      unlock: async () => {
        const receipt = parseStrictJson(readUpgradeFile(receiptPath));
        validateCriticalWebReceipt(receipt, planSha256, plan.operationSha256, readEvidence, direct);
        if (
          receipt.planSha256 !== planSha256 ||
          !['SUCCESS', 'RECONCILED'].includes(receipt.status)
        )
          fail('UNLOCK_RECEIPT');
        if (receipt.status === 'SUCCESS' || receipt.reconciledStatus === 'SUCCESS')
          validateCriticalWebSuccessEvidence(receipt, readEvidence, direct);
        removeLock(pointer);
      },
    },
    mode,
    phase,
  );
  return {
    schema: 'PHUB_TIMEWEB_CRITICAL_WEB_RESULT_V1',
    status,
    receiptPath,
    receiptSha256: hash(readUpgradeFile(receiptPath)),
    backendUnchanged: true,
  };
}
