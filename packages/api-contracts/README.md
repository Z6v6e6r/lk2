# API contracts

`openapi.yaml` at the repository root is the non-canonical Cabinet API migration draft. The byte-for-byte source supplied with the workspace is preserved separately under `contracts/imported/cabinet-api/0.2.0/`.

Only the OpenAPI 3.1 contracts under `contracts/openapi/` are canonical. Generated types cover public, user, admin and internal audiences. A published schema does not activate a route. The migration map in `contracts/migration-map.yaml` keeps every imported operation blocked or routed explicitly.

The [game sales pilot](../../docs/adr/0030-preblocked-game-sales.md) is contract-only. Its
[synthetic examples](src/fixtures/game-sales-v1.json) are versioned separately from live orders.
No new operation may be enabled on the strength of an SDK build alone.

Run:

```bash
npm run contracts:lint
npm run contracts:generate
```
