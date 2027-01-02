// The preblocked window worker already caps expiry at five minutes from observation.
// Reject an inconsistent snapshot even if a shorter quote or hold would hide it.
export function currentSaleProtection(
  verifiedAt: number,
  validUntil: number,
  now: number,
): boolean {
  return (
    Number.isSafeInteger(verifiedAt) &&
    Number.isSafeInteger(validUntil) &&
    Number.isSafeInteger(now) &&
    verifiedAt <= now &&
    now < validUntil &&
    validUntil - verifiedAt <= 300_000
  );
}
