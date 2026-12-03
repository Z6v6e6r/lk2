export function reconcilePending(
  before: unknown,
  after: unknown,
): {
  totalBefore: number;
  totalAfter: number;
  pending: number;
  settled: number;
  missing: number;
  newRecords: number;
  identityChanged: number;
  unknown: number;
  stateConflict: number;
  verified: boolean;
  legacyPending: number;
  originalIdsSha256: string;
};
