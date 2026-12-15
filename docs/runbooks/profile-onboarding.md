# LK2 profile completion

The authenticated user API owns onboarding fields locally. Web, Android and iOS
check the session capability `profileOnboarding`, advertised when the server has
the repository. This supports client-first rollout against older servers. The API
always enforces its own command gate independently of any client-provided value.
The native clients use the fixed owner settings transport for PUT, with a random
nonce independent of personal data. After login or session restore,
read `GET /profile/onboarding` in the current tenant. Only the authenticated subject can
fill missing fields with `PUT /profile/onboarding`. A stale step returns
`ONBOARDING_CONFLICT`. Read again to recover a lost response. A repeated command returns
current progress without a second event. The server stores only the estimate, never quiz
answers. The private preliminary level has no authority over CUP or participation.
The offer and data policy continue to use existing login acceptance records.

Keep the destination in the address bar during completion. OAuth uses a single-use,
validated same-tab path. Community bearer invitations require uninterrupted SMS login
and stay in React memory. Reopen the original invite after a full reload of that page.
New user commands require completion, except authentication, support, completion itself
and the explicit recovery and safety operations in `profile-onboarding-routes.ts`.
Read-only access remains subject to each endpoint's normal authorization.

## Deployment and recovery

Before an approved rollout, check the actual migration ledger, backup and rollback,
table size and lock waiters. Confirm there are no pre-existing onboarding columns.
Apply migration 0128 with the migrator before starting updated API or import workers.
The new fields inherit forced tenant RLS. Check runtime SELECT and UPDATE privileges on
the new columns, existing profile display name, email and updated_at, read access to
the CUP projection and insert access to audit and outbox. Validate the NOT VALID
constraint separately in a measured maintenance window. The previous binary can read
the expanded schema. Keep the new columns and receipts through rollback.

Coordinate web and native client upgrades with API activation. Old clients can receive
`409 PROFILE_INCOMPLETE` without a form. Check an existing user, a new user, a stale
command, re-login and the original deep link. Watch `ONBOARDING_UNAVAILABLE`,
`PROFILE_INCOMPLETE`, `ONBOARDING_CONFLICT`, audit action `PROFILE_ONBOARDING_SAVED`
and outbox `profile.onboarding.saved.v1` by correlation ID. Never log field values.
Rollback restores the previous binaries as a set. Old readers can again show old
technical names, and old login writers may replace display names until upgraded.
