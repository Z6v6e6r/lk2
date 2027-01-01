# ADR 0030 · New game sales in preblocked windows

Owner decision 2026-12-29. Contract version 1. No activation.

## Scope

This narrows [ADR 0029 D1](0029-lk2-transition-ownership-lk1-owner-and-viva-admin-reads.md) only for new sales inside separately proven exclusive windows. Yasenevo is the first verification candidate and Lyubertsy is the reserve. Neither station is enabled here. The selected tenant, station, physical court, service, channel and effective interval must identify exactly one rule. Every segment must fit. All other channels, including compound legacy bookings, must exclude the window before a new sale is possible. No common inventory with Lunda is assumed.

LK2 owns the reservation, game, order and attempts for the selected window. CUP calls its API. The server issues the immutable `NEW_SALE_PREBLOCKED` scope. The client cannot choose a source. Existing orders always resume at their original owner, including after a seller or schedule change. Existing whole-court confirmation still checks Viva. No LK2 writes to Viva, even on cancellation. An expired or missing isolation proof stops new sales. A schedule publication is never proof of isolation.

## V1 handoff

The paths under `game-sales` in the user, admin and internal OpenAPI roots declare future operations. L01 exposes types and explicit SDK factories without installing handlers or changing navigation. The [examples](../../packages/api-contracts/src/fixtures/game-sales-v1.json) describe distinct snapshots. `splitPreview` is an example of a future rule, not a V1 endpoint. User, admin and internal JWT audiences never substitute for each other. Check the tenant from the verified principal against the path and stored aggregate. Derive permissions, station scope, payer and organizer server-side. Never return another player's documents. Validate a receipt contact against the authenticated payer. Reject unknown input fields and credential-like values.

- **C01 and L04.** Publish a versioned seller profile over the internal service boundary. Store route references, never bank credentials. Pin service, seller, merchant, cash register and fiscal policy on the order. Revoke only for new attempts. Require one fiscal issuer. Never manufacture a Viva confirmation or a gift-certificate order.
- **C02 and L03.** Resolve one catalog version and one server price in RUB kopecks, with `[startsAt, endsAt)` interpreted in the station zone. Refuse ambiguous prices and unsupported mandatory benefits. Preserve existing rights. Offer a compatible alternative before checkout, without selling the same window twice.
- **L02.** Enforce tenant and resource constraints in storage. A hold, booking and operator action compete on the same physical capacity. Check the quoted terms on hold and again before creating an order. Revalidate coverage before payment. Make each local transition atomic with audit, the durable command result and an outbox event. Deduplicate commands by tenant, actor, operation and key. A different payload with the same key is a conflict. An exact replay returns the original outcome. Different keys cannot bypass capacity or create a second unresolved attempt.
- **L05.** Preserve the operation key before leaving checkout. Only a verified active attempt may receive a short-lived, actor-bound handoff. Never follow an arbitrary provider URL. Read the original order after return, timeout or restart. Wait on unknown status. Display success only after verified capture and confirmed capacity. A delayed receipt does not trigger a new charge.
- **Operations.** Attendance and service delivery are separate facts. Corrections require a specific grant and an evidence reference. A manual bank refund is permitted under the original seller, bounded by the captured balance less confirmed and reserved refunds. Request, approve, record and independently verify. Reject self-approval and self-verification. Preserve uncertainty until the original bank and required receipts reconcile. Keep sale, receipt, refund and service statuses independent.

## Open games after V1

Close recruitment two hours before start. Offer the organizer 15 minutes from that deadline to explicitly cover the remaining amount. Bind consent to price, terms, expiry, roster version and seat identities. Reconcile unresolved attempts before allocating the balance. A change to the roster invalidates consent. Two or three players may play after full coverage. A single player must explicitly accept conversion to a whole-court rental. Do not silently charge or convert. Otherwise cancel and refund. Reconcile late capture without reviving a cancelled game. Use a separate top-up order and documents, no additional attendance or rating slot, no resale of covered seats.

## Rollout and recovery

Keep handlers unavailable until audience, ownership, reconciliation, expiry and recovery checks are proven against the agreed build. Disabling new sales preserves original attempts, receipts, refunds and support. Never retry through another owner. Restore an external window only after reconciling all obligations and receiving separate authority. No data migration is part of this decision.

## Reusing released capacity (2027-01-01)

A cancellation, expiry or refund never restores the external window. Only an authorized local release changes capacity. A refund alone has no authority over a hold. After release, all overlapping intervals of the physical court, including the old turnover buffer, require a new, complete observation of the eight independent channel groups and a fresh Viva read. The oldest source observation must be strictly later than every relevant release. Keep the release fingerprint in the reconciliation audit and recheck it at acquisition. A concurrent release invalidates the observation. Neither a previous receipt, a new schedule, a summary nor an old quote can bypass the check. A new buffer beyond the verified span requires separately covered capacity. Missing release evidence blocks reuse. Existing receipts may be read without recreating a hold.

## Turnover on protected inventory (2027-01-01)

Only the server may request a turnover buffer. Keep the published service duration and price unchanged. Observe the entire half-open interval up to and including the turnover period, with the exclusive end expressed in UTC. Require detailed inventory for all eight channel groups and the matching external binding even on the first buffered hold. A summary or a proof for a shorter interval is insufficient. The audit binds the exact duration to the release history over the whole occupied span. Recheck that span from the stored reservation at desk confirmation. Expiry and release remain available without positive admission. The current player checkout only requests zero turnover. A payment return cannot substitute for a cancellation decision.
