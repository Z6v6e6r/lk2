# LEVEL roster profile for Timeweb 8886471

This Compose overlay is for `phub_beta`, alongside the standard Timeweb profile. It pins the
same tenant, handoff revision and legacy-to-canonical game IDs on API and Worker. New roster
commands are disabled in this profile. Transport and continuation also default to disabled.
The production and release manifests use the standard Timeweb delivery workflow.

## Build and configuration

- Rehearse the two rendered profiles with `bash deploy/timeweb/level-roster/check-profile.sh`.
  Verify the exact deployed baseline and candidate with
  `node scripts/verify-timeweb-level-roster-profile.mjs <baseline.json> <candidate.json>`.
  Keep private Compose output in a restricted directory. An API preimage with native Games
  commands enabled requires a separately reviewed transition and consumer inventory.
- Provide the same scope on API, Worker and primary LK1 ingress. Include the source namespace
  `lk_games` in the operator readback. Identify the canonical UUID for every game and trace all
  aliases. Scope changes require a new handoff and a fresh inventory. The sample values are
  synthetic.
- The API receives the two distinct service credentials through the read-only files in the
  overlay. Provision those exact files for service UID 1001 and validate the on-host verifier
  origin and TLS identity. The verifier URL ends in `/api/internal/lk/identity/verify`. The client
  rejects HTTP redirects. Worker has no bridge or verifier credentials.
- The private Caddy entrance binds only to `127.0.0.1:19444` on Timeweb. It accepts POST to the
  local-padel roster endpoint. The 147 SSH listener binds only to `127.0.0.1:39047`, forwarding
  solely to that entrance with the verified host key and the restricted SSH service account.
  Use the previously reviewed SSH templates and the Timeweb-approved ingress runner. Validate
  method, tenant, route and credentials from 147 and confirm denial on the public entrance.
- Publish the immutable Linux amd64 API, Worker and Migrator using the normal release workflow
  for the approved integration commit. Record its build provenance and component digests.
  Use the exact ordered migrations 0122–0125 against the reviewed 125-entry ledger preimage.
  Keep the live readback and install authority in the delivery record.

## Continuations and pending

Keep the LK1 generic bridge switch off in the scoped profile. Primary callbacks carry a
server-configured handoff header, the original reservation and provider IDs, and the original
idempotency key when supplied. PostgreSQL verifies tenant, canonical game and actor. The
scoped generic callback can replay a proven receipt. A first confirmation without a proven
owner remains held. The original owner retains the pending operation and its IDs. SPLIT
owner operations stay with their existing owner until its credential and historical operations
are verified. Pade Prime retains its existing writer for its namespace.

Collect contemporaneous owner readbacks before an authority change, after successor startup,
and after a rehearsed STOP. Each inventory has schemaVersion 1, the handoffId, scopeSha256,
and receipts containing the private source readback hashes for legacy and canonical. Each
record links the original game, owner, operation, waitlist entry, decision, reservation,
booking, transaction, idempotency key and state. Use null for identifiers absent at that
point. For a terminal state, set terminalReceiptSha256 to the hash of the owner's terminal
receipt. Derive and retain the evidence outside this repository.

Compare with `node scripts/reconcile-level-roster-pending.mjs <before.json> <after.json>`.
Its aggregate report verifies equality for the supplied inventories. The operator verifies
source coverage and receipts independently and checks `legacyPending=0` for the pilot games
before transferring write authority. Investigate unknown, missing, duplicated or changed
locators without opening a new provider operation.

## Authority and STOP

The prospective admission path is restricted to public-style JOIN without an invitation for
the explicitly mapped group, with NO_PAYMENT verified under the PostgreSQL game lock. Before
any future activation, verify the LK1 ownership marker before forwarding and again in the
projection CAS. Qualify every Mongo writer and provider operation path for the selected games,
including background cleanup, privileged callers, alias mappings and queued/in-flight
operations. Review repair tools, start the scoped Worker, and drain the prior workers and API
imports before opening a canonical writer. Require authoritative inventories on both sides.

To stop, close new admissions while retaining the same scope, custody, API callbacks and
Worker fence until pending readback completes. Keep the 147 and PostgreSQL evidence together.
Returning the cohort to Mongo or using an older image requires compatibility and custody
evidence for the same cohort. Keep the migration ledger and unresolved operations in place.
