# Direct Yandex ID login (LK2)

This flow is PadlHub's own Yandex ID OAuth application. It is separate from the Viva
Keycloak broker flow and does not obtain or store a Viva delegation.

Production posture (owner decision, 2026-12-24): Viva OAuth is not used by the login flow.
After any phone-verified login (including direct Yandex and Telegram/MAX bots), the server resolves
the Viva client id through the Admin phone lookup and links it to the same LK2 user UID
(`VIVA_PROFILE_PHONE_LINK_ENABLED=true`). Profile reads use the PADLHUB API
(`VIVA_DIRECT_READ_ENABLED=false`; dependent `LOCAL_PADEL_WEB_PHOTO_SYNC_ENABLED=false`); the
browser never requests `/auth/viva/access` or a Viva reauthorization redirect. The old server-side
Viva OAuth starts are also closed without flipping `VIVA_OAUTH_ENABLED` (other feature validators
require it): set `VIVA_OAUTH_ALLOWED_PROVIDERS=vkid` and
`VIVA_OAUTH_SUBJECT_PROVISIONING_ENABLED=false`, so a `yandex` Viva OAuth start fails closed.

## OAuth application

In the Yandex OAuth application choose **Web services** and register the exact callback:

```
https://lk2.padlhub.su/user/api/v1/local-padel/auth/yandex/callback
```

Do not register the old `/auth/viva/callback` URI for this application. The browser starts
`POST /user/api/v1/local-padel/auth/yandex/authorize` and the callback must arrive on the exact
URI above.

## API configuration

- `YANDEX_OAUTH_ENABLED=true`
- `YANDEX_OAUTH_CLIENT_ID` — the Yandex OAuth application client id
- `YANDEX_OAUTH_CLIENT_SECRET` — secret, only from the runtime secret store
- `YANDEX_OAUTH_REDIRECT_URI` — the exact callback above
- `YANDEX_OAUTH_SCOPES` — space-separated, default `login:default_phone`. The Yandex OAuth application must
  have the phone-access permission enabled. The returned `default_phone.number` is used only for the
  server-side Viva Admin lookup; the client never supplies a phone.
  Scope IDs are shown at `https://oauth.yandex.ru/client/<client_id>/info`; the phone right is
  `login:default_phone`, while an invented `login:phone` is rejected with `invalid_scope`.
- `YANDEX_OAUTH_TIMEOUT_MS` — provider timeout, default 3000
- `YANDEX_OAUTH_SUBJECT_PROVISIONING_ENABLED` — enable only when creating a new PadlHub account for
  an unknown Yandex subject is intended
- `VIVA_OAUTH_SUCCESS_REDIRECT_URL` — the cabinet URL returned to after login

The API uses `https://oauth.yandex.ru/authorize`, `https://oauth.yandex.ru/token`,
`https://login.yandex.ru/info`, PKCE S256, a one-time Redis state and an HttpOnly browser-binding
cookie scoped to the direct callback path.

## Identity and scope boundaries

A direct Yandex `id` is not the Viva subject (issuer `https://login.yandex.ru`). It is stored in
`integration.external_identity_map` with provider `YANDEX`. When Yandex returns an exact phone,
the existing ADR 0029 D5 `VivaClientPhoneLookupAdapter` Admin lookup runs and may write the
canonical `VIVA/viva_profile` mapping for this PadlHub user (`VIVA_PROFILE_PHONE_LINK_ENABLED=true`,
`VIVA_API_URL` plus either `VIVA_API_KEY` or the renewing `VIVA_SERVICE_TOKEN_URL`,
`VIVA_SERVICE_CLIENT_ID`, `VIVA_SERVICE_USERNAME`, `VIVA_SERVICE_PASSWORD` credentials from the CUP
service account). It never moves an existing `viva_profile` mapping to a
different user and never merges two PadlHub users by phone or email. Unknown Yandex subjects are
either rejected (`AUTH_IDENTITY_LINK_REQUIRED`) or provisioned as a new user only when
`YANDEX_OAUTH_SUBJECT_PROVISIONING_ENABLED=true` and the provider supplies a normalized phone.
A known subject may still sign in without a returned phone. For an unknown subject without a phone,
use client phone OTP. The legacy Viva broker may resume a known subject but cannot provision
a player from a subject alone.

A CUP phone login requires an existing active phone owner with administrative permissions and
the same mapped provider subject. The admin route only reads these bindings, rechecks permissions
before issuing a session and leaves client Viva delegations unchanged. A denied attempt must never create a player or attach a login.
When investigating a denial, compare the account bindings and authorized role without logging
the phone, provider subject or codes. The PADEL level link grants no access to another account.

This login does not create a Viva OAuth delegation. When the provider-verified phone is known, the
server links the Viva profile through the Admin lookup described above. With direct Viva reads
disabled, profile data is read through the PADLHUB API and no Viva reauthorization is required.

## Rollback

Set `YANDEX_OAUTH_ENABLED=false` and use the normal reverse proxy/ingress rollback for the
callback. The database migration is expand-only: the extra provider/source values do not change
existing VIVA or PHONE_OTP rows. Do not contract the database checks until no direct-Yandex rows
remain.
