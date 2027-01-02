import {
  chmodSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createHash, createPublicKey, generateKeyPairSync, randomUUID } from 'node:crypto';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { loadConfig, loadRealtimeConfig, loadWorkerConfig } from '../packages/config/src/index.js';
import {
  CUP_SUPPORT_LEGACY_RUNTIME_SET_ID,
  describeTimewebRuntimeSecretSet,
  validateTimewebCupSupportHandoffSecretDelta,
  validateTimewebPlayerLookupSecretDelta,
  validateTimewebFcmSecretDelta,
  validateTimewebDormantJoinSecretDelta,
  validateTimewebScheduleRunningEnvironment,
  validateTimewebScheduleSecretDelta,
  parseTimewebScheduleRuntimeEnvironment,
  provisionTimewebScheduleRuntimeSecrets,
  transitionPreparedTimewebRuntimeSecrets,
  parseTimewebSecretEnvironment,
  provisionTimewebBetaRuntimeSecrets,
  validateTimewebRuntimeEnvironments,
} from './provision-timeweb-beta-runtime-secrets.js';
import {
  createSecretFixture,
  encodeEnvironment,
  host,
  releaseId,
  safeRuntimeEnvironments,
  sourceSha,
  sourceTree,
  tenantKey,
} from './timeweb-beta-activation-inputs.fixture.js';

const roots: string[] = [];
const uid = process.getuid?.() ?? 0;
const gid = process.getgid?.() ?? 0;
const options = (fixture: ReturnType<typeof createSecretFixture>, overrides = {}) => ({
  sourceDir: fixture.sourceDir,
  targetDir: fixture.targetDir,
  backupRoot: fixture.backupRoot,
  host,
  tenantKey,
  releaseId,
  expectedSourceSha: sourceSha,
  expectedSourceTree: sourceTree,
  expectedUid: uid,
  expectedGid: gid,
  ...overrides,
});

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fixture() {
  const value = createSecretFixture();
  roots.push(value.root);
  return value;
}

function installedReleaseId(targetDir: string): string {
  const parsed: unknown = JSON.parse(
    readFileSync(join(targetDir, '.release-identity.json'), 'utf8'),
  );
  if (
    parsed === null ||
    typeof parsed !== 'object' ||
    !('releaseId' in parsed) ||
    typeof parsed.releaseId !== 'string'
  )
    throw new Error('invalid synthetic release identity');
  return parsed.releaseId;
}

describe('Timeweb beta runtime secret provisioner', () => {
  it('keeps the flat JSON endpoint-encryption keyring byte-exact', () => {
    const first = Buffer.alloc(32, 1).toString('base64');
    const second = Buffer.alloc(32, 2).toString('base64');
    const keyring = `{"v1":"${first}","v2":"${second}"}`;
    const parsed = parseTimewebSecretEnvironment(
      Buffer.from(`NOTIFICATION_ENDPOINT_ENCRYPTION_KEYS=${keyring}\n`, 'utf8'),
    );
    expect(parsed).toEqual({ NOTIFICATION_ENDPOINT_ENCRYPTION_KEYS: keyring });
    expect(JSON.parse(parsed.NOTIFICATION_ENDPOINT_ENCRYPTION_KEYS!)).toEqual({
      v1: first,
      v2: second,
    });
  });

  it.each([
    ['an interpolation metacharacter inside the keyring', '{"v1":"a$b"}'],
    ['a comment metacharacter inside the keyring', '{"v1":"a#b"}'],
    ['a keyring that does not start with an object', '["v1"]'],
    ['a nested keyring object', '{"v1":{"v2":"a"}}'],
    ['a keyring with an unquoted key', '{v1:"a"}'],
  ])('rejects %s', (_name, value) => {
    expect(() =>
      parseTimewebSecretEnvironment(
        Buffer.from(`NOTIFICATION_ENDPOINT_ENCRYPTION_KEYS=${value}\n`, 'utf8'),
      ),
    ).toThrow('compose_metacharacter');
  });

  it('rejects a JSON object for a key outside the keyring allowlist', () => {
    expect(() =>
      parseTimewebSecretEnvironment(Buffer.from('JWT_ACCESS_SECRET={"v1":"a"}\n', 'utf8')),
    ).toThrow('compose_metacharacter');
  });

  it.each([
    ['a base64url entry', '{"v1":"-base64url_value_with_dash_and_underscore-"}'],
    ['a short entry', `{"v1":"${Buffer.alloc(16, 7).toString('base64')}"}`],
    ['a long entry', `{"v1":"${Buffer.alloc(64, 7).toString('base64')}"}`],
    ['a non-canonical entry', `{"v1":"${Buffer.alloc(32, 7).toString('base64')}x"}`],
  ])('rejects a keyring with %s that the runtime would refuse to load', (_name, value) => {
    expect(() =>
      parseTimewebSecretEnvironment(
        Buffer.from(`NOTIFICATION_ENDPOINT_ENCRYPTION_KEYS=${value}\n`, 'utf8'),
      ),
    ).toThrow('endpoint_keyring_entry_invalid');
  });

  it.each([
    ['VIVA_OAUTH_ALLOWED_PROVIDERS', undefined],
    ['VIVA_OAUTH_ALLOWED_PROVIDERS', 'vkid,yandex'],
    ['VIVA_OAUTH_SUBJECT_PROVISIONING_ENABLED', undefined],
    ['VIVA_OAUTH_SUBJECT_PROVISIONING_ENABLED', 'false'],
  ])('rejects a Yandex beta environment with %s=%s', (key, value) => {
    const environments = safeRuntimeEnvironments();
    if (value === undefined) delete environments.api![key];
    else environments.api![key] = value;
    expect(() => validateTimewebRuntimeEnvironments(environments, { host, tenantKey })).toThrow();
  });

  it('validates a dedicated CUP Home token before provisioning the API', () => {
    const env = safeRuntimeEnvironments();
    const verify = () => validateTimewebRuntimeEnvironments(env, { host, tenantKey });
    for (const weak of ['bad', 'x'.repeat(43), ' '.repeat(43)]) {
      env.api!.CUP_HOME_EVENTS_TOKEN = weak;
      expect(verify).toThrow('env_cup_home_events_configuration');
    }
    const token = Buffer.from(Array.from({ length: 32 }, (_, i) => i + 6)).toString('base64url');
    env.api!.CUP_HOME_EVENTS_TOKEN = token;
    expect(verify).not.toThrow();
    expect(JSON.stringify(loadConfig(env.api))).not.toContain(token);
    env.api!.OTEL_SERVICE_INSTANCE_ID = token;
    expect(verify).toThrow('env_cup_home_events_key_reused');
  });

  it('accepts an isolated player lookup key only in the matching API and rejects reuse across services', () => {
    const env = safeRuntimeEnvironments();
    const credential = 'synthetic-player-card-lookup-credential';
    Object.assign(env.api!, {
      VIVA_PLAYER_LINK_TENANT_KEY: tenantKey,
      PLAYER_IDENTITY_LINK_ENABLED: 'true',
      VIVA_PLAYER_LOOKUP_API_KEY: credential,
    });
    const verify = () => validateTimewebRuntimeEnvironments(env, { host, tenantKey });
    expect(verify).not.toThrow();
    const config = loadConfig(env.api);
    expect(JSON.stringify(config)).not.toContain(credential);
    expect(config.VIVA_API_KEY).toBeUndefined();
    expect(config.VIVA_API_URL).toBeUndefined();
    env.worker!.OTEL_SERVICE_INSTANCE_ID = credential;
    expect(verify).toThrow('env_player_lookup_reused');
    delete env.api!.VIVA_PLAYER_LOOKUP_API_KEY;
    expect(verify).toThrow('env_player_lookup_scope');
  });

  it('admits the CUP engagement secret for the API only and keeps it out of the plan', () => {
    expect(() =>
      validateTimewebRuntimeEnvironments(safeRuntimeEnvironments(), { host, tenantKey }),
    ).not.toThrow();

    // The key stays optional: without it the API answers a stable 503 instead of recording an
    // engagement, so a release that does not enable CUP delivery yet still validates.
    const disabled = safeRuntimeEnvironments();
    delete disabled.api!.PROMOTIONS_ENGAGEMENT_SECRET;
    expect(() => validateTimewebRuntimeEnvironments(disabled, { host, tenantKey })).not.toThrow();

    // The egress secret belongs to the API only; the isolated worker and realtime fail closed.
    for (const service of ['worker', 'realtime'] as const) {
      const widened = safeRuntimeEnvironments();
      widened[service]!.PROMOTIONS_ENGAGEMENT_SECRET = 'synthetic-promotions-engagement-value';
      expect(() => validateTimewebRuntimeEnvironments(widened, { host, tenantKey })).toThrow(
        'unknown_key',
      );
    }

    const value = fixture();
    const plan = JSON.stringify(
      provisionTimewebBetaRuntimeSecrets({ ...options(value), dryRun: true }),
    );
    expect(plan).toContain('PROMOTIONS_ENGAGEMENT_SECRET');
    expect(plan).not.toContain(safeRuntimeEnvironments().api!.PROMOTIONS_ENGAGEMENT_SECRET);
  });

  it('rejects a release not bound to the exact local source before creating a target', () => {
    const value = fixture();
    const wrongSource = 'f'.repeat(40);
    expect(() =>
      provisionTimewebBetaRuntimeSecrets(
        options(value, {
          releaseId: `${wrongSource}-12345678901-1`,
          expectedSourceSha: wrongSource,
        }),
      ),
    ).toThrow('frozen_source_identity');
    expect(existsSync(value.targetParent)).toBe(false);

    expect(() =>
      provisionTimewebBetaRuntimeSecrets(
        options(value, {
          expectedSourceTree: 'e'.repeat(40),
        }),
      ),
    ).toThrow('frozen_source_identity');
    expect(existsSync(value.targetParent)).toBe(false);
  });

  it('dry-runs without writes or secret values, then atomically provisions 0700/0600 files', () => {
    const value = fixture();
    const plan = provisionTimewebBetaRuntimeSecrets({ ...options(value), dryRun: true });
    expect(plan.dryRun).toBe(true);
    expect(existsSync(value.targetParent)).toBe(false);
    const report = JSON.stringify(plan);
    expect(report).toContain('JWT_ACCESS_SECRET');
    expect(report).not.toContain(value.environments.api!.JWT_ACCESS_SECRET);

    const result = provisionTimewebBetaRuntimeSecrets(options(value));
    expect(result.previousBackedUp).toBe(false);
    expect(lstatSync(value.targetParent).mode & 0o777).toBe(0o700);
    expect(lstatSync(value.targetDir).mode & 0o777).toBe(0o700);
    for (const name of [
      'api.env',
      'worker.env',
      'realtime.env',
      'migrator.env',
      '.release-identity.json',
    ]) {
      const stat = lstatSync(join(value.targetDir, name));
      expect(stat.isFile()).toBe(true);
      expect(stat.nlink).toBe(1);
      expect(stat.mode & 0o777).toBe(0o600);
    }
    expect(
      JSON.parse(readFileSync(join(value.targetDir, '.release-identity.json'), 'utf8')),
    ).toEqual({
      schema: 'PHUB_TIMEWEB_SECRET_SET_V1',
      releaseId,
    });
  });

  it('requires dedicated provisioning for the signed support configuration', () => {
    const value = fixture();
    const api = join(value.sourceDir, 'api.env');
    const original = readFileSync(api, 'utf8');
    const syntheticKey = Buffer.alloc(32, 133).toString('base64url');
    writeFileSync(
      api,
      original +
        `CUP_SUPPORT_STAGING_HANDOFF_ENABLED=true\nCUP_SUPPORT_STAGING_HANDOFF_SECRET=${syntheticKey}\n`,
    );
    expect(() => provisionTimewebBetaRuntimeSecrets({ ...options(value), dryRun: true })).toThrow(
      'cup_support_handoff_dedicated_provision_required',
    );
    expect(existsSync(value.targetParent)).toBe(false);
  });

  it('prepares the documented isolated candidate with an explicit private sibling backupRoot', () => {
    const value = fixture(),
      parent = join(value.root, 'timeweb-beta-candidates', releaseId),
      targetDir = join(parent, 'timeweb-beta'),
      backupRoot = join(parent, 'backups');
    mkdirSync(join(value.root, 'timeweb-beta-candidates'), { mode: 0o700 });
    const result = provisionTimewebBetaRuntimeSecrets(
      options(value, { targetDir, backupRoot, expectedCurrentReleaseId: null }),
    );
    expect(result.previousBackedUp).toBe(false);
    expect(installedReleaseId(targetDir)).toBe(releaseId);
    expect(lstatSync(parent).mode & 0o777).toBe(0o700);
    expect(lstatSync(targetDir).mode & 0o777).toBe(0o700);
    expect(existsSync(value.targetDir)).toBe(false);
  });

  it(
    'rotates only from the exact expected identity and restores it on handled failure',
    { timeout: 15_000 },
    () => {
      const value = fixture();
      provisionTimewebBetaRuntimeSecrets(options(value));
      const nextRelease = `${sourceSha}-12345678902-1`;
      expect(() =>
        provisionTimewebBetaRuntimeSecrets(
          options(value, {
            releaseId: nextRelease,
            expectedCurrentReleaseId: `${sourceSha}-999-1`,
          }),
        ),
      ).toThrow('current_release_identity_mismatch');
      expect(() =>
        provisionTimewebBetaRuntimeSecrets(
          options(value, {
            releaseId: nextRelease,
            expectedCurrentReleaseId: releaseId,
            failAfter: 'backup',
          }),
        ),
      ).toThrow('injected_failure');
      expect(installedReleaseId(value.targetDir)).toBe(releaseId);
      expect(
        readdirSync(value.targetParent).some((name) => name.startsWith('.timeweb-beta.incoming-')),
      ).toBe(false);
      expect(() =>
        provisionTimewebBetaRuntimeSecrets(
          options(value, {
            releaseId: nextRelease,
            expectedCurrentReleaseId: releaseId,
            failAfter: 'install',
          }),
        ),
      ).toThrow('injected_failure');
      expect(installedReleaseId(value.targetDir)).toBe(releaseId);

      const result = provisionTimewebBetaRuntimeSecrets(
        options(value, { releaseId: nextRelease, expectedCurrentReleaseId: releaseId }),
      );
      expect(result.previousBackedUp).toBe(true);
      expect(installedReleaseId(value.targetDir)).toBe(nextRelease);
    },
  );

  it('preserves durable transaction evidence when rollback cannot complete', () => {
    const value = fixture();
    provisionTimewebBetaRuntimeSecrets(options(value));
    const nextRelease = `${sourceSha}-12345678902-1`;
    expect(() =>
      provisionTimewebBetaRuntimeSecrets(
        options(value, {
          releaseId: nextRelease,
          expectedCurrentReleaseId: releaseId,
          failAfter: 'recovery',
        }),
      ),
    ).toThrow('injected_recovery_failure');
    expect(existsSync(join(value.targetParent, '.timeweb-beta.provision.lock'))).toBe(true);
    expect(existsSync(value.targetDir)).toBe(false);
    expect(
      readdirSync(value.targetParent).some((name) => name.startsWith('.timeweb-beta.incoming-')),
    ).toBe(true);
  });

  it('dry-run stops read-only when any transaction marker is present', () => {
    const value = fixture();
    mkdirSync(value.targetParent, { recursive: true, mode: 0o700 });
    writeFileSync(join(value.targetParent, '.timeweb-beta.provision.lock'), '{}\n', {
      mode: 0o600,
    });
    expect(() => provisionTimewebBetaRuntimeSecrets({ ...options(value), dryRun: true })).toThrow(
      'provision_transaction_present',
    );
  });

  it.each([
    [
      'duplicate key',
      (value: ReturnType<typeof createSecretFixture>) => {
        const path = join(value.sourceDir, 'api.env');
        writeFileSync(path, `${readFileSync(path, 'utf8')}APP_ENV=staging\n`, { mode: 0o600 });
      },
      'duplicate_key',
    ],
    [
      'empty value',
      (value: ReturnType<typeof createSecretFixture>) => {
        writeFileSync(join(value.sourceDir, 'api.env'), 'APP_ENV=\n', { mode: 0o600 });
      },
      'empty_value',
    ],
    [
      'NUL',
      (value: ReturnType<typeof createSecretFixture>) => {
        writeFileSync(join(value.sourceDir, 'api.env'), Buffer.from('APP_ENV=stag\0ing\n'), {
          mode: 0o600,
        });
      },
      'nul_value',
    ],
    [
      'invalid UTF-8',
      (value: ReturnType<typeof createSecretFixture>) => {
        writeFileSync(
          join(value.sourceDir, 'api.env'),
          Buffer.from([0x41, 0x3d, 0xc3, 0x28, 0x0a]),
          { mode: 0o600 },
        );
      },
      'invalid_encoding',
    ],
    [
      'CR newline',
      (value: ReturnType<typeof createSecretFixture>) => {
        writeFileSync(join(value.sourceDir, 'api.env'), 'APP_ENV=staging\r\n', { mode: 0o600 });
      },
      'forbidden_newline',
    ],
    [
      'unknown key',
      (value: ReturnType<typeof createSecretFixture>) => {
        const path = join(value.sourceDir, 'api.env');
        writeFileSync(path, `${readFileSync(path, 'utf8')}UNEXPECTED_KEY=value\n`, { mode: 0o600 });
      },
      'unknown_key',
    ],
    [
      'Compose interpolation metacharacter',
      (value: ReturnType<typeof createSecretFixture>) => {
        const environments = safeRuntimeEnvironments();
        environments.api!.JWT_ACCESS_SECRET = '${CALLER_CONTROLLED_VALUE}';
        writeFileSync(join(value.sourceDir, 'api.env'), encodeEnvironment(environments.api!), {
          mode: 0o600,
        });
      },
      'compose_metacharacter',
    ],
  ])('fails closed on %s', (_name, mutate, reason) => {
    const value = fixture();
    mutate(value);
    expect(() => provisionTimewebBetaRuntimeSecrets(options(value))).toThrow(reason);
    expect(existsSync(value.targetDir)).toBe(false);
  });

  it('rejects missing and unexpected files', () => {
    const missing = fixture();
    rmSync(join(missing.sourceDir, 'worker.env'));
    expect(() => provisionTimewebBetaRuntimeSecrets(options(missing))).toThrow('source_file_set');

    const unknown = fixture();
    writeFileSync(join(unknown.sourceDir, 'extra.env'), 'VALUE=synthetic\n', { mode: 0o600 });
    expect(() => provisionTimewebBetaRuntimeSecrets(options(unknown))).toThrow('source_file_set');
  });

  it('rejects symlinks, hardlinks and group-readable sources', () => {
    const symlink = fixture();
    const apiPath = join(symlink.sourceDir, 'api.env');
    const apiReal = join(symlink.root, 'api-real.env');
    rmSync(apiPath);
    writeFileSync(apiReal, encodeEnvironment(safeRuntimeEnvironments().api!), { mode: 0o600 });
    symlinkSync(apiReal, apiPath);
    expect(() => provisionTimewebBetaRuntimeSecrets(options(symlink))).toThrow(
      'source_file_security',
    );

    const hardlink = fixture();
    linkSync(join(hardlink.sourceDir, 'api.env'), join(hardlink.root, 'api-hardlink.env'));
    expect(() => provisionTimewebBetaRuntimeSecrets(options(hardlink))).toThrow(
      'source_file_security',
    );

    const readable = fixture();
    chmodSync(join(readable.sourceDir, 'api.env'), 0o640);
    expect(() => provisionTimewebBetaRuntimeSecrets(options(readable))).toThrow(
      'source_file_security',
    );
  });

  it('rejects historical staging paths and path traversal before creating a target', () => {
    const value = fixture();
    const staging = join(value.root, 'staging');
    mkdirSync(staging, { mode: 0o700 });
    const stagedSource = join(staging, 'source');
    mkdirSync(stagedSource, { mode: 0o700 });
    for (const name of readdirSync(value.sourceDir)) {
      writeFileSync(join(stagedSource, name), readFileSync(join(value.sourceDir, name)), {
        mode: 0o600,
      });
    }
    expect(() =>
      provisionTimewebBetaRuntimeSecrets(options(value, { sourceDir: stagedSource })),
    ).toThrow('source_path');
    expect(() =>
      provisionTimewebBetaRuntimeSecrets(
        options(value, { targetDir: `${value.targetDir}/../timeweb-beta` }),
      ),
    ).toThrow('target_path');
  });

  it('requires the replica count that staging Realtime config consumes', () => {
    const value = fixture();
    const realtime = { ...value.environments.realtime };
    delete realtime.REALTIME_EXPECTED_REPLICAS;
    writeFileSync(join(value.sourceDir, 'realtime.env'), encodeEnvironment(realtime), {
      mode: 0o600,
    });
    expect(() => provisionTimewebBetaRuntimeSecrets(options(value))).toThrow('missing_key');
  });

  it('matches startup config invariants for API, Realtime and the isolated Worker', () => {
    const environments = safeRuntimeEnvironments();
    expect(() => loadConfig(environments.api)).not.toThrow();
    expect(() => loadRealtimeConfig(environments.realtime)).not.toThrow();
    expect(() => loadWorkerConfig(environments.worker)).not.toThrow();
  });

  it.each([
    ['FCM_ENABLED', 'false'],
    ['FCM_PROJECT_ID', 'other-project'],
    ['FCM_APP_ID', 'com.cabinet.app'],
    ['FCM_ENVIRONMENT', 'PRODUCTION'],
    ['FCM_CREDENTIAL_FILE', '/etc/phub/timeweb-beta/api.env'],
    [
      'NOTIFICATION_ENDPOINT_ENCRYPTION_KEYS',
      JSON.stringify({ v1: Buffer.alloc(32, 7).toString('base64') }),
    ],
  ])('rejects mismatched FCM %s before creating a runtime secret set', (key, replacement) => {
    const value = fixture();
    for (const service of ['api', 'worker']) value.environments[service]!.FCM_ENABLED = 'true';
    value.environments.worker![key] = replacement;
    for (const service of ['api', 'worker'])
      writeFileSync(
        join(value.sourceDir, `${service}.env`),
        encodeEnvironment(value.environments[service]!),
      );
    expect(() => provisionTimewebBetaRuntimeSecrets(options(value))).toThrow('fcm_runtime_binding');
    expect(() => lstatSync(value.targetDir)).toThrow();
  });

  it('accepts a matching FCM preview and a legacy preview with all FCM keys absent', () => {
    for (const enabled of [true, false]) {
      const value = fixture();
      for (const service of ['api', 'worker']) {
        const environment = value.environments[service]!;
        if (enabled) environment.FCM_ENABLED = 'true';
        else
          for (const key of Object.keys(environment))
            if (key.startsWith('FCM_')) delete environment[key];
        writeFileSync(join(value.sourceDir, `${service}.env`), encodeEnvironment(environment));
      }
      expect(provisionTimewebBetaRuntimeSecrets(options(value, { dryRun: true })).dryRun).toBe(
        true,
      );
      expect(() => lstatSync(value.targetDir)).toThrow();
    }
  });

  it.each([
    [
      'production APP_ENV with staging-only Games reads',
      (environments: ReturnType<typeof safeRuntimeEnvironments>) => {
        environments.api!.APP_ENV = 'production';
      },
      'runtime_identity',
    ],
    [
      'phone subject linking enabled before its separate activation',
      (environments: ReturnType<typeof safeRuntimeEnvironments>) => {
        environments.api!.AUTH_PHONE_SUBJECT_LINK_ENABLED = 'true';
      },
      'runtime_identity',
    ],
    [
      'invalid Viva delegation key encoding',
      (environments: ReturnType<typeof safeRuntimeEnvironments>) => {
        environments.api!.VIVA_DELEGATION_ENCRYPTION_KEY = `${environments.api!.VIVA_DELEGATION_ENCRYPTION_KEY}x`;
      },
      'delegation_key_encoding',
    ],
    [
      'unexpected initial Realtime replica count',
      (environments: ReturnType<typeof safeRuntimeEnvironments>) => {
        environments.realtime!.REALTIME_EXPECTED_REPLICAS = '2';
      },
      'realtime_replica_identity',
    ],
    [
      'an API origin that the target contract does not declare',
      (environments: ReturnType<typeof safeRuntimeEnvironments>) => {
        environments.api!.CORS_ORIGINS = `${environments.api!.CORS_ORIGINS},https://cup.invalid`;
      },
      'runtime_identity',
    ],
    [
      'a CUP origin without the beta host',
      (environments: ReturnType<typeof safeRuntimeEnvironments>) => {
        environments.api!.CORS_ORIGINS = 'https://padlhub.su';
      },
      'runtime_identity',
    ],
    [
      'delegation key reused as a JWT key',
      (environments: ReturnType<typeof safeRuntimeEnvironments>) => {
        const delegationKey = environments.api!.VIVA_DELEGATION_ENCRYPTION_KEY;
        if (delegationKey === undefined) throw new Error('synthetic delegation key missing');
        environments.api!.JWT_ACCESS_SECRET = delegationKey;
      },
      'signing_key_identity',
    ],
  ])('rejects %s before provisioning', (_name, mutate, reason) => {
    const value = fixture();
    const environments = safeRuntimeEnvironments();
    mutate(environments);
    for (const [service, name] of Object.entries({
      api: 'api.env',
      worker: 'worker.env',
      realtime: 'realtime.env',
      migrator: 'migrator.env',
    }))
      writeFileSync(join(value.sourceDir, name), encodeEnvironment(environments[service]!), {
        mode: 0o600,
      });
    expect(() => provisionTimewebBetaRuntimeSecrets(options(value))).toThrow(reason);
  });

  it('rejects rotation when an installed current secret loses root-only mode', () => {
    const value = fixture();
    provisionTimewebBetaRuntimeSecrets(options(value));
    chmodSync(join(value.targetDir, 'api.env'), 0o640);
    expect(() =>
      provisionTimewebBetaRuntimeSecrets(
        options(value, {
          releaseId: `${sourceSha}-12345678902-1`,
          expectedCurrentReleaseId: releaseId,
        }),
      ),
    ).toThrow('current_secret_file_security');
  });

  it('serializes rotations and deterministically recovers a dead transaction after backup', () => {
    const value = fixture();
    provisionTimewebBetaRuntimeSecrets(options(value));
    const nextRelease = `${sourceSha}-12345678902-1`;
    const incomingPath = join(value.targetParent, '.timeweb-beta.incoming-2147483647-recovery');
    const backupDir = join(value.backupRoot, `${releaseId}--replaced-by--${nextRelease}`);
    mkdirSync(incomingPath, { mode: 0o700 });
    renameSync(value.targetDir, backupDir);
    const lockPath = join(value.targetParent, '.timeweb-beta.provision.lock');
    writeFileSync(
      lockPath,
      `${JSON.stringify({
        schema: 'PHUB_TIMEWEB_SECRET_PROVISION_TRANSACTION_V1',
        pid: 2147483647,
        releaseId: nextRelease,
        expectedCurrentReleaseId: releaseId,
        incomingPath,
        backupDir,
      })}\n`,
      { mode: 0o600 },
    );

    const result = provisionTimewebBetaRuntimeSecrets(
      options(value, { releaseId: nextRelease, expectedCurrentReleaseId: releaseId }),
    );
    expect(result.previousBackedUp).toBe(true);
    expect(installedReleaseId(value.targetDir)).toBe(nextRelease);
    expect(existsSync(lockPath)).toBe(false);
    expect(existsSync(incomingPath)).toBe(false);
  });

  it('parses only one terminal-newline environment record set', () => {
    expect(parseTimewebSecretEnvironment('ONE=value\n')).toEqual({ ONE: 'value' });
    expect(() => parseTimewebSecretEnvironment('ONE=value')).toThrow('terminal_newline');
    expect(() => parseTimewebSecretEnvironment('ONE=value\n\n')).toThrow('terminal_newline');
  });
});

describe('prepared API + Worker secret-set swap', () => {
  const lookupKey = 'synthetic-player-card-lookup-credential';
  function prepared(playerLookup: boolean | 'cup' = false) {
    const value = fixture();
    mkdirSync(value.targetParent, { mode: 0o700 });
    mkdirSync(value.targetDir, { mode: 0o700 });
    mkdirSync(value.backupRoot, { mode: 0o700 });
    const candidateRelease = `${'a'.repeat(40)}-123-1`,
      candidateDir = join(
        value.targetParent,
        'timeweb-beta-candidates',
        candidateRelease,
        'timeweb-beta',
      );
    mkdirSync(candidateDir, { mode: 0o700, recursive: true });
    const next = safeRuntimeEnvironments();
    if (playerLookup) {
      value.environments.api!.PLAYER_IDENTITY_LINK_ENABLED = 'true';
      next.api = {
        ...value.environments.api,
        VIVA_PLAYER_LINK_TENANT_KEY: tenantKey,
        ...(playerLookup === 'cup'
          ? {
              CUP_PLAYER_LOOKUP_SECRET: Buffer.from(
                Array.from({ length: 32 }, (_, i) => i),
              ).toString('base64url'),
            }
          : { VIVA_PLAYER_LOOKUP_API_KEY: lookupKey }),
      };
      for (const service of ['worker', 'realtime', 'migrator'])
        next[service] = value.environments[service]!;
    } else for (const service of ['api', 'worker']) next[service]!.FCM_ENABLED = 'true';
    for (const [service, name] of Object.entries({
      api: 'api.env',
      worker: 'worker.env',
      realtime: 'realtime.env',
      migrator: 'migrator.env',
    })) {
      writeFileSync(join(value.targetDir, name), encodeEnvironment(value.environments[service]!), {
        mode: 0o600,
      });
      writeFileSync(join(candidateDir, name), encodeEnvironment(next[service]!), { mode: 0o600 });
    }
    for (const [path, id] of [
      [value.targetDir, releaseId],
      [candidateDir, candidateRelease],
    ])
      writeFileSync(
        join(path!, '.release-identity.json'),
        JSON.stringify({ schema: 'PHUB_TIMEWEB_SECRET_SET_V1', releaseId: id }) + '\n',
        { mode: 0o600 },
      );
    const previous = describeTimewebRuntimeSecretSet(value.targetDir, uid, gid),
      candidate = describeTimewebRuntimeSecretSet(candidateDir, uid, gid),
      backupDir = join(value.backupRoot, `${releaseId}--replaced-by--${candidateRelease}`),
      planSha256 = 'b'.repeat(64),
      lockPath = join(value.targetParent, '.timeweb-beta.provision.lock');
    const swap = {
      targetDir: value.targetDir,
      candidateDir,
      backupDir,
      previous,
      candidate,
      planSha256,
      expectedUid: uid,
      expectedGid: gid,
    };
    writeFileSync(
      lockPath,
      JSON.stringify({
        schema: 'PHUB_TIMEWEB_RUNTIME_SWAP_LOCK_V1',
        planSha256,
        targetDir: value.targetDir,
        candidateDir,
        backupDir,
        previous,
        candidate,
      }) + '\n',
      { mode: 0o600 },
    );
    return { value, swap, lockPath };
  }
  it('allows the CUP-only activation without a Viva key and without exposing the secret', () => {
    const { swap } = prepared('cup');
    const snapshots = validateTimewebPlayerLookupSecretDelta(
      swap.targetDir,
      swap.candidateDir,
      uid,
      gid,
    );
    expect(snapshots).toEqual({ previous: swap.previous, candidate: swap.candidate });
    const api = parseTimewebSecretEnvironment(readFileSync(join(swap.candidateDir, 'api.env')));
    expect(api.VIVA_PLAYER_LOOKUP_API_KEY).toBeUndefined();
    expect(api.CUP_PLAYER_LOOKUP_SECRET).toHaveLength(43);
    expect(JSON.stringify(snapshots)).not.toContain(api.CUP_PLAYER_LOOKUP_SECRET);
  });
  it('binds the lookup-only delta to a redacted plan and restores the exact previous set after interruption', () => {
    const { swap, lockPath } = prepared(true);
    const snapshots = validateTimewebPlayerLookupSecretDelta(
      swap.targetDir,
      swap.candidateDir,
      uid,
      gid,
    );
    expect(snapshots).toEqual({ previous: swap.previous, candidate: swap.candidate });
    const dry = fixture();
    for (const file of ['api.env', 'worker.env', 'realtime.env', 'migrator.env'])
      writeFileSync(join(dry.sourceDir, file), readFileSync(join(swap.candidateDir, file)));
    const dryRun = provisionTimewebBetaRuntimeSecrets({ ...options(dry), dryRun: true });
    expect(JSON.stringify([snapshots, dryRun, readFileSync(lockPath, 'utf8')])).not.toContain(
      lookupKey,
    );
    expect(() =>
      transitionPreparedTimewebRuntimeSecrets({
        ...swap,
        direction: 'install',
        afterRename: (phase) => {
          if (phase === 'candidate-moved') throw Error('power loss');
        },
      }),
    ).toThrow('power loss');
    transitionPreparedTimewebRuntimeSecrets({ ...swap, direction: 'restore' });
    expect(describeTimewebRuntimeSecretSet(swap.targetDir, uid, gid)).toEqual(swap.previous);
    transitionPreparedTimewebRuntimeSecrets({ ...swap, direction: 'install' });
    transitionPreparedTimewebRuntimeSecrets({ ...swap, direction: 'restore' });
    expect(describeTimewebRuntimeSecretSet(swap.targetDir, uid, gid)).toEqual(swap.previous);
  });
  it.each(['api', 'worker', 'realtime', 'migrator'])(
    'rejects unrelated %s bytes without exposing a lookup key',
    (service) => {
      const { swap } = prepared(true);
      const path = join(swap.candidateDir, service + '.env');
      writeFileSync(path, readFileSync(path, 'utf8') + 'EXTRA=value\n');
      const verify = () =>
        validateTimewebPlayerLookupSecretDelta(swap.targetDir, swap.candidateDir, uid, gid);
      expect(verify).toThrow('player_lookup_secret_delta');
      expect(verify).not.toThrow(lookupKey);
    },
  );
  it('accepts only the FCM delta, moves original inodes, and reverses byte-exactly', () => {
    const f = prepared();
    validateTimewebFcmSecretDelta(f.swap.targetDir, f.swap.candidateDir, uid, gid);
    transitionPreparedTimewebRuntimeSecrets({ ...f.swap, direction: 'install' });
    expect(describeTimewebRuntimeSecretSet(f.swap.targetDir, uid, gid)).toEqual(f.swap.candidate);
    transitionPreparedTimewebRuntimeSecrets({ ...f.swap, direction: 'restore' });
    expect(describeTimewebRuntimeSecretSet(f.swap.targetDir, uid, gid)).toEqual(f.swap.previous);
    expect(existsSync(f.swap.backupDir)).toBe(false);
  });
  it.each(['previous-moved', 'candidate-moved', 'candidate-returned', 'previous-restored'])(
    'recovers a crash after %s with no overwrite',
    (phase) => {
      const f = prepared();
      if (phase.startsWith('candidate-returned') || phase === 'previous-restored')
        transitionPreparedTimewebRuntimeSecrets({ ...f.swap, direction: 'install' });
      expect(() =>
        transitionPreparedTimewebRuntimeSecrets({
          ...f.swap,
          direction: ['candidate-returned', 'previous-restored'].includes(phase)
            ? 'restore'
            : 'install',
          afterRename: (p) => {
            if (p === phase) throw Error('power loss');
          },
        }),
      ).toThrow('power loss');
      transitionPreparedTimewebRuntimeSecrets({ ...f.swap, direction: 'restore' });
      expect(describeTimewebRuntimeSecretSet(f.swap.targetDir, uid, gid)).toEqual(f.swap.previous);
      expect(describeTimewebRuntimeSecretSet(f.swap.candidateDir, uid, gid)).toEqual(
        f.swap.candidate,
      );
    },
  );
  it.each([
    'JWT_ACCESS_SECRET',
    'NOTIFICATION_ENDPOINT_ACTIVE_KEY_ID',
    'NOTIFICATION_ENDPOINT_ENCRYPTION_KEYS',
    'FCM_ENVIRONMENT',
  ])('rejects unrelated or production change %s before swapping', (key) => {
    const f = prepared(),
      path = join(f.swap.candidateDir, 'api.env'),
      env = parseTimewebSecretEnvironment(readFileSync(path));
    env[key] = key === 'FCM_ENVIRONMENT' ? 'PRODUCTION' : 'synthetic-changed';
    writeFileSync(path, encodeEnvironment(env));
    expect(() =>
      validateTimewebFcmSecretDelta(f.swap.targetDir, f.swap.candidateDir, uid, gid),
    ).toThrow();
    expect(describeTimewebRuntimeSecretSet(f.swap.targetDir, uid, gid)).toEqual(f.swap.previous);
  });
  it('rejects a symlink destination, changed snapshot and foreign lock without unlinking', () => {
    const f = prepared();
    symlinkSync(join(f.value.root, 'missing'), f.swap.backupDir);
    expect(() =>
      transitionPreparedTimewebRuntimeSecrets({ ...f.swap, direction: 'install' }),
    ).toThrow();
    expect(lstatSync(f.swap.backupDir).isSymbolicLink()).toBe(true);
    rmSync(f.swap.backupDir);
    writeFileSync(f.lockPath, 'foreign\n');
    expect(() =>
      transitionPreparedTimewebRuntimeSecrets({ ...f.swap, direction: 'install' }),
    ).toThrow('swap_lock_identity');
    expect(readFileSync(f.lockPath, 'utf8')).toBe('foreign\n');
  });
  it.each(['hardlink', 'public-mode', 'extra-file', 'inode-replaced'])(
    'rejects %s secret-set drift',
    (mode) => {
      const f = prepared(),
        path = join(f.swap.candidateDir, 'api.env');
      if (mode === 'hardlink') linkSync(path, join(f.value.root, 'hardlink'));
      else if (mode === 'public-mode') chmodSync(path, 0o644);
      else if (mode === 'extra-file')
        writeFileSync(join(f.swap.candidateDir, 'extra'), 'x', { mode: 0o600 });
      else {
        const bytes = readFileSync(path);
        renameSync(path, join(f.value.root, 'old'));
        writeFileSync(path, bytes, { mode: 0o600 });
        writeFileSync(path, 'FCM_ENABLED=true\n');
      }
      expect(() =>
        transitionPreparedTimewebRuntimeSecrets({ ...f.swap, direction: 'install' }),
      ).toThrow();
      expect(describeTimewebRuntimeSecretSet(f.swap.targetDir, uid, gid)).toEqual(f.swap.previous);
    },
  );
});

describe('commercial JOIN API environment contract', () => {
  const { privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  });
  const ring = JSON.stringify({ 'synthetic-key': privateKey });
  function active() {
    const env = safeRuntimeEnvironments();
    Object.assign(env.api!, {
      SUBSCRIPTION_RUNTIME_WARN_MODE: 'WARN',
      SUBSCRIPTION_RUNTIME_BASE_URL: 'https://quote.example.test',
      SUBSCRIPTION_RUNTIME_INTEGRATION_TOKEN: Buffer.alloc(32, 4).toString('base64url'),
      SUBSCRIPTION_RUNTIME_DELEGATION_PRIVATE_KEYS: ring,
      SUBSCRIPTION_RUNTIME_DELEGATION_ACTIVE_KEY_ID: 'synthetic-key',
      SUBSCRIPTION_RUNTIME_DELEGATION_ISSUER: 'https://issuer.example.test',
      SUBSCRIPTION_RUNTIME_DELEGATION_AUDIENCE: 'synthetic-owner',
      GAME_COMMERCIAL_JOIN_ENABLED: 'true',
      GAME_COMMERCIAL_JOIN_OWNER_BASE_URL: 'https://owner.example.test',
    });
    return env;
  }
  it('preserves canonical multiline PKCS8 JSON byte for byte through env parsing', () => {
    const parsed = parseTimewebSecretEnvironment(
      Buffer.from(`SUBSCRIPTION_RUNTIME_DELEGATION_PRIVATE_KEYS=${ring}\n`),
    );
    expect(parsed.SUBSCRIPTION_RUNTIME_DELEGATION_PRIVATE_KEYS).toBe(ring);
    const decoded: unknown = JSON.parse(parsed.SUBSCRIPTION_RUNTIME_DELEGATION_PRIVATE_KEYS!);
    expect(decoded).toEqual({ 'synthetic-key': privateKey });
  });
  it('accepts unchanged OFF and a complete conditional WARN/commercial boundary', () => {
    expect(() =>
      validateTimewebRuntimeEnvironments(safeRuntimeEnvironments(), { host, tenantKey }),
    ).not.toThrow();
    expect(() => validateTimewebRuntimeEnvironments(active(), { host, tenantKey })).not.toThrow();
    expect(loadConfig(active().api).GAME_COMMERCIAL_JOIN_ENABLED).toBe(true);
  });
  it.each([
    'SUBSCRIPTION_RUNTIME_BASE_URL',
    'SUBSCRIPTION_RUNTIME_INTEGRATION_TOKEN',
    'SUBSCRIPTION_RUNTIME_DELEGATION_PRIVATE_KEYS',
    'SUBSCRIPTION_RUNTIME_DELEGATION_ACTIVE_KEY_ID',
    'SUBSCRIPTION_RUNTIME_DELEGATION_ISSUER',
    'SUBSCRIPTION_RUNTIME_DELEGATION_AUDIENCE',
    'GAME_COMMERCIAL_JOIN_OWNER_BASE_URL',
  ])('refuses incomplete activation missing %s', (key) => {
    const env = active();
    delete env.api![key];
    expect(() => validateTimewebRuntimeEnvironments(env, { host, tenantKey })).toThrow();
  });
  it.each([
    { GAME_COMMERCIAL_JOIN_ENABLED: 'yes' },
    { SUBSCRIPTION_RUNTIME_WARN_MODE: 'OFF' },
    { SUBSCRIPTION_RUNTIME_DELEGATION_ACTIVE_KEY_ID: 'unknown-key' },
    { SUBSCRIPTION_RUNTIME_BASE_URL: 'http://owner.example.test' },
    { GAME_COMMERCIAL_JOIN_OWNER_BASE_URL: 'https://owner.example.test/path' },
    { SUBSCRIPTION_RUNTIME_INTEGRATION_TOKEN: 'x'.repeat(4097) },
    { SUBSCRIPTION_RUNTIME_DELEGATION_ISSUER: 'x'.repeat(513) },
    { SUBSCRIPTION_RUNTIME_DELEGATION_AUDIENCE: 'invalid audience' },
    { SUBSCRIPTION_RUNTIME_CIRCUIT_RESET_MS: '999' },
  ])('rejects incompatible activation input', (changes) => {
    const env = active();
    Object.assign(env.api!, changes);
    expect(() => validateTimewebRuntimeEnvironments(env, { host, tenantKey })).toThrow();
  });
  it.each(['{}', '[]', '{"key":{"nested":1}}', '{"key":"$expand"}', '{"key":"invalid"}'])(
    'rejects malformed/unsafe keyring %s',
    (value) => {
      expect(() =>
        parseTimewebSecretEnvironment(
          Buffer.from(`SUBSCRIPTION_RUNTIME_DELEGATION_PRIVATE_KEYS=${value}\n`),
        ),
      ).toThrow();
    },
  );
  it('rejects noncanonical PEM even when the key is otherwise valid', () => {
    for (const pem of [privateKey.trimEnd(), privateKey.replace(/(.{32})(.{32})/g, '$1\n$2')]) {
      const value = JSON.stringify({ 'synthetic-key': pem });
      expect(() =>
        parseTimewebSecretEnvironment(
          Buffer.from(`SUBSCRIPTION_RUNTIME_DELEGATION_PRIVATE_KEYS=${value}\n`),
        ),
      ).toThrow();
    }
  });
  it('validates dormant scalar settings while allowing a fully absent boundary', () => {
    const env = active();
    env.api!.SUBSCRIPTION_RUNTIME_WARN_MODE = 'OFF';
    env.api!.GAME_COMMERCIAL_JOIN_ENABLED = 'false';
    expect(() => validateTimewebRuntimeEnvironments(env, { host, tenantKey })).not.toThrow();
    for (const [key, value] of Object.entries({
      SUBSCRIPTION_RUNTIME_BASE_URL: 'not-url',
      GAME_COMMERCIAL_JOIN_OWNER_BASE_URL: 'not-url',
      SUBSCRIPTION_RUNTIME_INTEGRATION_TOKEN: 'short',
      SUBSCRIPTION_RUNTIME_DELEGATION_ACTIVE_KEY_ID: 'bad id',
      SUBSCRIPTION_RUNTIME_DELEGATION_ISSUER: 'x'.repeat(513),
      SUBSCRIPTION_RUNTIME_DELEGATION_AUDIENCE: 'bad audience',
    })) {
      const candidate = structuredClone(env);
      candidate.api![key] = value;
      expect(() => validateTimewebRuntimeEnvironments(candidate, { host, tenantKey })).toThrow();
    }
  });
  it('rejects delegation material outside the API service', () => {
    const env = active();
    env.worker!.SUBSCRIPTION_RUNTIME_DELEGATION_PRIVATE_KEYS = ring;
    expect(() => validateTimewebRuntimeEnvironments(env, { host, tenantKey })).toThrow(
      'unknown_key',
    );
  });
});

describe('CUP Support STAGING runtime set', () => {
  it('admits only the appended API pair and restores the exact prior set', () => {
    const f = fixture();
    const priorRelease = CUP_SUPPORT_LEGACY_RUNTIME_SET_ID;
    const candidateRelease = releaseId.replace(/-\d+-1$/, '-987654321-1');
    const candidateDir = join(
      f.targetParent,
      'timeweb-beta-candidates',
      candidateRelease,
      'timeweb-beta',
    );
    const backupDir = join(f.backupRoot, `${priorRelease}--replaced-by--${candidateRelease}`);
    mkdirSync(candidateDir, { mode: 0o700, recursive: true });
    mkdirSync(f.targetDir, { mode: 0o700 });
    mkdirSync(f.backupRoot, { mode: 0o700 });
    const apiPath = join(candidateDir, 'api.env');
    const workerPath = join(candidateDir, 'worker.env');
    const settings = safeRuntimeEnvironments();
    Object.assign(settings.api!, {
      LOCATION_MEDIA_ENABLED: 'true',
      GAMES_TEST_COURTS_ENABLED: 'true',
    });
    delete settings.api!.AUTH_PHONE_SUBJECT_LINK_ENABLED;
    Object.assign(settings.worker!, {
      GAMES_COMMANDS_ENABLED: 'true',
      GAMES_TEST_COURTS_ENABLED: 'true',
      LK1_RESULT_BRIDGE_ENABLED: 'true',
      LK1_RESULT_BRIDGE_URL: 'https://padlhub.su/',
      LK1_RESULT_BRIDGE_TOKEN: Buffer.alloc(32, 17).toString('hex'),
      GAME_RESULT_AUTO_CONFIRM_ENABLED: 'true',
      GAME_RESULT_AUTO_CONFIRM_WINDOW_HOURS: '12',
      GAME_RESULT_AUTO_CONFIRM_POLL_INTERVAL_MS: '300000',
      GAME_RESULT_AUTO_CONFIRM_BATCH_SIZE: '20',
    });
    for (const [path, id] of [
      [f.targetDir, priorRelease],
      [candidateDir, candidateRelease],
    ] as const) {
      for (const [service, values] of Object.entries(settings))
        writeFileSync(
          join(path, service + '.env'),
          '# Retained setting\n' + encodeEnvironment(values),
          {
            mode: 0o600,
          },
        );
      writeFileSync(
        join(path, '.release-identity.json'),
        JSON.stringify({ schema: 'PHUB_TIMEWEB_SECRET_SET_V1', releaseId: id }) + '\n',
        { mode: 0o600 },
      );
    }
    const previousApi = readFileSync(apiPath, 'utf8');
    const key = Buffer.alloc(32, 133).toString('base64url');
    const approvedSuffix = `CUP_SUPPORT_STAGING_HANDOFF_ENABLED=true\nCUP_SUPPORT_STAGING_HANDOFF_SECRET=${key}\n`;
    writeFileSync(apiPath, previousApi + approvedSuffix);
    const validate = () =>
      validateTimewebCupSupportHandoffSecretDelta(f.targetDir, candidateDir, uid, gid);
    expect(validate).not.toThrow();
    const identityPath = join(f.targetDir, '.release-identity.json');
    const previousIdentity = readFileSync(identityPath, 'utf8');
    writeFileSync(identityPath, previousIdentity.replace(priorRelease, releaseId));
    expect(validate).toThrow('unknown_key');
    writeFileSync(identityPath, previousIdentity);

    const worker = readFileSync(workerPath);
    writeFileSync(workerPath, Buffer.concat([worker, Buffer.from('# unrelated change\n')]));
    expect(validate).toThrow('cup_support_handoff_secret_delta');
    writeFileSync(workerPath, worker);
    writeFileSync(apiPath, '# changed predecessor\n' + previousApi + approvedSuffix);
    expect(validate).toThrow('cup_support_handoff_secret_delta');
    writeFileSync(apiPath, previousApi + approvedSuffix);

    const previous = describeTimewebRuntimeSecretSet(f.targetDir, uid, gid);
    const candidate = describeTimewebRuntimeSecretSet(candidateDir, uid, gid);
    const swap = {
      targetDir: f.targetDir,
      candidateDir,
      backupDir,
      previous,
      candidate,
      planSha256: '2'.repeat(64),
      expectedUid: uid,
      expectedGid: gid,
    };
    writeFileSync(
      join(f.targetParent, '.timeweb-beta.provision.lock'),
      JSON.stringify({
        schema: 'PHUB_TIMEWEB_RUNTIME_SWAP_LOCK_V1',
        planSha256: swap.planSha256,
        targetDir: f.targetDir,
        candidateDir,
        backupDir,
        previous,
        candidate,
      }) + '\n',
      { mode: 0o600 },
    );
    transitionPreparedTimewebRuntimeSecrets({ ...swap, direction: 'install' });
    expect(describeTimewebRuntimeSecretSet(f.targetDir, uid, gid)).toEqual(candidate);
    transitionPreparedTimewebRuntimeSecrets({ ...swap, direction: 'restore' });
    expect(describeTimewebRuntimeSecretSet(f.targetDir, uid, gid)).toEqual(previous);
    expect(readFileSync(join(f.targetDir, 'api.env'), 'utf8')).toBe(previousApi);
  });
});

describe('LK1 schedule runtime set', () => {
  const owner = 'https://padlhub.su/';
  const { privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  });
  const signing = {
    SUBSCRIPTION_RUNTIME_DELEGATION_PRIVATE_KEYS: JSON.stringify({ 'test-kid': privateKey }),
    SUBSCRIPTION_RUNTIME_DELEGATION_ACTIVE_KEY_ID: 'test-kid',
    SUBSCRIPTION_RUNTIME_DELEGATION_ISSUER: 'test-lk2',
    SUBSCRIPTION_RUNTIME_DELEGATION_AUDIENCE: 'test-lk1',
  };
  it('admits only the canonical API owner', () => {
    const env = safeRuntimeEnvironments();
    env.api!.GAME_CREATE_SCHEDULE_LK1_URL = owner;
    expect(() => validateTimewebRuntimeEnvironments(env, { host, tenantKey })).toThrow(
      'subscription_runtime_boundary_incomplete',
    );
    Object.assign(env.api!, signing);
    expect(() => validateTimewebRuntimeEnvironments(env, { host, tenantKey })).not.toThrow();
    for (const value of [
      'https://padlhub.su',
      'https://padlhub.su/path',
      'https://padlhub.su/?x=1',
      'https://user@padlhub.su/',
      'http://127.0.0.1:24811/',
    ]) {
      env.api!.GAME_CREATE_SCHEDULE_LK1_URL = value;
      expect(() => validateTimewebRuntimeEnvironments(env, { host, tenantKey })).toThrow(
        'game_create_schedule_owner_invalid',
      );
    }
    env.api!.GAME_CREATE_SCHEDULE_LK1_URL = owner;
    env.worker!.GAME_CREATE_SCHEDULE_LK1_URL = owner;
    expect(() => validateTimewebRuntimeEnvironments(env, { host, tenantKey })).toThrow(
      'unknown_key',
    );
    delete env.worker!.GAME_CREATE_SCHEDULE_LK1_URL;
    env.api!.GAME_CREATE_SCHEDULE_QA_LOOPBACK = 'true';
    expect(() => validateTimewebRuntimeEnvironments(env, { host, tenantKey })).toThrow(
      'unknown_key',
    );
  });

  it('binds the one API append and refuses extra flags or changes to excluded services', () => {
    const f = fixture();
    const candidate = join(f.root, 'schedule-candidate');
    const before = safeRuntimeEnvironments();
    Object.assign(before.api!, signing);
    const nextId = `${'9'.repeat(40)}-777-1`;
    for (const [path, id] of [
      [f.targetDir, releaseId],
      [candidate, nextId],
    ] as const) {
      mkdirSync(path, { mode: 0o700, recursive: true });
      for (const [service, values] of Object.entries(before))
        writeFileSync(join(path, service + '.env'), encodeEnvironment(values), { mode: 0o600 });
      writeFileSync(
        join(path, '.release-identity.json'),
        JSON.stringify({ schema: 'PHUB_TIMEWEB_SECRET_SET_V1', releaseId: id }) + '\n',
        { mode: 0o600 },
      );
    }
    const apiPath = join(candidate, 'api.env');
    const previous = readFileSync(apiPath, 'utf8');
    const expected = previous + `GAME_CREATE_SCHEDULE_LK1_URL=${owner}\n`;
    const validate = () => validateTimewebScheduleSecretDelta(f.targetDir, candidate, uid, gid);
    writeFileSync(apiPath, expected);
    expect(validate).not.toThrow();
    for (const changed of [
      expected + 'GAME_CREATE_SCHEDULE_QA_LOOPBACK=true\n',
      expected + 'GAME_WHOLE_COURT_CHECKOUT_PILOT=synthetic\n',
      expected + 'UNEXPECTED_TEST_VALUE=1\n',
      expected.replace(owner, 'https://elsewhere.example.test/'),
      expected.replace('APP_ENV=staging', 'APP_ENV=development'),
    ]) {
      writeFileSync(apiPath, changed);
      expect(validate).toThrow();
    }
    writeFileSync(apiPath, expected);
    for (const service of ['worker', 'realtime', 'migrator']) {
      const path = join(candidate, service + '.env');
      const original = readFileSync(path);
      writeFileSync(path, Buffer.concat([original, Buffer.from('UNEXPECTED_TEST_VALUE=1\n')]));
      expect(validate).toThrow('schedule_secret_delta');
      writeFileSync(path, original);
    }
    expect(() =>
      validateTimewebScheduleRunningEnvironment(
        { GAME_CREATE_SCHEDULE_LK1_URL: owner, GAME_COMMERCIAL_CREATE_ENABLED: 'true' },
        true,
      ),
    ).toThrow('schedule_secret_policy');
    expect(() => validateTimewebScheduleRunningEnvironment({}, true)).toThrow(
      'schedule_secret_policy',
    );
    const sealed = { GAME_CREATE_SCHEDULE_LK1_URL: owner, GAMES_COMMANDS_ENABLED: 'false' };
    expect(() => validateTimewebScheduleRunningEnvironment(sealed, true, sealed)).not.toThrow();
    expect(() =>
      validateTimewebScheduleRunningEnvironment(
        { ...sealed, GAMES_COMMANDS_ENABLED: 'true' },
        true,
        sealed,
      ),
    ).toThrow('schedule_running_environment');
  });

  it('carries the installed legacy settings as exact bytes under the schedule profile', () => {
    const f = fixture();
    const candidate = join(f.root, 'schedule-candidate');
    const legacyId = '8158ac445c9ff3e4b4bcee95bbd8e10c564b9a8d-39366813227-1';
    const fixtureBridgeToken = Buffer.alloc(32, 17).toString('hex');
    const settings = safeRuntimeEnvironments();
    Object.assign(settings.api!, signing, {
      LOCATION_MEDIA_ENABLED: 'true',
      GAMES_TEST_COURTS_ENABLED: 'true',
    });
    delete settings.api!.AUTH_PHONE_SUBJECT_LINK_ENABLED;
    Object.assign(settings.worker!, {
      GAMES_COMMANDS_ENABLED: 'true',
      GAMES_TEST_COURTS_ENABLED: 'true',
      LK1_RESULT_BRIDGE_ENABLED: 'true',
      LK1_RESULT_BRIDGE_URL: 'https://padlhub.su/',
      LK1_RESULT_BRIDGE_TOKEN: fixtureBridgeToken,
      GAME_RESULT_AUTO_CONFIRM_ENABLED: 'true',
      GAME_RESULT_AUTO_CONFIRM_WINDOW_HOURS: '12',
      GAME_RESULT_AUTO_CONFIRM_POLL_INTERVAL_MS: '300000',
      GAME_RESULT_AUTO_CONFIRM_BATCH_SIZE: '20',
    });
    const identity = (releaseId: string) =>
      JSON.stringify({ schema: 'PHUB_TIMEWEB_SECRET_SET_V1', releaseId }) + '\n';
    const files = Object.fromEntries(
      Object.entries(settings).map(([service, environment]) => [
        service + '.env',
        '\n# Retained deployment annotation\n' + encodeEnvironment(environment),
      ]),
    );
    const scheduleLine = `GAME_CREATE_SCHEDULE_LK1_URL=${owner}\n`;
    for (const path of [f.targetDir, candidate]) {
      mkdirSync(path, { mode: 0o700, recursive: true });
      for (const [name, contents] of Object.entries(files)) {
        const suffix = path === candidate && name === 'api.env' ? scheduleLine : '';
        writeFileSync(join(path, name), contents + suffix, { mode: 0o600 });
      }
      writeFileSync(
        join(path, '.release-identity.json'),
        identity(path === candidate ? `${'9'.repeat(40)}-777-1` : legacyId),
        { mode: 0o600 },
      );
    }
    const validate = () => validateTimewebScheduleSecretDelta(f.targetDir, candidate, uid, gid);
    expect(validate).not.toThrow();
    if (uid !== 0) {
      const configurationRoot = join(f.targetDir, '..');
      const id = `${sourceSha}-761-1`;
      const candidates = join(configurationRoot, 'timeweb-beta-candidates');
      mkdirSync(candidates, { mode: 0o700 });
      const opts = {
        configurationRoot,
        releaseId: id,
        expectedSourceSha: sourceSha,
        expectedSourceTree: sourceTree,
      };
      expect(provisionTimewebScheduleRuntimeSecrets(opts).previousBackedUp).toBe(false);
      const isolated = join(candidates, id, 'timeweb-beta');
      expect(() =>
        validateTimewebScheduleSecretDelta(f.targetDir, isolated, uid, gid),
      ).not.toThrow();
      expect(readFileSync(join(isolated, 'worker.env'), 'utf8')).toBe(files['worker.env']);
      expect(readFileSync(join(isolated, 'api.env'), 'utf8')).toBe(files['api.env'] + scheduleLine);
      expect(installedReleaseId(f.targetDir)).toBe(legacyId);
      expect(() => provisionTimewebScheduleRuntimeSecrets(opts)).toThrow(
        'current_release_identity_mismatch',
      );
    }
    const candidateApi = join(candidate, 'api.env');
    const candidateWorker = join(candidate, 'worker.env');
    for (const [path, contents] of [
      [
        candidateApi,
        (files['api.env']! + scheduleLine).replace(
          'LOCATION_MEDIA_ENABLED=true',
          'LOCATION_MEDIA_ENABLED=false',
        ),
      ],
      [
        candidateApi,
        files['api.env']!.replace('# Retained deployment annotation\n', '') + scheduleLine,
      ],
      [
        candidateWorker,
        files['worker.env']!.replace(
          'LK1_RESULT_BRIDGE_ENABLED=true',
          'LK1_RESULT_BRIDGE_ENABLED=false',
        ),
      ],
      [
        candidateWorker,
        files['worker.env']!.replace(
          'GAME_RESULT_AUTO_CONFIRM_BATCH_SIZE=20',
          'GAME_RESULT_AUTO_CONFIRM_BATCH_SIZE=21',
        ),
      ],
    ] as const) {
      const original = readFileSync(path);
      writeFileSync(path, contents);
      expect(validate).toThrow('schedule_secret_delta');
      writeFileSync(path, original);
    }
    for (const field of ['UNREVIEWED_LEGACY_FLAG=true', 'LK1_RESULT_BRIDGE_ENABLED=true']) {
      const old = files['api.env']!;
      writeFileSync(join(f.targetDir, 'api.env'), `${old}${field}\n`);
      writeFileSync(candidateApi, `${old}${field}\n${scheduleLine}`);
      expect(validate).toThrow('unknown_key');
      writeFileSync(join(f.targetDir, 'api.env'), old);
      writeFileSync(candidateApi, old + scheduleLine);
    }
    for (const [name, from, to] of [
      ['api.env', 'LOCATION_MEDIA_ENABLED=true', 'LOCATION_MEDIA_ENABLED=false'],
      [
        'worker.env',
        'LK1_RESULT_BRIDGE_URL=https://padlhub.su/',
        'LK1_RESULT_BRIDGE_URL=https://other.example/',
      ],
      [
        'worker.env',
        `LK1_RESULT_BRIDGE_TOKEN=${fixtureBridgeToken}`,
        'LK1_RESULT_BRIDGE_TOKEN=short',
      ],
      [
        'worker.env',
        'GAME_RESULT_AUTO_CONFIRM_WINDOW_HOURS=12',
        'GAME_RESULT_AUTO_CONFIRM_WINDOW_HOURS=99',
      ],
      [
        'worker.env',
        'GAME_RESULT_AUTO_CONFIRM_POLL_INTERVAL_MS=300000',
        'GAME_RESULT_AUTO_CONFIRM_POLL_INTERVAL_MS=300001',
      ],
    ] as const) {
      const old = files[name]!;
      const suffix = name === 'api.env' ? scheduleLine : '';
      const changed = old.replace(from, to);
      writeFileSync(join(f.targetDir, name), changed);
      writeFileSync(join(candidate, name), changed + suffix);
      expect(validate).toThrow('schedule_legacy_runtime');
      writeFileSync(join(f.targetDir, name), old);
      writeFileSync(join(candidate, name), old + suffix);
    }
    expect(() =>
      validateTimewebScheduleRunningEnvironment(
        {
          GAME_CREATE_SCHEDULE_LK1_URL: owner,
          AUTH_PHONE_SUBJECT_LINK_ENABLED: 'true',
        },
        true,
      ),
    ).toThrow('schedule_secret_policy');
    writeFileSync(join(f.targetDir, '.release-identity.json'), identity(releaseId));
    expect(validate).toThrow('env_format');
  });

  it('parses only inert comments and blank lines in the legacy schedule grammar', () => {
    const parse = (value: string) => parseTimewebScheduleRuntimeEnvironment(Buffer.from(value));
    expect(parse('PHOTO=true\n\n# comment\nBRIDGE=true\n')).toEqual({
      PHOTO: 'true',
      BRIDGE: 'true',
    });
    for (const bad of [
      'PHOTO=true\r\n',
      '# \0comment\nPHOTO=true\n',
      'PHOTO=true',
      'PHOTO=true\n # indented\n',
      'PHOTO=true\n# comment\nPHOTO=false\n',
      'export PHOTO=true\n',
      'PHOTO=true # value\n',
    ])
      expect(() => parse(bad)).toThrow();
  });
});

describe('dormant JOIN additions preserve the established secret set', () => {
  const key = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  });
  const fingerprint = createHash('sha256')
    .update(createPublicKey(key.publicKey).export({ type: 'spki', format: 'der' }))
    .digest('hex');
  function prepared() {
    const f = fixture();
    mkdirSync(f.targetDir, { mode: 0o700, recursive: true });
    for (const [service, values] of Object.entries(safeRuntimeEnvironments()))
      writeFileSync(join(f.targetDir, service + '.env'), encodeEnvironment(values), {
        mode: 0o600,
      });
    writeFileSync(
      join(f.targetDir, '.release-identity.json'),
      JSON.stringify({ schema: 'PHUB_TIMEWEB_SECRET_SET_V1', releaseId }) + '\n',
      { mode: 0o600 },
    );
    const candidate = join(f.root, 'join-candidate');
    mkdirSync(candidate, { mode: 0o700 });
    for (const name of ['api.env', 'worker.env', 'realtime.env', 'migrator.env'])
      writeFileSync(join(candidate, name), readFileSync(join(f.targetDir, name)), { mode: 0o600 });
    writeFileSync(
      join(candidate, '.release-identity.json'),
      JSON.stringify({
        schema: 'PHUB_TIMEWEB_SECRET_SET_V1',
        releaseId: `${'9'.repeat(40)}-777-1`,
      }) + '\n',
      { mode: 0o600 },
    );
    const additions = {
      GAME_COMMERCIAL_JOIN_ENABLED: 'false',
      GAME_COMMERCIAL_JOIN_OWNER_BASE_URL: 'https://owner.example.test',
      SUBSCRIPTION_RUNTIME_BASE_URL: 'https://quote.example.test',
      SUBSCRIPTION_RUNTIME_INTEGRATION_TOKEN: Buffer.alloc(32, 3).toString('base64url'),
      SUBSCRIPTION_RUNTIME_DELEGATION_PRIVATE_KEYS: JSON.stringify({ synthetic: key.privateKey }),
      SUBSCRIPTION_RUNTIME_DELEGATION_ACTIVE_KEY_ID: 'synthetic',
      SUBSCRIPTION_RUNTIME_DELEGATION_ISSUER: 'https://issuer.example.test',
      SUBSCRIPTION_RUNTIME_DELEGATION_AUDIENCE: 'synthetic-owner',
    };
    const old = readFileSync(join(candidate, 'api.env'), 'utf8');
    const render = (extra = additions) =>
      old +
      Object.entries(extra)
        .map(([k, v]) => `${k}=${v}`)
        .join('\n') +
      '\n';
    writeFileSync(join(candidate, 'api.env'), render());
    const validate = (sha = fingerprint) =>
      validateTimewebDormantJoinSecretDelta(f.targetDir, candidate, sha, uid, gid);
    return { ...f, candidate, additions, old, render, validate };
  }
  it('accepts only dormant additions and never changes either directory', () => {
    const f = prepared(),
      before = [f.targetDir, f.candidate].map((p) => describeTimewebRuntimeSecretSet(p, uid, gid));
    f.validate();
    expect(
      [f.targetDir, f.candidate].map((p) => describeTimewebRuntimeSecretSet(p, uid, gid)),
    ).toEqual(before);
  });
  it.each(['worker.env', 'realtime.env', 'migrator.env'])('refuses changes to %s', (name) => {
    const f = prepared();
    writeFileSync(
      join(f.candidate, name),
      readFileSync(join(f.candidate, name), 'utf8') + 'UNEXPECTED_TEST_VALUE=1\n',
    );
    expect(() => f.validate()).toThrow('non_join_secret_delta');
  });
  it.each(['true', 'yes'])('refuses JOIN=%s', (value) => {
    const f = prepared();
    writeFileSync(
      join(f.candidate, 'api.env'),
      f.render({ ...f.additions, GAME_COMMERCIAL_JOIN_ENABLED: value }),
    );
    expect(() => f.validate()).toThrow();
  });
  it('refuses WARN, changed existing rows and deleted rows', () => {
    const f = prepared();
    for (const value of [
      f
        .render()
        .replace('SUBSCRIPTION_RUNTIME_WARN_MODE=OFF', 'SUBSCRIPTION_RUNTIME_WARN_MODE=WARN'),
      f.render().replace('APP_ENV=staging\n', ''),
      '# changed prefix\n' + f.render(),
    ]) {
      writeFileSync(join(f.candidate, 'api.env'), value);
      expect(() => f.validate()).toThrow();
    }
  });
  it('refuses key rotation, extra tuning fields, an unknown active key, and incomplete material', () => {
    const f = prepared();
    for (const value of [
      f.render() + 'GAME_COMMERCIAL_JOIN_OWNER_TIMEOUT_MS=1000\n',
      f.render({ ...f.additions, SUBSCRIPTION_RUNTIME_DELEGATION_ACTIVE_KEY_ID: 'unknown' }),
      f.render({ ...f.additions, SUBSCRIPTION_RUNTIME_INTEGRATION_TOKEN: '' }),
    ]) {
      writeFileSync(join(f.candidate, 'api.env'), value);
      expect(() => f.validate()).toThrow();
    }
    writeFileSync(join(f.candidate, 'api.env'), f.render());
    writeFileSync(
      join(f.targetDir, 'api.env'),
      f.old + 'SUBSCRIPTION_RUNTIME_DELEGATION_ACTIVE_KEY_ID=old-key\n',
    );
    expect(() => f.validate()).toThrow();
  });
  it('refuses a mismatching approved LK1 verifier fingerprint', () => {
    const f = prepared();
    expect(() => f.validate('0'.repeat(64))).toThrow('join_verifier_identity');
  });
  it.each(['symlink', 'hardlink'])('refuses a %s candidate env file', (kind) => {
    const f = prepared(),
      path = join(f.candidate, 'api.env'),
      other = join(f.root, 'other.env');
    renameSync(path, other);
    if (kind === 'symlink') symlinkSync(other, path);
    else linkSync(other, path);
    expect(() => f.validate()).toThrow();
  });
});

describe('monthly purchase API-only release inputs', () => {
  const { privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  });
  function monthly() {
    const env = safeRuntimeEnvironments();
    Object.assign(env.api!, {
      MONTHLY_SUBSCRIPTION_PURCHASE_ENABLED: 'true',
      MONTHLY_SUBSCRIPTION_OWNER_BASE_URL: 'https://padlhub.su/',
      MONTHLY_SUBSCRIPTION_OWNER_TIMEOUT_MS: '10000',
      SUBSCRIPTION_RUNTIME_DELEGATION_PRIVATE_KEYS: JSON.stringify({
        'synthetic-monthly': privateKey,
      }),
      SUBSCRIPTION_RUNTIME_DELEGATION_ACTIVE_KEY_ID: 'synthetic-monthly',
      SUBSCRIPTION_RUNTIME_DELEGATION_ISSUER: 'https://issuer.example.test',
      SUBSCRIPTION_RUNTIME_DELEGATION_AUDIENCE: 'synthetic-monthly-owner',
    });
    return env;
  }
  it('accepts absent/false and complete monthly without enabling generic WARN', () => {
    const off = safeRuntimeEnvironments();
    expect(() => validateTimewebRuntimeEnvironments(off, { host, tenantKey })).not.toThrow();
    off.api!.MONTHLY_SUBSCRIPTION_PURCHASE_ENABLED = 'false';
    off.api!.MONTHLY_SUBSCRIPTION_OWNER_TIMEOUT_MS = '10000';
    expect(() => validateTimewebRuntimeEnvironments(off, { host, tenantKey })).not.toThrow();
    const env = monthly();
    expect(env.api!.SUBSCRIPTION_RUNTIME_WARN_MODE).toBe('OFF');
    expect(env.api!.SUBSCRIPTION_RUNTIME_INTEGRATION_TOKEN).toBeUndefined();
    expect(() => validateTimewebRuntimeEnvironments(env, { host, tenantKey })).not.toThrow();
    expect(loadConfig(env.api).MONTHLY_SUBSCRIPTION_PURCHASE_ENABLED).toBe(true);
  });
  it.each([
    'MONTHLY_SUBSCRIPTION_OWNER_BASE_URL',
    'SUBSCRIPTION_RUNTIME_DELEGATION_PRIVATE_KEYS',
    'SUBSCRIPTION_RUNTIME_DELEGATION_ACTIVE_KEY_ID',
    'SUBSCRIPTION_RUNTIME_DELEGATION_ISSUER',
    'SUBSCRIPTION_RUNTIME_DELEGATION_AUDIENCE',
  ])('rejects activation without %s', (key) => {
    const env = monthly();
    delete env.api![key];
    expect(() => validateTimewebRuntimeEnvironments(env, { host, tenantKey })).toThrow();
  });
  it.each([
    { MONTHLY_SUBSCRIPTION_PURCHASE_ENABLED: 'yes' },
    { MONTHLY_SUBSCRIPTION_PURCHASE_ENABLED: '1' },
    { MONTHLY_SUBSCRIPTION_OWNER_BASE_URL: 'http://padlhub.su/' },
    { MONTHLY_SUBSCRIPTION_OWNER_BASE_URL: 'https://other.example/' },
    { MONTHLY_SUBSCRIPTION_OWNER_BASE_URL: 'https://padlhub.su/path' },
    { MONTHLY_SUBSCRIPTION_OWNER_BASE_URL: 'https://padlhub.su/?x=1' },
    { MONTHLY_SUBSCRIPTION_OWNER_TIMEOUT_MS: '99' },
    { MONTHLY_SUBSCRIPTION_OWNER_TIMEOUT_MS: '10001' },
    { SUBSCRIPTION_RUNTIME_DELEGATION_ACTIVE_KEY_ID: 'unknown-key' },
    { SUBSCRIPTION_RUNTIME_DELEGATION_PRIVATE_KEYS: '{}' },
  ])('rejects invalid monthly runtime input', (patch) => {
    const env = monthly();
    Object.assign(env.api!, patch);
    expect(() => validateTimewebRuntimeEnvironments(env, { host, tenantKey })).toThrow();
  });
  it.each(['worker', 'realtime', 'migrator'])('does not widen the %s role', (role) => {
    for (const [key, value] of Object.entries({
      MONTHLY_SUBSCRIPTION_PURCHASE_ENABLED: 'false',
      MONTHLY_SUBSCRIPTION_OWNER_BASE_URL: 'https://padlhub.su/',
      MONTHLY_SUBSCRIPTION_OWNER_TIMEOUT_MS: '10000',
    })) {
      const env = safeRuntimeEnvironments();
      env[role]![key] = value;
      expect(() => validateTimewebRuntimeEnvironments(env, { host, tenantKey })).toThrow();
    }
  });
});

describe('quarter CREATE API-only release inputs', () => {
  const { privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  });
  function quarter() {
    const env = safeRuntimeEnvironments();
    Object.assign(env.api!, {
      GAMES_COMMANDS_ENABLED: 'true',
      GAME_COMMERCIAL_CREATE_ENABLED: 'true',
      GAME_COMMERCIAL_CREATE_OWNER_TRANSPORT: 'QUARTER_OWNER',
      GAME_COMMERCIAL_CREATE_OWNER_BASE_URL: 'https://padlhub.su/',
      GAME_COMMERCIAL_CREATE_OWNER_TIMEOUT_MS: '3000',
      SUBSCRIPTION_RUNTIME_DELEGATION_PRIVATE_KEYS: JSON.stringify({
        'synthetic-quarter': privateKey,
      }),
      SUBSCRIPTION_RUNTIME_DELEGATION_ACTIVE_KEY_ID: 'synthetic-quarter',
      SUBSCRIPTION_RUNTIME_DELEGATION_ISSUER: 'https://issuer.example.test',
      SUBSCRIPTION_RUNTIME_DELEGATION_AUDIENCE: 'synthetic-quarter-owner',
    });
    return env;
  }
  it('keeps the current environment valid and accepts an explicit false flag', () => {
    const off = safeRuntimeEnvironments();
    expect(() => validateTimewebRuntimeEnvironments(off, { host, tenantKey })).not.toThrow();
    off.api!.GAME_COMMERCIAL_CREATE_ENABLED = 'false';
    expect(() => validateTimewebRuntimeEnvironments(off, { host, tenantKey })).not.toThrow();
    expect(loadConfig(off.api).GAME_COMMERCIAL_CREATE_ENABLED).toBe(false);
  });
  it('accepts the complete quarter owner boundary and loads the QUARTER_OWNER transport', () => {
    const env = quarter();
    expect(env.api!.SUBSCRIPTION_RUNTIME_WARN_MODE).toBe('OFF');
    expect(() => validateTimewebRuntimeEnvironments(env, { host, tenantKey })).not.toThrow();
    const config = loadConfig(env.api);
    expect(config.GAME_COMMERCIAL_CREATE_ENABLED).toBe(true);
    expect(config.GAME_COMMERCIAL_CREATE_OWNER_TRANSPORT).toBe('QUARTER_OWNER');
  });
  it.each([
    'GAME_COMMERCIAL_CREATE_OWNER_TRANSPORT',
    'GAME_COMMERCIAL_CREATE_OWNER_BASE_URL',
    'SUBSCRIPTION_RUNTIME_DELEGATION_PRIVATE_KEYS',
    'SUBSCRIPTION_RUNTIME_DELEGATION_ACTIVE_KEY_ID',
    'SUBSCRIPTION_RUNTIME_DELEGATION_ISSUER',
    'SUBSCRIPTION_RUNTIME_DELEGATION_AUDIENCE',
  ])('refuses incomplete activation missing %s', (key) => {
    const env = quarter();
    delete env.api![key];
    expect(() => validateTimewebRuntimeEnvironments(env, { host, tenantKey })).toThrow();
  });
  it.each([
    { GAME_COMMERCIAL_CREATE_ENABLED: 'yes' },
    { GAME_COMMERCIAL_CREATE_OWNER_TRANSPORT: 'ADVISORY' },
    { GAME_COMMERCIAL_CREATE_OWNER_TRANSPORT: 'BOOKED_OPERATION' },
    { GAME_COMMERCIAL_CREATE_OWNER_BASE_URL: 'https://owner.example.test/' },
    { GAME_COMMERCIAL_CREATE_OWNER_BASE_URL: 'http://padlhub.su/' },
    { GAME_COMMERCIAL_CREATE_OWNER_BASE_URL: 'https://padlhub.su/api' },
    { GAME_COMMERCIAL_CREATE_OWNER_TIMEOUT_MS: '99' },
    { GAME_COMMERCIAL_CREATE_OWNER_TIMEOUT_MS: '5001' },
    { GAMES_COMMANDS_ENABLED: 'false' },
    { SUBSCRIPTION_RUNTIME_DELEGATION_ACTIVE_KEY_ID: 'unknown-key' },
  ])('rejects incompatible activation input %o', (changes) => {
    const env = quarter();
    Object.assign(env.api!, changes);
    expect(() => validateTimewebRuntimeEnvironments(env, { host, tenantKey })).toThrow();
  });
  it('rejects a non-QUARTER_OWNER transport even while the flag is off', () => {
    const env = safeRuntimeEnvironments();
    env.api!.GAME_COMMERCIAL_CREATE_OWNER_TRANSPORT = 'BOOKED_OPERATION';
    expect(() => validateTimewebRuntimeEnvironments(env, { host, tenantKey })).toThrow();
  });
  it('rejects a disabled flag that keeps the QUARTER_OWNER transport, which the API would refuse', () => {
    const env = quarter();
    env.api!.GAME_COMMERCIAL_CREATE_ENABLED = 'false';
    expect(() => loadConfig(env.api)).toThrow();
    expect(() => validateTimewebRuntimeEnvironments(env, { host, tenantKey })).toThrow();
    delete env.api!.GAME_COMMERCIAL_CREATE_OWNER_TRANSPORT;
    expect(() => validateTimewebRuntimeEnvironments(env, { host, tenantKey })).not.toThrow();
    expect(loadConfig(env.api).GAME_COMMERCIAL_CREATE_ENABLED).toBe(false);
  });
  it.each(['worker', 'realtime', 'migrator'])('keeps CREATE keys out of %s', (role) => {
    const env = quarter();
    env[role]!.GAME_COMMERCIAL_CREATE_ENABLED = 'false';
    expect(() => validateTimewebRuntimeEnvironments(env, { host, tenantKey })).toThrow();
  });
});

describe('whole-court pilot API runtime admission', () => {
  const { privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  });
  const scope = {
    tenantId: randomUUID(),
    userId: randomUUID(),
    stationId: randomUUID(),
    courtId: randomUUID(),
    startsAt: '2030-12-06T11:00:00.000Z',
    endsAt: '2030-12-06T12:30:00.000Z',
    amountMinor: 320000,
  };
  const validate = (env: ReturnType<typeof safeRuntimeEnvironments>) =>
    validateTimewebRuntimeEnvironments(env, { host, tenantKey });
  function enabled() {
    const env = safeRuntimeEnvironments();
    Object.assign(env.api!, {
      GAMES_COMMANDS_ENABLED: 'true',
      GAMES_READ_ENABLED: 'true',
      GAME_WHOLE_COURT_CHECKOUT_PILOT: JSON.stringify(scope),
      GAME_WHOLE_COURT_CHECKOUT_OWNER_URL: 'https://padlhub.su/',
      GAME_WHOLE_COURT_CHECKOUT_TIMEOUT_MS: '25000',
      SUBSCRIPTION_RUNTIME_DELEGATION_PRIVATE_KEYS: JSON.stringify({
        'synthetic-owner': privateKey,
      }),
      SUBSCRIPTION_RUNTIME_DELEGATION_ACTIVE_KEY_ID: 'synthetic-owner',
      SUBSCRIPTION_RUNTIME_DELEGATION_ISSUER: 'https://issuer.example.test',
      SUBSCRIPTION_RUNTIME_DELEGATION_AUDIENCE: 'synthetic-owner',
    });
    return env;
  }
  it('admits the existing off state and a complete single-slot API setting', () => {
    expect(() => validate(safeRuntimeEnvironments())).not.toThrow();
    expect(() => validate(enabled())).not.toThrow();
    expect(loadConfig(enabled().api).GAME_WHOLE_COURT_CHECKOUT_PILOT).toBe(JSON.stringify(scope));
  });
  it.each([
    { GAME_WHOLE_COURT_CHECKOUT_PILOT: JSON.stringify({ ...scope, extra: true }) },
    { GAME_WHOLE_COURT_CHECKOUT_PILOT: JSON.stringify({ ...scope, amountMinor: 0 }) },
    {
      GAME_WHOLE_COURT_CHECKOUT_PILOT: JSON.stringify({
        ...scope,
        endsAt: '2030-12-06T13:01:00.000Z',
      }),
    },
    { GAME_WHOLE_COURT_CHECKOUT_OWNER_URL: 'https://padlhub.su/public' },
    { GAME_WHOLE_COURT_CHECKOUT_TIMEOUT_MS: '30001' },
    { GAMES_COMMANDS_ENABLED: 'false' },
    { GAMES_READ_ENABLED: 'false' },
    { SUBSCRIPTION_RUNTIME_DELEGATION_ACTIVE_KEY_ID: 'unknown' },
  ])('refuses unsupported pilot settings %o', (changes) => {
    const env = enabled();
    Object.assign(env.api!, changes);
    expect(() => validate(env)).toThrow();
  });
  it('requires the pilot and keeps its configuration out of other processes', () => {
    const partial = enabled();
    delete partial.api!.GAME_WHOLE_COURT_CHECKOUT_PILOT;
    expect(() => validate(partial)).toThrow();
    const missingTimeout = enabled();
    delete missingTimeout.api!.GAME_WHOLE_COURT_CHECKOUT_TIMEOUT_MS;
    expect(() => validate(missingTimeout)).toThrow();
    for (const role of ['worker', 'realtime', 'migrator']) {
      const env = enabled();
      env[role]!.GAME_WHOLE_COURT_CHECKOUT_PILOT = JSON.stringify(scope);
      expect(() => validate(env)).toThrow();
    }
  });
});
