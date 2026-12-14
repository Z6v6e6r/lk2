# LK1 game discovery in LK2

The authenticated display feed serves public LK1 discovery in Home, Games and the read-only game detail. The API starts a read at readiness and repeats 30 seconds after each attempt. The feed uses an in-memory tenant snapshot. The application marks it unavailable if a source read fails, a scan crosses its row budget, or the observation is older than 120 seconds. A failed scan retains the last successful timestamp in the API process and emits a redacted error code. After restart the process reports `SYNCING` until a complete scan finishes. Structured success logs include the completion time, positive and zero per-station counts, and the latest observed future start.

## Approved public Node-RED games

This alternative API source is off by default. It targets only authenticated `local-padel` readers with the existing games permission. Keep `GAMES_READ_ENABLED`, `LK1_DISCOVERY_ENABLED`, `LK1_DISCOVERY_TARGET_TENANT` and `LK1_DISCOVERY_STATIONS` as below. Set `LK1_DISCOVERY_NODE_RED_APPROVALS` in protected API configuration and omit both Mongo URI and source tenant. A missing or invalid approval list cannot enable this source. No provider credentials, imports, result reads, join or payment commands are involved.

The owner approves a versioned list of exact public game IDs. Reconcile each entry against the approved package and a fresh observation. Use a JSON array of 1–500 distinct records with these required fields.

- `id` is the case-sensitive LK1 game ID. Each `exerciseId` must be a unique UUID and match all four exercise references on the row.
- `studioId` is the approved source UUID with a verified LK2 station mapping. Use the reviewed `studioName` and `roomName`.
- `startsAt` and `endsAt` are ISO instants with offsets, checked against both ISO and numeric source times.
- `participants` and `waitlist` are array lengths. `joinPrice` is the exact source string. `ratingGame` is a boolean and `capacity` is the confirmed match size. The card omits names, free text, prices, free places and results. These counts do not establish availability or a cash price.

One anonymous HTTPS GET to the fixed Node-RED public feed accepts at most 500 games and 12 MiB within 10 seconds. Redirects, filtered or partial pages and duplicate game or exercise identities fail the observation. Three failures pause reads for two minutes. The API requires explicit null source tenant, PAID, paid=true, archived=false and isPrivate=false. Only future games matching all approved fields qualify. A changed, removed, private or canceled game disappears on the next successful read. Never expand the list from new feed rows. Keep canonical suppression, station photos and tenant checks on the existing API route.

Before enabling, obtain separate admission for the API settings and version, verify station UUIDs, confirm the approved subset on the target network and check authenticated API and Web display. Keep the list and raw payloads out of logs and Git. Revoke by removing an approval or disabling discovery and restarting the API. No database rollback is needed.

## Mongo source and consistency

The LK1 source reviewed for ECP #61 is `70836fb60b6107af053e79741d93ee37c31c1f00`. The public selector in `scripts/nodered_games_nodes/fn_list_query.js` has no upper date boundary. LK2 scans the complete tenant cursor across every configured station without an upper date. It retains a three-day completed-game lookback for result display. Each scan uses one primary snapshot session with batches of 100 and a ten-second client abort budget across both cursors. The sentinel after 500 candidate rows or 2,500 result revisions is a scan failure. The row budget, cursor latency, latest published source date, and station inventory are part of operator admission. Match the full published population by stable source key and station, and include mapped stations with zero eligible games. Repeat the parity check without assuming an expected fixed count.

- `games.lk_games` owns the current visibility, identity, station, time and availability. Resolve the persisted `booking.studioId` against the approved station map. Reject unmapped rows, conflicting numeric and ISO timestamps, and conflicting stored game, exercise, payment or dedupe keys. Recheck older source records without exact aliases in the source reconciliation.
- Source records retain their display ID when the time, station, price or roster changes. Cancellation, archival, and removal from public visibility withdraw the card on a complete observation. A failed read publishes `UNAVAILABLE` and no card payload. There are no synthetic cancellation events and no stale player names are served after failure.
- `games.lk_game_results` owns result versions. A result is shown for a finished game when the latest unambiguous revision is confirmed and the game points to that exact record in the same snapshot. An LK2-origin mirror record supplies no LK1 discovery score.
- The display price uses the saved LK1 `PER_PARTICIPANT_HOUR` RUB policy and event duration. The source formula is documented in `src/components/games/splitOrdinaryPricing.ts` and `scripts/nodered_games_nodes/fn_split_router.js` in LK1. Ordinary court pricing remains unknown for persisted records without an authoritative price read. An organizer settlement or a subscription write-off does not establish a participant cash price. Validate the admitted policy snapshots against their owner before declaring field parity.
- Capacity uses the winning LK1 match shape. Occupancy counts active participants and live split holds, removes overlaps by identity and reservation aliases, and excludes expired and waitlisted holds. Missing identity evidence, an unmatched pending roster row or a pending hold without a valid deadline leaves free places unknown. Player names are selected after occupancy calculation. The required internal identity fields are projected only into the adapter and never appear in the response or operational logs.
- The discovery route requires an active session with `games.play` and the configured target tenant. The API reads exact canonical aliases in the same tenant before returning cards. A canonical association always suppresses the fallback. Public scheduled canonical games with a missing or behind projection produce `PARTIAL` and an aggregate gap count. The lookup is compatible with the existing schema, including `games.card_projections` and `integration.external_entity_map`.

## Independent training and tournament reads

The existing authenticated training catalogue uses its user-bound Viva delegation, complete-date reads and viewer-scoped continuation cursors. The existing CUP tournament adapter reads `GET /api/tournaments?date=…` through the public read model. Keep the existing endpoint and date policies. A failed date or unavailable source can produce a partial Home response with the other source's successful events. The LK1 games feed polls independently of both sources.

An authenticated Viva catalogue call can refresh OAuth delegation and persist a Redis catalogue snapshot. Use an existing authorized session and its ordinary read path in an approved smoke. CUP reads for this scope omit `refresh=if-stale`. The display reader has no provider or business command calls.

## Mongo settings and operator activation

| Setting                       | Source before enabling                                                                                                            |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `GAMES_READ_ENABLED`          | Existing API read permission and feature flag                                                                                     |
| `LK1_DISCOVERY_ENABLED`       | Optional API flag, defaults to false                                                                                              |
| `LK1_DISCOVERY_SOURCE_TENANT` | Exact case-sensitive LK1 owner tenant key                                                                                         |
| `LK1_DISCOVERY_TARGET_TENANT` | Serving LK2 tenant slug, resolved by the existing API tenant guard                                                                |
| `LK1_DISCOVERY_STATIONS`      | Complete owner-approved JSON map keyed by LK1 studio ID. Values contain the LK2 station UUID `stationId` and IANA zone `timeZone` |
| `LK1_DISCOVERY_MONGO_URI`     | Dedicated operator-provided credential, admitted by the source custodian through the existing private/TLS access path             |

The Timeweb runtime environment contract remains on its previously approved version. Adding the five discovery keys to the API allowlist requires exact, separate controller admission. After that admission, apply them through the protected API environment source. Keep credentials, raw station bindings and internal identities out of reports. The dedicated Mongo principal requires only `find` on `games.lk_games` and `games.lk_game_results`, with replica-set snapshot support. ECP #34 tracks source credential and ACL evidence. Record current grants, primary and replica support, source-to-target mapping, and explain output for the tenant/end-time and result queries. The prior roster importer remains disabled. Its credential and configuration are independent of these inputs.

Before any activation:

1. Record this exact source and its CI, target assignment, controller admission, canonical image manifest, current digests, database ledger, required rollback evidence and protected API settings preimage. Use the existing Timeweb publication and upgrade runbooks. The generic controller rejects contract and runtime-definition deltas. The release requires an exact approved admission for those changes.
2. Install the authorized immutable package via that admission with the discovery flag disabled. Confirm readiness and existing pending/status/callback witnesses. The candidate adds zero migrations and makes no demand on the Worker importer, queue ownership or provider commands.
3. When the source grants, station inventory and published cutoff have been accepted and the exact activation is approved, apply the API-only settings with the flag enabled and use the accepted API restart/rollout procedure. Verify initial and repeat source, API and rendered card parity. Include zero-count stations, an actual source move and withdrawal observed during ordinary publishing, and the counts of missing prices and availability. Check existing pending/status/callback paths through approved readback.
4. Hold on unknown grants, unreachable source, coverage mismatch, polling budget failures, stale or partial results that exceed the agreed tolerance, or any business-side effect. The rollback is API discovery off through the same configuration procedure, readiness and feed `DISABLED` readback. If the code package also needs reverting, use the controller's recorded predecessor digests and rollback evidence. The display snapshot is disposable. There are no discovery rows to delete or migrations to reverse.

See [Timeweb publication](timeweb-amd64-image-publication.md) and [standard delivery](timeweb-standard-delivery.md) for executable procedures and immutable artifact custody.
