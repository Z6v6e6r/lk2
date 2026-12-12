# Gift certificate local sale sandbox

## Scope

This runbook validates the implemented catalog → order → local payment transition. It never charges
money and never issues, emails or activates a certificate.

## Runtime gates

Use only `APP_ENV=local` or `APP_ENV=ci` with:

```dotenv
GIFT_CERTIFICATE_PAYMENT_MODE=sandbox
GIFT_CERTIFICATE_MEDIA_ENABLED=true
S3_ENDPOINT=http://minio:9000
S3_PUBLIC_ENDPOINT=http://localhost:9000
S3_BUCKET=padlhub-media
S3_ACCESS_KEY=padlhub
S3_SECRET_KEY=local-development-only
```

Configuration must fail closed if sandbox mode is set in staging or production, or if media is
enabled without the complete private-storage configuration.

## Verification

1. Apply migrations through `0029_gift_certificate_sale_sandbox.sql` to a clean local database.
2. Open the canonical local ЦУП at `http://127.0.0.1:3001/api/ui/admin`. Its
   `Сертификаты` module calls the PadlHub Admin API configured by
   `PADLHUB_NOTIFICATION_API_BASE_URL=http://127.0.0.1:3000` and requires the `admin` role plus
   `gift_certificates.catalog.read`, `gift_certificates.catalog.manage` and
   `gift_certificates.catalog.publish`. Upload a JPEG, PNG or WebP design, save the draft and
   publish it. The standalone client on port `5174` remains a development harness.
3. Read the public catalog and confirm that its design contains only a stable `/public/api/...`
   media path.
4. Create a public order with an `Idempotency-Key`. Confirm that the response amount matches the
   selected server denomination and that a scoped HttpOnly purchase cookie is set.
5. Retry the same command and verify the same order is returned with `replayed=true`.
6. Create a payment intent, open its relative sandbox URL and confirm it.
7. Verify the order is `PAID`, payment is `CONFIRMED`, and exactly one
   `commerce.payment.confirmed.v1` outbox row exists for the payment.
8. Confirm that audit and outbox JSON contain neither buyer/recipient email nor message.

After rebuilding the local ЦУП container, test the public surface at
`http://127.0.0.1:5173/giftcard` and the authenticated surface at
`http://127.0.0.1:5173/gift-certificates`.

## Failure and rollback

Set `GIFT_CERTIFICATE_PAYMENT_MODE=disabled` to remove all payment-intent, hosted-page and confirm
capability. Set `GIFT_CERTIFICATE_MEDIA_ENABLED=false` to disable upload and signed media reads.
These flags do not mutate existing rows. Do not delete or manually mark orders paid; use a later
audited support command once that operational slice exists.

## Bank acceptance on the standalone preview

- Use migration `0122_gift_certificate_bank_test_payments.sql` on the isolated preview database. Keep
  `APP_ENV=local`, `AUTH_COOKIE_SECURE=true` and `GIFT_CERTIFICATE_ISSUANCE_ENABLED=true`.
- Configure server-only pairs `GIFT_CERTIFICATE_TBANK_TEST_TERMINAL` and
  `GIFT_CERTIFICATE_TBANK_TEST_PASSWORD`, or `GIFT_CERTIFICATE_ALFA_TEST_USER` and
  `GIFT_CERTIFICATE_ALFA_TEST_PASSWORD`. T-Bank accepts a terminal ending in `DEMO` on its
  documented test-case endpoint. Alfa uses the UAT gateway. Only enabled providers appear in the popup.
- Set `GIFT_CERTIFICATE_BANK_TEST_EGRESS_SOCKET=/run/padlhub-gift-preview-bank.sock`. Start
  `scripts/gift-certificate-bank-preview-egress.ts` through a systemd socket with write access
  restricted to the preview service account. Install the verified trust root at
  `/etc/padlhub-giftcard-preview/bank-tls-root.pem` for that connector. The API remains loopback-only.
- Allow only the specific preview bank routes through the public gateway. Keep its synthetic-data
  gate and rate limit for bank initiation. Keep the provider form URL out of access logs. Route the
  exact `/giftcard-preview/tbank-demo-notification` path to the preview acknowledgment handler.
  The handler never changes payment state. Verify any Alfa merchant callback is isolated to UAT.
- From the same popup, choose the bank and pay with the bank's test card. On return, the browser
  requests a status check and polls for the PDF. Verify that a return before capture does not issue
  anything. The purchase cookie must be present for reconciliation and download. T-Bank receives a
  fictitious single-item test receipt with `usn_income`, `none`, and amount equal to the selected
  denomination. Use the separate test card from the terminal’s receipt scenario and verify the
  outcome in the bank dashboard. These fiscal values apply to the DEMO scenario only.
- Retry the same order if its registration response is lost. The server will return a saved form or
  keep the original registration as unverified. Review that bank order before any new attempt.
  Background reconciliation for payments whose buyer never returns is outside the preview flow.
- To disable a provider on preview, remove its credential pair and restart the API. Preserve all
  payment rows. Authorized reconciliation of previously accepted bank orders may require the
  original credentials and verified status before issuing their certificates.

## Comparing receipt routes on the certificate preview

Use one issuer per sale. The merchant account controls automatic fiscalization. Omitting a basket
alone cannot turn it off. A successful capture, PDF, or accepted request does not prove a receipt.

| Acquirer and register  | Bank integration                                                                                                                                                                                                                                            | Direct integration (design only)                                                                                                                                                                                                                                                      |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Alfa and CloudKassir   | Select the CloudKassir test profile in [Alfa](https://alfabank.ru/sme/payservice/internet-acquiring/docs/fiscalization/). Send the advance in `register.do` and inspect the transaction history and register.                                               | With bank issuance disabled, reconcile `DEPOSITED` and submit one [CloudKassir](https://developers.cloudkassir.ru/) income receipt. Persist the request key and returned ID. The key is cached for one hour. Reconcile unknown results before retrying.                               |
| T-Bank and Orange Data | Connect the test group to the terminal and pass `Receipt` in `Init`. Check [fiscal notifications](https://developer.tbank.ru/eacq/intro/developer/notification/) and the register. The preview currently acknowledges notifications without recording them. | With bank issuance disabled, omit `Receipt`. After verified `CONFIRMED`, use the [Orange Data API](https://orangedata.ru/support/integratsiya/pryamoe-podklyuchenie) with a client certificate, signed body and stable document ID. Poll the same document until processing finishes. |

For the Alfa UAT test only, the preview operator can set
`GIFT_CERTIFICATE_ALFA_TEST_RECEIPT=cloudkassir-via-bank` after confirming an isolated test
merchant, test register, tax settings and a single issuer. The option is absent by default.
It sends one fictitious advance with no VAT and a reserved test email. Check the [REST basket](https://alfabank.ru/sme/payservice/internet-acquiring/docs/connection-options/api/rest/)
against the configured fiscal format. Compare the order, seller, amount and fiscal identifiers
in both systems. Remove the option after the experiment and reconcile existing payments under
their original issuer. Disabling the option does not change bank settings or reverse receipts.

Before a live route, persist the issuer at payment creation, reconcile payments independently
of browser return, and track receipt status separately from issuance. Verify duplicate and lost
notifications, a refund, and application of the advance at service delivery. Never fail over
an uncertain fiscal request to another issuer. Direct transports are absent from this preview.

## Purchase attempts in CUP

- Apply migration `0124_gift_certificate_purchase_journal.sql` before starting the new API on
  the isolated preview database. An older API can run against the expanded schema.
- Set `GIFT_CERTIFICATE_TBANK_TEST_SELLER` or `GIFT_CERTIFICATE_ALFA_TEST_SELLER` to the verified
  legal name attached to the respective test merchant. The API snapshots this value when it creates
  the payment operation. Older attempts can have an empty seller or PDF timestamp.
- The CUP bridge uses separate admin grants to list attempts and download an audited operator copy.
  Buyer download evidence records the first owned-order PDF response. Operator copies leave that
  evidence untouched. Sandbox delivery remains distinguishable from an accepted email delivery.
- A receipt link is shown only when the payment has a verified HTTPS fiscal receipt URL stored.
  The current preview bank adapters do not populate that field. The status check runs on the buyer's
  return and continues to treat an Alfa UAT decline as an observation eligible for later confirmation.

## CUP legal entity profiles on the isolated preview

The [CUP export](https://github.com/Z6v6e6r/ph-admin/pull/252) produces a private test snapshot.
Configure its path as `GIFT_CERTIFICATE_TEST_PROFILE_FILE` for the preview API. Do not mix it
with the old bank credential pairs. For direct fiscalization, also install an identical private
copy as `GIFT_CERTIFICATE_FISCAL_TEST_PROFILE_FILE` for the socket service. Each service needs a
copy readable only by its own runtime user. The socket service accepts an exact snapshot reference
and checks its own file before sending a receipt. Without the matching snapshot, direct receipt
sending is disabled.

Use an isolated, access-controlled preview. Verify each associated bank store, terminal and
cash register in the provider cabinets before exporting the test profiles. Use dedicated test
merchants for each route. For a route through the bank, verify automatic fiscalization uses the
test register. For a direct route, verify automatic fiscalization is off for that test merchant.
CloudKassir uses the same API host for both modes, so its demonstration register and test seller
INN require separate verification. The direct Orange Data endpoint on port 2443 uses its emulator.

Apply migration `0125_gift_certificate_test_fiscal_profiles.sql` only during an approved update
of the isolated database. A payment stores the exact profile reference and receipt route before
bank registration. Keep the original snapshot to reconcile existing test payments. A fresh export
is a new version. Finish or explicitly reconcile in-flight payments and checks before switching
the two services to another snapshot. Existing unbound payments require the legacy preview
configuration. Never start a second payment for a pending first registration.

Check the sale and the receipt separately. A verified bank capture inserts the initial receipt
state atomically with confirmation. For a route through the bank, `WAITING_BANK` must be checked
against the transaction history and the register. For a direct route, `QUEUED` is acceptance by
the provider and `PROCESSED` requires matching fiscal identifiers. The preview polls while the
buyer remains on the return page, and can resume reconciliation for the same order. It has no
background sweep if the buyer closes the tab. After an ambiguous CloudKassir response without a
receipt ID, reconcile in the provider cabinet. Orange Data can be queried by the original payment
UUID. Neither case authorizes resubmission.

The four-way local rehearsal uses synthetic CUP profiles, a disposable PGlite database, and
provider transport doubles. It cannot certify an actual bank terminal or cash register.
