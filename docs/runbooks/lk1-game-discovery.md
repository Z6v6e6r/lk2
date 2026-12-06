# LK1 game discovery in LK2

This read path serves public LK1 discovery cards in Home and Games. It runs in the LK2 API and keeps one tenant-scoped snapshot in process memory. Beginning on application readiness, a new full snapshot is collected every 30 seconds after the previous attempt completes. Failed reads clear the snapshot, and observations expire after 120 seconds. Disabling the feature and restarting its API process withdraws the feed. Canonical games and the LK1 source have no writes from this path.

## Source and authority

The owning LK1 checkout verified for ECP #61 is `70836fb60b6107af053e79741d93ee37c31c1f00`. The relevant source files match `e52d25ae3be28a7f96ceb2b66079345cddd4e50a`.

- `games.lk_games` owns the current roster, visibility, time, cancellation and result pointer. `fn_list_normalize.js` defines public visibility, payment exclusion and phone redaction. `fn_create.js` persists `booking.startTs` as milliseconds and may write ISO dates with offsets. `hide_cancelled_viva_games.mjs` can set both CANCELLED and archived.
- `games.lk_game_results` owns the score versions. `fn_result_state_response.js` orders the newest non-deleted revision by submitted time or creation time. `fn_result_confirm_apply.js` marks the exact result on the game. LK2 returns a score only when the latest unambiguous record is confirmed and the game points at that record, in the same Mongo snapshot and tenant. An LK2-origin mirror record supplies no LK1 discovery score.
- Both reads use a dedicated Mongo credential, primary preference and a snapshot session. They project display fields and exact association keys only. Participant status is limited to CONFIRMED and PAID, with the established organizer on a paid public game, while phone text is masked. The count cap is 500 game records and 2,500 result revisions. An exceeded cap invalidates the batch. The window is three days back and fourteen days ahead. Existing canonical game and exercise aliases are suppressed by tenant before responding.

## Isolated verification

`npx --no-install vitest run apps/api/src/games/legacy-discovery.test.ts apps/web/src/LegacyGameDiscovery.test.tsx` on Node 22. The API fixture boots the actual application on loopback with synthetic JWT and session state. Its Mongo and PostgreSQL ports are synthetic and record query boundaries. The test drives repeated polls, roster replacement, a new game, canonical suppression, cancellation, a disputed newer score and recovery after a failed read. That checked-in fixture does not establish a grant on an actual Mongo server.

A separate ECP #61 rehearsal on disposable MongoDB 8.0.17 used a replica set bound to loopback. A synthetic credential had only two collection-level find grants, and an attempted insert was denied. Real Mongo reads and the loopback HTTP feed proved offset-time selection, tenant and visibility filtering, roster refresh, archived cancellation, and withdrawal of a superseded result. The isolated Mongo server was stopped at the end.

## Activation prerequisites

The feature is off by default. Configuration is `LK1_DISCOVERY_ENABLED=true`, `GAMES_READ_ENABLED=true`, `LK1_DISCOVERY_MONGO_URI`, `LK1_DISCOVERY_SOURCE_TENANT` and `LK1_DISCOVERY_TARGET_TENANT`. The URI is separate from the existing roster and reminder reader. Before considering a shared deployment, verify the authoritative Mongo server and both exact tenant keys. Check the effective find-only grants on the two named collections, Mongo snapshot support and bounded execution with query plans for tenant and booking start, and tenant and result game. ECP #34 tracks production credential and ACL evidence. Reconfirm the installed server version, query plans, exact role and source ownership before production admission.
