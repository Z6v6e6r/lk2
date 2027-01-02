# Player profiles

## Boundary

Profile is a server-owned read boundary for player identity, level presentation, privacy and
viewer-specific actions. Clients call only PadlHub APIs and use only PadlHub user UUIDs.

The two reads intentionally serve different purposes:

| Read                                 | Purpose                                           | Private account fields   |
| ------------------------------------ | ------------------------------------------------- | ------------------------ |
| `GET /{tenantKey}/profile`           | migration-compatible authenticated-self aggregate | yes                      |
| `GET /{tenantKey}/profiles/{userId}` | canonical viewer-filtered player card             | only when viewer is self |

Android and iOS read the canonical authenticated-self profile through their native session
transports. They preserve optional first/last name, avatar, assessed level and observed account
fields; an absent balance remains unknown. The Android client may additionally run the bounded
`profile.read` exception from ADR 0023: after one device-side provider read and a validated relay,
the API derives only the normalized assessed level and observed balance and stores them as a
monotonic, short-lived `profile.provider_observations` row. The local-slice `/profile` response
includes those fields while the observation is inside `PROFILE_OBSERVATION_MAX_AGE_SECONDS`; a
complete Home projection always wins over it, another viewer never receives it, and it is not money
or entitlement authority. The device relays the provider profile body only in transit: the API
parses it without logging, persisting or returning it, and keeps only the normalized level and
balance (an explicit scoped exception to the one-aggregate-one-source rule). Both platforms resolve relative media fields against the bundled PadlHub
API origin while keeping application routes relative. Native profile and Home responses must match
the active account, and pending reads are discarded as soon as logout starts.
The Android profile's subscriptions block reads the existing Home dashboard independently of the
profile, as iOS does; a failed dashboard read leaves the remaining profile usable.

Web maps `/profile` to the signed-in user's UUID and `/profile/{userId}` to another player's UUID.
The browser does not select a provider or request a wider DTO. The authenticated-self read follows
the server-issued routing plan: a direct Viva result is strictly normalized, bound to the already
authenticated PadlHub user UUID and kept in browser memory only. Profile identity and provider
identifiers are not relayed or written into a PadlHub projection. When that response contains an
HTTPS photo URL on the server-issued media-host allowlist, the browser may fetch only the bounded image bytes with `credentials: omit` and no
authorization header, then send those bytes to the authenticated idempotent
`POST /{tenantKey}/profile/photo` command with the short-lived, one-time user-bound media grant
issued together with the Viva delegated access token. The API validates the grant and image again, strips metadata,
normalizes it to WebP and persists only the PadlHub object mapping. The provider URL is never sent
to or persisted by this client-assisted path. Cross-user reads always stay on the PadlHub API.
The command is rollout-gated by `PROFILE_PHOTO_CLIENT_SYNC_ENABLED`, which defaults to `false` and
must remain disabled until the migration and every compatible worker are deployed.

Before object storage is written, the API reserves the idempotency key, one-time grant, request
digest and content-addressed object key in PostgreSQL and queues that key for delayed GC. Exact
retries resume the same pending command; conflicts and stale grants fail before S3. Finalization
activates the mapping and removes its GC record in one tenant transaction. API and worker writers
share the same per-user advisory lock, and a worker observation newer than the grant wins. Expired
command rows are removed in bounded worker batches after their replay/GC window.

`avatarUrl` is either null or the stable PadlHub path
`/public/api/v1/media/profile-photos/{tenantId}/{deliveryId}`. The opaque delivery UUID is not the
player UUID. The media handler resolves the current private
object under tenant RLS and streams WebP bytes; temporary object-storage signatures never enter
profile rows, Home snapshots or Games card projections.
Home, Games and Activity History read boundaries also replace legacy participant-photo values with
the current opaque delivery path in one batched tenant lookup while older projections are refreshed.

The owner manages the independently versioned privacy aggregate through
`GET /{tenantKey}/profile/privacy` and idempotent `PUT /{tenantKey}/profile/privacy`. It is
`LOCAL_ONLY`; profile identity and rating can remain `VIVA_PRIMARY` without creating a dual write.

Friendships are a separate symmetric `LOCAL_ONLY` aggregate reached through a request. Idempotent
`POST /{tenantKey}/profile/friends/{userId}` creates a pending `profile.friend_requests` row and the
target answers it from the notifications feed through
`POST /{tenantKey}/profile/friend-requests/{requestId}/accept|decline`; the friendship row is written
only on acceptance, so a request never grants friendship by itself. A request in the opposite
direction is answered immediately because both players already expressed the same intent.
`GET /{tenantKey}/profile/friend-requests` lists pending requests in the requested direction
(`direction=incoming` by default, `outgoing` for the requester's own waiting requests), and
`GET /{tenantKey}/profile/friends` still lists accepted friends only.
`GET /{tenantKey}/profile/friends/{userId}` reports `NONE`, `PENDING_OUTGOING`, `PENDING_INCOMING`,
`PENDING_DEFERRED` or `FRIEND`. The aggregate stores only tenant-scoped PadlHub user UUIDs. Its
business row, command result, audit entry and the `profile.friend_request.created.v1` or
`profile.friendship.created.v1` outbox event commit in one PostgreSQL transaction.

A target imported from the legacy cabinet never signed in, so a durable request addressed to that
row would stay unseen. When the imported player association is known (the 64-hex key imported games
already store next to the synthesized account), `POST /profile/friends/{userId}` keeps the request in
`profile.deferred_friend_requests` against that association instead of the row and reports
`PENDING_DEFERRED`; without an unambiguous association the command still refuses the target with a
stable conflict code. The worker delivery cycle joins pending deferred rows with
`integration.legacy_game_player_bindings` and, once the person signed in and the association is
proven for a live account, creates the regular request under the deterministic idempotency key
`deferred-friend-request:<row id>`, then settles the row exactly once with a terminal reason
(`REQUEST_CREATED`, `ALREADY_FRIEND`, `SELF_TARGET`, `TARGET_UNAVAILABLE`). A deferred row stays
pending while the live account is not yet reachable and is never silently dropped, because the
requester was told the request was saved. Deferred rows emit no `profile.friend_request.created.v1`
event: that event belongs to a real request.

The proof is resolved where the live account's legacy identity becomes known, not only when the player
happens to open a history screen: `POST /{tenantKey}/profile/provider-phone` records the
provider-asserted viewer phone, resolves that account's one-way player keys against the legacy Games
of that phone and delivers the saved requests addressed to those imported player rows. That resolution
is delivery-only: it never writes `integration.legacy_game_player_bindings`, so a phone asserted by our
own client may route a friend request but can never re-point an imported player, a roster or a
participation. That identity binding stays reserved for the Viva-proven and verified-login-phone
proofs, and the activity-history Game backfill keeps proving its keys from a verified login phone
only. The phone is matched in memory inside the legacy adapter and only the 64-hex key crosses back; a
phone already linked to another active account is refused by the link itself. A saved request whose
association a recorded binding already owns is left to that stronger proof, and a request whose
imported row resolves to its own requester settles as a self target instead of failing the sweep.

## Player level history

Web, Android and iOS open `/profile/level-history` only from the owner's profile. The page uses
`GET /user/api/v1/{tenantKey}/profile/level-history/changes` with `profile.read` and an optional
opaque `cursor`. Ten changes per page, newest first. The summary uses the latest event and the
numeric differences of up to ten recent changes. Initial assignment has no delta. Loading older
entries expands the chart and list while keeping this summary stable. Times are shown in Moscow.
Games and tournaments are identified by category only. The ledger contains no reliable public
club name or tournament format.

The server first checks the JWT subject’s own active, synced, unique Viva profile in the
authorized tenant. With PLAYER_IDENTITY_LINK_ENABLED, a viewer without a direct profile can
read their own PADEL history through the verified player link used by the current level.
An explicitly enabled Yandex CRM claim can reference a separate player for these two
reads. The server checks the current issuer, subject, tenant binding, mapping, active users
and proof freshness. If that proof is unavailable, Web offers a Viva OTP challenge.
The verified phone challenge, provider subject and unique synchronized profile establish
ownership even while the first PADEL snapshot is pending. Reject a snapshot tying either the
owner or the mapping to a different counterpart. An absent snapshot supplies no current grade.
Resolve the proof and unique owner mapping in one read-only snapshot before each page and
recheck in a fresh snapshot after reading. Keep the signed-in user in the response and bind
continuation to that user, the resolved player and the mapping. This does not grant access
to linked game records. Missing proof or mapping returns UNLINKED without a manual ID prompt.
Read the canonical player and its
events in one MongoDB snapshot. Ignore unchanged numeric and letter rows. Sort by descending
occurrence time and ascending event ID on ties. Read at most eleven events for lookahead.
When the tenth and eleventh timestamps coincide, re-read only that timestamp in ID order
within the snapshot to resolve the split. Cursor authentication binds the tenant, user, external
mapping value and player key. Rejected cursors require a new first page. Return only normalized
change fields and no staff comments, identifiers or contact information. Failures do not fall
back to the local summary history. Existing clients retain the original endpoint.

Historical CUP tournament-rating-v1 and legacy tournament bootstrap entries can record D in
the numeric D+ range. For those rows only, render the current scale without changing the historical
number. Reject unrelated invalid grades and malformed scores. The API rechecks the exact active
local-padel mapping and provider tenant after the read. The short-lived page cursor is scoped to
that mapping and is invalidated on a single-instance API restart. Clients then refresh page one.

### Activation and recovery

Use the existing [private archive channel](../../deploy/history-read/README.md) with
`ACTIVITY_HISTORY_LK1_RESULTS_ENABLED`, its API-only socket and the approved locked reader.
No Mongo credentials or new environment settings go to the LK2 API. Without the channel, the
route is unavailable. Verify both host identities and hashes, reader access, Mongo snapshot
support, indexed plans for long and tied histories, and compare the linked pilot to the journal.
Deploy the compatible reader before API and Web. Preserve the existing game requests. Verify
the scheduled current-level synchronization and API image pin after switching. Restore previous
clients and API before reverting the reader. No database or rating rollback is required.

### Legacy history

Level history is an immutable PadlHub read-model exposed only to the authenticated owner through
`GET /{tenantKey}/profile/level-history`. `profile.level_history` stores the normalized level label,
optional numeric value and change time under tenant RLS. Migration backfill creates one baseline
point from the existing profile summary; it does not invent earlier dates or levels. Future
`profile.user_summaries` level changes append a point in the same database transaction. Legacy clients may plot these points by date.
Historical game imports may initialize a snapshot-only player summary, but they never overwrite
`level_label` or `level_value` on an existing summary. In particular, activity-history backfill
must not overwrite the current profile level while replaying old Games snapshots. Legacy import
and roster-sync transactions declare transaction-local `LK_LEGACY_SNAPSHOT` provenance as a
compatibility seam for a later history-trigger migration. That migration must not ship until every
relevant API and worker instance sets the provenance marker and remains a safe rollback target.
Until that second phase, initializing a previously missing snapshot-only summary may still create
one technical baseline point at import time.

## Own unverified contacts (КЯ-01b)

`GET /user/api/v1/{tenantKey}/profile/contacts` is a separate `LOCAL_ONLY` read of
`profile.contacts`. It requires a signed client-audience JWT, an authorized tenant,
`profile.read` and a current ACTIVE account from the existing AuthService. The server derives the
user UUID from `sub` and the tenant from the resolved, authorized tenant key. Every query parameter
is rejected. There is no other-user, staff, value-search or write route for this aggregate.

The response is `{ contacts: [...] }`; an empty list means no recorded contacts. Each item contains
only PadlHub contact `id`, `type`, `normalizedValue` and `provenance` with `sourceKind` and nullable
`sourceUpdatedAt`. These are unverified addresses. Provenance proves neither ownership nor a login,
linking or recovery right. The existing `GET /profile`, public player DTO and provider-phone flows
are unchanged. There is no Viva call or fallback to legacy profile phone/email.

All responses from this route use `Cache-Control: private, no-store`. Failed account/contact reads
return stable errors without values, database errors or raw provider payloads in the response or
log. The endpoint inherits the existing bounded API rate limit. ACTIVE account checking does not
add a new per-request `sid` revocation mechanism; existing access-token expiry/session semantics
continue to govern logout and token revocation.

The API imports `createContactReader` from the separately built package entry
`@phub/database/contacts`. That capability exposes only `listForUser`; contact commands stay
internal. A transaction sets `app.tenant_id` locally, and SQL filters both tenant and user. The
root package export and frozen trusted-inventory bundles remain unchanged.

### Runtime prerequisites and rollback

Before enabling this read on a real target, apply migration `0096_profile_contacts.sql` through its
separately approved migration gate and inventory the **actual API database role** from its configured
pool. The read adds only `USAGE` on `profile` and `SELECT` on `profile.contacts` to that role's existing
privileges. It needs no privileges on `profile.contact_commands`, audit or outbox, no contact DML and
no verifier permission. Do not widen grants because another command repository requires them.
Verify non-owner, `NOSUPERUSER`, `NOBYPASSRLS`, effective membership/default grants and FORCE RLS with
own/wrong/missing tenant probes. The TypeScript capability alone does not narrow the shared pool's
credentials. Tests prove a synthetic SELECT-only non-bypass role; they do not prove live ACL.

No API startup migration, live grant, backfill or provider write is part of КЯ-01b. Missing table,
ACL or account checker causes `503 PROFILE_CONTACTS_UNAVAILABLE`, rather than a fabricated empty
list or provider fallback. Application rollback restores the previous API/SDK; the expand-only
contact tables can remain in place. No table/data deletion is required.

## Visibility tiers

| Tier          | Visible data                                                 | Contact/chat                     |
| ------------- | ------------------------------------------------------------ | -------------------------------- |
| `BASIC`       | name, PadlHub-owned avatar, level label and assessment state | locked                           |
| `EXTENDED`    | basic fields plus numeric player rating                      | locked unless separately allowed |
| `INTERACTION` | permitted visible fields plus server-approved action routes  | independently permitted          |
| `SELF`        | complete own level plus self-only account fields in the API  | hidden as self-actions           |

The tier is about viewer access. It must never be derived from, or confused with, the target
player's sporting level.

## Access permissions

The profile policy consumes verified permissions:

- `profile.extended.read` reveals the numeric rating;
- `profile.contact.request` enables the mediated contact action;
- `chat.direct.create` enables the direct-chat entry action.

This release does not define the source, lifecycle or commercial meaning of these permissions.
In particular, it does not connect profile access to subscriptions or memberships. Until a
separate contour and ADR establish a source of truth, clients and profile code must treat the
permissions as opaque server decisions and must not derive them from account or product data.

JWT permissions are short-lived hints for the profile read. Contact and chat commands must
revalidate the permission and target policy at execution time, require authorization,
`Idempotency-Key`, audit and a stable error code.

## Target privacy and safety

The target policy can reduce visibility or disable contact/chat even for a permitted viewer. The
stable lock reasons are:

- `ACCESS_REQUIRED`: the viewer lacks the required server permission;
- `PROFILE_RESTRICTED`: the target policy forbids the action;
- `SELF_PROFILE`: the action is not meaningful on the viewer's own profile.

Future block, safety and moderation decisions join this server policy before a capability is
returned and are rechecked by the command. Raw phone/email values are never part of another
player’s `PlayerProfileView`; an enabled contact capability leads to a mediated PadlHub operation.

Adding a friend does not grant contact, chat, extended-profile or commercial permissions.
Friendship state is not derived from subscriptions, community memberships or Viva data.

`profile.privacy_settings` stores `contactPolicy`, `chatPolicy` and an optimistic version under
tenant RLS. Missing rows resolve to `AUTHORIZED` for both actions; this does not expose contact
data and still requires a separate server permission. Owners may change either action to `NOBODY`.

Updates require the authenticated owner, `Idempotency-Key` and `expectedVersion`. Business state,
the command result, `PROFILE_PRIVACY_UPDATED` audit record and
`profile.privacy.changed.v1` outbox event commit in one PostgreSQL transaction. The User API never
accepts a target user id for this command, so one user cannot write another user’s policy.

## Source consistency

`PlayerProfileView` is assembled from one PadlHub-owned profile projection version plus verified
viewer claims. It is never merged from live Viva, cached Home fields and local tables in the same
response. Cross-user reads cannot use the temporary browser-direct Viva transport.

The current implementation reuses the validated local Home profile component as an incremental
read source. The target state is a dedicated profile projection containing the normalized profile
and target privacy version. Moving to that projection is an internal change; the public DTO and
reason codes remain stable.

## Multi-sport isolation

The chosen sport is an account context, not a colour theme. A switch from padel to squash must
replace the complete sport-owned slice: level/rating, match history, communities, recommendations,
subscriptions and any future sport-specific permissions. The client must never reuse or relabel a
padel response as squash data, nor merge the two aggregates on one screen.

The current web selector demonstrates this boundary: the squash and badminton screens use their
own artwork and do not render padel memberships, friends, communities, level history or booking
preferences. They deliberately remain empty states until the API supplies server-owned sport
profile projections. Persisting the active sport and serving sport data require an
expand/migrate/contract backend change with tenant-scoped sport identifiers and sport-filtered
profile/community reads.

## Rollout

1. ✅ Ship the read DTO, policy and locked-action UI with deny-by-default permissions.
2. ✅ Add domain-owned privacy preference persistence and its audited self-service command.
3. Define the interaction-access contour, source of truth and permission lifecycle in a separate
   ADR; do not connect subscriptions or memberships before that decision.
4. Implement mediated contact and direct-chat commands with current-state revalidation.
5. Move the source from the Home component to a dedicated profile projection.

## Removing a friendship

The profile offers a confirmed `DELETE /profile/friends/{userId}` command with the displayed
`expectedCreatedAt` and an idempotency key. Only the authenticated actor's tenant-scoped pair can
be removed. A changed creation time fails with `PROFILE_FRIENDSHIP_CHANGED`; an absent friendship
fails with `PROFILE_FRIENDSHIP_NOT_FOUND`. Pending requests are untouched. The existing friendship
command ledger stores the operation-specific hash and result; replays never delete a new friendship.

Request, response and removal writers acquire a command-key lock before the shared ordered-pair
lock; responses resolve the pair before locking/re-reading the request. Removal, receipt, audit
(`PROFILE_FRIENDSHIP_REMOVED`) and outbox (`profile.friendship.removed.v1`) commit together. Existing
accepted requests in both directions are retired to `DECLINED` to release the accepted-pair unique
index for a new request. Their rows, original response receipts and acceptance audit remain; the
removal audit records the retired accepted request ids and removed creation time. Here `DECLINED`
also represents a request retired after friendship removal. No migration or provider call is needed.

Removal does not revoke chat/contact permissions or delete conversations. The explanatory privacy
card is omitted from the profile; server filtering and privacy settings remain unchanged. Rollback
is a source rollback: existing tables/receipts remain compatible and removed friendships require
new user consent through the normal request flow, never automatic restoration.

## Own profile metrics

Authenticated `GET /profile` and self `GET /profiles/{userId}` can carry one optional
`counters` object. The owner needs `profile.read`. Other viewers never receive it.
A missing object or null field means unknown. A failed read leaves the profile usable.
The web summary does not request history, Games cards, friends or memberships to count rows.
On the delegated identity route only, the client retains the existing identity and photo flow
and reads the independent counters from the authenticated PadlHub profile with a short timeout.

Migration 0146 adds the tenant-scoped `profile.player_counters` read model. A warm read uses
the primary key for activity and community totals. It counts active, unblocked friends on
every read so accepted requests and blocks take effect before the next refresh. Before
the first worker pass the indexed calculation is limited to one
owner. The worker checks active sessions and newly invalidated history snapshots every ten seconds in batches of up to 128 per tenant,
oldest first. Rows are eligible again after one minute. A transaction advisory lock avoids
overlapping runs. Failed batches leave the previous totals intact and are retried on later ticks.
Monitor `PROFILE_COUNTERS_REFRESH_FAILED`, `PROFILE_COUNTERS_TENANTS_FAILED` and
`PROFILE_LEGACY_TOTAL_FAILED`. Roll back the readers and worker together or independently,
leaving the additive table in place. No backfill command is needed.

Games use the union of linked completed games and confirmed finished roster IDs. A history
item without a known game ID might already be in the roster. Use the greater of the distinct
history count and that union to avoid counting the same game twice. Pending results stay out during the twelve-hour review window. “Лиги” counts distinct
completed tournament participations across the full local history, independent of memberships.
A complete history is the last synchronized snapshot, not a live provider query. A roster game
missing from linked history or incomplete coverage yields positive lower bounds and unknown zeroes.
Only complete activity totals are displayed. Partial totals show a dash with an accessible
explanation. The visible self profile rechecks its local counters until complete, without
listing games. Admin history updates invalidate saved counters in the page transaction under
the worker lock. The owner binding is rechecked on reads. See [history sync](bookings-and-recommendations.md)
for coverage and recovery. Neither the worker
nor the API fetches Viva End User history. Friends count accepted pairs. Local communities
count active memberships of active communities. In legacy mode a successful complete
directory refresh records its total before pagination, including the existing Home sync
when enabled. Older or failed reads cannot overwrite a newer observation. Until the first
successful read the legacy total is unknown. The mock directory supplies no durable count.

## Web profile editor

The pencil opens the authenticated owner's editor. GET and PUT on `/profile/editor` are
private, bound to the tenant and subject and independent of the fill-only onboarding flow.
The local profile owns presentation names, date of birth, gender, Telegram handle, playing
preferences and profile email. A handle is self-reported. Neither contact grants sign-in,
account recovery, identity linking or tournament admission. None of these fields are copied
to another viewer's private account or sent to Viva. The booking schedule remains separate.
A version mismatch requires a reload. Reuse the UUID command key for an uncertain result.
Receipts last 24 hours. Audit and `profile.editor.processed.v1` contain no field values.

A request retains the existing email until confirmation. A worker claims a request once,
generates an eight-digit code, stores only a salted proof and uses the existing SMTP adapter.
The 10-minute lifetime starts at request time. Five failed attempts invalidate a challenge.
Requests are limited per account and destination to one per minute and five per hour.
An uncertain delivery stays claimed or unknown. Use a new explicit request after cooldown
instead of replaying the send. Worker maintenance clears expired addresses and proofs even
when sending is disabled. Observe aggregate delivery counts, aged claims, pending queue age,
worker readiness, SMTP outcomes and `PROFILE_EMAIL_FAILED`. Never log codes or addresses.

A separate self-only POST to `/profile/editor/avatar/{userId}` accepts bounded image bytes.
The authenticated target must match the path. Provider grants remain mandatory on the
existing sync endpoint. The manual path shares normalization, object reservation, GC,
the per-player advisory lock and replay checks. It pins the mapping against subsequent
provider updates and removals, and emits `profile.avatar.changed.v1` on activation.

### Rollout and recovery

Before an authorized rollout verify the migration ledger, backup restore, table sizes,
lock waiters, and the role grants for the summary, photo, command, worker, audit and
outbox tables. Rehearse 0144 and migrator replay on a disposable DB, including tenant
RLS denial. Apply 0144 before updating any binary. Validate the NOT VALID
`profile_editor_values` constraint separately during a measured maintenance window.
Deploy every API and worker with all three switches off. Check old and new clients, the
disabled delivery cleanup cycle and the new photo fences on all nodes. Only then enable `PROFILE_EDITOR_ENABLED` to advertise Web editing and allow private reads and writes. Enable
`PROFILE_AVATAR_UPLOAD_ENABLED` on the API after storage checks. Enable
`PROFILE_EMAIL_VERIFICATION_ENABLED` on a worker with configured SMTP and scenarios,
verify the heartbeat and controlled delivery, then enable it on the API. Review the
switches after the pilot. Delivery credentials stay on the worker.

Disable request admission first on rollback. Keep the compatible worker for expiry
cleanup, verify no pending addresses or proofs remain after expiry and keep schema,
receipts and confirmed data. After any manual upload, roll back only to a compatible
API and worker that preserve owner-selected mappings. Legacy writers can replace them.

## Profile friends and shared games

The protected PADEL web page at `/profile/friends` reads `GET /profile/friend-directory`.
The Android session bridge does not expose these routes. The Android profile keeps
its supported friends sheet.
The server derives the tenant and viewer from the authenticated request. Search and sort
precede pagination. Each page contains at most 24 players or meetings. The summary and
both rankings use all visible current friends, independent of the selected tab or filter.
A shared game counts once on the cover and once per participant. Each confirmed set uses
the viewer's actual side. A rotation can yield one decision per role, and a tie yields
no decision. The club is the latest shared venue when known. A partial response supplies
lower bounds and never certifies a zero.

The database streams native history in batches of 256. With the existing LK1 history
reader enabled, the server can load 32 old protocols initially and up to four further
batches per explicit request. Only scores and opaque player keys are cached for five
minutes. Recheck the owner, booking and all four tenant mappings on use. A conflicting
or unavailable archive leaves the response partial. The browser never receives provider
identifiers. The numeric level requires extended profile permission.

`GET /profile/friends/{userId}/games` lists the organizer's upcoming public PADEL games.
`POST /profile/friend-actions` requires an idempotency key. SEND checks current friendship,
blocks, eligibility, availability, projection revision and inbox settings again. It creates
a single in-app message per game and recipient. REVOKE dismisses that message and removes
the link. A revoked invitation cannot send a second notification. Joining still uses the
standard roster command. Neither operation grants game access, reserves a seat or starts
payment. The existing `games.friend_invitations` table continues to govern restricted games.
WITHDRAW closes only the sender's pending request by ID, including pending deferred requests.
The ledger and audit distinguish withdrawal from a rejection.

When a request is withdrawn, declined or accepted, the same transaction marks its
inbox prompt as read and dismissed and removes the link. The projector checks for an
active request under a shared lock. Pending push attempts check the request and
blocks again before dispatch. Messages already handed to a provider cannot be recalled.
Revocation of a game invitation requires an upcoming, scheduled game with signup open.

Apply migration 0147 before rolling out the worker, then API and web. Check tenant policies and
runtime grants on both new tables, inbox item updates and the worker's request row lock.
Watch archive failures and `PROFILE_FRIEND_*` audit actions. If rollback is needed, restore
the previous clients and services and retain the additive tables and deduplication history.
Previously delivered notifications can remain visible after a service rollback.
