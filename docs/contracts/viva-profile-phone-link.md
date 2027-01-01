# Viva profile mapping from an Admin lookup by verified phone

Status: implemented, enabled in production (2026-12-24), default off (`VIVA_PROFILE_PHONE_LINK_ENABLED=false`). Decision: ADR 0029 D5
(PR #626). Owner boundary: `@phub/viva-adapter` `VivaClientPhoneLookupAdapter` +
`@phub/database` `linkVivaProfileByVerifiedPhone`, invoked by `AuthService` after phone-verified
logins.

After Viva OAuth was removed from login, the same Admin lookup by verified phone is the canonical
way to link a Viva profile to the single LK2 user UID for all logins: Viva phone OTP, direct Yandex
with a verified phone claim, and Telegram/MAX bot contact. The bot path now runs the lookup even
when the phone already belongs to an existing LK2 user (previously skipped). With
`VIVA_DIRECT_READ_ENABLED=false`, profile data is read through the PADLHUB API and no per-user Viva
OAuth/delegation redirect is required.

## Why

OTP login (ADR 0023) proves the phone but carries no Viva `clientId`, so lk2 has no
`VIVA/viva_profile` rows. Paid JOIN/CREATE, residency and the server Admin reads need that mapping.

## Flow

1. A Viva OTP login succeeds. The phone used is the challenged phone, and only when the
   provider-verified identity (`phone_number_verified=true`, exact E.164 match) reports the same
   phone. The client never supplies it. CUP dev authentication never triggers the lookup.
2. If the user already has a `viva_profile` mapping, nothing is called (`already_mapped`).
3. `GET /api/v2/search/clients?q=<11 digits>` (Admin key). This is a relevance search: a full
   phone also returns near matches (pinned from a redacted cabinet HAR, 2026-11-09). The result is
   only a candidate list.
   - 0 rows -> `NOT_FOUND`;
   - 20 or more rows or more than 5 distinct candidates require an additional server-side
     `GET /api/v1/clients?phone=<11 digits>&page=0&size=2`. Require a complete first and last
     page with exactly one active record, exact phone and an ID present in the search. Read only
     that card in step 4 and require the same ID, phone and explicit `deleted=false` again.
     Incomplete pagination, duplicates or disagreement leave the account unlinked.
     A redacted provider check on 2026-12-15 returned 20 search candidates, a single filtered
     result with 11 digits and no results with the leading plus.
4. `GET /api/v1/clients/{id}` for each candidate. The card `id` must equal the candidate. Deleted
   cards are ignored. A card without a `phone` field is an error; an explicit `null` is a non-match.
   Cards are read in parallel. The card `phone` (11 digits, `7…`; a leading `8` and formatting are
   normalized) must equal the verified phone exactly.
   - exactly one -> `MATCHED`; none -> `NOT_FOUND`; more than one -> `AMBIGUOUS`.
5. `MATCHED` writes the mapping under the canonical provider-client advisory lock used by
   `upsertExternalUser`:
   - new pair -> `linked` (audit `VIVA_PROFILE_LINKED_BY_PHONE`, `SUCCESS`);
   - same pair -> `unchanged`;
   - client owned by another user -> `client_conflict` (audit, `DENIED`), nothing changes;
   - user mapped to another client -> `user_conflict` (audit, `DENIED`), nothing changes;
   - concurrent writer -> unique violation -> `user_conflict` when the canonical internal-id index
     (0042) fired, otherwise `client_conflict`. That transaction rolls back, so this case has no audit
     row, only the logged outcome label.

   The Viva client id is stored exactly as Viva returned it (as the other `viva_profile` writers
   do); ownership checks compare it case-insensitively.

## Failure behavior

The step never fails the login. Provider errors, timeouts, an open circuit, malformed bodies,
a missing card and database errors report `unavailable`; `NOT_FOUND`/`AMBIGUOUS`/conflicts write
nothing. Every uncertainty is an error, never `NOT_FOUND`. The next OTP login retries. Logs carry
only the outcome label and bounded metrics; no phone, name, provider ID or payload.

Login latency: only unmapped users pay it. The whole lookup has a 3 s deadline (`unavailable` on
expiry); each GET is capped at `min(VIVA_TIMEOUT_MS, 2000)` ms with no retry, card reads run in
parallel, and the circuit opens after 3 failures for 60 s. A `NOT_FOUND`/`AMBIGUOUS` user repeats
the lookup on each OTP login (no negative cache).

## Known risk

Recycled phone numbers: if Viva still holds a former owner's card under a number that now belongs
to someone else, the new holder is mapped to that card. Viva's own OTP login has the same exposure,
but here the mapping also feeds subscription write-offs. Mitigation is on the Viva side (stale
cards updated or deleted); the audit rows `VIVA_PROFILE_LINKED_BY_PHONE` identify every mapping
written by this path for review or reversal.

## Configuration

`VIVA_PROFILE_PHONE_LINK_ENABLED=true` requires `VIVA_MODE=sandbox|production`, `VIVA_API_URL`
and either `VIVA_API_KEY` or a complete `VIVA_SERVICE_TOKEN_URL`, `VIVA_SERVICE_CLIENT_ID`,
`VIVA_SERVICE_USERNAME`, `VIVA_SERVICE_PASSWORD` set (startup refuses otherwise). The service
credentials use the Viva service-account Keycloak password grant; the access token is cached only
in process memory and renewed before its seven-day expiry. Rollback: set the flag to `false`;
written mappings stay valid canonical rows and need no cleanup.

## Evidence and gaps

- LOCAL: adapter unit tests (exact owner among near matches, zero/two exact, deleted, truncated
  page, candidate budget, id mismatch, 429 retry, 401/403 no retry, timeout, circuit); auth route
  tests (link, already mapped, not found/ambiguous, failures and conflicts keep the login,
  disabled, unverified phone); PostgreSQL tests on a disposable database (link/idempotent,
  client conflict, user conflict, concurrent claim, invalid id).
- PROVIDER (pending): a stand readback of one `MATCHED` login with the server key.

## Background recovery

The LK2 API team owns `VIVA_PROFILE_RECOVERY_ENABLED`. It defaults to off. Enable on the API
only after reviewing the verified phone population, LK1 response completeness, Viva credential
scope, body and header redaction on both systems, provider capacity and an isolated rehearsal
with synthetic data and a substitute transport. Review the flag after the initial backlog drains.
Require the Admin history reader, phone linking and existing LK1 service signer. The fixed
production origin is allowed only with production API and Viva. Verify the API role can lock
the user, tenant, provider binding and summary rows and write the mapping and audit together.
Install and verify the LK1 read handler first, including its source, latency, miss and refusal
paths. Neither game backfill nor LK1 database credentials are required. No schema change is required.

The server scans active users in UUID order without a session or last-login condition. It
requires a verified login phone from migration 0091 and a supported external identity. A browser
viewer phone, login subject, claimed name, consent record or level-only association cannot unlock
a profile. The API skips existing mappings including suspended ones, local test logins and
player links. Cases without verified contact need verification through the existing login flow.
The recycled-number risk described above also applies to previously verified phones.

Recovery checks the complete first and last filtered Viva page and then the same active card,
with an exact phone in both responses. Send one signed POST to
`https://padlhub.su/lk/integrations/v1/viva-profile-recovery-checks` over TLS without redirects.
The v1 body contains only contractVersion, fresh operationId, verified phoneE164 and providerClientId.
Bind the exact body, correlation, tenant, method, path and operation in a separate RS256 service
token (scope `viva.profile.recovery.check`, lifetime at most 30 seconds). No player session is used.
The only accepted reply is compact JSON in order contractVersion, operationId, verdict. Require
the current operation and CLEAR. LK1 checks all matching organizer and participant IDs locally
before truncation or deduplication. A complete empty result permits the independent Viva proof. A conflict, unclear
identity or incomplete response (including over 500 games) leaves the profile unlinked.
No contacts or identifiers enter outcome logs. Recheck ownership, tenant, verified phone,
LK1 bindings and active status in the canonical mapping transaction. Inspect
`VIVA_PROFILE_RECOVERED`, `VIVA_PROFILE_RECOVERY_DECLINED` and phone-link conflict audit events.
There is no merge, transfer of accounts, permission change or write to either provider.

The history lease admits at most one recovery candidate per minute across replicas. Read at
most two Viva endpoints and one LK1 result per candidate. Failed candidates do not block
later ones. After the last candidate the next pass waits an hour. On Viva 429 share the history
backoff. LK1 has a 3.5 s deadline without retries. Transport or protocol failure pauses recovery
for five minutes across replicas (longer Retry-After up to 24 h). Track LK1_RECOVERY_UNAVAILABLE,
LK1_RECOVERY_RATE_LIMITED, LK1_CONFLICT and LK1_INCOMPLETE. Ordinary history continues.
On 401/403 stop only recovery and report `RECOVERY_AUTH_STOPPED`. After an approved
credential repair, verify access and clear the stopped `viva:profile-recovery:local-padel`
marker only with operations approval. Redis stores a disposable internal UUID cursor.
On success the reader prioritizes page zero in the same window. Subsequent windows resume
the existing coverage protocol. On crash the normal history scan discovers the saved mapping.
The worker recomputes counters from persisted pages even without an active session.
Verify complete coverage and the counter timestamp before reporting exact totals.

Disable the recovery flag to stop new attempts. Existing links remain in place and the history
reader continues. Review an incorrect link under the identity incident procedure before any
separately approved correction.
