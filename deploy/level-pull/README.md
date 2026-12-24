# Confirmed player level pull

Separate operator package for existing CUP and LK2 installations. No application image, public endpoint, phone search, mapping write, entitlement, participation rule or schema change. Keep the built-in push sender and receiver disabled.

Every five minutes Timeweb reads active local-padel users with a profile and a unique synced Viva client UUID, a sync timestamp and no sync error. The list is rebuilt every run. Only these IDs cross the authenticated channel in batches of up to 100. Missing ratings cause no writes. Missing or revoked links do not erase historical projections. Creating or correcting mappings is a separate identity operation.

CUP reads primary majority snapshots with its installed payload mapper. LK2 records the first event at revision zero and advances by one only for a strictly newer event, preserving the original revision on replay. A competing outbox, nonzero CUP revision, changed hash, stale date, remap or inconsistent ledger requires investigation. Reconcile counters before switching to push.

## Installation contract

Validate the pushed Git tree, installed CUP release and LK2 API digest, backup and isolated restore, idle queues, PostgreSQL ledger and both hosts before enabling. Keep code and configuration root-owned.

- CUP installs entry.py as the only login shell for the locked ph-level user. Keep its home and authorized_keys immutable by the user. Restrict its dedicated key to the Timeweb source IP, no forwarding, no PTY, no user rc, forced command read-level-v1. The local socket admits only the ph-level group. Install reader.py and read.js alongside entry.py under /opt/ph-level. Install ph-level-read.socket and ph-level-read@.service. The reader obtains the active CUP configuration, drops all groups and switches to the dedicated locked ph-level-reader account with nologin before processing input. This reuses the service credential in memory. Code enforces read-only behavior. The credential itself has broader permissions. Only the trusted Timeweb host determines confirmed membership.
- Timeweb installs pull.py, plan.js and receive.js under /opt/ph-level. The root-only directory /etc/ph-level holds the dedicated local key reader, pinned known_hosts, the SSH destination peer and the admitted api-image ID. Install ph-level-pull.service and ph-level-pull.timer. A host lock serializes invocations. The projection worker uses the pinned running API container by ID with a bounded lifetime and a PostgreSQL session lock. It rechecks the original mapping and projection inside each serializable transaction, verifies both readers and the ledger and commits only valid changes. Replays produce no updates.
- Run node --test check.js and python3 -IB check.py locally. Verify units and installed hashes. Test rejected commands, malformed input, unknown identity and the previously accepted pilot through the actual restricted connection. Run python3 -I /opt/ph-level/pull.py dry on Timeweb before starting the timer. Verify unchanged counts, then run one service cycle and verify its journal and persisted records. Enable the timer only after a successful pilot. Observe a scheduled cycle.

## Operations

Monitor the timer and service exit status, last completion, duration, confirmed, missing, invalid, refused, applied and unchanged counts. Investigate nonzero invalid or refused counts, two missed intervals, unmatched players and release drift. No request bodies or identifiers in the journal. Re-admit new binaries and digests before each host upgrade. A long run stops before the next interval. Recheck throughput as coverage grows.

To pause, disable and stop ph-level-pull.timer, allow the active service to finish, then disable and stop ph-level-read.socket. For permanent decommission also revoke the dedicated key. Retain the ledger and audit. After an uncertain commit check projection, event hash and both readers before retrying. Never reset a revision or overwrite player data to resolve a conflict.
