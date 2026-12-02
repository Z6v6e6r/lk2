# Native game D04 admission

The native API and waitlist worker share the CUP GAME evaluator. Configure the same
`CUP_GAME_ELIGIBILITY_TENANT_ID`, `CUP_GAME_ELIGIBILITY_ORIGIN`, and
`CUP_GAME_ELIGIBILITY_TOKEN_FILE` for both processes. This config selects the managed
tenant and transport. Fresh CUP SETTINGS select OFF, SHADOW or ENFORCE. There is no
cached or local policy fallback for the managed tenant. An incomplete configuration
fails at startup. Other tenants keep the existing policy while they are outside this contour.

The evaluator resolves the active Viva mapping for the actor inside the transaction.
An absent or ambiguous mapping cannot obtain a bound CUP verdict and holds that command.
It binds the request to the game/draft revision and actor. Native grade inputs use the
D04 v1.1 interval codec. Native CREATE checks organizer participation before writing.
The game, roster, idempotency, events and any canonical organizer snapshot commit together.
Migration `0122` adds an insert/read-only anchor table for the runtime role. The table
is tenant-scoped and existing games remain readable. A trigger also rejects UPDATE and DELETE if deployment grants are reapplied. OFF/SHADOW can leave an unresolved
anchor. JOIN never manufactures a snapshot for a historical game.

Friend invitation access is evaluated separately from D04. New JOIN, paid JOIN admission,
waitlist entry and promotion use the same evaluator. The legacy bridge shares the roster
writer. Completed, pending and paid operation lineage is resolved by existing owners.
After D04 admits a waitlist entry, its personal invitation reference is saved only
when the active invitation belongs to that tenant, game and player. Queueing preserves
the invitation's use count. Promotion still requires a fresh D04 verdict.
CUP transport or binding errors return `PARTICIPATION_LEVEL_UNAVAILABLE`. During promotion
they roll back the roster transaction and use the scheduled command's existing bounded retry.
The same queue entry retains ACTIVE and its position, including after retry exhaustion.
Recovery after exhaustion uses the existing scheduled-command operational procedure.

The separate quarter checkout owner has no D04 anchor custody. A configured D04 tenant
holds new and unstarted quarter attempts at its admission boundary. Original dispatched
attempts and terminal receipts keep their existing read/recovery paths. A prior station
INTENT without quarter dispatch remains on its original record for explicit reconciliation.
New managed paid JOIN
with a separate station-admission writer is held before that write. Its original operations
retain their existing recovery path. Ordinary paid admission reaches the shared roster guard.

For local verification use the existing fresh-disposable migrator path, then run
`GAME_D04_TEST_DATABASE_URL=<loopback *_verify URL> npx vitest run apps/worker/src/game-level-d04-postgres.test.ts`.
The PostgreSQL test uses the real worker and transaction owners with a loopback CUP
fixture. It covers CREATE rollback and replay, private invitation admission, outage with
zero roster effects, retry of the same ACTIVE head, and exactly one successful promotion.
