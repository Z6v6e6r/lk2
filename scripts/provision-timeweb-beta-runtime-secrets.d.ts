export class TimewebSecretProvisionError extends Error {
  readonly reason: string;
}

export type TimewebRuntimeEnvironment = Record<string, string>;

export function parseTimewebSecretEnvironment(bytes: Buffer | string): TimewebRuntimeEnvironment;

export function assertComposableSecretValue(key: string, value: string): void;

export function validateTimewebRuntimeEnvironments(
  environments: Record<'api' | 'worker' | 'realtime' | 'migrator', TimewebRuntimeEnvironment>,
  identity: { host: string; tenantKey: string },
): Record<'api' | 'worker' | 'realtime' | 'migrator', TimewebRuntimeEnvironment>;

export function provisionTimewebBetaRuntimeSecrets(options: {
  sourceDir: string;
  host: string;
  tenantKey: string;
  releaseId: string;
  expectedSourceSha: string;
  expectedSourceTree: string;
  expectedCurrentReleaseId?: string | null;
  targetDir?: string;
  backupRoot?: string;
  expectedUid?: number;
  expectedGid?: number;
  dryRun?: boolean;
  failAfter?: 'staging' | 'backup' | 'recovery' | 'install';
}): {
  schema: 'PHUB_TIMEWEB_SECRET_PROVISION_PLAN_V1';
  dryRun: boolean;
  releaseId: string;
  expectedCurrentReleaseId: string | null;
  sourceKeys: Record<string, string[]>;
  targets: Array<{ path: string; mode: '0600' }>;
  directories: Array<{ path: string; mode: '0700' }>;
  actions: string[];
  previousBackedUp?: boolean;
  backupDir?: string;
};

export interface TimewebSecretSetSnapshot {
  releaseId: string;
  device: number;
  inode: number;
  files: Record<string, string>;
}
export function describeTimewebRuntimeSecretSet(
  directory: string,
  expectedUid?: number,
  expectedGid?: number,
): TimewebSecretSetSnapshot;
export function validateTimewebPlayerLookupSecretDelta(
  previousDir: string,
  candidateDir: string,
  expectedUid?: number,
  expectedGid?: number,
): { previous: TimewebSecretSetSnapshot; candidate: TimewebSecretSetSnapshot };
export function validateTimewebFcmSecretDelta(
  previousDir: string,
  candidateDir: string,
  expectedUid?: number,
  expectedGid?: number,
): void;
export function validateTimewebDormantJoinSecretDelta(
  previousDir: string,
  candidateDir: string,
  verifierPublicKeySha256: string,
  expectedUid?: number,
  expectedGid?: number,
): void;
export function validateTimewebScheduleRunningEnvironment(
  api: TimewebRuntimeEnvironment,
  scheduleActive: boolean,
  expected?: TimewebRuntimeEnvironment,
): void;
export function parseTimewebScheduleRuntimeEnvironment(bytes: Buffer): TimewebRuntimeEnvironment;
export const SCHEDULE_LEGACY_RUNTIME_SET_ID: string;
export function provisionTimewebScheduleRuntimeSecrets(options: {
  releaseId: string;
  expectedSourceSha: string;
  expectedSourceTree: string;
  configurationRoot?: string;
}): ReturnType<typeof provisionTimewebBetaRuntimeSecrets>;
export function validateTimewebScheduleSecretDelta(
  previousDir: string,
  candidateDir: string,
  expectedUid?: number,
  expectedGid?: number,
): void;
export function validateTimewebCupSupportHandoffSecretDelta(
  previousDir: string,
  candidateDir: string,
  expectedUid?: number,
  expectedGid?: number,
): void;
export const provisionTimewebCupSupportHandoffRuntimeSecrets: typeof provisionTimewebScheduleRuntimeSecrets;
export const CUP_SUPPORT_LEGACY_RUNTIME_SET_ID: string;
export function transitionPreparedTimewebRuntimeSecrets(options: {
  direction: 'install' | 'restore';
  targetDir: string;
  candidateDir: string;
  backupDir: string;
  previous: TimewebSecretSetSnapshot;
  candidate: TimewebSecretSetSnapshot;
  planSha256: string;
  expectedUid?: number;
  expectedGid?: number;
  afterRename?: (phase: string) => void;
}): { status: 'INSTALLED' | 'RESTORED'; planSha256: string };
