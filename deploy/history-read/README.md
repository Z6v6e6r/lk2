# Private game history lookup

Use only with owner approval for both hosts and the existing database credential. The fixed reader
performs two bounded snapshot finds. The existing credential has broader privileges and stays on
the LK1 host. The request protocol cannot select a database, query, command or field. Timeweb API
is trusted to authenticate the requesting viewer and enforce the provider mapping.

1. Run `node --test deploy/history-read/check.js`. Verify host pins, absence of conflicting names,
   service paths, pinned Mongo driver and the UID of the API. Record the preimage and recovery path.
2. On Timeweb install proxy.py under /opt/ph-history, root-owned. Create a locked ph-history service
   account with nologin. Generate a dedicated Ed25519 key on that host in /etc/ph-history/reader
   accessible only to the service and root. Pin the verified LK1 Ed25519 key in known_hosts there.
3. On LK1 install entry.py (executable), reader.py and read.js under /opt/ph-history, root-owned.
   Use locked ph-history-reader with nologin. Use a separate locked ph-history account with only
   entry.py as its shell and root-owned home and authorized_keys. Restrict its dedicated public key
   with restrict, the Timeweb source IP and forced command read-history-v1. The Unix reader socket
   admits only that group. The launcher drops groups and privileges before processing requests.
4. Verify and start the read socket on LK1, then the proxy socket on Timeweb. Check denied commands,
   malformed input, unknown viewer, real linked pilot, no identifiers in output and restart behavior.
   Enable sockets only after checks pass. Mount /run/ph-history read-only at the same path in API
   only. Verify effective UID 1001, which must be unassigned to local host users, and socket mode 0600.
5. Apply only the reviewed API switch. Verify history, failure logs, latency, readiness and rollback
   digests. To contain, stop the proxy and reader sockets. Revert API/Web to the prior containers
   and disable sockets on rollback. No data migration or database rollback is involved.

## Score sheets

Deploy the bounded Timeweb proxy first, then the LK1 reader and entry point, then the API and Web.
The existing unversioned request returns only status and score. Only the explicit `SCORECARD_V1`
format requests the optional sheet. Both sockets cap responses at 64 KiB. No new key, role, port,
database query on LK1 or mount is needed. Verify old and new requests, invalid formats, unknown
viewers and confirmed participation before switching. To roll back, restore the previous API/Web
first. The updated reader remains compatible with its unversioned requests. Restore the original
scripts in reverse order after checking file hashes. Do not copy secrets into the backup of code.

The four verified participants are matched to the published result roster and each set by member
key. Only short names, numeric levels, one-way photo association keys and set positions travel over
the private channel. The API resolves existing local profile photo deliveries and removes association
keys before responding. Never log the payload. Missing or ambiguous lineups retain the score only.

## Player level pages

The additional `LEVEL_CHANGES_V1` request is limited to one server-resolved viewer UUID and
a validated continuation position or null. It uses the same restricted SSH command, UID,
read-only socket mount and existing database connection on 147. Only the fixed find queries on
`games.player_rating_state` and `games.rating_events` are possible through that request.
The underlying local credential has broader rights and never leaves 147. The LK2 API verifies
the viewer mapping before and after the request and encrypts the continuation for the client.
The client cannot choose a query, tenant, player, collection, operator, page size or projection.

Verify scope and both hosts before enabling. Compare the source DB and active CUP ledger, check
snapshot and explain evidence for first and later pages. Expect the player/time index and no
full-history sort. The extra ID sort is limited to one timestamp when it splits the page.
Run `node --test deploy/history-read/check.js` and the level adapter tests. Preserve exact original
hashes, file ownership and mode. Install reviewed read.js before entry.py, checking old requests
at both steps. No proxy, key, permission, port, user, mount or service restart is needed.
Verify a malformed request is denied, an unknown viewer yields no data and an approved player
matches the source. Never log inputs or replies. Check latency, socket failures and readiness.
After API and Web rollback restore entry.py before read.js with the captured original hashes.
