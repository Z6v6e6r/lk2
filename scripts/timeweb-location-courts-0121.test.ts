import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import {
  LOCATION_COURTS_ACTIVATION as activation,
  LOCATION_COURTS_MONITORING_STATUS as monitoring,
  validateLocationCourts0121Migration,
  validateLocationCourts0121Tail,
} from './timeweb-location-courts-0121-activation.js';
import {
  buildLocationCourts0121Sql as build,
  LOCATION_COURTS_0121 as migration,
  LOCATION_COURTS_0121_TARGET as target,
} from './timeweb-location-courts-0121-migration.js';
import {
  validateApiWebOperation,
  validateLocationCourtsDirectObservation,
  validateUpgradeReceipt,
} from './timeweb-api-web-upgrade.js';

const hash = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex');
const encode = (value: unknown) => Buffer.from(JSON.stringify(value) + '\n');
const dir = new URL('../packages/database/migrations/', import.meta.url);
const bytes = readFileSync(new URL(migration.filename, dir));
const previous = readdirSync(dir)
  .filter((file) => file.endsWith('.sql') && file < migration.filename)
  .sort()
  .map((file) => [file, hash(readFileSync(new URL(file, dir)))]);
const sqlLedger = (rows: ReadonlyArray<readonly string[]>) =>
  rows.map((row) => row.join('\t') + '\n').join('');

it('binds the exact 124-to-125 ledger and uses a read-only reconciliation path', () => {
  expect(previous).toHaveLength(124);
  expect(hash(sqlLedger(previous))).toBe(migration.before);
  expect(hash(encode(previous))).toBe(migration.backupLedger);
  expect(hash(sqlLedger([...previous, [migration.filename, hash(bytes)]]))).toBe(migration.after);

  const readback = build(bytes, target, 'readback');
  expect(readback).toMatch(/^begin read only;/);
  expect(readback).not.toContain('insert into public.schema_migrations');
  const apply = build(bytes, target, 'apply', migration.catalogSha256);
  expect(apply).toContain('pg_try_advisory_xact_lock(7140221)');
  expect(apply).toContain(
    'lock table locations.profiles, locations.admin_commands in access exclusive',
  );
  expect(apply).toContain(bytes.toString());
  expect(apply.lastIndexOf('LOCATION_COURTS_0121_POSTIMAGE')).toBeLessThan(
    apply.lastIndexOf('commit;'),
  );
  expect(() => build(Buffer.concat([bytes, Buffer.from('\n')]), target, 'readback')).toThrow(
    'SQL_CHECKSUM',
  );
  expect(() => build(bytes, { ...target, operator: 'phub_migrator' }, 'readback')).toThrow(
    'TARGET',
  );
  expect(() => build(bytes, target, 'apply')).toThrow('CATALOG_WITNESS');
});

const controllerSha = 'a'.repeat(40);
const postgres = { id: 'b'.repeat(64), startedAt: '2026-11-29T07:00:00.000Z' };
const attemptId = '01234567-89ab-4cde-8f00-0123456789ab';
const owner = 'release-owner';
const expiry = '2026-11-29T09:05:00.000Z';
const publicationRunId = '1234';
const snapshot = (component: string, id: string) => ({
  id,
  image: `ghcr.io/z6v6e6r/phub-${component}@sha256:${'c'.repeat(64)}`,
  releaseId: migration.baselineReleaseId,
});
const decisionBytes = encode({ schema: 'fixture-owner-decision' });
const admissionBytes = encode({ schema: 'fixture-restore-admission' });
const backupDecisionSha256 = hash(decisionBytes);
const operationBytes = encode({ schema: migration.backupSchema, expectedPostgres: postgres });
const backupBytes = encode({
  operationSha256: hash(operationBytes),
  policySha256: backupDecisionSha256,
  admissionReferenceSha256: hash(admissionBytes),
});
const requestBytes = encode({
  schema: migration.requestSchema,
  attemptId,
  controllerSha,
  migrationSourceSha: controllerSha,
  postgresContainerId: postgres.id,
  expiresAt: expiry,
  backupReleaseId: `${controllerSha}-${publicationRunId}-1`,
  retainedBackupReceiptSha256: hash(backupBytes),
  externalRestoreDecision: {
    owner,
    status: migration.restoreDecision,
    referenceSha256: migration.restoreMessageSha256,
    backupDecisionSha256,
  },
});
const receipt = {
  schema: migration.receiptSchema,
  attemptId,
  requestSha256: hash(requestBytes),
  migrationSha256: migration.checksum,
  state: 'COMMITTED',
  catalogSha256: migration.catalogSha256,
};
const evidence = {
  receiptBytes: encode(receipt),
  requestBytes,
  operationBytes,
  backupBytes,
  decisionBytes,
  admissionBytes,
  postgres,
  owner,
};
const from = migration.baselineReleaseId.slice(0, 12).toUpperCase();
const op = {
  schema: activation.schema,
  profile: 'production',
  target: 'lk2.padlhub.su',
  candidateSha: controllerSha,
  candidateTree: 'e'.repeat(40),
  controllerSha,
  publicationRunId,
  sourceCiRunId: '1233',
  artifactId: '1235',
  artifactDigest: 'sha256:' + 'e'.repeat(64),
  manifestSha256: 'f'.repeat(64),
  expectedApi: snapshot('api', '4'.repeat(64)),
  expectedWeb: snapshot('web', '5'.repeat(64)),
  confirmation: `DEPLOY_API_WEB_${controllerSha.slice(0, 12).toUpperCase()}_FROM_${from}_${from}${activation.suffix}`,
  migrationAttemptId: attemptId,
  migrationReceiptSha256: hash(evidence.receiptBytes),
  ownerMessageSha256: monitoring.ownerMessageSha256,
  backupOperationSha256: hash(operationBytes),
  expiresAt: expiry,
};

it('admits only the scoped runtime and both original, distinct owner decisions', () => {
  expect(validateApiWebOperation(op)).toEqual(op);
  expect(() =>
    validateApiWebOperation({ ...op, ownerMessageSha256: migration.restoreMessageSha256 }),
  ).toThrow('ACTIVATION_INPUT');
  expect(() =>
    validateApiWebOperation({
      ...op,
      expectedWeb: { ...op.expectedWeb, releaseId: `${'e'.repeat(40)}-123-1` },
    }),
  ).toThrow('ACTIVATION_INPUT');
  expect(() => validateApiWebOperation({ ...op, isolateWorker: false })).toThrow();
});

it('admits activation only after reading the matching committed migration and fresh dump', () => {
  expect(validateLocationCourts0121Migration(op, evidence)).toBe(migration.catalogSha256);
  expect(() =>
    validateLocationCourts0121Migration(op, {
      ...evidence,
      postgres: { ...postgres, startedAt: expiry },
    }),
  ).toThrow('MIGRATION_CUSTODY');
  for (const field of ['decisionBytes', 'admissionBytes']) {
    expect(() =>
      validateLocationCourts0121Migration(op, { ...evidence, [field]: encode({ tampered: true }) }),
    ).toThrow('MIGRATION_CUSTODY');
  }
  const rolledBack = encode({ ...receipt, state: 'ROLLED_BACK' });
  expect(() =>
    validateLocationCourts0121Migration(
      {
        ...op,
        migrationReceiptSha256: hash(rolledBack),
      },
      { ...evidence, receiptBytes: rolledBack },
    ),
  ).toThrow('MIGRATION_CUSTODY');
  expect(() =>
    validateLocationCourts0121Migration(op, {
      ...evidence,
      backupBytes: encode({ policySha256: backupDecisionSha256 }),
    }),
  ).toThrow('MIGRATION_CUSTODY');
});

it('requires a measured 15-minute direct observation and honest terminal evidence', () => {
  const start = Date.parse('2026-11-29T08:00:00.000Z');
  const timestamp = (round: number) => new Date(start + round * 15_000).toISOString();
  const plan = {
    schema: 'PHUB_TIMEWEB_API_WEB_APP_ONLY_PLAN_V1',
    createdAt: timestamp(0),
    controllerSha,
    operationSha256: hash(encode(op)),
    backup: { operationSha256: op.backupOperationSha256 },
  };
  const planBytes = encode(plan);
  const planSha256 = hash(planBytes);
  const series = {
    privateMs: Array<number>(61).fill(12),
    publicMs: Array<number>(61).fill(51),
    timestamps: Array.from({ length: 61 }, (_, round) => timestamp(round)),
    p95PrivateMs: 12,
    p95PublicMs: 51,
  };
  const observed = {
    schema: activation.observation,
    operationSha256: plan.operationSha256,
    planSha256,
    candidateSha: op.candidateSha,
    startedAt: timestamp(0),
    completedAt: timestamp(60),
    elapsedSeconds: 900,
    samples: { api: series, web: series },
    serverErrors: 0,
  };
  expect(validateLocationCourtsDirectObservation(observed, op, plan, planSha256)).toEqual(observed);
  expect(() =>
    validateLocationCourtsDirectObservation(
      {
        ...observed,
        completedAt: timestamp(59),
        elapsedSeconds: 885,
      },
      op,
      plan,
      planSha256,
    ),
  ).toThrow('OBSERVATION');
  expect(() =>
    validateLocationCourtsDirectObservation(
      {
        ...observed,
        samples: {
          ...observed.samples,
          api: { ...series, publicMs: Array<number>(61).fill(1500), p95PublicMs: 1500 },
        },
      },
      op,
      plan,
      planSha256,
    ),
  ).toThrow('OBSERVATION_SAMPLES');
  const rollout = {
    schema: activation.rolloutReceipt,
    status: 'SUCCESS',
    planSha256,
    observedAt: timestamp(60),
    installedBaselineSha256: 'a'.repeat(64),
    observationSha256: hash(encode(observed)),
    ...monitoring,
  };
  expect(validateUpgradeReceipt(rollout, planSha256, op, plan, planBytes)).toEqual(rollout);
  expect(() =>
    validateUpgradeReceipt({ ...rollout, alertTestStatus: 'VERIFIED' }, planSha256),
  ).toThrow('invalid_receipt');
});

it('admits the complete reviewed source tail and preserves the exact CI test mode', () => {
  const fixture = 'scripts/test-timeweb-apt-config-isolation-ubuntu2604.sh';
  const additions = [
    'docs/runbooks/timeweb-location-courts-0121.md',
    'scripts/test-timeweb-ubuntu-apt-mirror-proxy.py',
    'scripts/timeweb-location-courts-0121-activation.d.ts',
    'scripts/timeweb-location-courts-0121-activation.js',
    'scripts/timeweb-location-courts-0121-migration.d.ts',
    'scripts/timeweb-location-courts-0121-migration.js',
    'scripts/timeweb-location-courts-0121.test.ts',
  ];
  const modifications = [
    fixture,
    'scripts/control-timeweb-database-backup.py',
    'scripts/r1-tail-migration-locks.js',
    'scripts/run-timeweb-standard-delivery.js',
    'scripts/test-timeweb-database-backup.py',
    'scripts/test-timeweb-operator-node-bootstrap-apt-lists.py',
    'scripts/timeweb-api-web-upgrade.d.ts',
    'scripts/timeweb-api-web-upgrade.js',
    'scripts/timeweb-game-invitations-migration.js',
  ];
  const tail = [...additions, ...modifications].map((path, index) => {
    const added = index < additions.length;
    const mode = path === fixture ? '100755' : '100644';
    return {
      path,
      status: added ? 'A' : 'M',
      oldMode: added ? '000000' : mode,
      newMode: mode,
      oldType: added ? null : 'blob',
      newType: 'blob',
      oldOid: (added ? '0' : 'a').repeat(40),
      newOid: 'b'.repeat(40),
    };
  });
  expect(() => validateLocationCourts0121Tail(activation.applicationTree, tail)).not.toThrow();
  for (const path of [fixture, 'scripts/timeweb-api-web-upgrade.js']) {
    const changedMode = tail.map((entry) =>
      entry.path === path
        ? { ...entry, newMode: entry.newMode === '100755' ? '100644' : '100755' }
        : entry,
    );
    expect(() => validateLocationCourts0121Tail(activation.applicationTree, changedMode)).toThrow(
      'ACTIVATION_SOURCE',
    );
  }
});

it('rejects unrelated source changes even when they are regular blobs', () => {
  expect(() =>
    validateLocationCourts0121Tail(activation.applicationTree, [
      {
        path: 'packages/database/migrations/0122_unreviewed.sql',
        status: 'A',
        oldMode: '000000',
        newMode: '100644',
        oldType: null,
        newType: 'blob',
        oldOid: '0'.repeat(40),
        newOid: 'd'.repeat(40),
      },
    ]),
  ).toThrow('ACTIVATION_SOURCE');
});
