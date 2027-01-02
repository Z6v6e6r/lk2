# Bookings and recommendations

## Scope

This contour owns the authenticated user's booking timeline presentation and explainable discovery
preferences. It does not own Games, Viva bookings, subscriptions, payments or operational station
inventory.

## Ownership

| Aggregate or projection            | Owner                     | Mode                                 |
| ---------------------------------- | ------------------------- | ------------------------------------ |
| Viva booking state                 | Bookings provider port    | `VIVA_PRIMARY`                       |
| PadlHub Games state and cards      | Games                     | `LOCAL_PRIMARY` / `LOCAL_ONLY` reads |
| Booking recommendation preferences | Profile                   | `LOCAL_ONLY`                         |
| First-slice recommendation result  | User API query projection | derived local read                   |
| Upcoming bookings projection       | Bookings                  | derived local read                   |

External identifiers remain in `integration.external_entity_map`. Public preference and
recommendation DTOs contain PadlHub UUIDs only.

## Preference aggregate

`profile.booking_preferences` is keyed by `(tenant_id, user_id)` and stores favorite operational
station UUIDs, weekday/time windows, the history switch, the friend-participation ranking switch,
the Home V3 recommendation presentation (`CARDS` or `ROWS`), an optimistic version and the actor.
The matching command table provides idempotent replay. Each successful change commits settings,
audit and `profile.booking_preferences.changed.v1` in one transaction.

Missing rows resolve to version zero with no explicit stations, a broad every-day 09:00–22:00
window, history and friend-aware ranking enabled, and the Home V3 card grid. The owner can disable
behavioral history without deleting the visible booking history. The `ROWS` presentation reuses
the ordinary Home recommendation cards and keeps the same recommendation request and cursor.

## Recommendation policy v1

Eligibility is evaluated before ranking:

1. public and scheduled Games card;
2. future start and open join window;
3. server-computed `JOIN` or `JOIN_WAITLIST` action;
4. viewer is not already an organizer, participant, reservation holder or waitlisted user;
5. known player level is inside the required game range.

Eligible cards are ranked with a versioned deterministic policy:

- level fit: 45%;
- favorite or historically played station: 30%;
- explicit or historically usual time: 25%.

When friend-aware ranking is enabled, an otherwise eligible Game containing one of the viewer's
PadlHub friends receives a deterministic `FRIEND_PLAYING` boost. Friendship never bypasses level,
capacity, visibility, viewer-relation or join-action eligibility. Activities without a canonical
PadlHub participant roster do not receive this boost.

Explicit values take precedence over history. History uses completed Games from the last 180 days
with a 45-day half-life and becomes a learned-personalization claim only after three eligible
records. Inside the broad preferred interval, learned time affinity refines ordering when history
is enabled. The API returns `LEVEL_MATCH`, `FRIEND_PLAYING`, `FAVORITE_STATION`,
`PLAYED_STATION`, `PREFERRED_TIME`, `USUAL_TIME` or `AVAILABLE_SOON`; it never returns the score.

## Read behavior and failures

### Filtered discovery catalogs

ADR 0021 defines the replacement for browser-side discovery filtering. `/games` and `/trainings`
will submit one canonical domain query to `Event Catalog V2`; the server normalizes all permitted
sources, applies filters before the page limit and materializes a short-lived provider-free Redis
snapshot. Every continuation cursor is bound to the tenant, user, normalized filter hash and
snapshot version.

The UI must restart page one after any filter or date change and ignore responses from an older
query generation. Exact totals, facets and an empty state are allowed only for a `READY` snapshot.
`PARTIAL` retains successful rows, exposes missing source/date status and remains retryable.
Recommendation ranking remains exclusive to `FOR_ME` and must not be used as a catalog source.

- Upcoming bookings use the versioned `/bookings/upcoming` projection. A fresh projection renders
  immediately. An absent or stale projection starts a fixed browser-assisted `MY_BOOKINGS` job;
  PadlHub normalizes and atomically replaces `booking.upcoming_booking_projection`, after which the
  client rereads the local endpoint. API and worker processes never call Viva booking-list/details
  routes, and an existing stale projection remains the fallback when a browser read fails.
- Games history uses `/games?scope=HISTORY` with an opaque keyset cursor.
- Unified visible history uses `/bookings/history` and reads one local activity-history projection.
  Its persisted coverage marker distinguishes a successfully synchronized empty history from an
  uncovered provider range. A short-lived `/activity-history-read-jobs` command lets the browser
  relay one bounded Viva page; PadlHub validates and persists it before serving the projection.
  API and worker processes never call Viva End User history routes.
- League history reads optional personal awards from the LK1 v2 monthly rating reader
  (`viewerPoints=1`) with Viva OAuth. Legacy directory mode requires the legacy ratings
  flag. Local mode keeps membership checks local, excludes sandbox sessions and requires `ACTIVITY_HISTORY_LK1_RESULTS_ENABLED`
  and both LK1 origins pinned to `https://padlhub.su`. The authenticated LK1 reader checks
  membership independently. The adapter
  recognizes the completed inner FPR 6×25 protocol behind the legacy waiting status only
  with a matching publication and six to eight closed rounds. A shared podium without
  three unique ranks cannot be represented by the existing confirmed-result contract.
- The API checks the active profile mapping before and after the read. It matches the
  tournament UUID, Moscow month, visible publication, start, place, difference and
  protocol revision. January 2027 is the first eligible month. The per-event value
  excludes monthly bonuses and remains visible outside the top six. A page reads up
  to 16 community/month combinations, three concurrently, within three seconds.
  A stale snapshot, unsupported reader, mismatch or unavailable service leaves the
  score absent. Monitor `HISTORY_LEAGUE_POINTS_UNAVAILABLE`. No personal awards are
  written to the projection. Rollback to the previous reader needs no data migration.
- The API owns the optional `ACTIVITY_HISTORY_ADMIN_SYNC_ENABLED` reader (off by default).
  Enable only after verifying Admin PAST pagination, credential scope, shared provider capacity
  and staging on the bound tenant. Review the flag when retiring browser history relay.
  Active users with a unique, synced Viva profile are eligible even without a session. Only
  the server resolves the account. A Redis lease admits one history window across replicas
  with a cooldown. A 429 defers the fleet for Retry-After plus jitter. On 401/403 the reader
  stops and reports `HISTORY_ADMIN_AUTH_STOPPED`. After a separately authorized credential fix,
  verify Admin reads and clear only the stopped marker `viva:history:admin1` under operations
  approval. Disable the flag to return to the browser reader from page zero.
- Each Admin window uses the existing history classifier. Past personal, non-cancelled game
  and tournament bookings qualify, independent of check-in. Family bookings never count.
  Training, other services and cancellations do not contribute to either metric. The
  integration revision records the binding digest, generation, opaque booking digests,
  boundaries with equal start times and the next request. Only a stable, complete set of
  distinct bookings closes coverage. Repair boundary gaps with overlapping windows. A changed
  total or unrecoverable gap restarts from the head. Alternate head updates with a rotating
  older window for late cancellations. An exhaustive pass reconciles only mapped provider
  history rows. Local game aggregates and rosters are not imported by the background reader.
  When sources or accounts change, the first committed page replaces the previous provider rows.
  A stale writer or revoked binding cannot commit a page. Watch PARTIAL/COMPLETE progression,
  HISTORY_SCAN_CHANGED and HISTORY_ADMIN_SYNC_FAILED. Failed pages retain the last checkpoint.
- Completed personal games need an exact start and end for the viewer's archive lookup.
  The Admin reader uses the booking's `exerciseDateTo` or, when absent, adds its elapsed
  `exerciseDuration` to `exerciseDate`. If the interval cannot be established, the game
  stays visible without an archive lookup. A subsequent head or older page refresh can
  repair that same projection row. Scores and rosters remain in the archive.
- A provider game is replaced by its canonical Games card only when the authenticated viewer can
  read that game and the server can correlate both sources. The primary correlation is the
  one-way Viva exercise association in integration storage; start time plus normalized station is
  a compatibility fallback. Provider-only records never receive result actions because their
  participant roster and command authorization cannot be proven locally.
- When a synchronized Viva page contains a game that is absent locally, the server performs a
  bounded historical backfill before persisting the page: Viva proves the viewer's exercise UUIDs,
  the server paginates that viewer's CUP history and filters it to the full Viva page, and Games
  imports each aggregate idempotently. The authenticated Viva profile is bound to the matching CUP
  participant, raw provider identifiers remain in integration storage, and the new card projection
  is built before history is reread.
- Recommendations use `/recommendations/bookings` and return `private, no-store`.
- Recommendation photos are owned by the station profile in Locations and selected by canonical
  station UUID and `GAME`, `COACH_GAME`, `TRAINING` or `TOURNAMENT`. Provider activities resolve
  their private station source through the existing trusted station mapping; display names never
  establish a photo association. Unmapped activities retain the existing cover fallback.
  Optional `cardImageUrl` is a tenant-scoped PadlHub location-media path selected deterministically
  from active, READY bindings. Omission retains the legacy cover; explicit `null` means bindings
  exist but all are inactive and renders a generic cover. Photo selection is included in the feed
  version and retained across the five-minute cursor snapshot. A new first-page request reads
  the current settings. Old clients and old profile commands remain compatible.
  A photo-settings read failure records `recommendation_photo_read_failed` without raw database
  errors and retains the legacy covers; public station directory reads do not depend on this table.
- After session admission Web Home can display a small device preview while base, settings
  and a fresh weekly GET are pending. Web keeps one localStorage slot keyed by an opaque
  digest of API base, tenant, viewer and limit. Only the public event label, time, station,
  kind and PadlHub IDs of the first page are retained. Public discovery games use generic
  labels. HTTP responses remain private and no-store. Never persist credentials, profiles,
  rosters, capacity, actions, cursors, personalized reasons, media URLs or deep links here.
  Expire at the earlier of server staleAt and five minutes after generation, skip started
  events and discard on logout, explicit sign-in, principal change or preference update.
  A partial or failed read cannot replace the stored selection. A complete empty page clears
  it. A selected date always uses the live date flow.
- On a device miss Web Home requests a cursorless `preview=true` page together with the full
  `surface=HOME` GET. A preview uses local Games and fresh CUP data already in the API
  process. Only the authenticated tenant, viewer preferences, level, history and friends
  determine the final ranking. The browser uses the local PadlHub profile for Home.
  A selected calendar date is a Moscow day between today and today + 14 inclusive.
  Native iOS and Android recommendation GETs retain their existing query allowlist.
- The API reads one CUP range for `local-padel` at
  `https://padlhub.su/api/internal/home-events`. No client receives the integration token.
  Set a unique server-side `CUP_HOME_EVENTS_TOKEN` in CUP and the local-padel API only.
  Timeweb requires a random 32-byte value encoded as unpadded base64url. Older releases
  may omit it. Reject reuse across services. Before switching, verify a complete read
  from the API host and retain the prior credential set for rollback. The request
  uses the dedicated header, rejects redirects, and has a 2.5 s deadline and 5 MiB cap.
  After three failures the circuit opens for 30 s. Cache only the normalized schedule by
  tenant and date range for up to 15 s, or 5 s for partial coverage. Concurrent viewers
  share an in-flight read. The user's ranked result stays private and separate.
- A cold or unavailable CUP cannot start a provider read or a client-assisted job on Home.
  Keep available cards and mark a missing day as `incomplete`. Web retries the same PadlHub
  read after 6, 17 and 45 seconds. Leaving Home cancels pending retries. A complete weekly
  result can be reused for 60 s in memory, invalidated on principal or preference changes.
  The calendar does not reuse a weekly cursor. The My Bookings read requires tab activation.
- Release order is CUP projection and credential, LK2 API, then Web. Verify day coverage,
  `cup_home_events` outcomes, browser network calls and the absence of provider reads before
  switching traffic. Keep Web and API on compatible versions. Roll back Web first if needed.
  Other screens, explicit sign-in, availability checks and booking commands keep their own
  provider policies. The read projection grants no booking rights.
- Unconfigured or failed recommendation dependencies return
  `BOOKING_RECOMMENDATIONS_UNAVAILABLE`; Home keeps the upcoming tab usable.
- Opening a recommendation performs a fresh viewer-aware Games detail read. Join commands still
  revalidate capacity, cutoff, level and authorization and require an idempotency key.

## Deferred gates

- production rollout of provider-wide booking/training history until real Viva pagination and
  authenticated staging evidence pass the ADR 0017 gate;
- canonical catalog station linked to editorial location profiles;
- materialized recommendation feed and cursor pagination;
- training and tournament candidate adapters;
- remote staging browser proof and real post-join recommendation refresh.

### Upcoming roster read snapshots

My Bookings stores an optional canonical `gameId` resolved by the trusted booking mapping;
legacy items without it stay unavailable until the existing booking read refresh runs.
The upcoming GET reads at most 50 unique game projections in one tenant-scoped batch and
reuses the game-detail visibility policy. It additionally requires a viewer relationship;
an unrelated public-game viewer does not receive participant identities through this endpoint.
Participants, open seats, capacity and revision describe one game snapshot. The batch read
requires the current aggregate revision/lifecycle/visibility to agree with that projection.
For a legacy-imported Game, freshness comes from the last successful source reconciliation:
`MIRROR`, no conflict, the same aggregate revision and a synced/no-error source mapping with the
same source version. A bootstrap or unchanged, fully compared source read refreshes verification
without changing the Game revision, card timestamp, audit history or outbox. A quarantined or
revision-mismatched roster is unavailable even when the card was just projected. Non-legacy Games
retain their projection timestamp policy.
`roster.state` is READY for verification no older than 60 seconds, STALE for at most the configured
HOME_PROJECTION_MAX_STALE_SECONDS beyond that, or UNAVAILABLE when expired, unlinked, denied or
missing. This proves the configured legacy source read, not a fresh Viva booking/payment read. No provider refresh or roster mutation is initiated by enrichment.
The enriched response is private/no-store and its version includes roster content. A roster read
failure is logged as `upcoming_roster_read_failed` and leaves bookings usable without roster data.
The UI never infers four free places from missing participants; it only renders explicitly supplied
open seats and visibly labels stale/unavailable rosters. An unavailable roster renders no decorative free-seat buttons. Existing mock and legacy fields remain compatible.
