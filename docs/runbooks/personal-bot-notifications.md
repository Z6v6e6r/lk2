# Personal notifications in MAX and Telegram

The LK2 notifications owner manages this optional worker transport. It is off without a dedicated credential file. Before activation, integrate and verify the hardened LK2 and CUP bot return flow (ECP #180, LK2 #814), including single-use browser proof, expiry, fallback code and replay tests. Check that the login bot for each provider is the approved sender. Reassess the gate before adding another tenant or environment.

## Consent

A session may enable each provider separately only for its own unique active binding established through verified bot login. The UI never supplies a recipient. Login alone does not subscribe. Consent is pinned to the provider mapping and subject. Ambiguous identities suppress delivery. A replacement needs new consent. The subject stays inside the server boundary. The update, command key digest, audit and outbox write commit together. Retrying an old key returns current state without reverting later changes.

Only new, unread, undismissed inbox events from the last 15 minutes are eligible. The sender checks in-app category exclusions and the category's push quiet hours. Push subscription is independent. A private alert contains a fixed link to the LK2 inbox without event content or session credentials. No backfill or welcome message is sent. The 60-second readiness window indicates worker presence, not a provider receipt.

## Deployment prerequisites

1. Rehearse migration 0145 on disposable PostgreSQL after integrating the 0144 profile migration (LK2 #815). Verify backup and restore, empty target names, transaction timeouts, correct database ownership and ledger reapply without repeating DDL. The migrator needs CREATE in notifications and REFERENCES on identity.tenants(id) and identity.users(tenant_id,id). Use the existing separate role review for any missing privilege.
2. Check forced RLS and tenant policies on all four tables with a non-owner role. Require cross-tenant read/write denial. Verify the following minimum privileges on the new tables. No PUBLIC, DELETE or grant option. The worker also needs its existing scoped reads and permission to take FOR SHARE locks on identity mappings and FOR UPDATE locks on the single recipient in identity.users. Stop if unavailable. The migration itself grants no permissions.

| Table in notifications | API                    | Worker                 |
| ---------------------- | ---------------------- | ---------------------- |
| bot_senders            | SELECT                 | SELECT, INSERT, UPDATE |
| bot_subscriptions      | SELECT, INSERT, UPDATE | SELECT, row locking    |
| bot_commands           | SELECT, INSERT         | none                   |
| bot_dispatches         | none                   | SELECT, INSERT, UPDATE |

Where API and worker both use the same non-owner role `phub_runtime`, database enforcement is the union of those permissions. Either process could access the other process’s tables within its tenant. This exception requires explicit acceptance. After confirming the exact 149-entry ledger, run `deploy/postgresql/bot-notifications-role.sql` as the owner in a separate transaction with a two-second lock timeout and a 30-second statement timeout. It grants SELECT and INSERT on all four tables and UPDATE on all except bot_commands. Check effective privileges, forced RLS and tenant denial using that role on the restored copy before applying. Retain the ACL on application rollback pending separate review.

3. Release the compatible API before Web. Confirm both channels unavailable while the worker is off. Keep the existing inbox operational during rollout. Confirm that a worker without bot configuration makes no bot calls.
4. Only under separate live authorization, attest the production tenant and each provider account. Supply a worker-only private JSON file via BOT_NOTIFICATIONS_CREDENTIAL_FILE containing tenantId and the approved MAX and/or TELEGRAM tokens. Use an absolute path, worker ownership, mode 0600 and no links. Pin BOT_NOTIFICATIONS_TENANT_ID independently. For each enabled provider set BOT_NOTIFICATIONS_MAX_SHA256 or BOT_NOTIFICATIONS_TELEGRAM_SHA256 to the lowercase SHA-256 digest of the UTF-8 fields production, tenant UUID, uppercase provider and token separated by single line feeds without a trailing newline. Derive pins from the approved secret version privately, without logging values or passing them as command-line arguments. Only production is supported. Never bypass TLS verification.

   For the production worker mount only `/etc/phub/timeweb-beta-bots/bot-notifications.json` read-only at `/run/phub/bot-notifications.json` (uid 1001, 0600, root-owned private parent on the host). MAX also requires the public CUP trust anchor mounted read-only at `/run/phub/max-bot-root.pem`. Supply the exact original bytes. The worker verifies the pinned file digest and restricts this authority to a fresh TLS connection to `platform-api2.max.ru`. Verify the official bot account with the same trust anchor before enabling. Never install it as a process-wide or system-wide CA. A change to this trust root needs a new reviewed pin. Preserve the FCM mount. Attest the active CUP service revision, both bot accounts, the independent pin set and file identity privately before launch. Recheck CUP credentials and mounted file after launch. A missing provider or version mismatch blocks activation. For rotation stop dispatch, wait for readiness to expire, then repeat attestation and replace the file and pins as one version. Roll back using the retained previous worker and its exact mounts. The historical staging Compose profile is ineligible for these production credentials.

5. Under separate provider authorization, verify both channels with designated test accounts, a fresh inbox event, a disabled channel, quiet hours and revocation. Check notification delivery counts and provider receipts independently of HTTP status.

## Recovery

The worker commits a unique reservation per tenant, inbox item and provider before dispatch. It rechecks consent and binding under row locks held through a bounded four-second call. Revocation waits for a started send. A provider may still deliver a previously submitted request. A crash before reservation commit is retryable. After commit, missing results become UNKNOWN on a later heartbeat after two minutes. This deliberately accepts possible missed alerts to prevent duplicates. Inspect UNKNOWN and REJECTED counts in notifications.bot_dispatches and notifications.bot.dispatches metrics by provider and outcome. Never replay ambiguous writes. Three consecutive provider failures pause that sender for 90 seconds.

Stop the sender before rollback and allow readiness to expire. Revert Web and API if necessary. Retain the additive tables and all consent and delivery evidence. No destructive rollback or automatic key rotation.
