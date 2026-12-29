import { z } from 'zod';

const id = z.uuid();
const integer = z.int().positive().max(2147483647);
const claim = z.strictObject({
  schemaVersion: z.literal(1),
  environment: z.literal('test'),
  tenantId: id,
  payerId: id,
  orderId: id,
  gameId: id,
  bookingId: id,
  intervalId: id,
  sellerId: id,
  sellerProfileId: id,
  sellerProfileVersion: integer,
  acquiringRouteId: id,
  amountMinor: integer.max(10_000_000),
  currency: z.literal('RUB'),
  attemptId: id,
  orderVersion: integer,
  eventId: id,
  leaseId: id,
  delivery: integer,
});
type Claim = Readonly<z.infer<typeof claim>>;
const capture = claim
  .omit({ leaseId: true, delivery: true })
  .extend({ status: z.literal('captured'), verified: z.literal(true) });
const confirmation = z.strictObject({
  tenantId: id,
  payerId: id,
  orderId: id,
  gameId: id,
  bookingId: id,
  intervalId: id,
  eventId: id,
  attemptId: id,
  amountMinor: integer.max(10_000_000),
  paymentStatus: z.literal('captured'),
  bookingStatus: z.literal('confirmed'),
  orderVersion: integer,
  gameVersion: integer,
  gameState: z.literal('SCHEDULED'),
});
type Confirmed = z.infer<typeof confirmation>;
type Outcome = 'applied' | 'deferred' | 'review' | 'lost';
// Lease is claimed from the durable test outbox. Each transition checks the
// lease and order version under lock. An expired lease can be redelivered with
// a new leaseId but the same eventId. No registration or refund port exists.
export interface PilotRecovery {
  readonly environment: 'test';
  claim(): Promise<unknown>;
  // Reads canonical evidence from the original L08 owner, including its scope.
  readCapture(job: Claim): Promise<unknown>;
  // L11 rechecks capacity, current order version and capture in the same
  // transaction as confirmation. Duplicates return the original confirmation.
  confirmOnce(job: Claim): Promise<unknown>;
  // L12 consumes by tenant/event and only advances the order revision.
  projectOnce(row: Readonly<Confirmed>, job: Claim): Promise<boolean>;
  finish(job: Claim, outcome: Exclude<Outcome, 'lost'>): Promise<boolean>;
}
function same(row: Record<string, unknown>, job: Claim) {
  return Object.entries(row).every(
    ([key, value]) => Object.hasOwn(job, key) && job[key as keyof Claim] === value,
  );
}
export async function recoverPilotSale(
  store: PilotRecovery,
): Promise<Outcome | 'empty' | 'invalid'> {
  if (store.environment !== 'test') return 'invalid';
  const raw = await store.claim();
  if (raw === null) return 'empty';
  const parsed = claim.safeParse(raw);
  if (!parsed.success) return 'invalid';
  const job = Object.freeze(parsed.data);
  const retry = job.delivery >= 8 ? 'review' : 'deferred';
  let outcome: Exclude<Outcome, 'lost'> = retry;
  try {
    const verified = await store.readCapture(job);
    if (verified !== null) {
      const evidence = capture.safeParse(verified);
      if (!evidence.success) outcome = 'review';
      else {
        const { status, verified: trusted, ...scope } = evidence.data;
        if (!trusted || status !== 'captured' || !same(scope, job)) outcome = 'review';
        else {
          const confirmed = confirmation.safeParse(await store.confirmOnce(job));
          if (!confirmed.success) outcome = 'review';
          else {
            const { gameState, gameVersion, bookingStatus, paymentStatus, ...ids } = confirmed.data;
            if (
              !same(ids, job) ||
              gameState !== 'SCHEDULED' ||
              gameVersion < 1 ||
              bookingStatus !== 'confirmed' ||
              paymentStatus !== 'captured'
            )
              outcome = 'review';
            else if ((await store.projectOnce(Object.freeze(confirmed.data), job)) === true)
              outcome = 'applied';
          }
        }
      }
    }
  } catch {
    // Ambiguous completion is read again under the same event identity.
    outcome = retry;
  }
  return (await store.finish(job, outcome)) === true ? outcome : 'lost';
}
