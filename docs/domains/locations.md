# Locations editorial domain

## Boundary and ownership

`locations.profiles` is the `LOCAL_ONLY` source of truth for the public presentation of a PadlHub
location. It owns the name, slug, city, court count, address, coordinates, timezone, metro hint,
public phone, weekly hours, ordered amenities, ordered gallery, recommendation-card photo bindings,
publication state and Home order.

It does not own Viva stations, spaces, coaches, timetable, availability or booking inventory. Those
operational aggregates remain `VIVA_PRIMARY` until their ownership is changed separately. A public
location profile has only a PadlHub UUID and deliberately contains no Viva identifier. Clients call
only PadlHub Location and Home APIs and never select or merge a station source.

## Invariants

- Every profile, media asset and command ledger row is tenant-scoped and protected by forced
  PostgreSQL RLS.
- A gallery contains at most 12 distinct HTTPS URLs or stable PadlHub media URLs and exactly one
  cover when non-empty.
- Recommendation-card photos are optional tenant-local bindings of a ready location media asset to
  one event type (`GAME`, `COACH_GAME`, `TRAINING`, `TOURNAMENT`). A station may reuse an asset for
  different types but cannot bind it twice to the same type. CUP can disable and order bindings;
  public clients receive asset identifiers only and resolve delivery URLs through PadlHub media.
- Weekly hours contain at most one entry per weekday and at most three intervals per day. The
  server calculates `openNow` in the profile IANA timezone, including an interval crossing midnight.
- Latitude and longitude are either both present or both absent. Navigation links are derived by
  the server from coordinates.
- Publication requires a cover, city, positive court count, address, coordinates, public phone and
  all seven weekdays. Drafts may remain incomplete.
- Court counts by type are optional. A configured breakdown contains panoramic, single and outdoor
  counts, each a nonnegative integer, and their sum equals the existing total (at most 999).
  Migration 0121 leaves earlier counts unclassified. Saving a profile with the same total and no
  breakdown preserves a configured breakdown. An older editor changing just the total clears it.
- Slugs are tenant-unique. Updates require the last observed positive version and fail on a stale
  version instead of overwriting another operator.
- Create and update commands require a dedicated admin JWT, CUP platform, administrative
  permission, `Idempotency-Key`, correlation ID and audit record. Reusing a key with another payload
  is a stable conflict.
- The CUP operator console may instead present the server-side delegation credential described in
  [chats-and-notifications](chats-and-notifications.md): with `CUP_ADMIN_DELEGATION_ENABLED` the
  `locations**` and `location-media` routes accept it for the configured tenant keys, carry
  `locations.read/manage/publish`, and audit under `CUP_ADMIN_DELEGATION_ACTOR_ID`. The browser never
  holds that credential; the CUP backend adds it.
- User reads return only `PUBLISHED` profiles. `ARCHIVED` and `DRAFT` data never reaches user clients.

## API and presentation

The CUP uses the Admin API list, detail, create and update operations under
`/admin/api/v1/{tenantKey}/locations`. The settings workspace exposes the `Станции` tab next to
`Общие настройки` and `Быстрые ответы`; the previous Split-action entry point is not part of this
surface. Operators can search, create, edit, archive, publish, choose Home visibility and order, and
see completeness plus a mobile preview.

CUP edits the three counts and calculates the total. The authenticated directory returns all
three type counts when configured. Older clients and records continue to use the existing total.
The counts describe the location independently of the schedule returned by LK1.

Apply migration 0121 before starting the updated API and worker, and update CUP after the API.
The migration role needs ownership authority on `locations.profiles` and
`locations.admin_commands` and permission to create the trigger function in `locations`.
For a binary rollback, revert CUP before the API and leave the nullable columns and compatibility
trigger in place. The command ledger stores the breakdown alongside the existing result payload so
both API versions can replay commands that they accept.

The authenticated cabinet uses `GET /user/api/v1/{tenantKey}/locations` for the directory and
`GET /user/api/v1/{tenantKey}/locations/{padlHubLocationId}` for a detail card. Open status,
working-hours copy and Yandex navigation URL are server-owned computed fields. Favorite and review
state are separate future aggregates and are not stored on the editorial profile.

CUP may keep an existing HTTPS URL or upload a JPEG, PNG or WebP file through
`POST /admin/api/v1/{tenantKey}/location-media`. The API accepts the binary only from a
`locations.manage` CUP operator, enforces the byte and pixel limits, strips metadata by decoding and
re-encoding with `sharp`, and writes one content-addressed WebP object to S3-compatible storage.
`locations.media_assets` retains the object key and audit metadata; the gallery stores only the
stable PadlHub URL `/public/api/v1/{tenantKey}/location-media/{assetId}`. The browser never sees S3
credentials or a persisted signed URL; the public media endpoint redirects each request to a
short-lived S3 read URL.
The directory preserves the gallery's cover address in `coverImageUrl`. The API accepts a valid
HTTPS URL or the stable location-media path. Clients resolve the path against their configured API
origin, just as they do for the detail gallery.

Recommendation-card bindings are stored in `locations.recommendation_card_photos`. A create or
explicit replacement validates every asset as `READY` in the same tenant before updating the
profile. Omitting `recommendationPhotos` on a profile update preserves the existing bindings;
passing an empty array clears them. The command result and idempotency ledger include the resolved
binding list.

## Events and Home projection

A successful profile command writes business state, audit metadata and
`locations.profile.changed.v1` to the outbox in one PostgreSQL transaction. The event contains only
the PadlHub location UUID and a monotonic component revision. The locations worker loads at most
eight published profiles marked for Home, builds one strict `locations` component, and fans it out
to existing tenant Home users through `home.projection.component.changed.v1`.

The Home API continues to read one complete stored snapshot. It never overlays live location rows
onto another snapshot version. Replays are deduplicated through the inbox and same-revision changes
with different payloads remain conflicts.

## Operations

Apply migrations `0021_location_profiles.sql` and `0033_location_media.sql` with the migrator,
enable `LOCATION_MEDIA_ENABLED` only with complete S3 configuration, grant the minimum location
permission, create a draft, publish only after completeness reaches 100%, and verify both User API
reads and the next Home projection revision. The operational procedure and rollback gates are in
[the location publication runbook](../runbooks/location-publication.md).
