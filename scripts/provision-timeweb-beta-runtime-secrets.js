#!/usr/bin/env node

import { createHash, createPrivateKey, createPublicKey, randomBytes } from 'node:crypto';
import {
  chmodSync,
  chownSync,
  closeSync,
  constants,
  existsSync,
  fchmodSync,
  fchownSync,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, isAbsolute, join, normalize, relative, sep } from 'node:path';

import {
  parseTimewebDelegationKeyring,
  validateTimewebCommercialRuntime,
} from './timeweb-commercial-runtime-contract.js';
import { readTimewebCorsOrigins } from './timeweb-cors-origins.js';
import {
  validateTimewebCupSupportHandoffEnvironment,
  validateTimewebHomeEvents,
  validateTimewebPlayerLookup,
  validateTimewebFcmEnvironment,
} from './verify-timeweb-deployment-contract.js';
import {
  assertExactTimewebFrozenSource,
  requireExactTimewebFrozenSourceAuthority,
} from './verify-timeweb-frozen-source.js';

const TARGET_DIR = '/etc/phub/timeweb-beta';
const BACKUP_ROOT = '/etc/phub/timeweb-beta-backups';
const CONTRACT_PATH = new URL(
  '../deploy/timeweb/runtime-environment.contract.json',
  import.meta.url,
);
const TARGET_CONTRACT_PATH = new URL('../deploy/timeweb/target.json', import.meta.url);
const FILE_BY_SERVICE = Object.freeze({
  api: 'api.env',
  worker: 'worker.env',
  realtime: 'realtime.env',
  migrator: 'migrator.env',
});
const FILES = Object.freeze(Object.values(FILE_BY_SERVICE));
const IDENTITY_FILE = '.release-identity.json';
const RELEASE_ID_PATTERN = /^[0-9a-f]{40}-[1-9][0-9]*-1$/u;
const MAX_SECRET_FILE_BYTES = 131_072;
export const SCHEDULE_LEGACY_RUNTIME_SET_ID =
  '8158ac445c9ff3e4b4bcee95bbd8e10c564b9a8d-39366813227-1';
const SCHEDULE_LEGACY_KEYS = {
  api: ['GAMES_TEST_COURTS_ENABLED', 'LOCATION_MEDIA_ENABLED'],
  worker: [
    'GAMES_TEST_COURTS_ENABLED',
    'LK1_RESULT_BRIDGE_ENABLED',
    'LK1_RESULT_BRIDGE_URL',
    'LK1_RESULT_BRIDGE_TOKEN',
    'GAME_RESULT_AUTO_CONFIRM_ENABLED',
    'GAME_RESULT_AUTO_CONFIRM_WINDOW_HOURS',
    'GAME_RESULT_AUTO_CONFIRM_POLL_INTERVAL_MS',
    'GAME_RESULT_AUTO_CONFIRM_BATCH_SIZE',
  ],
  realtime: [],
  migrator: [],
};

export class TimewebSecretProvisionError extends Error {
  constructor(reason) {
    super(reason);
    this.name = 'TimewebSecretProvisionError';
    this.reason = reason;
  }
}

function fail(reason) {
  throw new TimewebSecretProvisionError(reason);
}

function readJson(path, reason) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    fail(reason);
  }
}

const runtimeContract = readJson(CONTRACT_PATH, 'runtime_contract_unavailable');
const targetContract = readJson(TARGET_CONTRACT_PATH, 'target_contract_unavailable');
const historicalPaths = new Set(
  targetContract.release.historicalEvidence.map(({ path }) => normalize(path)),
);

function assertAbsoluteNormalizedPath(path, reason) {
  if (
    typeof path !== 'string' ||
    !isAbsolute(path) ||
    normalize(path) !== path ||
    path.includes(`..${sep}`) ||
    path.endsWith(`${sep}..`) ||
    historicalPaths.has(path) ||
    path.split(sep).some((segment) => segment === 'staging' || segment === 'rollback')
  )
    fail(reason);
}

function assertReleaseId(releaseId, reason = 'release_identity') {
  if (typeof releaseId !== 'string' || !RELEASE_ID_PATTERN.test(releaseId)) fail(reason);
}

function assertDirectory(path, expectedUid, { mode = 0o700, allowMissing = false } = {}) {
  if (!existsSync(path)) {
    if (allowMissing) return undefined;
    fail('directory_missing');
  }
  const value = lstatSync(path);
  if (
    !value.isDirectory() ||
    value.isSymbolicLink() ||
    value.uid !== expectedUid ||
    (value.mode & 0o777) !== mode
  )
    fail('directory_security');
  return value;
}

function ensurePrivateDirectory(path, expectedUid, expectedGid) {
  if (existsSync(path)) {
    assertDirectory(path, expectedUid);
    return false;
  }
  const parent = dirname(path);
  const parentStat = lstatSync(parent);
  if (!parentStat.isDirectory() || parentStat.isSymbolicLink()) fail('parent_directory_security');
  mkdirSync(path, { mode: 0o700 });
  chownSync(path, expectedUid, expectedGid);
  chmodSync(path, 0o700);
  syncDirectory(parent);
  assertDirectory(path, expectedUid);
  return true;
}

function syncDirectory(path) {
  const descriptor = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    fsyncSync(descriptor);
  } finally {
    closeSync(descriptor);
  }
}

function readRegularFile(path, expectedUid, expectedMode, reason) {
  const before = lstatSync(path);
  if (
    !before.isFile() ||
    before.isSymbolicLink() ||
    before.uid !== expectedUid ||
    before.nlink !== 1 ||
    (before.mode & 0o777) !== expectedMode ||
    before.size > MAX_SECRET_FILE_BYTES
  )
    fail(reason);
  const descriptor = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const opened = fstatSync(descriptor);
    if (
      opened.dev !== before.dev ||
      opened.ino !== before.ino ||
      opened.uid !== expectedUid ||
      opened.nlink !== 1 ||
      (opened.mode & 0o777) !== expectedMode
    )
      fail(`${reason}_race`);
    return readFileSync(descriptor);
  } finally {
    closeSync(descriptor);
  }
}

function decodeUtf8(bytes) {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    fail('invalid_encoding');
  }
}

// A JSON-object secret cannot be written without double quotes, and Compose keeps the inner quotes
// of a value that starts with `{` byte-exact. A value that starts with a quote would lose it and
// `$`/`#` stay reinterpreted, so the exception is limited to one flat identifier-to-key object for
// the endpoint-encryption keyring; every other metacharacter stays rejected for every key.
const JSON_OBJECT_SECRET_KEYS = new Set(['NOTIFICATION_ENDPOINT_ENCRYPTION_KEYS']);
const JSON_OBJECT_SECRET_VALUE =
  /^\{(?:"[A-Za-z0-9._-]{1,64}":"[A-Za-z0-9+/=_-]{1,512}")(?:,"[A-Za-z0-9._-]{1,64}":"[A-Za-z0-9+/=_-]{1,512}")*\}$/u;

// The runtime decrypts every stored push endpoint with this keyring, so a value that only looks like
// base64 would surface as a start-up or first-send failure long after provisioning. The same
// canonical 32-byte rule the runtime applies is enforced here instead.
function assertEndpointKeyringEntries(value) {
  const entries = JSON.parse(value);
  for (const entry of Object.values(entries)) {
    const decoded = Buffer.from(entry, 'base64');
    if (
      decoded.length !== 32 ||
      decoded.toString('base64').replace(/=+$/u, '') !== entry.replace(/=+$/u, '')
    ) {
      fail('endpoint_keyring_entry_invalid');
    }
  }
}

export function assertComposableSecretValue(key, value) {
  if (key === 'SUBSCRIPTION_RUNTIME_DELEGATION_PRIVATE_KEYS') {
    parseTimewebDelegationKeyring(value, fail);
    return;
  }
  if (/[#$'\\\s]/u.test(value)) fail('compose_metacharacter');
  if (!value.includes('"')) return;
  if (!JSON_OBJECT_SECRET_KEYS.has(key) || !JSON_OBJECT_SECRET_VALUE.test(value)) {
    fail('compose_metacharacter');
  }
  assertEndpointKeyringEntries(value);
}

export function parseTimewebSecretEnvironment(bytes) {
  const contents = Buffer.isBuffer(bytes) ? decodeUtf8(bytes) : bytes;
  if (typeof contents !== 'string') fail('invalid_encoding');
  if (contents.includes('\0')) fail('nul_value');
  if (contents.includes('\r')) fail('forbidden_newline');
  if (!contents.endsWith('\n') || contents.endsWith('\n\n')) fail('terminal_newline');

  const values = {};
  for (const line of contents.slice(0, -1).split('\n')) {
    const match = line.match(/^([A-Z][A-Z0-9_]*)=(.+)$/u);
    if (!match) fail(line.includes('=') ? 'empty_value' : 'env_format');
    const [, key, value] = match;
    if (Object.hasOwn(values, key)) fail('duplicate_key');
    if (value.includes('\0') || value.includes('\n') || value.includes('\r'))
      fail('forbidden_newline');
    assertComposableSecretValue(key, value);
    values[key] = value;
  }
  return values;
}

function requireExactKeys(environment, service, scheduleLegacy) {
  const contract = runtimeContract.services[service];
  const keys = Object.keys(environment);
  const unknown = keys.filter(
    (key) =>
      !contract.allowed.includes(key) &&
      !(scheduleLegacy && SCHEDULE_LEGACY_KEYS[service].includes(key)),
  );
  const missing = contract.required.filter(
    (key) =>
      !Object.hasOwn(environment, key) &&
      !(scheduleLegacy && service === 'api' && key === 'AUTH_PHONE_SUBJECT_LINK_ENABLED'),
  );
  const forbidden = contract.forbidden.filter((key) => Object.hasOwn(environment, key));
  if (unknown.length > 0) fail('unknown_key');
  if (missing.length > 0) fail('missing_key');
  if (forbidden.length > 0) fail('forbidden_key');
  for (const key of contract.requiredTrueFlags) {
    if (environment[key] !== 'true') fail('required_true_flag');
  }
  for (const key of contract.requiredFalseFlags) {
    const carriedWorkerCommands =
      service === 'worker' && key === 'GAMES_COMMANDS_ENABLED' && environment[key] === 'true';
    const defaultedPhoneLink =
      service === 'api' &&
      key === 'AUTH_PHONE_SUBJECT_LINK_ENABLED' &&
      !Object.hasOwn(environment, key);
    if (
      environment[key] !== 'false' &&
      !(scheduleLegacy && (carriedWorkerCommands || defaultedPhoneLink))
    )
      fail('required_false_flag');
  }
  for (const key of contract.requiredDisabledModes) {
    if (environment[key] !== 'disabled') fail('required_disabled_mode');
  }
  for (const key of contract.requiredOffModes) {
    if (environment[key] !== 'OFF') fail('required_off_mode');
  }
}

function normalizedDependency(value, key) {
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    fail('dependency_url');
  }
  const schemes = runtimeContract.dependencySchemes[key];
  if (!schemes?.includes(parsed.protocol.slice(0, -1)) || !parsed.hostname) fail('dependency_url');
  parsed.username = '';
  parsed.password = '';
  return parsed.toString();
}

function assertPrivateKey(environment, key) {
  const value = environment[key];
  if (
    typeof value !== 'string' ||
    value.length < 32 ||
    new Set(value).size < 12 ||
    /(?:replace|change|example|password|secret|test)/iu.test(value)
  )
    fail('weak_key_material');
}

export function validateTimewebRuntimeEnvironments(environments, { host, tenantKey }) {
  return validateRuntimeEnvironments(environments, { host, tenantKey }, false);
}

function validateRuntimeEnvironments(environments, { host, tenantKey }, scheduleLegacy) {
  if (host !== targetContract.hostname) fail('host_identity');
  if (!/^[a-z0-9][a-z0-9-]{1,62}$/u.test(tenantKey)) fail('tenant_identity');

  for (const service of Object.keys(FILE_BY_SERVICE)) {
    if (!environments[service]) fail('missing_environment');
    requireExactKeys(environments[service], service, scheduleLegacy);
  }

  const { api, worker, realtime, migrator } = environments;
  validateTimewebHomeEvents(environments);
  validateTimewebCupSupportHandoffEnvironment(api);
  validateTimewebPlayerLookup(environments);
  if (api.CUP_PLAYER_LOOKUP_SECRET !== undefined) assertPrivateKey(api, 'CUP_PLAYER_LOOKUP_SECRET');
  if (api.VIVA_PLAYER_LOOKUP_API_KEY !== undefined)
    assertPrivateKey(api, 'VIVA_PLAYER_LOOKUP_API_KEY');
  if (
    scheduleLegacy &&
    (api.LOCATION_MEDIA_ENABLED !== 'true' ||
      api.GAMES_TEST_COURTS_ENABLED !== 'true' ||
      worker.GAMES_TEST_COURTS_ENABLED !== 'true' ||
      worker.GAMES_COMMANDS_ENABLED !== 'true' ||
      worker.LK1_RESULT_BRIDGE_ENABLED !== 'true' ||
      !['https://padlhub.su', 'https://padlhub.su/'].includes(worker.LK1_RESULT_BRIDGE_URL) ||
      (worker.LK1_RESULT_BRIDGE_TOKEN?.length ?? 0) < 32 ||
      worker.GAME_RESULT_AUTO_CONFIRM_ENABLED !== 'true' ||
      worker.GAME_RESULT_AUTO_CONFIRM_WINDOW_HOURS !== '12' ||
      worker.GAME_RESULT_AUTO_CONFIRM_POLL_INTERVAL_MS !== '300000' ||
      worker.GAME_RESULT_AUTO_CONFIRM_BATCH_SIZE !== '20')
  )
    fail('schedule_legacy_runtime');
  validateTimewebCommercialRuntime(api, fail);
  const corsOrigins = readTimewebCorsOrigins(targetContract);
  if (!corsOrigins.ok) fail(corsOrigins.reason);
  if (
    api.APP_ENV !== 'staging' ||
    worker.APP_ENV !== 'staging' ||
    realtime.APP_ENV !== 'staging' ||
    api.LK2_BETA_HOST !== host ||
    api.TENANT_KEY !== tenantKey ||
    worker.TENANT_KEY !== tenantKey ||
    api.AUTH_COOKIE_SECURE !== 'true' ||
    api.CORS_ORIGINS !== corsOrigins.value ||
    api.TRUSTED_PROXY_CIDRS !== `${targetContract.network.ingressAddress}/32` ||
    api.CUP_DEV_AUTH_ENABLED !== 'false' ||
    (api.AUTH_PHONE_SUBJECT_LINK_ENABLED ?? (scheduleLegacy ? 'false' : undefined)) !== 'false' ||
    api.VIVA_MODE !== 'production' ||
    api.VIVA_OAUTH_ENABLED !== 'true' ||
    api.VIVA_OAUTH_ALLOWED_PROVIDERS !== 'yandex' ||
    api.VIVA_OAUTH_SUBJECT_PROVISIONING_ENABLED !== 'true' ||
    api.PUBLIC_OFFER_VERSION === 'pending' ||
    api.PERSONAL_DATA_POLICY_VERSION === 'pending' ||
    api.VIVA_OAUTH_REDIRECT_URI !== `https://${host}/user/api/v1/${tenantKey}/auth/viva/callback` ||
    api.VIVA_OAUTH_SUCCESS_REDIRECT_URL !== `https://${host}/`
  )
    fail('runtime_identity');

  for (const key of ['JWT_ACCESS_SECRET', 'JWT_REFRESH_SECRET', 'JWT_REALTIME_SECRET'])
    assertPrivateKey(api, key);
  assertPrivateKey(api, 'VIVA_DELEGATION_ENCRYPTION_KEY');
  if (!/^[A-Za-z0-9_-]{43}$/u.test(api.VIVA_DELEGATION_ENCRYPTION_KEY))
    fail('delegation_key_encoding');
  assertPrivateKey(realtime, 'JWT_REALTIME_SECRET');
  if (
    new Set([
      api.JWT_ACCESS_SECRET,
      api.JWT_REFRESH_SECRET,
      api.JWT_REALTIME_SECRET,
      api.VIVA_DELEGATION_ENCRYPTION_KEY,
    ]).size !== 4 ||
    realtime.JWT_REALTIME_SECRET !== api.JWT_REALTIME_SECRET
  )
    fail('signing_key_identity');

  for (const key of Object.keys(runtimeContract.dependencySchemes)) {
    const applicationTargets = [api, worker, realtime].map((environment) =>
      normalizedDependency(environment[key], key),
    );
    if (new Set(applicationTargets).size !== 1) fail('dependency_contour');
  }
  if (
    normalizedDependency(migrator.DATABASE_URL, 'DATABASE_URL') !==
    normalizedDependency(api.DATABASE_URL, 'DATABASE_URL')
  )
    fail('migration_contour');
  if (
    api.JWT_ISSUER !== worker.JWT_ISSUER ||
    api.JWT_ISSUER !== realtime.JWT_ISSUER ||
    api.JWT_AUDIENCE !== worker.JWT_AUDIENCE ||
    api.JWT_AUDIENCE !== realtime.JWT_AUDIENCE ||
    api.JWT_REALTIME_AUDIENCE !== realtime.JWT_REALTIME_AUDIENCE
  )
    fail('jwt_contour');
  if (realtime.REALTIME_EXPECTED_REPLICAS !== '1') fail('realtime_replica_identity');
  if (
    new Set([
      api.OTEL_SERVICE_INSTANCE_ID,
      worker.OTEL_SERVICE_INSTANCE_ID,
      realtime.OTEL_SERVICE_INSTANCE_ID,
    ]).size !== 3
  )
    fail('instance_identity');

  try {
    validateTimewebFcmEnvironment(api, worker);
  } catch {
    fail('fcm_runtime_binding');
  }
  return environments;
}

function readSourceSet(sourceDir, expectedUid, host, tenantKey) {
  const directoryBefore = assertDirectory(sourceDir, expectedUid);
  const names = readdirSync(sourceDir).sort();
  if (names.join('\n') !== [...FILES].sort().join('\n')) fail('source_file_set');
  const environments = {};
  const keys = {};
  for (const [service, name] of Object.entries(FILE_BY_SERVICE)) {
    const bytes = readRegularFile(
      join(sourceDir, name),
      expectedUid,
      0o600,
      'source_file_security',
    );
    environments[service] = parseTimewebSecretEnvironment(bytes);
    keys[service] = Object.keys(environments[service]).sort();
  }
  const directoryAfter = statSync(sourceDir);
  if (directoryBefore.dev !== directoryAfter.dev || directoryBefore.ino !== directoryAfter.ino)
    fail('source_directory_race');
  if (
    [CUP_SUPPORT_HANDOFF_FLAG, CUP_SUPPORT_HANDOFF_SECRET].some((key) =>
      Object.hasOwn(environments.api, key),
    )
  )
    fail('cup_support_handoff_dedicated_provision_required');
  validateTimewebRuntimeEnvironments(environments, { host, tenantKey });
  const files = Object.fromEntries(
    Object.entries(FILE_BY_SERVICE).map(([service, name]) => [
      name,
      `${Object.entries(environments[service])
        .map(([key, value]) => `${key}=${value}`)
        .join('\n')}\n`,
    ]),
  );
  return { files, keys };
}

function writeExclusive(path, contents, expectedUid, expectedGid) {
  const descriptor = openSync(
    path,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
    0o600,
  );
  try {
    writeFileSync(descriptor, contents);
    fchownSync(descriptor, expectedUid, expectedGid);
    fchmodSync(descriptor, 0o600);
    fsyncSync(descriptor);
  } finally {
    closeSync(descriptor);
  }
}

function readInstalledIdentity(targetDir, expectedUid) {
  const bytes = readRegularFile(
    join(targetDir, IDENTITY_FILE),
    expectedUid,
    0o600,
    'identity_file_security',
  );
  let identity;
  try {
    identity = JSON.parse(decodeUtf8(bytes));
  } catch {
    fail('identity_file_format');
  }
  if (
    Object.keys(identity).sort().join(',') !== 'releaseId,schema' ||
    identity.schema !== 'PHUB_TIMEWEB_SECRET_SET_V1'
  )
    fail('identity_file_format');
  assertReleaseId(identity.releaseId);
  return identity.releaseId;
}

function cleanupOwnedStaging(path, identity) {
  if (!existsSync(path)) return;
  const current = lstatSync(path);
  if (
    current.dev !== identity.dev ||
    current.ino !== identity.ino ||
    !current.isDirectory() ||
    !basename(path).startsWith('.timeweb-beta.incoming-')
  )
    fail('staging_identity_changed');
  rmSync(path, { recursive: true });
}

function inspectCurrentTarget(targetDir, expectedUid, expectedCurrentReleaseId) {
  if (!existsSync(targetDir)) {
    if (expectedCurrentReleaseId !== null) fail('current_release_missing');
    return { exists: false, releaseId: null, identity: null };
  }
  const identity = assertDirectory(targetDir, expectedUid);
  const targetNames = readdirSync(targetDir).sort();
  if (targetNames.join('\n') !== [...FILES, IDENTITY_FILE].sort().join('\n'))
    fail('target_file_set');
  const releaseId = readInstalledIdentity(targetDir, expectedUid);
  for (const name of FILES)
    readRegularFile(join(targetDir, name), expectedUid, 0o600, 'current_secret_file_security');
  if (expectedCurrentReleaseId === null || releaseId !== expectedCurrentReleaseId)
    fail('current_release_identity_mismatch');
  return { exists: true, releaseId, identity };
}

function processIsAlive(pid) {
  if (!Number.isSafeInteger(pid) || pid < 1) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === 'EPERM';
  }
}

function readProvisionLock(lockPath, expectedUid) {
  const bytes = readRegularFile(lockPath, expectedUid, 0o600, 'provision_lock_security');
  let lock;
  try {
    lock = JSON.parse(decodeUtf8(bytes));
  } catch {
    fail('provision_lock_format');
  }
  if (
    Object.keys(lock).sort().join(',') !==
      'backupDir,expectedCurrentReleaseId,incomingPath,pid,releaseId,schema' ||
    lock.schema !== 'PHUB_TIMEWEB_SECRET_PROVISION_TRANSACTION_V1' ||
    !Number.isSafeInteger(lock.pid) ||
    lock.pid < 1
  )
    fail('provision_lock_format');
  assertReleaseId(lock.releaseId);
  if (lock.expectedCurrentReleaseId !== null)
    assertReleaseId(lock.expectedCurrentReleaseId, 'provision_lock_format');
  assertAbsoluteNormalizedPath(lock.incomingPath, 'provision_lock_format');
  if (lock.backupDir !== null)
    assertAbsoluteNormalizedPath(lock.backupDir, 'provision_lock_format');
  return lock;
}

function removeExactLock(lockPath, lockIdentity, targetParent) {
  const current = lstatSync(lockPath);
  if (current.dev !== lockIdentity.dev || current.ino !== lockIdentity.ino)
    fail('provision_lock_identity');
  rmSync(lockPath);
  syncDirectory(targetParent);
}

function recoverStaleProvision(lockPath, targetDir, backupRoot, expectedUid) {
  const lockIdentity = lstatSync(lockPath);
  const lock = readProvisionLock(lockPath, expectedUid);
  if (processIsAlive(lock.pid)) fail('provision_lock_active');
  if (dirname(lock.incomingPath) !== dirname(targetDir)) fail('provision_lock_format');
  if (lock.backupDir !== null && dirname(lock.backupDir) !== backupRoot)
    fail('provision_lock_format');

  if (existsSync(targetDir)) {
    const installed = readInstalledIdentity(targetDir, expectedUid);
    if (![lock.releaseId, lock.expectedCurrentReleaseId].includes(installed))
      fail('provision_recovery_identity');
  } else if (lock.backupDir !== null && existsSync(lock.backupDir)) {
    if (readInstalledIdentity(lock.backupDir, expectedUid) !== lock.expectedCurrentReleaseId)
      fail('provision_recovery_identity');
    renameSync(lock.backupDir, targetDir);
    syncDirectory(backupRoot);
    syncDirectory(dirname(targetDir));
  } else if (lock.expectedCurrentReleaseId !== null) {
    fail('provision_recovery_missing');
  }

  if (existsSync(lock.incomingPath)) {
    const incoming = lstatSync(lock.incomingPath);
    if (
      !incoming.isDirectory() ||
      incoming.isSymbolicLink() ||
      incoming.uid !== expectedUid ||
      (incoming.mode & 0o777) !== 0o700 ||
      !basename(lock.incomingPath).startsWith('.timeweb-beta.incoming-')
    )
      fail('provision_recovery_staging');
    rmSync(lock.incomingPath, { recursive: true });
    syncDirectory(dirname(targetDir));
  }
  removeExactLock(lockPath, lockIdentity, dirname(targetDir));
}

export function provisionTimewebBetaRuntimeSecrets(options) {
  return provisionRuntimeSet(options, readSourceSet);
}

function provisionRuntimeSet(
  {
    sourceDir,
    host,
    tenantKey,
    releaseId,
    expectedSourceSha,
    expectedSourceTree,
    expectedCurrentReleaseId = null,
    targetDir = TARGET_DIR,
    backupRoot = BACKUP_ROOT,
    expectedUid = 0,
    expectedGid = expectedUid,
    dryRun = false,
    failAfter,
  },
  readSources,
) {
  const sourceAuthority = assertExactTimewebFrozenSource({
    expectedSourceSha,
    expectedSourceTree,
  });
  requireExactTimewebFrozenSourceAuthority(sourceAuthority, {
    sourceSha: expectedSourceSha,
    sourceTree: expectedSourceTree,
  });
  assertReleaseId(releaseId);
  if (!releaseId.startsWith(`${expectedSourceSha}-`)) fail('release_source_identity');
  if (expectedCurrentReleaseId !== null)
    assertReleaseId(expectedCurrentReleaseId, 'expected_current_identity');
  for (const [path, reason] of [
    [sourceDir, 'source_path'],
    [targetDir, 'target_path'],
    [backupRoot, 'backup_path'],
  ])
    assertAbsoluteNormalizedPath(path, reason);
  if (basename(targetDir) !== 'timeweb-beta' || targetDir === sourceDir) fail('target_path');
  if (relative(dirname(targetDir), backupRoot).startsWith('..')) fail('backup_path');

  const { files, keys } = readSources(sourceDir, expectedUid, host, tenantKey, expectedGid);
  const targetParent = dirname(targetDir);
  const lockPath = join(targetParent, '.timeweb-beta.provision.lock');
  if (dryRun && existsSync(lockPath)) fail('provision_transaction_present');
  if (!dryRun) {
    ensurePrivateDirectory(targetParent, expectedUid, expectedGid);
    ensurePrivateDirectory(backupRoot, expectedUid, expectedGid);
    if (existsSync(lockPath)) recoverStaleProvision(lockPath, targetDir, backupRoot, expectedUid);
  }
  const initialTarget = inspectCurrentTarget(targetDir, expectedUid, expectedCurrentReleaseId);
  const targetExists = initialTarget.exists;
  const currentReleaseId = initialTarget.releaseId;
  if (currentReleaseId === releaseId) fail('release_already_installed');

  const report = {
    schema: 'PHUB_TIMEWEB_SECRET_PROVISION_PLAN_V1',
    dryRun,
    releaseId,
    expectedCurrentReleaseId,
    sourceKeys: keys,
    targets: FILES.map((name) => ({ path: join(targetDir, name), mode: '0600' })),
    directories: [
      { path: dirname(targetDir), mode: '0700' },
      { path: backupRoot, mode: '0700' },
    ],
    actions: targetExists
      ? ['validate-source', 'stage-private', 'backup-exact-current', 'atomic-install', 'fsync']
      : ['validate-source', 'stage-private', 'atomic-install', 'fsync'],
  };
  if (dryRun) return report;

  const nonce = randomBytes(12).toString('hex');
  const incoming = join(targetParent, `.timeweb-beta.incoming-${process.pid}-${nonce}`);
  const backupDir = targetExists
    ? join(backupRoot, `${currentReleaseId}--replaced-by--${releaseId}`)
    : null;
  writeExclusive(
    lockPath,
    `${JSON.stringify({
      schema: 'PHUB_TIMEWEB_SECRET_PROVISION_TRANSACTION_V1',
      pid: process.pid,
      releaseId,
      expectedCurrentReleaseId,
      incomingPath: incoming,
      backupDir,
    })}\n`,
    expectedUid,
    expectedGid,
  );
  syncDirectory(targetParent);
  const lockIdentity = lstatSync(lockPath);
  let stagingIdentity;
  let previousMoved = false;
  let installed = false;
  let transactionResolved = false;
  try {
    const lockedTarget = inspectCurrentTarget(targetDir, expectedUid, expectedCurrentReleaseId);
    if (
      lockedTarget.exists !== initialTarget.exists ||
      (lockedTarget.identity &&
        initialTarget.identity &&
        (lockedTarget.identity.dev !== initialTarget.identity.dev ||
          lockedTarget.identity.ino !== initialTarget.identity.ino))
    )
      fail('current_release_changed');
    mkdirSync(incoming, { mode: 0o700 });
    chownSync(incoming, expectedUid, expectedGid);
    chmodSync(incoming, 0o700);
    stagingIdentity = lstatSync(incoming);
    for (const name of FILES)
      writeExclusive(join(incoming, name), files[name], expectedUid, expectedGid);
    writeExclusive(
      join(incoming, IDENTITY_FILE),
      `${JSON.stringify({ schema: 'PHUB_TIMEWEB_SECRET_SET_V1', releaseId })}\n`,
      expectedUid,
      expectedGid,
    );
    syncDirectory(incoming);
    if (failAfter === 'staging') fail('injected_failure');

    if (targetExists) {
      if (existsSync(backupDir)) fail('backup_identity_exists');
      const beforeCommit = inspectCurrentTarget(targetDir, expectedUid, expectedCurrentReleaseId);
      if (
        beforeCommit.identity.dev !== initialTarget.identity.dev ||
        beforeCommit.identity.ino !== initialTarget.identity.ino
      )
        fail('current_release_changed');
      renameSync(targetDir, backupDir);
      previousMoved = true;
      syncDirectory(backupRoot);
      syncDirectory(targetParent);
    }
    if (['backup', 'recovery'].includes(failAfter)) fail('injected_failure');
    renameSync(incoming, targetDir);
    installed = true;
    if (failAfter === 'install') fail('injected_failure');
    syncDirectory(targetParent);
    transactionResolved = true;
    return { ...report, dryRun: false, previousBackedUp: previousMoved, backupDir };
  } catch (error) {
    if (installed && existsSync(targetDir)) {
      const installedIdentity = lstatSync(targetDir);
      if (
        installedIdentity.dev !== stagingIdentity.dev ||
        installedIdentity.ino !== stagingIdentity.ino
      )
        fail('installed_identity_changed');
      renameSync(targetDir, incoming);
      syncDirectory(targetParent);
      installed = false;
    }
    if (previousMoved && failAfter === 'recovery') fail('injected_recovery_failure');
    if (previousMoved && !existsSync(targetDir) && backupDir && existsSync(backupDir)) {
      renameSync(backupDir, targetDir);
      syncDirectory(backupRoot);
      syncDirectory(targetParent);
    }
    transactionResolved = true;
    if (error instanceof TimewebSecretProvisionError) throw error;
    fail('filesystem_operation');
  } finally {
    if (transactionResolved) {
      if (stagingIdentity) cleanupOwnedStaging(incoming, stagingIdentity);
      if (existsSync(lockPath)) removeExactLock(lockPath, lockIdentity, targetParent);
    }
  }
}

// Prepared sets are produced separately by the existing exact-source provisioner. The rollout
// owns the shared deployment lock and this provision lock for the entire service transaction.
export function describeTimewebRuntimeSecretSet(directory, expectedUid = 0, expectedGid = 0) {
  assertAbsoluteNormalizedPath(directory, 'swap_path');
  if (realpathSync(directory) !== directory) fail('swap_path');
  const root = assertDirectory(directory, expectedUid);
  if (root.gid !== expectedGid) fail('swap_group');
  const names = [...FILES, IDENTITY_FILE].sort();
  if (readdirSync(directory).sort().join('\n') !== names.join('\n')) fail('target_file_set');
  const releaseId = readInstalledIdentity(directory, expectedUid);
  const files = Object.fromEntries(
    names.map((name) => {
      const path = join(directory, name);
      const bytes = readRegularFile(path, expectedUid, 0o600, 'swap_file_security');
      const info = lstatSync(path);
      if (info.gid !== expectedGid) fail('swap_group');
      return [name, createHash('sha256').update(bytes).digest('hex')];
    }),
  );
  const after = assertDirectory(directory, expectedUid);
  if (
    after.dev !== root.dev ||
    after.ino !== root.ino ||
    after.gid !== expectedGid ||
    readdirSync(directory).sort().join('\n') !== names.join('\n')
  )
    fail('swap_identity_drift');
  return { releaseId, device: root.dev, inode: root.ino, files };
}

// The already-enabled identity challenge stays unchanged. Bind the two new lines
// to the exact snapshots passed to the existing prepared swap and restore procedure.
export function validateTimewebPlayerLookupSecretDelta(
  previousDir,
  candidateDir,
  expectedUid = 0,
  expectedGid = 0,
) {
  const dirs = [previousDir, candidateDir];
  const describe = () =>
    dirs.map((dir) => describeTimewebRuntimeSecretSet(dir, expectedUid, expectedGid));
  const [previous, candidate] = describe();
  if (previous.releaseId === candidate.releaseId) fail('player_lookup_secret_identity');
  const previousEnv = {},
    candidateEnv = {};
  for (const [service, name] of Object.entries(FILE_BY_SERVICE)) {
    const [before, after] = dirs.map((dir, i) => {
      const bytes = readRegularFile(join(dir, name), expectedUid, 0o600, 'swap_file_security');
      if (createHash('sha256').update(bytes).digest('hex') !== [previous, candidate][i].files[name])
        fail('player_lookup_secret_drift');
      return bytes;
    });
    previousEnv[service] = parseTimewebSecretEnvironment(before);
    candidateEnv[service] = parseTimewebSecretEnvironment(after);
    if (service !== 'api') {
      if (!before.equals(after)) fail('player_lookup_secret_delta');
      continue;
    }
    const nameOfKey =
      candidateEnv.api.CUP_PLAYER_LOOKUP_SECRET === undefined
        ? 'VIVA_PLAYER_LOOKUP_API_KEY'
        : 'CUP_PLAYER_LOOKUP_SECRET';
    const key = candidateEnv.api[nameOfKey];
    const expected = Buffer.concat([
      before,
      Buffer.from('VIVA_PLAYER_LINK_TENANT_KEY=local-padel\n' + nameOfKey + '=' + key + '\n'),
    ]);
    if (!key || previousEnv.api.PLAYER_IDENTITY_LINK_ENABLED !== 'true' || !after.equals(expected))
      fail('player_lookup_secret_delta');
  }
  for (const env of [previousEnv, candidateEnv])
    validateTimewebRuntimeEnvironments(env, { host: 'lk2.padlhub.su', tenantKey: 'local-padel' });
  if (JSON.stringify(describe()) !== JSON.stringify([previous, candidate]))
    fail('player_lookup_secret_drift');
  return { previous, candidate };
}

export function validateTimewebFcmSecretDelta(
  previousDir,
  candidateDir,
  expectedUid = 0,
  expectedGid = 0,
) {
  const before = [previousDir, candidateDir].map((path) =>
    describeTimewebRuntimeSecretSet(path, expectedUid, expectedGid),
  );
  const allowed = new Set([
    'FCM_ENABLED',
    'FCM_PROJECT_ID',
    'FCM_APP_ID',
    'FCM_ENVIRONMENT',
    'FCM_CREDENTIAL_FILE',
  ]);
  const environments = {},
    previousEnvironments = {};
  for (const [service, name] of Object.entries(FILE_BY_SERVICE)) {
    const previous = readRegularFile(
      join(previousDir, name),
      expectedUid,
      0o600,
      'swap_file_security',
    );
    const candidate = readRegularFile(
      join(candidateDir, name),
      expectedUid,
      0o600,
      'swap_file_security',
    );
    if (['realtime', 'migrator'].includes(service) && !previous.equals(candidate))
      fail('non_fcm_secret_delta');
    const oldValues = parseTimewebSecretEnvironment(previous);
    const next = parseTimewebSecretEnvironment(candidate);
    for (const key of new Set([...Object.keys(oldValues), ...Object.keys(next)]))
      if (
        oldValues[key] !== next[key] &&
        (!['api', 'worker'].includes(service) || !allowed.has(key))
      )
        fail('non_fcm_secret_delta');
    environments[service] = next;
    previousEnvironments[service] = oldValues;
  }
  validateTimewebRuntimeEnvironments(previousEnvironments, {
    host: 'lk2.padlhub.su',
    tenantKey: 'local-padel',
  });
  validateTimewebRuntimeEnvironments(environments, {
    host: 'lk2.padlhub.su',
    tenantKey: 'local-padel',
  });
  if (validateTimewebFcmEnvironment(previousEnvironments.api, previousEnvironments.worker))
    fail('fcm_enabled_previous');
  if (
    !validateTimewebFcmEnvironment(environments.api, environments.worker) ||
    environments.api.FCM_ENVIRONMENT !== 'SANDBOX' ||
    environments.worker.FCM_ENVIRONMENT !== 'SANDBOX'
  )
    fail('fcm_candidate_binding');
  const after = [previousDir, candidateDir].map((path) =>
    describeTimewebRuntimeSecretSet(path, expectedUid, expectedGid),
  );
  if (JSON.stringify(before) !== JSON.stringify(after)) fail('swap_identity_drift');
}

const SCHEDULE_ENV_LINE = 'GAME_CREATE_SCHEDULE_LK1_URL=https://padlhub.su/\n';

export function parseTimewebScheduleRuntimeEnvironment(bytes) {
  const contents = decodeUtf8(bytes);
  if (contents.includes('\0') || contents.includes('\r')) fail('forbidden_newline');
  if (!contents.endsWith('\n')) fail('terminal_newline');
  const entries = contents
    .slice(0, -1)
    .split('\n')
    .filter((line) => line !== '' && !line.startsWith('#'));
  return parseTimewebSecretEnvironment(`${entries.join('\n')}\n`);
}

function readScheduleSourceSet(sourceDir, expectedUid, host, tenantKey, expectedGid) {
  const describe = () => describeTimewebRuntimeSecretSet(sourceDir, expectedUid, expectedGid);
  const previous = describe();
  if (previous.releaseId !== SCHEDULE_LEGACY_RUNTIME_SET_ID) fail('schedule_secret_identity');
  const files = {};
  const previousEnv = {};
  const candidateEnv = {};
  for (const [service, name] of Object.entries(FILE_BY_SERVICE)) {
    const original = readRegularFile(
      join(sourceDir, name),
      expectedUid,
      0o600,
      'swap_file_security',
    );
    if (createHash('sha256').update(original).digest('hex') !== previous.files[name])
      fail('schedule_secret_drift');
    files[name] =
      service === 'api' ? Buffer.concat([original, Buffer.from(SCHEDULE_ENV_LINE)]) : original;
    previousEnv[service] = parseTimewebScheduleRuntimeEnvironment(original);
    candidateEnv[service] = parseTimewebScheduleRuntimeEnvironment(files[name]);
  }
  validateTimewebScheduleRunningEnvironment(previousEnv.api, false);
  validateTimewebScheduleRunningEnvironment(candidateEnv.api, true);
  for (const env of [previousEnv, candidateEnv])
    validateRuntimeEnvironments(env, { host, tenantKey }, true);
  if (JSON.stringify(describe()) !== JSON.stringify(previous)) fail('schedule_secret_drift');
  const keys = Object.fromEntries(
    Object.entries(candidateEnv).map(([service, env]) => [service, Object.keys(env).sort()]),
  );
  return { files, keys };
}

export function provisionTimewebScheduleRuntimeSecrets({
  releaseId,
  expectedSourceSha,
  expectedSourceTree,
  configurationRoot = dirname(TARGET_DIR),
}) {
  assertReleaseId(releaseId);
  assertAbsoluteNormalizedPath(configurationRoot, 'schedule_configuration_root');
  const expectedUid = process.getuid?.() ?? 0;
  const expectedGid = process.getgid?.() ?? 0;
  if (expectedUid === 0 && configurationRoot !== dirname(TARGET_DIR))
    fail('schedule_configuration_root');
  const targetParent = join(configurationRoot, 'timeweb-beta-candidates', releaseId);
  return provisionRuntimeSet(
    {
      sourceDir: join(configurationRoot, 'timeweb-beta'),
      targetDir: join(targetParent, 'timeweb-beta'),
      backupRoot: join(targetParent, 'backups'),
      host: 'lk2.padlhub.su',
      tenantKey: 'local-padel',
      releaseId,
      expectedSourceSha,
      expectedSourceTree,
      expectedUid,
      expectedGid,
    },
    readScheduleSourceSet,
  );
}

export function validateTimewebScheduleRunningEnvironment(api, scheduleActive, expected) {
  const owner = api.GAME_CREATE_SCHEDULE_LK1_URL;
  if (
    owner !== (scheduleActive ? 'https://padlhub.su/' : undefined) ||
    (api.AUTH_PHONE_SUBJECT_LINK_ENABLED ?? 'false') !== 'false' ||
    api.GAME_CREATE_SCHEDULE_QA_LOOPBACK !== undefined ||
    api.GAME_COMMERCIAL_CREATE_ENABLED === 'true' ||
    ['PILOT', 'OWNER_URL', 'TIMEOUT_MS'].some(
      (suffix) => api[`GAME_WHOLE_COURT_CHECKOUT_${suffix}`] !== undefined,
    )
  )
    fail('schedule_secret_policy');
  if (
    expected &&
    (Object.keys(api).length !== Object.keys(expected).length ||
      Object.entries(expected).some(([key, value]) => api[key] !== value))
  )
    fail('schedule_running_environment');
}

export function validateTimewebScheduleSecretDelta(
  previousDir,
  candidateDir,
  expectedUid = 0,
  expectedGid = 0,
) {
  const dirs = [previousDir, candidateDir];
  const describe = (dir) => describeTimewebRuntimeSecretSet(dir, expectedUid, expectedGid);
  const [previous, candidate] = dirs.map(describe);
  if (previous.releaseId === candidate.releaseId) fail('schedule_secret_identity');
  const scheduleLegacy = previous.releaseId === SCHEDULE_LEGACY_RUNTIME_SET_ID;
  const parse = scheduleLegacy
    ? parseTimewebScheduleRuntimeEnvironment
    : parseTimewebSecretEnvironment;
  const previousEnv = {};
  const candidateEnv = {};
  for (const [service, name] of Object.entries(FILE_BY_SERVICE)) {
    const [oldBytes, newBytes] = dirs.map((dir) =>
      readRegularFile(join(dir, name), expectedUid, 0o600, 'swap_file_security'),
    );
    previousEnv[service] = parse(oldBytes);
    candidateEnv[service] = parse(newBytes);
    if (service === 'api') {
      validateTimewebScheduleRunningEnvironment(previousEnv.api, false);
      validateTimewebScheduleRunningEnvironment(candidateEnv.api, true);
      if (
        oldBytes.at(-1) !== 10 ||
        !newBytes.equals(Buffer.concat([oldBytes, Buffer.from(SCHEDULE_ENV_LINE)]))
      )
        fail('schedule_secret_delta');
    } else if (!oldBytes.equals(newBytes)) fail('schedule_secret_delta');
  }
  for (const env of [previousEnv, candidateEnv])
    validateRuntimeEnvironments(
      env,
      { host: 'lk2.padlhub.su', tenantKey: 'local-padel' },
      scheduleLegacy,
    );
  const [oldAfter, newAfter] = dirs.map(describe);
  if (
    JSON.stringify(oldAfter) !== JSON.stringify(previous) ||
    JSON.stringify(newAfter) !== JSON.stringify(candidate)
  )
    fail('schedule_secret_drift');
}

const CUP_SUPPORT_HANDOFF_FLAG = 'CUP_SUPPORT_STAGING_HANDOFF_ENABLED';
const CUP_SUPPORT_HANDOFF_SECRET = 'CUP_SUPPORT_STAGING_HANDOFF_SECRET';
export const CUP_SUPPORT_LEGACY_RUNTIME_SET_ID =
  '43d4bd64e5ae2e1d2c64b30b7df48a5fdc67ec34-45551585649-1';

function appendCupSupportHandoff(apiBytes, encoded) {
  const previous = parseTimewebScheduleRuntimeEnvironment(apiBytes);
  if (
    Object.hasOwn(previous, CUP_SUPPORT_HANDOFF_FLAG) ||
    Object.hasOwn(previous, CUP_SUPPORT_HANDOFF_SECRET)
  )
    fail('cup_support_handoff_secret_delta');
  validateTimewebCupSupportHandoffEnvironment({
    ...previous,
    [CUP_SUPPORT_HANDOFF_FLAG]: 'true',
    [CUP_SUPPORT_HANDOFF_SECRET]: encoded,
  });
  return Buffer.concat([
    apiBytes,
    Buffer.from(`${CUP_SUPPORT_HANDOFF_FLAG}=true\n${CUP_SUPPORT_HANDOFF_SECRET}=${encoded}\n`),
  ]);
}

export function provisionTimewebCupSupportHandoffRuntimeSecrets({
  releaseId,
  expectedSourceSha,
  expectedSourceTree,
  configurationRoot = dirname(TARGET_DIR),
}) {
  assertReleaseId(releaseId);
  assertAbsoluteNormalizedPath(configurationRoot, 'cup_support_configuration_root');
  const expectedUid = process.getuid?.() ?? 0;
  const expectedGid = process.getgid?.() ?? 0;
  if (expectedUid === 0 && configurationRoot !== dirname(TARGET_DIR))
    fail('cup_support_configuration_root');
  const targetParent = join(configurationRoot, 'timeweb-beta-candidates', releaseId);
  return provisionRuntimeSet(
    {
      sourceDir: join(configurationRoot, 'timeweb-beta'),
      targetDir: join(targetParent, 'timeweb-beta'),
      backupRoot: join(targetParent, 'backups'),
      host: 'lk2.padlhub.su',
      tenantKey: 'local-padel',
      releaseId,
      expectedSourceSha,
      expectedSourceTree,
      expectedUid,
      expectedGid,
    },
    (sourceDir, uid, host, tenantKey, gid) => {
      assertDirectory(targetParent, uid);
      if (realpathSync(targetParent) !== targetParent) fail('cup_support_configuration_root');
      const key = decodeUtf8(
        readRegularFile(
          join(targetParent, 'cup-support-handoff.key'),
          uid,
          0o600,
          'cup_support_handoff_key_file',
        ),
      );
      if (!/^[A-Za-z0-9_-]{43}\n$/u.test(key)) fail('cup_support_handoff_key_file');
      const describe = () => describeTimewebRuntimeSecretSet(sourceDir, uid, gid);
      const previous = describe();
      const files = {};
      const environments = {};
      for (const [service, name] of Object.entries(FILE_BY_SERVICE)) {
        const original = readRegularFile(join(sourceDir, name), uid, 0o600, 'swap_file_security');
        if (createHash('sha256').update(original).digest('hex') !== previous.files[name])
          fail('cup_support_handoff_secret_drift');
        files[name] =
          service === 'api' ? appendCupSupportHandoff(original, key.slice(0, -1)) : original;
        environments[service] = parseTimewebScheduleRuntimeEnvironment(files[name]);
      }
      validateRuntimeEnvironments(
        environments,
        { host, tenantKey },
        previous.releaseId === CUP_SUPPORT_LEGACY_RUNTIME_SET_ID,
      );
      if (JSON.stringify(describe()) !== JSON.stringify(previous))
        fail('cup_support_handoff_secret_drift');
      const keys = Object.fromEntries(
        Object.entries(environments).map(([service, env]) => [service, Object.keys(env).sort()]),
      );
      return { files, keys };
    },
  );
}

export function validateTimewebCupSupportHandoffSecretDelta(
  previousDir,
  candidateDir,
  expectedUid = 0,
  expectedGid = 0,
) {
  const dirs = [previousDir, candidateDir];
  const describe = () =>
    dirs.map((dir) => describeTimewebRuntimeSecretSet(dir, expectedUid, expectedGid));
  const [previous, candidate] = describe();
  if (previous.releaseId === candidate.releaseId) fail('cup_support_handoff_secret_identity');
  const [previousEnv, candidateEnv] = [{}, {}];
  for (const [service, name] of Object.entries(FILE_BY_SERVICE)) {
    const [oldBytes, newBytes] = dirs.map((dir) =>
      readRegularFile(join(dir, name), expectedUid, 0o600, 'swap_file_security'),
    );
    previousEnv[service] = parseTimewebScheduleRuntimeEnvironment(oldBytes);
    candidateEnv[service] = parseTimewebScheduleRuntimeEnvironment(newBytes);
    if (service !== 'api') {
      if (!oldBytes.equals(newBytes)) fail('cup_support_handoff_secret_delta');
      continue;
    }
    if (
      !newBytes.equals(
        appendCupSupportHandoff(oldBytes, candidateEnv.api[CUP_SUPPORT_HANDOFF_SECRET]),
      )
    )
      fail('cup_support_handoff_secret_delta');
  }
  const identity = { host: 'lk2.padlhub.su', tenantKey: 'local-padel' };
  for (const environment of [previousEnv, candidateEnv])
    validateRuntimeEnvironments(
      environment,
      identity,
      previous.releaseId === CUP_SUPPORT_LEGACY_RUNTIME_SET_ID,
    );
  if (JSON.stringify(describe()) !== JSON.stringify([previous, candidate]))
    fail('cup_support_handoff_secret_drift');
}

// This validator prepares dormant material only. It never rotates a key, enables a
// feature, edits a file, or provisions the corresponding LK1 verifier.
export function validateTimewebDormantJoinSecretDelta(
  previousDir,
  candidateDir,
  verifierPublicKeySha256,
  expectedUid = 0,
  expectedGid = 0,
) {
  if (!/^[a-f0-9]{64}$/.test(verifierPublicKeySha256 ?? '')) fail('join_verifier_identity');
  const before = [previousDir, candidateDir].map((dir) =>
    describeTimewebRuntimeSecretSet(dir, expectedUid, expectedGid),
  );
  const allowed = new Set([
    'GAME_COMMERCIAL_JOIN_ENABLED',
    'GAME_COMMERCIAL_JOIN_OWNER_BASE_URL',
    'SUBSCRIPTION_RUNTIME_BASE_URL',
    'SUBSCRIPTION_RUNTIME_INTEGRATION_TOKEN',
    'SUBSCRIPTION_RUNTIME_DELEGATION_PRIVATE_KEYS',
    'SUBSCRIPTION_RUNTIME_DELEGATION_ACTIVE_KEY_ID',
    'SUBSCRIPTION_RUNTIME_DELEGATION_ISSUER',
    'SUBSCRIPTION_RUNTIME_DELEGATION_AUDIENCE',
  ]);
  const previousEnvironments = {},
    environments = {};
  for (const [service, name] of Object.entries(FILE_BY_SERVICE)) {
    const previous = readRegularFile(
      join(previousDir, name),
      expectedUid,
      0o600,
      'swap_file_security',
    );
    const candidate = readRegularFile(
      join(candidateDir, name),
      expectedUid,
      0o600,
      'swap_file_security',
    );
    const oldValues = parseTimewebSecretEnvironment(previous);
    const next = parseTimewebSecretEnvironment(candidate);
    if (service !== 'api' && !previous.equals(candidate)) fail('non_join_secret_delta');
    if (service === 'api') {
      if (previous.at(-1) !== 10 || !candidate.subarray(0, previous.length).equals(previous))
        fail('non_join_secret_delta');
      const additions = parseTimewebSecretEnvironment(candidate.subarray(previous.length));
      if (
        !Object.keys(additions).length ||
        Object.keys(additions).some((key) => !allowed.has(key) || Object.hasOwn(oldValues, key))
      )
        fail('non_join_secret_delta');
      if (
        oldValues.SUBSCRIPTION_RUNTIME_WARN_MODE !== 'OFF' ||
        next.SUBSCRIPTION_RUNTIME_WARN_MODE !== 'OFF' ||
        (oldValues.GAME_COMMERCIAL_JOIN_ENABLED !== undefined &&
          oldValues.GAME_COMMERCIAL_JOIN_ENABLED !== 'false') ||
        next.GAME_COMMERCIAL_JOIN_ENABLED !== 'false' ||
        [...allowed].some((key) => !next[key])
      )
        fail('join_not_dormant_or_incomplete');
      validateTimewebCommercialRuntime(next, fail);
      const keys = parseTimewebDelegationKeyring(
        next.SUBSCRIPTION_RUNTIME_DELEGATION_PRIVATE_KEYS,
        fail,
      );
      const selected = keys[next.SUBSCRIPTION_RUNTIME_DELEGATION_ACTIVE_KEY_ID];
      if (!selected) fail('delegation_active_key_missing');
      const publicDer = createPublicKey(createPrivateKey(selected)).export({
        type: 'spki',
        format: 'der',
      });
      if (createHash('sha256').update(publicDer).digest('hex') !== verifierPublicKeySha256)
        fail('join_verifier_identity');
    }
    previousEnvironments[service] = oldValues;
    environments[service] = next;
  }
  for (const values of [previousEnvironments, environments])
    validateTimewebRuntimeEnvironments(values, {
      host: 'lk2.padlhub.su',
      tenantKey: 'local-padel',
    });
  const after = [previousDir, candidateDir].map((dir) =>
    describeTimewebRuntimeSecretSet(dir, expectedUid, expectedGid),
  );
  if (JSON.stringify(before) !== JSON.stringify(after)) fail('swap_identity_drift');
}

// Exactly three recoverable layouts: old target + prepared candidate; old backup + prepared
// candidate + missing target; candidate target + old backup. Never overwrite a foreign directory.
export function transitionPreparedTimewebRuntimeSecrets({
  direction,
  targetDir,
  candidateDir,
  backupDir,
  previous,
  candidate,
  planSha256,
  expectedUid = 0,
  expectedGid = 0,
  afterRename = () => {},
}) {
  if (!['install', 'restore'].includes(direction) || !/^[a-f0-9]{64}$/.test(planSha256 ?? ''))
    fail('swap_operation');
  for (const path of [targetDir, candidateDir, backupDir])
    assertAbsoluteNormalizedPath(path, 'swap_path');
  for (const value of [previous, candidate]) {
    if (
      !value ||
      Object.keys(value).sort().join(',') !== 'device,files,inode,releaseId' ||
      !Number.isSafeInteger(value.device) ||
      value.device < 0 ||
      !Number.isSafeInteger(value.inode) ||
      value.inode < 1 ||
      !value.files ||
      Object.keys(value.files).sort().join(',') !== [...FILES, IDENTITY_FILE].sort().join(',') ||
      !Object.values(value.files).every((v) => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v))
    )
      fail('swap_snapshot');
    assertReleaseId(value.releaseId);
  }
  if (
    previous.releaseId === candidate.releaseId ||
    basename(targetDir) !== 'timeweb-beta' ||
    candidateDir !==
      join(dirname(targetDir), 'timeweb-beta-candidates', candidate.releaseId, 'timeweb-beta') ||
    backupDir !==
      join(
        dirname(targetDir),
        'timeweb-beta-backups',
        `${previous.releaseId}--replaced-by--${candidate.releaseId}`,
      )
  )
    fail('swap_path');
  const parents = [
    dirname(targetDir),
    dirname(dirname(candidateDir)),
    dirname(candidateDir),
    dirname(backupDir),
  ].map((path) => {
    if (realpathSync(path) !== path) fail('swap_path');
    const value = assertDirectory(path, expectedUid);
    if (value.gid !== expectedGid) fail('swap_group');
    return value;
  });
  if (parents.some((v) => v.dev !== previous.device || v.dev !== candidate.device))
    fail('swap_filesystem');
  const lockPath = join(dirname(targetDir), '.timeweb-beta.provision.lock');
  const lock = readRegularFile(lockPath, expectedUid, 0o600, 'swap_lock_security');
  const lockIdentity = lstatSync(lockPath);
  if (
    lockIdentity.gid !== expectedGid ||
    lock.toString() !==
      `${JSON.stringify({ schema: 'PHUB_TIMEWEB_RUNTIME_SWAP_LOCK_V1', planSha256, targetDir, candidateDir, backupDir, previous, candidate })}\n`
  )
    fail('swap_lock_identity');
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const present = (path) => {
    try {
      lstatSync(path);
      return true;
    } catch (error) {
      if (error.code === 'ENOENT') return false;
      throw error;
    }
  };
  const state = () => {
    const currentLock = lstatSync(lockPath);
    if (
      currentLock.dev !== lockIdentity.dev ||
      currentLock.ino !== lockIdentity.ino ||
      currentLock.gid !== expectedGid ||
      !readRegularFile(lockPath, expectedUid, 0o600, 'swap_lock_security').equals(lock)
    )
      fail('swap_lock_identity');
    const at = (path) =>
      present(path) ? describeTimewebRuntimeSecretSet(path, expectedUid, expectedGid) : null;
    const target = at(targetDir),
      prepared = at(candidateDir),
      backup = at(backupDir);
    if (same(target, previous) && same(prepared, candidate) && backup === null) return 'PREVIOUS';
    if (target === null && same(prepared, candidate) && same(backup, previous)) return 'GAP';
    if (same(target, candidate) && prepared === null && same(backup, previous)) return 'CANDIDATE';
    fail('swap_identity_drift');
  };
  const move = (from, to, phase) => {
    if (present(to)) fail('swap_destination_exists');
    renameSync(from, to);
    afterRename(phase); // Rehearsal hook; the live entry never accepts an injection.
    syncDirectory(dirname(from));
    syncDirectory(dirname(to));
  };
  let current = state();
  if (direction === 'install') {
    if (current === 'PREVIOUS') {
      move(targetDir, backupDir, 'previous-moved');
      current = state();
    }
    if (current === 'GAP') {
      move(candidateDir, targetDir, 'candidate-moved');
      current = state();
    }
    if (current !== 'CANDIDATE') fail('swap_incomplete');
  } else {
    if (current === 'CANDIDATE') {
      move(targetDir, candidateDir, 'candidate-returned');
      current = state();
    }
    if (current === 'GAP') {
      move(backupDir, targetDir, 'previous-restored');
      current = state();
    }
    if (current !== 'PREVIOUS') fail('swap_incomplete');
  }
  return { status: direction === 'install' ? 'INSTALLED' : 'RESTORED', planSha256 };
}

function parseArguments(argv) {
  const values = {};
  let dryRun = false;
  for (let index = 0; index < argv.length; index += 1) {
    const option = argv[index];
    if (option === '--dry-run') {
      if (dryRun) fail('usage');
      dryRun = true;
      continue;
    }
    const value = argv[index + 1];
    if (!option?.startsWith('--') || !value || Object.hasOwn(values, option)) fail('usage');
    values[option] = value;
    index += 1;
  }
  const allowed = new Set([
    '--source-dir',
    '--host',
    '--tenant-key',
    '--release-id',
    '--expected-source-sha',
    '--expected-source-tree',
    '--expected-current-release-id',
  ]);
  if (Object.keys(values).some((key) => !allowed.has(key))) fail('usage');
  for (const key of [
    '--source-dir',
    '--host',
    '--tenant-key',
    '--release-id',
    '--expected-source-sha',
    '--expected-source-tree',
  ]) {
    if (!values[key]) fail('usage');
  }
  return { values, dryRun };
}

function main() {
  if (process.getuid?.() !== 0) fail('root_required');
  const { values, dryRun } = parseArguments(process.argv.slice(2));
  const result = provisionTimewebBetaRuntimeSecrets({
    sourceDir: values['--source-dir'],
    host: values['--host'],
    tenantKey: values['--tenant-key'],
    releaseId: values['--release-id'],
    expectedSourceSha: values['--expected-source-sha'],
    expectedSourceTree: values['--expected-source-tree'],
    expectedCurrentReleaseId: values['--expected-current-release-id'] ?? null,
    dryRun,
  });
  process.stdout.write(`${JSON.stringify(result)}\n`);
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  try {
    main();
  } catch (error) {
    const reason = error instanceof TimewebSecretProvisionError ? error.reason : 'validation_error';
    process.stderr.write(`TIMEWEB_BETA_SECRET_PROVISION_FAILED|reason=${reason}\n`);
    process.exitCode = 1;
  }
}
