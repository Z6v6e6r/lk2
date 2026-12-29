# ADR 0005: Viva user delegation and direct user transport

- Status: accepted, server End User transport superseded by ADR 0023
- Date: 2026-07-12
- Extends: [ADR 0004](0004-provider-neutral-authentication.md)
- Amended by: [ADR 0019](0019-home-base-and-viva-egress-gate.md)
- Amended by: [ADR 0023](0023-browser-only-viva-end-user-transport.md)

## Context

The first Viva-backed cabinet operations are profile, available schedule slots and booking reads.
Running all of these read operations from a shared PadlHub egress can trigger Viva
rate or anti-abuse controls and does not preserve the practical "act as this customer" behavior of
the existing Viva cabinet.

PadlHub still needs its own authenticated session, authorization model, audit trail and an exit
path from Viva. A browser must not receive a Viva system key or a durable credential.

## Decision

Viva OAuth Authorization Code with PKCE is the primary cabinet sign-in. The user chooses `vkid` or
`yandex`; the browser starts a PadlHub endpoint, which owns the OAuth `state`, `nonce`, PKCE verifier,
return URL allowlist and legal-acceptance intent. The callback is handled by PadlHub, which verifies
the Viva response, verifies `(issuer, subject)`, reads the stable Viva client profile ID and resolves
that integration-only identifier to one PadlHub user UUID before issuing the normal PadlHub access
JWT and rotating `HttpOnly` refresh cookie. Different VK ID/Yandex subjects for the same Viva client
are identity links of that one user; phone and email are never account-linking keys. A conflicting
pre-existing mapping fails closed for audited reconciliation instead of creating or merging users.

When Viva accepts the OAuth token exchange but forbids the server-side End User profile read with
`403`, a tenant may use the direct-read gate for a narrower bootstrap. PadlHub still verifies the
access-token signature, issuer, audience/client and subject, then resolves only an already-existing
`(tenant_id, issuer, subject)` mapping. It does not create a user, infer identity from token profile
claims, or accept a Viva profile ID from the browser. An unknown subject fails with
`AUTH_IDENTITY_LINK_REQUIRED`; the normal canonical-profile flow or an audited support
reconciliation must establish the link first. The resulting short-lived access-token is handed to
the browser as described below, so the allowlisted profile read can run directly.

A separately reviewed Yandex-only beta contour may enable subject provisioning when the canonical
End User profile read is unavailable. This mode requires the provider allowlist to be exactly
`yandex` and verifies the Keycloak signature, issuer, authorized party, tenant key, expiry, subject
and signed broker provenance, before atomically creating or resolving a PadlHub UUID by
`(tenant_id, issuer, subject)`.
Keycloak emits broker provenance as `identity_provider` (or `identityProvider`) in the signed ID
token for a brokered login, while the access token carries it only when a dedicated protocol mapper
is configured. Both tokens are verified with the same realm issuer, key set and `RS256` algorithm
and their `sub` values must agree, so either verified token is an accepted source. When a verified
token presents the claim it must equal `yandex`, and two verified tokens that present different
values fail closed.

The claim is verified when present but is not required. The vendor realm does not emit it for the
public Yandex beta client in either token, and PadlHub has no protocol-mapper access to add it, so
requiring it made brokered login permanently unusable rather than measurably safer. The tenant, the
authorized party and the subject stay cryptographically bound: `tenant_key` and `azp` are checked in
the signed token, and the authorization code is bound to this adapter's own request by the PKCE
`code_verifier` and the one-time state, both generated and stored server-side. The upstream broker
is not equivalent: it is requested with `kc_idp_hint`, which is only a hint and is replaceable by
anyone who re-issues the authorization request with an obtainable state, so the broker is asserted
only when a signed token presents the claim. An absent claim is therefore recorded as
`provenance=absent`, or as `present_non_string` when a token carries the key with a value that is not
a non-empty string, instead of failing the callback. The residual exposure is that a login brokered
by a different identity provider in the same realm is accepted, and it is bounded only while that
realm offers one usable broker or direct-grant path for this client and does not auto-link brokers
onto the same local user; it cannot reach another PadlHub account, because the identity row is keyed
by `(tenant_id, provider, issuer, subject)`. A present claim that contradicts the request, a wrong
authorized party, a wrong tenant key, a missing expiry or a missing subject still fail closed before
any identity write, and the `access_token_claims` stage names the rejected claim in `claimFailure`.
Phone and email claims are ignored for identity linking. A signed name claim may initialize display
text only and is never an identity key. This mode is mutually exclusive with existing-subject
bootstrap, remains disabled by default and does not relax authenticated reauthorization: recovery
still requires the subject to resolve to the same existing PadlHub user and active session family.

For the optional [player lookup](../runbooks/player-identity.md), the authentication
subject stays unchanged. Require explicit signed Yandex provenance and a configured,
provider-certified CRM UUID claim for the same issuer, client and tenant. Reject conflicts
across the signed tokens. The OAuth application identifier, phone, name, browser profile
and subject cannot substitute for this claim. A successful proof only references a separate
player for PADEL reads. No login binding or canonical Viva profile is granted to the social
user by this assertion. A missing assertion falls back to an interactive Viva OTP challenge.

The authenticated reauthorization flow uses the same verified-subject rule without making the
server-side End User profile request. Its one-time OAuth state is bound to the initiating PadlHub
tenant, user, active refresh-session family and browser. After token signature, issuer,
audience/client and subject
verification, the callback must resolve that exact `(tenant_id, issuer, subject)` mapping to the
same PadlHub user recorded in the recovery state. An unknown mapping returns
`AUTH_IDENTITY_LINK_REQUIRED`; a mapping to another user returns `AUTH_IDENTITY_CONFLICT`. In either
case no delegation or PadlHub refresh session is written. The active family and identity mapping
are rechecked in the same PostgreSQL transaction that replaces the encrypted delegation, closing
logout and identity-remap races. Successful recovery creates only the user-bound Viva handoff: it
does not create, rotate or set a PadlHub refresh session/cookie. Initial sign-in continues to use
the canonical-profile flow, the separately gated existing-subject bootstrap, or the explicitly
Yandex-only subject-provisioning contour above.

The successful callback may also create or rotate a **Viva user delegation**. It is not a PadlHub
session and never changes the public PadlHub user UUID.

The provider-neutral phone flow may create the same server-only delegation when Viva's verified
phone grant returns a refresh-token. This does not expose a provider token to the client and does
not add a second identity-link rule: the verified issuer/subject remains the canonical mapping.
Deployments that require the Viva-backed Home projection reject a phone login without that
refresh-token rather than issue a partially usable PadlHub session.

The OAuth start transaction immediately writes `legal.document_acceptance_intents` with the tenant,
provider, document versions, acceptance timestamp, correlation ID and a SHA-256 hash of OAuth state.
It stores no raw OAuth state or unauthenticated user identifier. After Viva establishes identity, the
callback atomically binds that intent to the PadlHub user UUID and inserts the two versioned rows in
`legal.document_acceptances`. Thus an interrupted external login preserves evidence of the click as
a pending intent, while only a verified identity receives final user-bound acceptances.

### Token locations

| Credential                 | Location                                                                 | Lifetime and use                                  |
| -------------------------- | ------------------------------------------------------------------------ | ------------------------------------------------- |
| PadlHub access JWT         | browser memory                                                           | short-lived; authorizes PadlHub APIs only         |
| PadlHub refresh credential | `HttpOnly`, `Secure` browser cookie; hash in `identity.refresh_sessions` | rotating product session                          |
| Viva access-token          | browser memory only, supplied by the delegation endpoint                 | short-lived; only the approved direct-Viva routes |
| Viva refresh-token         | envelope-encrypted `integration.user_delegations` row                    | server-side only; obtains a new Viva access-token |

`integration.user_delegations` has `tenant_id`, PadlHub `user_id`, Viva issuer/subject, encrypted
refresh-token ciphertext and key version, granted scopes, expiry, last-refresh time, revocation and
failure metadata. It has tenant RLS and is never exposed through an API response, log, trace, audit
payload or analytics event. A rotation updates the delegation row atomically; concurrent refreshes
are single-flight/locked per delegation.

ADR 0023's owner-approved Android `MY_BOOKINGS` exception may consume the same short-lived user
delegation inside Java memory only. It adds no delegated scope or durable credential. The token and
raw responses do not cross the native bridge; the refresh token remains encrypted server-side.
Other native operations retain the browser-only delegation boundary.

### Direct-Viva exception

While a tenant's operation policy is `VIVA_PRIMARY` and the corresponding feature flag is enabled,
the browser may call Viva directly with the short-lived user access-token for exactly these
operations defined by the current server routing plan. ADR 0008 narrows the deployed vocabulary to
profile, booking-list, booking-detail, subscription and schedule reads.

The browser receives neither a Viva system key nor a Viva refresh-token. It does not select the
source: PadlHub returns a signed operation policy/capability for an approved route, tenant, user,
HTTP method and expiry. Any other Viva URL, scope or command is rejected by the client adapter.

Purchase, cancellation and every other command stay behind PadlHub APIs. Direct client command
transport is not enabled by this ADR.

The first-party web client routes the authenticated user's self-profile according to the
server-issued plan. `PADLHUB_API` returns the PadlHub projection; `DIRECT_VIVA` performs the fixed
browser read and keeps its normalized, provider-free result in memory only. The direct result is
never merged with a different profile source or used to fill or refresh a Home projection. The web
self-profile and Home avatar display PADEL level separately from the account profile. It comes from
the confirmed CUP projection via the authenticated PadlHub `/profile/level` read. Pending or invalid
projections leave the level empty, including when the direct provider response has a legacy level.
One narrow media exception applies when that exact response includes an HTTPS photo URL on the
server-issued media-host allowlist: the browser
may fetch bounded image bytes using no cookies or authorization header and send only those bytes to
the authenticated, idempotent PadlHub photo command using a short-lived one-time media grant bound
to the same tenant and user as the delegated access token. PadlHub revalidates and converts the bytes to
WebP, persists only its own object mapping and returns a stable first-party URL. The provider URL,
provider ID and raw profile payload are never relayed or persisted. Media failure does not invalidate
the already-normalized identity result. The delegated-access response may also carry the current
same-user PadlHub photo delivery URL and its server synchronization timestamp. This optional media
metadata is built from the tenant-scoped object mapping, never from a client or provider URL, and is
used only as the avatar of that direct self-profile result. An explicit Viva `photo: null` is an
authoritative removal observation: the browser immediately stops rendering the stable mapping and
sends an idempotent, tenant/user/session-bound tombstone command using the one-time media grant.
PadlHub atomically clears the profile summary and delivery mapping, advances the observation
watermark, audits the command and queues the former immutable object for bounded garbage collection.
The browser obtains a fresh media grant before the direct profile observation. A grant authorizes
exactly one tombstone or upload command: the browser discards the grant and its command key as soon
as the command may have reached PadlHub, so a retry obtains a new grant instead of replaying a
consumed one under changed image bytes. A stored command that is not an exact replay is rejected
with a stable reason: a command key reused for another payload or another grant is an idempotency
conflict, while a command key that meets a grant already consumed by another command is a stale
grant. Both are audited rejection reasons for the same one-command-per-grant rule, never a merged
result. Tombstones and uploads are ordered by that signed grant's issuance epoch, not by API receipt
time, so a delayed older null observation cannot erase a mapping produced under a newer grant. If
the tombstone is rejected as stale, the browser performs at most one bounded fresh-grant plus
fresh-provider-read attempt and never attaches a new grant to the old null result. Once a tombstone
is accepted, every
upload grant issued before its signed epoch is stale and cannot resurrect the deleted mapping.
The former delivery URL therefore returns `404` after commit. An omitted or invalid Viva photo field
is treated as unavailable metadata, not as removal; it may preserve a fresh in-memory mapping but a
mapping older than 24 hours is not displayed without an authoritative source. A present allowlisted
photo URL revalidates an old mapping through the same bounded one-time-grant command. Public delivery
caches can retain an already-fetched response for the configured five-minute freshness plus
ten-minute stale-revalidation window; this bounded disclosure window is accepted. Another player's
profile always stays behind the PadlHub API. The Home surface
composes the separately routed self-profile aggregate with the `HomeBase` partial recovery contract
defined by ADR 0019.

An active delegation is runtime credential state, not a routing-policy prerequisite. When the
tenant policy enables `profile.read`, the plan continues to advertise that fixed direct operation
even if the delegation is missing, expired or revoked. The browser then requests an access token;
`VIVA_REAUTH_REQUIRED` starts the server-bound recovery OAuth flow. Disabling the global gate,
tenant mixed mode, provider binding or operation allowlist still returns `PADLHUB_ONLY` and must not
start recovery.

The general-purpose direct exception remains limited to `DIRECT_VIVA_CONTRACT_READY_OPERATIONS`.
ADR 0020 defines a narrower server-directed exception for booking-screen read jobs: the browser may
relay a bounded list/details pair only when the authenticated PadlHub API issued the exact
short-lived command. The relayed payload is validated and converted to a provider-free screen
snapshot before storage; it is never written into a business projection or accepted as proof for a
command. Subscription reads remain outside that exception.

## Refresh, revocation and expiry

1. On a returning visit the PadlHub refresh cookie restores the PadlHub session.
2. On the initial callback PadlHub redirects with a two-minute, single-use `viva_handoff` code in
   the URL fragment (never query or Referer). The
   authenticated browser exchanges it for the already-issued Viva access-token, removes the code
   from the URL and keeps the token only in memory. A replay is rejected.
3. On later visits the authenticated browser requests a short-lived Viva access-token from PadlHub
   only when an approved direct operation needs it.
4. The adapter uses the encrypted Viva refresh-token, stores a rotated replacement before returning
   the new access-token, and emits redacted metrics. It must not retry an OAuth token exchange.
5. A Redis lease keyed by tenant/user serializes refresh across API nodes and browser tabs. A
   concurrent caller receives `VIVA_DELEGATION_BUSY` and retries with a new idempotency key.
6. If the Viva refresh-token is expired, revoked or lacks the required scope, PadlHub returns
   `VIVA_REAUTH_REQUIRED`. The PadlHub session may remain valid, but Viva-primary operations are
   blocked until the user signs in with Viva again.
   Recovery state uses the isolated `phub:auth:v3:viva-oauth:` namespace, is bound to the active
   PadlHub session family, and cannot be completed by an older node using pre-recovery semantics.
   A wrong browser or tenant does not consume the legitimate one-time state.
7. Logout deletes/revokes the local delegation and the PadlHub refresh session. A security incident can
   revoke all delegations for one user or tenant without deleting identities or historical sessions.

"Long-lived" means the longest provider-approved refresh/offline session, never an artificial
extension by PadlHub. Exact Viva scopes, refresh lifetime, CORS origins, token audience, revoke URL
and callback URLs are production configuration verified before enabling the feature flag.
`VIVA_OAUTH_SCOPES` defaults to the MVP-compatible `openid`; `offline_access` is added only after
Viva confirms that scope for the production client.

## Fast source switch and rollback

The client calls the PadlHub operation contract and consumes PadlHub DTOs. It never embeds Viva IDs
as primary identifiers. A tenant/operation policy selects one of:

- `DIRECT_VIVA`: an allowlisted read route is executed by the user agent using a short-lived delegation;
- `SERVER_VIVA`: a controlled emergency fallback where Viva accepts server traffic;
- `LOCAL`: the PadlHub implementation is the source and command owner;
- `UNAVAILABLE`: block the operation with a stable error rather than silently merge data.

The policy is evaluated server-side and returned as the short-lived plan defined by ADR 0008. Replacing Viva is
therefore a configuration/rollout change after the PadlHub implementation reaches parity; the login
screen, PadlHub session and public DTOs do not change. Disabling `DIRECT_VIVA` immediately stops
issuance of browser Viva access-tokens. Existing tokens remain short-lived and cannot be renewed.

## Consequences

This is an explicit exception to the previous blanket prohibition on client-held Viva credentials:
the exception covers only ephemeral user access-tokens for an allowlisted transport. It does not
allow client-held refresh tokens, system keys, arbitrary Viva traffic, client source selection or
unverified command completion.

The feature remains disabled until a staging preflight proves Viva OAuth PKCE, the provider aliases,
CORS, token audience and permitted APIs. If any preflight condition fails, the UI must not expose a
working direct-Viva path; PadlHub remains on its current server-mediated or unavailable policy.
