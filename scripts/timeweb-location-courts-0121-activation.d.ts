export const LOCATION_COURTS_ACTIVATION: Readonly<{
  schema: string;
  suffix: string;
  rolloutReceipt: string;
  observation: string;
  applicationTree: string;
  previousOperationSha256: string;
  previousCupComposeSha256: string;
}>;
export const LOCATION_COURTS_MONITORING_STATUS: Readonly<{
  providerMonitoringStatus: string;
  alertTestStatus: string;
  ownerMessageSha256: string;
}>;
export function validateLocationCourts0121Activation(op: unknown): void;
export function validateLocationCourts0121Migration(
  op: unknown,
  evidence: {
    receiptBytes: Buffer;
    requestBytes: Buffer;
    operationBytes: Buffer;
    backupBytes: Buffer;
    decisionBytes: Buffer;
    admissionBytes: Buffer;
    postgres: { id: string; startedAt: string };
    owner: string;
  },
): string;
export function validateLocationCourts0121Tail(
  tree: string,
  changes: ReadonlyArray<{
    path: string;
    oldMode: string;
    newMode: string;
    oldType: string | null;
    newType: string;
    oldOid: string;
    newOid: string;
    status: string;
  }>,
): void;
