// All consumers use alias p for the locked protection revision. Keep this
// predicate out of the latest-row lookup so invalid heads cannot revive an
// older proof. Compare numeric epoch seconds before pg truncates microseconds.
export const currentSaleProof = `(isfinite(p.verified_at) and isfinite(p.valid_until)
 and p.verified_at<=clock_timestamp() and p.valid_until>clock_timestamp()
 and extract(epoch from p.valid_until)-extract(epoch from p.verified_at)<=300)`;
