# Timeweb amd64 image publication gates

This runbook retains the historical one-time `linux/amd64` probe and interrupted-publication
evidence for application source `35c8312b79cccdd136f2bfd892efbea629b8b919`. That evidence does
not authorize a new release, deployment, VPS provisioning, database access or database mutation.

## Current exact-source publication contract

The default profile has no static source commit or tree. A separately approved normal
publication must run from the exact current `main` commit and use that same commit for
`github.sha`, `github.workflow_sha`, `expected_source_sha` and `expected_workflow_sha`. Its
confirmation is `PUBLISH_TIMEWEB_AMD64_<FIRST_12_SHA_UPPERCASE>`. A Draft PR head, an earlier main
commit, or a reverted publication source is not eligible under that profile.

### Isolated profile metrics release #813

For this release only, use the reviewed current main publisher W with
`expected_workflow_sha=W` and the successful first-attempt full main push CI ID for W
in `content_main_ci_run_id`. Leave `source_ci_run_id` empty. Set `expected_source_sha` to
`96afbe8b4ddf14d88dc378a1e96080853c59fcfe`, the original PR head two commits above
#812 (`85aa5d3f84505f102bb8d63be88a15b0d0a79a01`). The merge includes other changes.
The five images must use tree `a2fe9ffcba5ef2190153ba958830d908e7c6f7d0`.
After merge GitHub can return an empty PR list. Verify the pinned run 52088683073,
suite 140828527309, workflow, branch, merge parents, dependencies and migration tree.
For a separately authorized publication use `PUBLISH_TIMEWEB_PROFILE_813_96AFBE8B4DDF_<W>`
with W replaced by the full publisher SHA. Stop on drift or partial publication.
Verify the V2 pair against W, the run ID and attempt 1 in the frozen publisher checkout.
This exception grants no installation or configuration authority. Remove it once the release
and recovery window close.

### LK2 content recovery on ledger 125

The release owner may select one reviewed source with `content_main_ci_run_id`. Remove this
exception after the recovery decision. It does not authorize dispatch, installation or activation.
Use only the existing manual publisher at the exact reviewed current `main` SHA W, after the
publisher change itself is merged and passes full first-attempt push CI. Supply that push run ID
in `content_main_ci_run_id`, W in `expected_workflow_sha`, and exactly
`23e4d545302c6c70f2ccca12579c2e60516957d7` in `expected_source_sha`. Keep `source_ci_run_id`
empty. First use `source_check_only` with empty confirmation when authorized. For a separately
authorized `publish`, confirmation is `PUBLISH_TIMEWEB_CONTENT_125_23E4D545302C_<W>` with
the complete lowercase W. Check for any existing or partial publication first. Stop on drift,
missing objects, unverified CI, changed inputs or any partial result. Do not retry a partial push.

The trusted main checkout verifies both CI histories independently, including PR #751 run
`48962812254`, its base #738, application tree `46fd7cc1baaec4f9cc2c43918da09b57635dde1d`,
common predecessor `7976243a38c21951af6ae465aae58b14298063b2`, identical 125-file migration
tree, lock and Dockerfiles. The application still passes the clean source-quality job. The
five Git build contexts, labels, tags, SBOM and provenance refer to the application. The run,
artifact head and manifest publication refer to W. Verify the canonical pair on the reviewed
W checkout with the exact workflow, run, attempt and base lock. The ordinary main CI verifier,
standard delivery, reconciliation and installation controllers do not acquire this exception.

Do not publish to solve a data problem. Before production use, establish source tenant ownership,
all station mappings, price evidence, the API-only configuration contract, independent restore,
callback continuity and an approved controller accepting this exact package. A missing tenant key
must never be treated as a wildcard. Keep the roster writer off and preserve Worker and Realtime.

The publication workflow reads the live default-branch ref, resolves the application tree from the
exact checked-out source with Git and rejects a publication artifact, image record, source tree,
immutable tag or final
`release-manifest.gitCommit`/`gitTree` pair that does not resolve to the approved source. Historical
run `32625879321` and its digests are not fresh evidence for this contract.

Run `33011023879` attempt 1 is a failed partial publication for exact source/workflow
`5a7d3c14c8c413f7243da9772b00b5ded6cdf81b`. All five unique tags reached GHCR, but the former
inline provenance matcher rejected BuildKit v0.32.2's canonical combined material PURL
`pkg:docker/<normalized-package>@<locked-tag>?digest=sha256:<locked-index>&platform=linux%2Famd64`.
The run has no complete publication artifact and no same-run canonical V2 artifact. It must never be
rerun, reconciled, retagged, deleted, copied into another release identity or used by deployment.
Its partial tags and digests remain immutable non-authorizing incident evidence.

The normal release-evidence sequence is:

1. Dispatch `publish-timeweb-amd64-images.yaml` with the exact inputs above and retain its complete
   five-image publication artifact and same-run canonical artifact.
2. Verify that the one publication run succeeded only after all five publish, digest, platform,
   provenance, SBOM, internal manifest, canonical manifest, checksum and artifact-upload gates.

No reconciliation run ID, later workflow artifact or second manual dispatch is part of this normal
path. The artifacts are evidence only; they do not authorize deployment.

The publication run keeps two artifact classes deliberately separate:

- `timeweb-amd64-publication-<run-id>-1` is the internal, detailed custody artifact containing
  `timeweb-amd64-publication-manifest.json`, registry records and attestation evidence;
- `timeweb-amd64-canonical-release-<source-sha>-<run-id>-1` is the canonical artifact and contains
  exactly `release-manifest.json` and `release-manifest.sha256`.

The current canonical JSON contract is an explicit incompatible transition to
`PHUB_TIMEWEB_RELEASE_MANIFEST_V2`:

- `repository`, `gitCommit`, literal `gitTree` and `platform` identify `Z6v6e6r/lk2`, the exact
  selected application commit and resolved tree, and `linux/amd64`;
- `publication` binds the manifest to the publication workflow path, exact workflow SHA, same run ID
  and first run attempt;
- `baseLock` binds the raw SHA-256 and `PHUB_TIMEWEB_BASE_IMAGES_V2` marker from
  `deploy/timeweb/base-images.lock.json`, while `baseImages` carries the exact three logical base
  identities derived from that same lock;
- `images` is an array containing exactly one entry for each of `web`, `api`, `worker`, `realtime`
  and `migrator`; every entry carries its immutable root/index digest, immutable runtime digest,
  repository, architecture, source revision and per-image `provenance`, `sbom` and `publication`
  assertions;
- `release-manifest.sha256` contains the SHA-256 custody checksum for the exact manifest bytes.

The shared production contract code resolves the Git tree, copies only complete five-image
publication evidence into the canonical manifest and immediately validates the exact JSON and
sidecar that will be uploaded. Same-run validation also supplies the expected workflow SHA, run ID
and run attempt. Missing or duplicate components, mutable-only references, missing digests,
incorrect platform or source identity, missing provenance/SBOM subjects, base-lock or base-identity
drift, altered bytes or sidecar filename all fail closed.

Publication and optional reconciliation use the same semantic provenance-material verifier. It
normalizes only the explicitly reviewed Docker package aliases (`node`/`docker.io/library/node`,
`nginx`/`docker.io/library/nginx`, and `docker/buildkit-syft-scanner` with or without the
`docker.io/` prefix), then requires the locked version, digest qualifier, `linux/amd64` platform,
matching statement digest object, exact source material, exact Dockerfile, exact builder attempt and
the complete service closure. Tag-only, digest-only, malformed, double-encoded, duplicate, unknown,
substituted or extra material forms fail closed. Diagnostic records always keep
`authorizesPublication=false` and `authorizesDeploy=false`.

Pull-request CI also builds no-push OCI outputs for `web` and `api` with Buildx v0.36.1, BuildKit
v0.32.2 and the locked scanner. It extracts the actual max-mode provenance and runs that same
verifier at the exact PR head. The probe has `contents: read`, no GHCR login, no package write,
publication tag, environment approval, host port or long-lived builder, and uploads only sanitized
non-authorizing material diagnostics. It supplements rather than replaces the existing five
exact-head no-push AMD64 image builds.

Historical `PHUB_TIMEWEB_RELEASE_MANIFEST_V1` artifacts remain readable through the legacy schema
for audit compatibility. They keep their two reconciliation run IDs and do not acquire a fabricated
tree or publication identity. V1 cannot satisfy V2 same-publication-run validation. Probe,
push-receipt, internal publication and recovery reconciliation manifests retain their own numeric
`schemaVersion: 1` evidence kinds; they are not alternate deploy-facing release-manifest formats.

`reconcile-timeweb-amd64-publication.yaml` remains a separately authorized, optional read-only
recovery/read-back workflow. It checks out the historical publication source into a separate path,
validates that source's lock and Dockerfiles, and compares their raw lock checksum and identities to
the original publication artifact. A later main lock cannot redefine historical custody. If the
same-run canonical pair exists, reconciliation only revalidates it. Otherwise it may emit only
`PHUB_TIMEWEB_RECONCILIATION_EVIDENCE_V1`, with all authority flags false and `notCanonical: true`.

## Historical appendix: superseded non-publishing BuildKit attestation probe

The earlier probe for application source
`35c8312b79cccdd136f2bfd892efbea629b8b919` produced non-authorizing local OCI evidence only. Its
workflow has been removed from the active GitHub Actions set, so it cannot be dispatched to mint new
evidence for the superseded source. The original implementation and retained artifacts remain in Git
and Actions history for audit purposes; neither can satisfy the current exact-main publication or
deployment gates.

## Current Gate 1: immutable image publication

After a separate publication approval is recorded, run
`.github/workflows/publish-timeweb-amd64-images.yaml` from the exact reviewed `main` SHA with the
`publish` operation and its exact confirmation input. The publication workflow creates five unique,
non-`latest` image tags and verifies their registry digests, `linux/amd64` runtime manifests,
attestation-manifest runtime subjects, provenance and SBOM statement subjects, and the exact
source/base-index/scanner material set before producing a complete non-authorizing digest manifest.
The registry validator intentionally keeps the stricter non-empty runtime subjects on the
statements; the probe's storage-bound empty-subject exception does not authorize publication.
Immediately after a push, GHCR may expose the exact root index before every linked attestation
descriptor is readable. The custody reader therefore retries only bounded, exact digest-addressed
reads (five attempts with exponential delays) and emits `PHUB_GHCR_CUSTODY_READ`,
`PHUB_GHCR_CUSTODY_RETRY`, `PHUB_GHCR_CUSTODY_PASSED`, or a fail-closed
`PHUB_GHCR_CUSTODY_EXHAUSTED` stage marker. Each retry hashes the temporary response against the
expected root, attestation, statement, or runtime digest before atomically preserving it. A retry
never falls back to a tag, a different digest, or an unbounded wait.

Before registry login, the pinned BuildKit readiness helper gives each `inspect --bootstrap`
command at most 15 seconds, including the cold image pull and container startup. It permits at
most five attempts within a 79-second total budget, with one-second retry delays and TERM-to-KILL
cleanup after one second. A TERM-ignoring command can take up to one additional second for KILL
cleanup beyond the deadline. Only cold observations without version metadata are retryable. A
nonzero inspect exit after version metadata still fails immediately; version/image mismatch,
duplicate or absent containers, and a non-running final container also fail closed. Readiness
requires a successful command and the exact pinned version/image on one running container.

Production bases are controlled only by `deploy/timeweb/base-images.lock.json`. The five production
Dockerfiles contain fully qualified tag-plus-index-digest projections of the lock. Before GHCR
login, the reusable verifier strictly rejects duplicate JSON keys, validates every Dockerfile stage,
and reads the locked public Docker Hub indexes, runnable AMD64 child manifests and configs by digest.
The annotation tags are human context only: tag movement neither fails immutable validation nor
authorizes a replacement digest.

A partial registry inventory or missing final manifest is `NO-GO` for deployment. Do not retry the
same publication request blindly. Run `33011023879` is permanently non-repeatable and
non-reconcilable; any future publication requires a different exact-current-main identity and a
separate explicit authorization after the source fix is merged and its exact-head CI is green.

## Current Gate 2: optional read-only reconciliation

If a successful publication push needs independent recovery or read-back, do not dispatch the
publication workflow again. After a separate reconciliation approval, run
`.github/workflows/reconcile-timeweb-amd64-publication.yaml` from exact reviewed `main` with:

- `expected_workflow_sha`: the exact reviewed `main` SHA containing the reconciliation workflow;
- `expected_source_sha`: the exact source SHA recorded by the successful publication run;
- `publication_run_id`: the exact successful first-attempt publication run to read back;
- `publication_workflow_sha`: the exact `main` SHA that executed that publication run;
- `confirmation`: `RECONCILE_TIMEWEB_AMD64_PUBLICATION`.

The workflow is read-only (`contents: read`, `actions: read`, `packages: read`). It first binds those
inputs to the successful first-attempt publication run and immutable publication artifact, then
uses the source commit's own lock and Dockerfiles while validating the five index digests, root
indexes, runtime descriptors, linked attestation manifests, statement blob hashes, runtime
subjects, provenance/SBOM, source tree, original builder URL, reviewed base/scanner materials and
runtime image shape. It cannot recreate missing canonical evidence.

Any tag/digest mismatch, missing linked descriptor, material mismatch, runtime probe failure or
retry exhaustion is `NO-GO`. The reconciliation workflow does not build, push, overwrite, delete,
deploy, access VPS hosts, or connect to PostgreSQL.

Historical failed or incomplete runs are retained only in Git and Actions history. A run that is
not completed successfully on attempt one, lacks the exact original publication artifact, or has
fewer than five complete images cannot enter reconciliation or satisfy canonical V2.

## Current Gate 3: staging deployment

Publication evidence never authorizes deployment. Transfer of runtime secrets, database bootstrap,
migration, routing changes, application activation and Jetson retirement remain separate approvals
with their own backup, rollback and post-deploy checks.

## November 15 registry redirect incident

Publication `43697184813` from `92b3d7c222cdc644f7f1b184cb05fe81305262a1` stopped before Web GHCR
login at `registry_redirect`. It is incomplete and non-authorizing; retain its sibling image outputs
as incident evidence. Never rerun, reconcile, combine or deploy this run. A new reviewed source,
first-attempt current-main CI and separate explicit publication approval are required.

The failed host was not retained. Current independent reads from the workstation and VPS returned
the documented CloudFront endpoint, so the fix does not add a guessed CDN host. Config redirects
must be HTTPS/default port, contain no userinfo/fragment, and bind their path to the requested digest.
Only 302/307 and final exact-URL 200 are accepted. A structurally valid unapproved-host response can
make at most three total GETs to the same fixed Docker Hub blob URL (initial plus two retries),
with at most two 250 ms delays; each request retains its existing 20-second timeout. The
unapproved host is never requested. Exhaustion logs only a validated hostname and fixed reason,
never the signed URL/query or token. The CDN request still carries no registry auth, refuses a second
hop, and retains the existing timeout, byte cap and locked SHA-256/content proof.

### Observed S3 config redirect

Publication `43737178954` from `758299d5a1835785f806613de1b7a8f58a8e6b12` stopped before Realtime
and migrator registry login with `registry_redirect_host`. Web, API and Worker published, but no
canonical manifest was produced. This partial run remains non-authorizing and must not be rerun,
reconciled, mixed with another run or deployed.

Docker Hub returned `docker-images-prod.s3.dualstack.us-east-1.amazonaws.com` for the existing
locked config path. The reader accepts exactly that hostname and `production.cloudfront.docker.com`.
The S3 endpoint was observed in the failed registry flow; it is not inferred from a wildcard or
claimed to be present in Docker's current firewall allowlist. Distribution documents
[pre-signed S3 blob redirects and dual-stack support](https://github.com/distribution/distribution/blob/main/docs/content/storage-drivers/s3.md).
The digest-derived path, HTTPS/default port, credential-free single hop, final exact-URL 200,
20-second timeout, byte limits and SHA-256 proof are unchanged. Alternate buckets, regions,
subdomains and suffix hosts remain rejected. A new publication requires a new reviewed source and
its own successful current-main CI; the old partial outputs stay isolated.

The first PR #659 CI run (`43739391426`) finished 941 suites (930 passed, 11 skipped), with no failures,
but its 720-second watchdog fired before the final coverage/reporting completed. The suite ledger
closed at approximately 741 seconds; the process was terminated after the 30-second grace period.
The owning CI step now allows 800 seconds inside a 15-minute Actions limit, retaining 70 seconds
for bounded finalization. Test selection, coverage thresholds and the 30-second kill grace remain
unchanged. A new exact-head CI run must produce its own complete final result.

### Manual predecessor on production ledger 125

The offline profile in `scripts/timeweb-content-125.js` prepares API and Web only for
262717 / 8886471. It never connects to Docker or authorizes execution. Use the reviewed publisher
checkout for both archive validators. The earlier #750 main CI and #738 app CI cannot authorize #751.
Retain rollback artifact 15308650138 from run 46256408921/1 and all five digest pairs.
For each installed service verify the child OCI manifest bytes and its config digest against
the running image ID. Keep Worker and Realtime unchanged and the migrator absent.

An authorized operator must independently sign the exact JSON tuple of LK2_CONTENT_125_V1,
application SHA, target, rollback images and candidate images (Ed25519, native Buffer JSON encoding)
within 120 seconds of preflight. Load the enrolled public key from independent root-owned custody,
never from the packet. Acquire CI runs and inventories directly from authenticated GitHub and
verify the independent restore receipt, run ID, validity and artifact hash before signing.
Protect the full inspect snapshots and all referenced files, env, secret versions, mount sources,
network aliases and port bindings in operator custody. Supply independent restore proof tied to
the backup digest and ledger. Keep secrets and raw inspect objects outside logs and Git.
The renderer supports explicit fixed ports and bind mounts on phub-timeweb-beta. Any unsupported
mount, dynamic binding or drift stops the transition. Do not invent Compose labels or a baseline.

Before each intent verify durable callback intake throughout downtime, reconciliation of started
operations, queue consumers, oldest pending age against the approved budget, probe health and
the database ledger. Zero queues alone cannot establish continuity. With separate authority and a
trusted host executor, retain each stopped original by ID, rename it, and create its replacement
with the protected request. Verify private API readiness and image ID before Web, then HTTPS,
discovery DISABLED and unchanged services. Observe the production monitoring policy for 900 seconds.
On failure reconcile actual IDs first. Reverse Web then API using retained originals, their original
names, config, network and mounts. Verify callbacks, queue delivery, digests and ledger again.
Unknown identity or failed recovery requires manual reconciliation. Never repeat an ambiguous action.
The rehearsal calls the shared transition state machine with synthetic observations. It provides
no host executor, production receipt, image publication, migration or activation permission.
