# LK1 GAME owner on the private command bridge

This is a closed candidate for explicitly transferred games only. LK1 remains the booking and Viva executor. The API and worker use the existing roster transaction and immutable decision/checkout journal. Never transfer a MIRROR, alias, or unresolved game with this package. The package does not change domain ownership, copy a production database or issue invitations.

## Configuration

The GAME operator supplies the same PADLHUB_LEGACY_ROSTER_WRITER_SCOPE JSON to LK1, API and worker. Omit it on an unassigned installation. Validate the existing integration token, actor verifier, private route and the deployed builds independently. Do not select any game without an approved handoff, an exact tenant key, a verified mapping, DISABLED mirror state and an unambiguous owner. Both UUID and external key are required. The numeric range must come from the original LK1 record. Use two nulls for no range.

```json
{
  "tenantId": "11111111-1111-4111-8111-111111111111",
  "tenantKey": "test",
  "handoffId": "synthetic-handoff-only",
  "policyRevision": 1,
  "games": [
    {
      "legacyId": "test-game",
      "canonicalId": "22222222-2222-4222-8222-222222222222",
      "minLevel": 3,
      "maxLevel": 4
    }
  ]
}
```

The authenticated bridge reads READ_OWN_GAME_ADMISSION for the mapped actor. Only the server evaluates D04. Its HMAC binds the original command, actor, idempotency key, policy, source and locked game revisions. A mismatch or a receipt older than ten seconds stops admission. A new queue request needs its own evaluation. Only a locked accepted D04 entry of the same handoff can advance with its original decision. A personal invitation must have its own active organizer-issued grant. Private access is independently required.

Only SPLIT_CHECKOUT claims a seat for dispatch. Read MY_ROSTER after a lost response. Preserve the original operation, including BOUND and CONFIRM_PAYMENT, and never retry an unknown payment. Stop new admission at LK1 first. Keep both owner configurations, accepted queues and unresolved seats under custody through recovery. Never remove the scope as a stop switch. Verify API and worker parity before enabling traffic or rolling back. Review this setting with the GAME operator at each handoff and retire it only after terminal reconciliation.

## Local checks

With the existing synthetic PostgreSQL fixture and GAME_ELIGIBILITY_TEST_DATABASE_URL, run the legacy-game-admission-postgres, legacy-game-roster-bridge and game-eligibility-promotion tests. No production authorization follows from a passing test.
