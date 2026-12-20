export type TimewebLevelLedger =
  | { state: 'LEDGER_DRIFT'; rows: number }
  | { state: 'BEFORE_DDL' | 'PARTIAL_DDL' | 'AFTER_DDL'; rows: number; sha256: string };

export interface TimewebLevelQualification {
  status: 'HOLD';
  authority: 'NONE';
  replayAllowed: false;
  target: { hostname: string; serverId: number; projectId: number; database: string };
  predecessor: string;
  candidate: string;
  candidateTree: string;
  oci: { status: 'RETAINED_LOCAL_ONLY'; sha256: string };
  backup: {
    status: 'RETAINED_BOUND';
    receiptIds: number[];
    completedAt: string;
    archiveSha256: string;
    validatedAt: string;
    sourceSystemIdentifier: string;
    floorLedgerSha256: string;
    restoredLedger: TimewebLevelLedger;
    rehearsalSource: string;
  };
  observedLedger: (TimewebLevelLedger & { scope: 'SUPPLIED_BYTES_ONLY' }) | null;
  pending: string[];
}

export function classifyTimewebLevelLedger(bytes: Buffer): TimewebLevelLedger;
export function qualifyTimewebLevel6df(
  directory: string,
  observedLedgerPath?: string,
): TimewebLevelQualification;
export function readTimewebLevel6dfPlan(
  args: string[],
): TimewebLevelQualification | { status: 'STOP'; code: string; replayAllowed: false };
