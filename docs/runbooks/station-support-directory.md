# Station chat bindings

The API reads the existing integration map for the authenticated tenant. The dedicated
directory uses external_system `CUP`, entity_type `support_station`, location UUID as
internal_id and exact canonical CUP station key as external_id. Only synced entries
without an error can route messages. Migration 0042 already provides one-to-one
uniqueness. The server resolves the connector at CUP. Never use a display name as a key.

Before activation, independently verify each target against the published location,
station administrator scope and connector. Keep the approved directory outside Git.
Check both directions and apply the full tenant set atomically through a separately
authorized data operation. There is no import, migration or write on application startup.
Every enabled tenant must have its directory populated before switching API versions.
Legacy game mappings alone no longer enable station chat. An empty directory, including
deletion of its last entry, never restores legacy routing. Never reassign a CUP key to a
different location. Disable station support before rollback, retain bindings and dialogue
history, and verify paired CUP compatibility before re-enabling.
