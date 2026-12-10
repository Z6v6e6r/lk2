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

New LK2 PDFs use `PhuL02-` followed by six letters or digits. CUP lookup accepts the short code
regardless of case. The dedicated prefix routes new codes to LK2, while historical Bitrix codes
still use the legacy registry. The original `PHGC` format remains searchable. A worker resuming
a prepared issuance selects the format that matches the saved digest. Before enabling short-code
issuance, confirm the prefix is absent from both sold and unassigned legacy stock and deploy the
lookup support. Recovery workers must support both formats once short codes exist. Short codes
are for assisted lookup and must not serve as sole authorization to credit funds.

CUP can publish a format with a 2–8-letter ASCII prefix, the server-priced amount in RUB and
eight random-looking characters, for example `PhuB-5000-A1-_.*9Z`. The amount includes two decimal
digits when kopecks are present. The alphabet contains 40 case-insensitive symbols (`A–Z`,
`0–9`, `-`, `_`, `.`, `*`), giving 40⁸ combinations per prefix and denomination. The order
snapshots the prefix from the published catalog. Saving a later catalog has no effect on that order.
The catalog option is admin-only. When the legacy registry applies to the tenant, CUP checks both
registries for this format and reports a conflict on a dual match.

Apply the additive catalog and order migration before starting the updated API and worker. Publish
the new format from CUP only after both support this format and legacy stock has been checked.
Keep the format-aware worker and lookup available when recovering orders that have captured a prefix.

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
