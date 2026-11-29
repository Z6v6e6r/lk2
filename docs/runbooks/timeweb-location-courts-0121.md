# Timeweb production rollout for location court counts

Use this profile for the product tree with the court counts from PR #717 and
the home notification dialog from PR #721, anchored at
`9f0221c9f4ef81acd619c25c4b268708f461c063`. Only the reviewed controller,
test and runbook changes may follow that anchor. Enroll the reviewed
controller with exact-main CI and publish that same commit through the
[canonical image publisher](timeweb-amd64-image-publication.md). Bind the
first-attempt build, manifest, artifact and production target to the owner's
release approval. Preserve the active API and Web release
`c9f1892b56ee49977e26525dfd82c60da9c17aaf-46234867765-1` and its backups,
images, installed component descriptor and CUP replies configuration.
Keep its `backups/<predecessor>-api-web/operation.json` and
`cup-replies.compose.json` at their original paths. Forward activation,
rollback and installed-baseline verification all use their sealed hashes.

## Fresh dump

Use the [installed backup helper](timeweb-prerequisite-producers.md) with
`--prepare-app-only <candidateSha> <publicationRunId> location-courts-0121-integrity-only`.
Verify 12,616,466,432 bytes free on the backup filesystem before creating the
operation. This is the existing 6.5 GiB dump ceiling plus the 5.25 GiB reserve.
Allow additional space for helper enrollment and the immutable API/Web images.

Put the exact UTF-8 owner messages with no trailing newline in separate
root-owned `0600` files under `/opt/phub/timeweb-beta/operator`:

- `location-courts-0121-restore-waiver.txt` records the fresh integrity-only
  dump decision.
- `location-courts-0121-direct-observation.txt` records the direct monitoring
  decision.

Seal the candidate-specific `location-courts-0121-restore-window.json` with
schema `PHUB_TIMEWEB_LOCATION_COURTS_0121_RESTORE_WINDOW_V1` and fields
`messageSha256`, `candidateSha`, `controllerTree`, `releaseId`,
`receivedAt`, `openedAt` and `expiresAt`. Use UTC with milliseconds, the
actual owner message time and a window of at most one hour. Use the existing
plan, execute and terminal readback stages. The producer checks the dump
SHA-256, PostgreSQL 16 table of contents and snapshot schema, security and
account witnesses. The receipt records `freshDumpRestored: false`.

On insufficient space, stale or foreign evidence, identity drift or an
uncertain dump outcome, keep the evidence and stop before migration. Use
the producer's reconciliation procedure for an interrupted dump.

## Migration and activation

Use the enrolled `scripts/run-timeweb-standard-delivery.js` entry point:

1. Run `--critical-location-courts-0121-prepare <releaseId>`. Install its
   exact request as root-owned `0600` at
   `/opt/phub/timeweb-beta/operator/location-courts-0121-migration.json`.
   More than 25 minutes must remain in the original backup window.
2. Run `--critical-location-courts-0121 <requestPath>` once. Its transaction
   pins the PostgreSQL instance, target catalogue, committed 0120 receipt
   and exact 124-entry ledger. It uses the existing table owner, checks
   the resulting constraint, trigger, ACL and RLS witness, and appends
   one entry. On an uncertain result use
   `--critical-location-courts-0121-reconcile <requestPath>`. Reconciliation
   reads the result and cannot replay SQL.
3. After a `COMMITTED` receipt, run
   `--critical-location-courts-activation-prepare <sourceCiRunId> <publicationRunId>`.
   From its validated request use `--critical-api-web` at the standard
   `operator/api-web-upgrade.json` path. Preserve previous request files as
   release evidence. Verify the exact prior images for rollback. API goes
   first, then Web. The previous CUP replies overlay applies in both
   directions.
4. The controller verifies 61 successful rounds of private and public
   API and Web checks over at least 900 seconds. It checks service identity,
   configuration, restarts and latency throughout. Evidence records Timeweb
   monitoring and Email/Telegram delivery as unverified under this
   release's explicit decision. A failed forward check triggers binary
   rollback to the pinned predecessor. It leaves the expanded schema and
   database rows in place.
5. Use `--critical-api-web-reconcile` to seal terminal state. For an
   interrupted activation use `--critical-api-web-recover` with the original
   request and recovery authority. Leave owned locks in place on ambiguous
   or failed rollback. Keep Worker, Realtime and migrator outside the
   rollout.

After LK2 reconciliation, activate the separately reviewed CUP artifact.
Read back the public catalogue and CUP editor against the deployed API and
verify existing court counts. Keep production smoke read-only unless an
exact test-record mutation is authorized.
