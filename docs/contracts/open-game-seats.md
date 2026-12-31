# Open games · D01.2 examples and D02.1 contract

[ADR 0030](../adr/0030-preblocked-game-sales.md) governs admission. These are contract-only
extensions to the [user](../../contracts/openapi/user/v1/open-seats.yaml) and
[desk](../../contracts/openapi/admin/v1/open-seats.yaml) V1 APIs. The explicit SDK factories
are `createOpenSeatsClient` and `createOpenSeatsDeskClient`. No handler, station, payment route,
permission or selling window is enabled here.

## D01.2 rules and synthetic examples

The [versioned fixture](../../packages/api-contracts/src/fixtures/open-seats-d01.json)
contains independent snapshots and 17 accounting scenarios. The same booking covers seats
1 through 4. In the 10,001 kopeck example the first share is 2,501 and the others are 2,500.
Distribute each remainder kopeck in ascending seat order. A confirmed personal benefit lowers
only that player's share. Do not collect it again from the organizer. Refuse an unverified
mandatory benefit. Use the original quote and its pinned seller profile and version.

| Paid players | Remaining seats | Possible outcome with explicit consent and verified payment  |
| ------------ | --------------- | ------------------------------------------------------------ |
| A            | 2, 3, 4         | Convert to a whole-court rental for 7,500 additional kopecks |
| A, B         | 3, 4            | Two players, one additional order for 5,000 kopecks          |
| A, B, C      | 4               | Three players, one additional order for 2,500 kopecks        |
| A, B, C, D   | None            | Four players, no offer and no additional order               |

A fifth player can queue without a charge or claim. The first queued application has
`queuePosition=1`. Only a vacant seat can be offered. An invitation expires by the recruitment
deadline and requires separate acceptance. Expired and departed applications may appear in the
desk history, without a queue position or an active claim. An unresolved payment keeps its seat.

Close recruitment at start minus two hours. Reconcile all outstanding personal attempts before
computing the balance. The offer expires 15 minutes after that fixed deadline, including time
spent reconciling. Only the organizer can explicitly accept. Check the original game, booking,
organizer, seller, offer, roster, price and terms versions, exact seats, amount, RUB currency
and expiry on the server. Invalidate consent on any mismatch. Require separate conversion
consent for a single player. A covered seat never creates a player, attendance or rating slot.
Do not resell it. When consent is refused or expires, cancel and refund eligible original
orders after resolving uncertainty. Never retry an unknown payment or revive a cancelled game
on late capture. Reconcile the original attempt, refund at most the eligible balance to the
original payer and track the separate receipts.

### Publication and replacement example

1. A reserves one preblocked court and chooses seat 1. Keep the game in `draft` while the first
   payment is pending. A verified capture of 2,501 kopecks, confirmed court and current proof
   of isolation allow one publication in `recruiting`. A receives the prepayment document.
   No other player receives A's order or document. A repeat callback creates no second listing.
2. With A, B and C paid, D and E both request seat 4 at the same roster version. The first
   committed claim wins. If D wins, only D can proceed to payment. E refreshes after 409
   and may choose the queue. A timed-out D attempt keeps the seat blocked. A hold without
   an attempt can expire. No capture means no sale receipt and no refund.
3. In the `deskFifthPlayer` snapshot D has paid 2,500 and E is waiting. A permitted departure
   by D leaves the court and A, B and C intact. Preserve D's personal order and record the
   eligible refund and its document against D only. Resolve any money in doubt before reuse.
   At the next version D's application is `left` with seat 4 and the seat is `available`.
4. Invite E once at that version. Seat 4 becomes `invited` until the earlier of the invitation
   deadline and recruitment cutoff. E may decline or allow expiry with no charge. Another
   queued player requires a fresh invitation. A timely acceptance requires E's own quote,
   verified contact and personal order. E receives only E's documents. D's refund and E's
   charge remain independent. This example assumes D is eligible for a full refund.

## D07 and subsequent integration gates

- Serialize admission on the game and physical booking. Enforce the preblocked scope,
  isolation proof, price and seller for every new sale. Migration 0148 rejects an initial
  roster over an existing whole-court sale. It leaves V1 tables unchanged. Before enabling
  either writer on a shared window, also reject any V1 order for a split roster under the
  same lock. Neither a stale pre-check nor an elapsed hold releases an uncertain attempt.
- Verify tenant, audience, station, contact ownership and acting payer server-side. Desk access
  needs `game_sales.roster.read` or `game_sales.roster.invite` for the corresponding operation.
  Recheck queue head and vacancy on invite. Staff cannot consent for a player. Only the payer
  sees personal orders and document references. Scope `app.tenant_id` and `app.open_payer_id`
  to the current transaction from the verified principal. Never use a role bypassing RLS.
- Store the original result, audit and outbox atomically with the state change and command
  receipt. Dedupe on tenant, actor, operation and key before checking `expectedVersion` against
  the locked roster. Return an exact replay only to its authorized caller. Reject a changed
  payload or stale version with 409. Advance the roster once, increment affected seat and
  application versions, and insert a top-up order with its exact seat claims in one transaction.
- Before activation prove the provider attempt, refund, fiscal, expiry and recovery paths
  independently, including concurrency and late capture. Keep masked metrics for conflicts,
  aged unknowns and unreconciled refunds. Correlate by operation and correlation ID.
  The [database tests](../../packages/database/src/open-seats.pg.test.ts) exercise constraints
  on disposable PostgreSQL. [SDK tests](../../packages/api-sdk/src/open-seats.test.ts) validate
  examples and envelopes. Neither check substitutes for integrated Q02 acceptance.
- To roll back, disable new admissions and invites, preserve the expanded tables and command
  history, and continue resolving original payments, refunds and documents. Reopen no external
  window until obligations reconcile and separate authority is recorded.
