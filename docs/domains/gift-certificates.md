# Gift certificates

## Product boundary

The product is split into three user-facing blocks:

1. Sale on the public site and in the personal cabinet, with recipient email and post-payment PDF
   download.
2. CUP management of designs, denominations, checkout structure, validity rules and operational
   analytics.
3. Activation in the authenticated personal cabinet.

The catalog, PadlHub-owned design media, server-priced order snapshot, local payment sandbox,
exactly-once issuance, private PDF and local email-delivery sandbox are implemented. Real payment,
external email, activation and spending remain deliberately unavailable.

## Implemented aggregate: catalog

`gift_certificates.catalog_versions` is the aggregate root. A tenant has at most one `DRAFT` and
one `PUBLISHED` version. Publishing archives the previous published version in the same transaction.
Published versions are never edited in place; the next CUP save creates a new draft.

Catalog children are:

- `designs`: stable operator key, audience, text, PadlHub media path or HTTPS image URL, alt text,
  per-background percentage coordinates for the code and denomination overlays, active flag and
  order;
- `denominations`: positive RUB amount in kopecks, active flag and order.

The root holds availability bounds, ordered flow steps and the versioned policy. Required checkout
steps are `DESIGN`, `DENOMINATION` and `REVIEW`. Validity can start at issue or activation; the
activation variant requires a bounded activation deadline.

## Commands and reads

Admin API:

- `GET /admin/api/v1/{tenantKey}/gift-certificate-catalog`
- `PUT /admin/api/v1/{tenantKey}/gift-certificate-catalog/draft`
- `POST /admin/api/v1/{tenantKey}/gift-certificate-catalog/draft/publish`

Commands require the `cup-admin` platform, an admin role, the corresponding
`gift_certificates.catalog.*` permission, `Idempotency-Key`, correlation ID and the current draft
revision. They emit `gift.catalog.draft_saved.v1` or `gift.catalog.published.v1` through the
transactional outbox and write an audit entry in the same transaction.

The embedded ЦУП editor uses its existing console session. ЦУП checks tenant-wide
`gift-certificates:read`, `gift-certificates:manage` or `gift-certificates:publish` before forwarding
the corresponding catalog or media operation. The two write permissions also permit catalog reads.
The browser sends only same-origin requests to ЦУП and receives no PadlHub admin credential.

LK2 accepts a short-lived, request-bound assertion on the three catalog admin routes and the media
upload route. It uses the configured single tenant and `CUP_ADMIN_DELEGATION_ACTOR_ID` integration
actor. Write events in the ЦУП audit log identify the signed-in operator. Match their correlation IDs
to the LK2 audit trail. Clients with existing PadlHub admin JWTs can still use the admin API.

For rollout, deploy LK2 support first. For an already configured `CUP_ADMIN_DELEGATION_ENABLED`
tenant, provision a separate `CUP_GIFT_CATALOG_DELEGATION_TOKEN` in LK2 and the same value as
`PADLHUB_GIFT_CATALOG_DELEGATION_TOKEN` in ЦУП before switching the console. Verify that the
configured integration actor exists in that tenant before testing writes. With the new credential
absent, LK2 rejects gift delegation and continues accepting existing admin JWTs. To roll back the
console, restore its previous artifact before disabling gift delegation in LK2.
Timeweb activation requires a release environment contract that admits the new API variable. The
pinned CUP Support contract is tied to its historical rollout.

Sale-surface reads:

- `GET /public/api/v1/{tenantKey}/gift-certificate-catalog`
- `GET /user/api/v1/{tenantKey}/gift-certificate-catalog`

Both return only the current explicitly public version, filtered to active designs and active
denominations. Reads use one tenant transaction and never merge draft state. Absence, scheduling
gates or an incomplete active set returns not found rather than a partial catalog.

## Media, orders and local payment sandbox

CUP uploads JPEG, PNG or WebP bytes through
`POST /admin/api/v1/{tenantKey}/gift-certificate-media`. The API decodes the file with bounded
pixels, applies orientation, resizes it, strips source metadata and stores a normalized WebP in
private object storage. Catalogs reference only the stable PadlHub media path. Public reads redirect
that path to a short-lived signed object URL; object keys and storage credentials are never returned.

Public and authenticated sale commands are:

- `POST /{surface}/api/v1/{tenantKey}/gift-certificate-orders`
- `GET /{surface}/api/v1/{tenantKey}/gift-certificate-orders/{orderId}`
- `POST /{surface}/api/v1/{tenantKey}/gift-certificate-orders/{orderId}/payment-intents`
- `POST /{surface}/api/v1/{tenantKey}/gift-certificate-payments/{paymentId}/sandbox-confirm`

The web client exposes the same form at `/giftcard` without authentication and at
`/gift-certificates` inside LK. Public commands use the purchase cookie and never receive an access
token; LK commands use the verified user boundary. The SDK resolves the relative hosted-payment
action against the configured PadlHub API origin before navigation.

The browser submits catalog, design and denomination UUIDs, never an amount. In one tenant
transaction the API validates one current published version and snapshots its design, policy and
server-owned minor-unit price into `gift_certificates.orders`. A guest sees only orders bound to a
hashed, expiring HttpOnly purchase session; an LK buyer sees only orders bound to their PadlHub user
UUID. Responses mask both email addresses.

`commerce.payment_operations` is an immutable-operation journal for the current
`PADLHUB_SANDBOX` adapter. Payment and order move to `CONFIRMED`/`PAID` atomically. Idempotency
commands, audit records and identifier-only outbox facts are written in the same PostgreSQL
transaction. Re-confirming with another operation key returns the state without emitting a second
payment-confirmed business fact.

## Issuance, PDF and delivery journal

The worker consumes only the verified `commerce.payment.confirmed.v1` fact through a durable quorum
queue with bounded redelivery and dead-letter routing. `gift_certificates.certificates` has one row
per paid order. Preparation is retryable; final issue, private artifact metadata, email delivery
journal, audit entry, `gift.certificate.issued.v1` outbox fact and inbox completion are committed in
one tenant transaction.

The display activation code is deterministically derived with a versioned HMAC from the tenant and
certificate UUID. PostgreSQL stores only its SHA-256 digest. The plaintext code exists only while
the worker renders the PDF and inside the private PDF object; it is excluded from API JSON, audit,
outbox and logs. Changing the HMAC secret while `PREPARING` certificates exist is a release blocker.

Internal PadlHub design media is read directly from private object storage and normalized to a
1990×1280 PNG for the PDF. The uploaded artwork is the complete first page: the worker adds only the
activation code and server-priced denomination at the percentage coordinates snapshotted with that
design. Leave the denomination area clear in the artwork. The renderer and CUP preview draw the
amount in a white frame, for example `1 000₽`. Legacy external HTTPS image URLs use the plain fallback instead of a worker-side remote
fetch. The artifact key is content-addressed and private; buyer/session authorization is rechecked
before the API streams the bounded PDF with private, no-store caching.

`gift_certificates.deliveries` is the durable email schedule. `SCHEDULED` orders set its due time;
PDF download remains available as soon as issuance completes. The only delivery adapter in this
slice is `sandbox`, accepted only in local/CI. It records `SANDBOXED` and makes no external network
call, so this status must never be presented as a real email delivery.

## Security and data ownership

The domain is `LOCAL_PRIMARY`. Every row contains `tenant_id`; composite keys and forced RLS enforce
tenant isolation. CUP commands use PadlHub actor UUIDs. Viva is outside the aggregate.

Recipient email and message exist only in the order and delivery aggregates. They are excluded from
audit payloads, logs and outbox events. Activation code plaintext is never persisted in PostgreSQL.
External provider payloads do not exist in this slice.

## Next implementation slices

1. Real hosted provider adapter, signed webhook and reconciliation with reserve/confirm/cancel
   semantics.
2. Authenticated activation using the stored digest with rate limits and non-enumerable errors.
3. Immutable certificate credit ledger integrated with Commerce reserve/capture/release/refund.
4. Real email provider adapter with attachment delivery, reconciliation and provider callbacks.
5. CUP operational views for issued, delivered, activated, expired, refunded and remaining value.

Production sale remains blocked until provider webhook replay/reconciliation, real email delivery,
activation abuse controls, expiry/refund runbooks and credit-ledger invariants are proven.

## Analytics in CUP

The report uses calendar dates in `Europe/Moscow`, including both selected days (at most
366 days). It groups by the stable design key across catalog publications. Openings count
once per displayed design per checkout page instance, including design changes. The random
opening ID contains no account or contact data. A fresh page load can count as a new opening.

An opening converts once when at least one linked order for that exact design is paid
within the selected dates. An opening may be recorded after order creation, up to 30 seconds later and by the
time of payment confirmation.
Conversion is unavailable without openings. Purchases and gross sales use the order's
confirmed `paid_at` and recorded `amount_minor`, including existing orders without an
opening ID. The report covers orders from this service, so Bitrix sales and earlier
unrecorded openings are outside its figures. On the isolated preview it reports test orders.

Apply the expand-only migration before rolling API code forward. A code rollback may
leave the nullable attribution column and opening rows in place. The anonymous event
uses a bounded payload and rate limit. Financial aggregates require the dedicated
`gift_certificates.analytics.read` admin permission. The CUP preview bridge delegates
only this permission for the report and requires an active CUP SUPER_ADMIN session.

## GIFT-02 private verification

The CUP bridge owns session checks, throttling and the operator pseudonym. The private
`scripts/gift-verification-server.ts` process accepts only POST /lookup on a systemd
Unix stream socket. Use Accept=no, FileDescriptorName=gift-verification, SocketMode=0600
and SocketUser set to the bridge identity. No TCP listener or proxy route. Keep one
tenant per service, no request-selected tenant. Process credentials are read-only.

- The lowercase `GIFT106_TENANT_ID` must match the pinned gift106 installation. The
  separate peer role giftcheck106 needs CONNECT only plus the narrow function grants in
  `deploy/gift-payment-147/verification.sql`. It must have no access to base tables.
  Rehearse up, negative role and actor checks, down and up on an isolated copy. Apply
  only under separate DBA approval. Roll back the bridge before removing the function
  with verification-down.sql. No pilot rows are changed. Monitor aggregate 429/503
  counts and latency. Never log inputs, raw errors, responses or credential values.
- The pilot uses an existing 20-character SHA-256 lookup. For its one closed order,
  `pilotPhoneIndex` runs offline with the verified original phone and v1 key. Compare
  stored with the original phone HMAC before provisioning the protected JSON index
  `GIFT106_PHONE_INDEX_FILE`. Keep the original key offline. This index uses the
  separate phone search key. It is not evidence of activation or a bound account.
- GIFT-04 owns issuing PhuL02 plus a hyphen and six uppercase alphanumerics. Use the
  sales schema with UNIQUE(code_hmac), one immutable certificate per order and bounded
  retry only on a code conflict. Keep the lookup key stable. Never retain a second
  short-code issuer or reissue on a lost response. Reserve the prefix outside Bitrix.
  Confirm shortNamespaceFree against all tabs, including unused stock, before sales.
  Verification checks column B on all tabs on the first short lookup and at most 60 seconds after a cached success on subsequent lookups. Missing or empty monetary tabs block the check. A
  collision or unavailable history blocks that lookup. Existing numbers stay intact.
- Use `GIFT04_SOCKET_DIR` for the separate gift04 database. Configure peer mapping
  and CONNECT for giftcheck04. Grant schema usage and only SELECT on the columns used
  in `scripts/gift-sales-lookup.ts` and GIFT-03 operator_status. Enforce RLS. Use raw
  32-byte credentials `GIFT04_LOOKUP_KEY_FILE` and `GIFT04_PHONE_KEY_FILE`, decoded
  from issuer/operator keys, with separate known-answer checks. A stale paid sale
  reports UNKNOWN. A refund is shown separately from the original payment. A command
  must revalidate current payment, receipt, refund and usage under its own order lock.
- The read-only historical adapter uses GIFT_CERTIFICATE_LEGACY_TENANT_ID, SHEET_ID,
  GOOGLE_ACCOUNT_FILE and BITRIX_CATEGORY_IDS (each with the GIFT_CERTIFICATE_LEGACY_
  prefix). Supply the webhook base via GIFT_BITRIX_BASE_FILE. Limit CRM access to
  duplicate search, deal list/get and contact list/get in the approved funnels. Configure
  GIFT_BITRIX_FIELDS as a JSON mapping of issuedAt, paid, activated, refunded and bound
  to verified UF_CRM fields. Unknown or absent facts remain null/UNKNOWN. One deal
  spanning multiple codes cannot provide an unambiguous nominal. Exact code queries
  still reject these. Phone search returns the Bitrix deal total once with unknown
  per-code facts. Check exact normalized phone membership before filtering the deal
  list by contact and category. Pending RUB deals with an explicit zero amount are
  excluded from buyer purchases. A direct phone match in the sheet still requires
  verification. Bound pagination and reject partial lists. No bulk import.
