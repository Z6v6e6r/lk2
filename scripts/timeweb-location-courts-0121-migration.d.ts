export interface LocationCourtsTarget {
  database: string;
  operator: string;
  systemIdentifier: string;
  ledgerOid: number;
  schemaOid: number;
  profilesOid: number;
  commandsOid: number;
}

export const LOCATION_COURTS_0121: Readonly<{
  filename: string;
  checksum: string;
  before: string;
  after: string;
  catalogSha256: string;
  backupLedger: string;
  baselineReleaseId: string;
  applicationSha: string;
  restoreDecision: string;
  restoreMessageSha256: string;
  requestSchema: string;
  backupSchema: string;
  backupReceipt: string;
  backupPolicy: string;
  receiptSchema: string;
}>;
export const LOCATION_COURTS_0121_TARGET: Readonly<LocationCourtsTarget>;

export function buildLocationCourts0121Sql(
  bytes: Buffer,
  target: LocationCourtsTarget,
  mode: 'apply' | 'readback',
  expectedCatalogSha256?: string,
): string;

export function validateLocationCourts0121Request<T>(
  value: T,
  enrollment: { controllerSha: string; owner: string },
  now?: number,
): T;
export function validateLocationCourts0121Backup(
  receipt: unknown,
  archive: { isFile(): boolean; nlink: number; size: number },
  expectedPath: string,
  now: number,
): void;
