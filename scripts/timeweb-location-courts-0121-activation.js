import { createHash } from 'node:crypto';
import {
  LOCATION_COURTS_0121,
  validateLocationCourts0121Request,
} from './timeweb-location-courts-0121-migration.js';
import { parseStrictJson } from './strict-json.js';

export const LOCATION_COURTS_ACTIVATION = Object.freeze({
  schema: 'PHUB_TIMEWEB_LOCATION_COURTS_0121_ACTIVATION_V1',
  suffix: '_LOCATION_COURTS_0121',
  rolloutReceipt: 'PHUB_TIMEWEB_LOCATION_COURTS_0121_ROLLOUT_RECEIPT_V1',
  observation: 'PHUB_TIMEWEB_LOCATION_COURTS_0121_OBSERVATION_V1',
  applicationTree: 'f470061e6d2781c2b80f29b83a4be973b10adef3',
  previousOperationSha256: 'ea13f6e8156b205aa6ec29c3e287c3b85c5fc3d50e7b105acca23198e6ef59aa',
  previousCupComposeSha256: 'a724d5cab251b087543e5e278a7b7157d7d9ec6d5c6f1f1fa1eeb9b1fb684bb8',
});

export const LOCATION_COURTS_MONITORING_STATUS = Object.freeze({
  providerMonitoringStatus: 'NOT_COLLECTED_EXPLICIT_OVERRIDE',
  alertTestStatus: 'NOT_TESTED_EXPLICIT_OVERRIDE',
  ownerMessageSha256: '046669d9dc36f7b299a114331dd333ac485b149727f0b37a13a4980dfb4d55e8',
});

const aptIsolationTest = 'scripts/test-timeweb-apt-config-isolation-ubuntu2604.sh';
const allowed = new Map([
  ['scripts/timeweb-location-courts-0121-migration.js', 'A'],
  ['scripts/timeweb-location-courts-0121-activation.js', 'A'],
  ['scripts/timeweb-location-courts-0121.test.ts', 'A'],
  ['scripts/timeweb-location-courts-0121-migration.d.ts', 'A'],
  ['scripts/timeweb-location-courts-0121-activation.d.ts', 'A'],
  ['scripts/timeweb-api-web-upgrade.js', 'M'],
  ['scripts/timeweb-api-web-upgrade.d.ts', 'M'],
  ['scripts/control-timeweb-database-backup.py', 'M'],
  ['scripts/test-timeweb-database-backup.py', 'M'],
  [aptIsolationTest, 'M'],
  ['scripts/test-timeweb-operator-node-bootstrap-apt-lists.py', 'M'],
  ['scripts/test-timeweb-ubuntu-apt-mirror-proxy.py', 'A'],
  ['scripts/run-timeweb-standard-delivery.js', 'M'],
  ['scripts/r1-tail-migration-locks.js', 'M'],
  ['scripts/timeweb-game-invitations-migration.js', 'M'],
  ['docs/runbooks/timeweb-location-courts-0121.md', 'A'],
]);
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
const hex = (value) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const oid = (value) => typeof value === 'string' && /^[a-f0-9]{40}$/.test(value);
const stop = (reason) => {
  throw new Error(`LOCATION_COURTS_0121_ACTIVATION_${reason}`);
};

export function validateLocationCourts0121Tail(tree, changes) {
  const paths = new Set(changes.map(({ path }) => path));
  if (
    tree !== LOCATION_COURTS_ACTIVATION.applicationTree ||
    paths.size !== changes.length ||
    paths.size !== allowed.size ||
    changes.some((entry) => {
      const added = entry.status === 'A';
      const expectedMode = entry.path === aptIsolationTest ? '100755' : '100644';
      return (
        entry.status !== allowed.get(entry.path) ||
        entry.newMode !== expectedMode ||
        entry.newType !== 'blob' ||
        !oid(entry.newOid) ||
        entry.newOid === '0'.repeat(40) ||
        (added
          ? entry.oldMode !== '000000' || entry.oldType !== null || entry.oldOid !== '0'.repeat(40)
          : entry.oldMode !== expectedMode ||
            entry.oldType !== 'blob' ||
            !oid(entry.oldOid) ||
            entry.oldOid === '0'.repeat(40) ||
            entry.oldOid === entry.newOid)
      );
    })
  )
    stop('SOURCE');
}

export function validateLocationCourts0121Activation(op) {
  if (
    op.schema !== LOCATION_COURTS_ACTIVATION.schema ||
    op.ownerMessageSha256 !== LOCATION_COURTS_MONITORING_STATUS.ownerMessageSha256 ||
    !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(
      op.migrationAttemptId ?? '',
    ) ||
    !hex(op.migrationReceiptSha256) ||
    [op.expectedApi, op.expectedWeb].some(
      (snapshot) => snapshot?.releaseId !== LOCATION_COURTS_0121.baselineReleaseId,
    )
  )
    stop('INPUT');
}

export function validateLocationCourts0121Migration(op, evidence) {
  validateLocationCourts0121Activation(op);
  const {
    receiptBytes,
    requestBytes,
    operationBytes,
    backupBytes,
    decisionBytes,
    admissionBytes,
    postgres,
    owner,
  } = evidence;
  const receipt = parseStrictJson(receiptBytes);
  const request = validateLocationCourts0121Request(parseStrictJson(requestBytes), {
    controllerSha: op.controllerSha,
    owner,
  });
  const operation = parseStrictJson(operationBytes);
  const backup = parseStrictJson(backupBytes);
  if (
    digest(receiptBytes) !== op.migrationReceiptSha256 ||
    receipt.schema !== LOCATION_COURTS_0121.receiptSchema ||
    receipt.attemptId !== op.migrationAttemptId ||
    receipt.requestSha256 !== digest(requestBytes) ||
    receipt.migrationSha256 !== LOCATION_COURTS_0121.checksum ||
    receipt.state !== 'COMMITTED' ||
    receipt.catalogSha256 !== LOCATION_COURTS_0121.catalogSha256 ||
    request.attemptId !== op.migrationAttemptId ||
    request.postgresContainerId !== postgres.id ||
    request.retainedBackupReceiptSha256 !== digest(backupBytes) ||
    request.backupReleaseId !== `${op.candidateSha}-${op.publicationRunId}-1` ||
    request.expiresAt !== op.expiresAt ||
    digest(operationBytes) !== op.backupOperationSha256 ||
    operation.schema !== LOCATION_COURTS_0121.backupSchema ||
    operation.expectedPostgres?.id !== postgres.id ||
    operation.expectedPostgres?.startedAt !== postgres.startedAt ||
    backup.operationSha256 !== op.backupOperationSha256 ||
    backup.policySha256 !== request.externalRestoreDecision.backupDecisionSha256 ||
    backup.policySha256 !== digest(decisionBytes) ||
    backup.admissionReferenceSha256 !== digest(admissionBytes)
  )
    stop('MIGRATION_CUSTODY');
  return receipt.catalogSha256;
}
