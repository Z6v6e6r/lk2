# Native game D04 admission

The native API and waitlist worker share the CUP GAME evaluator. Configure the same
`CUP_GAME_ELIGIBILITY_TENANT_ID`, `CUP_GAME_ELIGIBILITY_ORIGIN`, and
`CUP_GAME_ELIGIBILITY_TOKEN_FILE` for both processes. This config selects the managed
tenant and transport. Fresh CUP SETTINGS select OFF, SHADOW or ENFORCE. There is no
cached or local policy fallback for the managed tenant. An incomplete configuration
fails at startup. Other tenants keep the existing policy while they are outside this contour.

The evaluator resolves the active Viva mapping for the actor inside the transaction.
An absent or ambiguous mapping cannot obtain a bound CUP verdict and holds that command.
It binds the request to the game/draft revision and actor using
`level-game-range-expansion-v2`. CREATE validates the selected range. JOIN uses the
saved bounds and the current participant level. The adapter can read previously
bound decimal ranges from migration `0122` storage without reading the organizer's
rating. Existing game rows preserve their provenance.

Friend invitation access and roster capacity are evaluated separately. A verified
personal grant can permit a new out-of-range JOIN. The writer validates the
recipient, game, tenant and grant under lock. It consumes a bypass in the same
transaction as the roster or seat operation. Only the server signs the verified
invitation context for CUP, which returns an exception bound to that request.
The legacy bridge can read the
actor's own active invitation or exact previously accepted seat under the same
identity binding. This read creates no membership or payment authorization.

New waitlist entries still pass eligibility. An admitted entry preserves its
original decision through promotion, after rechecking the active head, the
applicable access rules and seat availability. Promotion performs no CUP lookup.
Leaving and entering again starts a separate admission. The current promoter's
payment-mode boundary, including the SPLIT no-op, still applies.

The separate quarter checkout owner has no D04 anchor custody. A configured D04 tenant
holds new and unstarted quarter attempts at its admission boundary. Original dispatched
attempts and terminal receipts keep their existing read/recovery paths. A prior station
INTENT without quarter dispatch remains on its original record for explicit reconciliation.
New managed paid JOIN
with a separate station-admission writer is held before that write. Its original operations
retain their existing recovery path. Ordinary paid admission reaches the shared roster guard.

For local verification use the existing fresh-disposable migrator path, then run
`GAME_D04_TEST_DATABASE_URL=<loopback *_verify URL> npx vitest run apps/worker/src/game-level-d04-postgres.test.ts`.
The PostgreSQL test uses the real worker and transaction owners with a loopback CUP fixture. It covers CREATE rollback and replay, a bound
personal invitation, refusal at new waitlist entry, and promotion of one accepted
head after a level change while CUP is unavailable.
