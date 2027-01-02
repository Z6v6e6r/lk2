# Standard Timeweb Web delivery (disabled until enrollment)

This route uses the existing `publish-timeweb-amd64-images.yaml`, canonical V2 manifest and
Timeweb Compose. It does not activate itself. The infrastructure PR is CRITICAL and requires the
existing full checks plus independent security/release review. Changes to this runbook or
AGENTS.md do not authorize the current session to merge, publish, deploy or alter settings.

## Before and after

Before: task/Draft -> optional integration interpreted as a mandatory batch -> separately approved
merge -> full main CI -> separately dispatched publication with repeated source quality -> separate
host stages. The old production workflow demands retired FULL_LIVE_HOME and is not usable here.

After enrollment: independent ready PR -> native guarded merge/auto-merge under standing owner
scope -> full integrated main CI -> installed trusted controller -> existing immutable publisher
(reuse exact main checks) -> published Web image startup check -> Web-only Compose up -> request
observation -> durable receipt and product feedback. No unrelated integration batch, per-stage
approval, repeated source-quality run or PR Docker rebuild for presentation work.

The machine profile name `leaf-web` stays stable. It now covers JSX copy in seven existing render
surfaces, including the named ProfileSubscriptions function in ProfilePage. Literal JSX title/ARIA
copy is allowed; executable expressions, imports, links, command handlers, price and entitlement
logic remain exact. Small layout changes use `presentation-*` classes added only to enumerated
metadata/decorative nodes. Their standalone CSS rules allow bounded gap/padding/radius and a literal
background color. Global/complex CSS and unknown surfaces take full checks. This deliberately small
syntax rule is not a general proof of UI safety. Render/accessibility checks remain part of the
feature owner's work. No product UI is changed by this infrastructure task.

## Standard scope and custody

- Repository: Z6v6e6r/lk2; trusted source is exact successful first-attempt main push CI, with the
  stable pr-gate and both static and integration-quality jobs successful. The publisher still
  independently checks exact current main before building. PR-head CI is never reusable main proof.
- Target: existing Timeweb beta Compose project and network from target.json. The enrolled
  controller runs on that host against the fixed local Docker socket. The delivery workflow never
  addresses the host directly: it joins the operator tailnet, sends one token and one numeric run id
  over stdin to a forced SSH entry, and that entry may only invoke the fixed launcher, which accepts
  nothing but the run id. No arbitrary SSH host, shell command or target is accepted. API must
  already be healthy; Realtime may remain absent, or must retain its existing healthy identity. The
  migrator never runs. A worker may run or not: Compose keeps it behind its own profile while the
  renderer always declares it, so presence is the baseline's business. A running worker must however
  use exactly the declared `WORKER_IMAGE_DIGEST`, and its identity (container id, image, restart
  count and start time) is asserted at preflight, in every observation round, and after activation
  or rollback, so it cannot appear, disappear or restart while a release is delivered; the receipt
  records it as unchanged backend.
- Pilot components: Web presentation and the bounded tuning of the already-installed safe-Web
  modules listed in `scripts/safe-web-boundary.js`. Presentation is proven copy/ARIA/bounded styling;
  safe-Web is proven structurally: its syntax is frozen and only literal values may change, with
  dependencies restricted to allowlisted modules and, for `apps/web/src/App.tsx`, only literals
  inside the named attachment-upload command functions. Everything else — general SAFE backend
  logic, API/SDK, contracts, migrations, auth, payment, deployment files — retains its relevant full
  tests and the critical/manual component release route until separately enrolled. A tier, a path or
  a PR label alone never widens the pilot component set.
- Risk is the complete no-renames diff from each of installed API, installed previous Web and
  enrolled controller source to candidate. A later safe PR cannot conceal accumulated critical,
  shared, deployment, auth, payment or migration changes. Installed release IDs come from running
  container labels and immutable refs; baseline release.env is root-owned and matched to API and
  Realtime. Rewritten ancestry, a dirty controller or unexpected paths stop the route.
- The publisher builds all five images once because the existing manifest requires one-source
  five-image custody. This first pilot makes no mixed-manifest or digest-reuse redesign. Only the
  candidate Web digest is installed. The receipt identifies the unchanged backend source/digests
  separately; it never claims the candidate's unused backend images are running.
- Compatibility: cumulative source checks keep backend, SDK, contracts, build/runtime inputs and
  flags unchanged; existing API/ref/container identity and readiness are verified before and after.
  No live provider transaction, migration, secret provisioning, API/Realtime/Worker restart, ingress
  activation or runtime flag mutation is a stage of this Web route.

### Delivery classes and their owner

| Class                     | Source of proof                                                                                                         | Owner                           | Review condition                                                                   |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------- | ------------------------------- | ---------------------------------------------------------------------------------- |
| Presentation              | `scripts/presentation-boundary.js`: literal JSX copy/`aria-label`/`title`, bounded `presentation-*` styling             | enrolled owner (`config.owner`) | re-review when a surface is added or the syntactic rule changes                    |
| Safe Web (bounded tuning) | `scripts/safe-web-boundary.js`: syntax frozen, only literal values may change, dependencies only to allowlisted modules | enrolled owner (`config.owner`) | re-review at least every 90 days, and on every allowlist entry or invariant change |

The safe-Web class is structural rather than a capability denylist:

- the printed syntax tree with literal values replaced by placeholders must be identical; a new
  statement, call, property, helper, alias, control-flow branch or API use changes it and fails
  closed, so an added capability cannot ride along with a "tuning" change;
- an existing dependency declaration may only be edited in place, and only when its resolved target
  is an allowlisted module; adding or removing a declaration fails closed. A new dependency, SDK
  entry or network client therefore keeps the full contour;
- in `apps/web/src/App.tsx` only literals inside `handleAttachChatFiles` and `uploadChatAttachment`
  may change. That path does call the API gateway (`issueConversationMediaUpload`,
  `finalizeConversationMediaUpload`); it is an explicit, named, owner-reviewed entry, and every other
  part of the shell is compared;
- a module that is absent at the installed baseline is a first landing: new modules keep the
  critical/manual component release route;
- a range that ships no runtime code (documentation only, or only test files of an allowlisted
  module) is not a Web release and never starts a publication.

What the class does not prove, and what a review must therefore still check:

- a changed literal value is trusted by construction, and literal values can be security-relevant:
  the declared upload content type, the decode and pixel budgets, the encode quality, a selector or a
  call target that a later revision introduces. The media API re-validates the content type, but the
  constant itself is a review responsibility;
- whitespace and comments are not compared, so a directive such as `@ts-nocheck` can ride along with
  a legitimate literal change. It cannot add runtime code, and the mandatory typecheck still runs;
- literals are neutralised by value, not by position, so once a revision introduces a literal-driven
  call target, MIME type or element tag into an allowlisted module, later deliveries can retarget it
  without a structural signal. Introducing such a literal is an invariant change and needs explicit
  re-review;
- a module's existing capabilities are not re-argued on every delivery. Adding an allowlist entry or relaxing an invariant is a reviewable
  change of `scripts/safe-web-boundary.js`; both it and a removal or hardening reach the operator only
  through a new critical review and enrollment of the controller source (`controllerSha`). The full Web
  quality contour stays mandatory for both classes, and the entire main-push CI must still pass before
  the controller publishes anything.

## Standard invocation diagnostics

After trusted source, Git metadata and dependency path checks, the standard controller creates a
separate `0700` directory `/opt/phub/timeweb-beta/standard/attempts` and a unique `0600` invocation
receipt (`PHUB_STANDARD_DELIVERY_DIAGNOSTIC_V1`). It pins source CI and executing controller SHA;
candidate SHA and publication run are added when known. `STARTED` records the current stage and is
never success evidence. Controlled failure codes, bounded failure history, command exit status and
allowlisted signals identify failure and recovery stages without retaining error text, stacks,
arguments, environment, stdout or stderr. Early untrusted-path failures have no durable receipt.

The existing Actions job logs a diagnostic ID and SHA-256 only after file fsync, directory fsync and
readback. That job log binds the unique invocation to its outer workflow run; the existing two-line
SSH transport is unchanged. Reconciliation reads the exact root-only file by ID and checks the
logged checksum. `diagnostic=unavailable` makes no readback claim. A persistence failure during
rollout never triggers an extra rollback. Initial or terminal diagnostic failure reports
`unavailable`; canonical delivery success and its lock release remain unchanged. The canonical
rollout receipt remains separate evidence. These files are not automatically deleted.
Changing this source requires reviewed enrollment before a future authorized attempt; it neither
repairs an old missing diagnostic nor authorizes a retry, publication, enrollment or live rollout.

## One-time owner activation checklist

Complete this as one bounded activation decision after this infrastructure PR's checks/reviews.
These steps are intentionally not executed by the implementation task.

1. Merge the reviewed infrastructure PR under existing rules. Establish a canonical, healthy
   installed baseline from that reviewed source through the current critical Timeweb procedure;
   retain its root-only release.env, API/Web release labels, runtime identity, backup/restore and
   existing monitoring. Enrollment must not invent a baseline or waive accumulated critical code.
2. Install a dedicated root-owned, full-history clone (never `--depth`) at
   `/opt/phub/timeweb-beta/standard/source`, detached at that exact reviewed source: the controller
   needs `git merge-base --is-ancestor` between the installed baseline and the candidate. Install its pinned npm dependencies with `npm ci --ignore-scripts`
   during enrollment (never from candidate code during a run); this requires npm on the host
   alongside `/usr/bin/node`. Require root ownership and no
   group/world write for controller, dependencies, Git metadata and all parent paths. Keep the
   controller checkout unchanged; updates to it require a new critical review and enrollment.
   Install `deploy/timeweb/run-standard-delivery.sh` as root-owned 0755
   `/usr/local/sbin/phub-standard-delivery`. Required fixed commands are `/usr/bin/node` (22), git,
   Docker, gh and unzip. Enroll the existing root Docker read credential for immutable GHCR pulls.
   Configure `/etc/phub/timeweb-beta-standard-delivery.json` (root:root 0600) from the example with
   enabled=true, named owner and exact controllerSha. This config is standing authority. It lives
   **outside** `/etc/phub/timeweb-beta` on purpose: the critical runtime-secret provisioner requires
   that directory to contain exactly its four service env files plus `.release-identity.json`, so any
   extra entry there — including this config — would stop every future critical release with
   `target_file_set`. A legacy `standard-delivery.json` at the old inside path **must be removed from
   `/etc/phub/timeweb-beta`** before the next critical provision, and the post-condition is that the
   directory holds exactly `api.env`, `worker.env`, `realtime.env`, `migrator.env` and
   `.release-identity.json` (root:root, directory 0700, files 0600). The one intended transient extra
   entry there is the short-lived `github-release-reader.token`, which the critical procedure moves
   out before provisioning and removes afterwards.
3. Enroll the SSH operator transport instead of any privileged runner, in this order, before any
   key is installed. Create an unprivileged account named `phub-operator` (never the distro
   `operator` group) with no Docker group and no general sudo. Install
   `deploy/timeweb/operator-entry.sh` — reviewed verbatim in this repository — as root-owned 0755
   `/home/phub-operator/bin/operator-entry`, with its directory root-owned and traversable (`0755`),
   and then set that file as the account's login shell. A forced `authorized_keys` command alone is
   not enough: sshd still starts the account's login shell (with `-c`), so a `nologin` shell would
   refuse the delivery, and any shell would be a real shell. With the entry as the login shell every
   connection — with or without a forced command, and with any requested remote command — ends in the
   entry, which ignores arguments and reads only stdin. Set the shell with `usermod -s` (or `vipw`);
   `chsh` refuses a shell that is not listed in `/etc/shells`, and this one is not. Confirm the sshd
   PAM stack does not load `pam_shells` (stock Ubuntu does not), otherwise the login shell must be
   listed there too. Only then add the `authorized_keys` entry, as defence in depth, with
   `command="/home/phub-operator/bin/operator-entry",no-pty,no-port-forwarding,no-agent-forwarding,no-X11-forwarding,no-user-rc`.
   The entry reads the token and the run id as two stdin lines. It accepts the token as any printable
   non-space byte string (an assumed alphabet rejected real GitHub tokens) and rejects whitespace or
   control bytes with their byte codes; the run id must be decimal. It then exports `GH_TOKEN`
   and `PHUB_SOURCE_CI_RUN_ID` and `exec`s
   `sudo -n --preserve-env=GH_TOKEN,PHUB_SOURCE_CI_RUN_ID /usr/local/sbin/phub-standard-delivery`
   with **no arguments**: sudoers cannot express a wildcard argument safely, and the launcher
   validates the decimal run id itself. sudoers grants exactly
   `phub-operator ALL=(root) NOPASSWD:SETENV: /usr/local/sbin/phub-standard-delivery` and nothing
   else. `TIMEWEB_OPERATOR_KNOWN_HOSTS` must be a complete `known_hosts` line whose host field
   matches `TIMEWEB_OPERATOR_HOST` (for example
   `phub-timeweb-staging.<tailnet>.ts.net,100.77.212.57` followed by the ed25519 `ssh-ed25519` key
   whose fingerprint `deploy/timeweb/target.json` pins), because the delivery uses
   `StrictHostKeyChecking=yes` without a merge of the runner's own known-hosts. All four transport
   secrets
   (`TAILSCALE_AUTHKEY`, `TIMEWEB_OPERATOR_SSH_KEY`, `TIMEWEB_OPERATOR_KNOWN_HOSTS`,
   `TIMEWEB_OPERATOR_HOST`) must be environment secrets of `timeweb-standard-delivery` — never
   repository secrets, because `pull-request.yaml` executes branch code on `pull_request`. The operator key, the pinned host key, the tailnet host name and the tailnet auth
   key live only in the `timeweb-standard-delivery` environment (`TIMEWEB_OPERATOR_SSH_KEY`,
   `TIMEWEB_OPERATOR_KNOWN_HOSTS`, `TIMEWEB_OPERATOR_HOST`, `TAILSCALE_AUTHKEY`), so the job runs on
   a GitHub-hosted runner and no self-hosted surface exists to be reached by another workflow. The
   controller always executes installed code; the transport never checks out or runs a candidate.
   Workflow token grants are actions write for publisher dispatch, contents read and packages read;
   the token expires with the run and no production secrets are passed into PR execution. Existing
   one-shot human reader-token policy is unchanged.
4. Preserve required `pr-gate`, main protection and review of critical workflow/deploy/policy paths.
   Enable native auto-merge for eligible ready PRs and grant the named outcome owner standing
   authority to queue those merges. No arbitrary PR label grants production authority. Configure
   environment `timeweb-standard-delivery` and the existing `timeweb-amd64-publication` environment
   for the bounded standing route, main only, without repetitive human review for eligible ordinary
   runs; retain independent review/protection for changes to the mechanism. Set repository variable
   `LK2_STANDARD_DELIVERY_ENABLED=true` last. Rehearse one synthetic eligible change and a forced
   Web-health failure on an isolated fixture before live enrollment, then observe the first pilot.

GitHub settings, sudo/host installation, baseline deployment and actual enable are external owner
actions. Adding source files does none of them. This SSH transport exists precisely because a
user-owned repository cannot scope a self-hosted runner to a single workflow: never enroll a broadly
accessible privileged runner as a shortcut.

## Failure, observation and compatible recovery

The workflow and host controller serialize releases. Main drift before publication/deployment stops
that candidate. Failed/cancelled/missing required jobs stop before publication. A previous
publication for the same source, partial run, rerun, ambiguous artifact or expired inventory stops
instead of silently publishing again. The per-host `standard/active` directory remains on any
uncertain failure, preventing subsequent propagation; no automatic destructive cleanup.

Before Web activation a pending receipt is fsynced. The published image is pulled by digest and
checked with nginx and index.html, not rebuilt. Web starts with `--no-deps`; its exact image/release
label and health are required. Sixty actual GETs to both API readiness and Web root over at least a
minute must succeed, with p95 <=1500ms API and <=1000ms Web. Backend IDs/images/config and restart
counts remain exact. This Web smoke is independent of existing fleet monitoring; it does not
replace provider, authenticated user-journey or 15-minute API/ingress activation evidence.

A Web failure after activation restores the previously running Web digest and release label with
another `--no-deps` update, verifies its health and unchanged backend, and records rolled-back or
rollback-failed. It never reverts data, payment, migration, backend configuration or external writes.
The owner reconciles pending/failed receipts and the actual running identity before clearing the
active lock under explicit recovery authority. Disabling the repository variable stops new
scheduling; set config enabled=false and reconcile any in-progress run before revoking credentials
or changing the host. A failed rollback needs owner intervention, not another blind rollout.

Each receipt records source CI, canonical publication/artifact/manifest identity, actual previous
Web and unchanged backend provenance, outcome and request counts. HTTP smoke proves serving/health,
not actual user value: the feature owner records target operation/user feedback next. No traffic,
mock/WARN or an uncalled writer is not successful enforcement. Existing cohorts/flags, if used,
need owner, audience, expansion criterion, disable condition and review date; no new flag system.

## Measured baseline and verification

Before optimization, successful main CI run 33948348630 took 7m19s elapsed. Jobs: source-quality
411s, quality-full 310s; five no-push Docker jobs 152–206s. Publication 33959055382 took 12m27s:
verify-source 467s, builds 175–234s, manifest 14s. These are observed Actions durations, not an
estimate of personal work or a claimed speedup. Source reuse removes that repeated verifier only
when the new exact main-run verifier accepts its full inputs. Final PR CI and local scenario
results are reported with the PR; production latency remains unmeasured until activation.

The local disposable Compose rehearsal is executable (no shared endpoints, ports or volumes):

```sh
TIMEWEB_STANDARD_DOCKER_VERIFY=1 node scripts/rehearse-timeweb-standard-compose.js
```

It uses the pinned nginx base, verifies a successful Web transition, injects observation failure,
restores the previous release label even when the digest is identical, and proves the unrelated API
container ID stayed unchanged. It exercises one delayed Web startup and gates its API/Web nginx
fixtures with HTTP healthchecks and bounded Compose `--wait` before strict observation. An HTTP-unavailable
fixture must fail that gate; the production Compose arguments and observation policy are unchanged.
The full CI integration job opts into this rehearsal. This is LOCAL Compose/rollback evidence, not
canonical publication or production evidence. For the frozen Android API/Worker and migration
bridge, this inert correction is admitted only as its exact atomic two-blob tuple, mirrored in
Node and the Python backup producer. Missing peers, changed blobs or non-regular modes are rejected;
the generic controller path lists remain closed.

## Explicit critical API/Web upgrade

The automatic numeric CI-run entry remains Web-only and uses the same eligibility rules above.
Authentication, lockfile and deployment changes do not become eligible for that automatic route.
An explicitly approved API/Web deployment may instead invoke the root-only manual mode in the
same enrolled controller. This mode consumes an existing canonical first-attempt publication;
it never publishes, reruns a workflow, renders a candidate secret set or runs candidate scripts.

The controller is reviewed, merged, passes full main CI and is installed as a clean root-owned
checkout at `/opt/phub/timeweb-beta/standard/source`; its enrolled `controllerSha` must match HEAD.
The published candidate may precede the controller only when it is an ancestor and every intervening
change is an addition/modification of the controller, its focused tests/rehearsal or this runbook.
The sole closed exception is candidate `5429a69c` through bridge
`9bbe61d63ba078f54d683d561ff097e96b59274e`: exactly nine reviewed additions from PRs #340/#342,
with pinned `100644 blob` identities. They are never imported or executed by the controller.
The bridge-to-controller range remains controller-only; subsequent changes to these files reject.
This ancestry exception does not alter runtime validation, admit 0096, publish a different image
or authorize another bridge. The Python backup helper no longer keeps a hand-maintained copy
of these frozen tuples: `scripts/generate-timeweb-backup-pins.ts` renders its marked block from
`scripts/timeweb-api-worker-contract.js`, and a CI drift test fails if the two differ. Update the
contract and run the generator; never hand-edit the generated block. The separate exact runtime
proof below is the sole 0096 allowance.
A second, independent one-time runtime compatibility proof is closed to previous API and Web
source `c43e9dc8da3eb19a1684ed28e989aafacdb5d8bf`, candidate
`0d6078be7a50ed3f5761d66071527be003bd568f`, tree `5e50be3cb680e0c9db5faf3fcf3fca57ccdedaa4`.
It checks the full old/new Git mode, object type, blob identity, status and unique path for exactly
three otherwise-prohibited transitions: addition of `0096_profile_contacts.sql` blob
`dc9171185f0a7b75d80ecde64c6b08b4f3baa4c1`, and the reviewed observability verifier `.d.ts`
`d282e352bc8cba454302bbaf5665b8341f67f78a` to `b6146afd73c86210bb1799dcd42a0e1760b346e1`
and `.js` `84b77275876866a14c3da9983d6d965a26c0f3e5` to
`e7f8d4bbc520a459b1d389b4ee9fd87aee04a7bd`. Every remaining path passes the unchanged runtime
validator. Any altered or missing transition, duplicate path, additional migration or runtime
contract change rejects. Each prior service identity is checked separately; the proof expires
naturally once either prior source differs.

The candidate API entrypoints, API/migrator Dockerfiles, database package exports/build and index
are byte-identical to the prior source. Contact SQL/source is physically copied into the API image
but unreachable from this fixed runtime entrypoint: only tests import the contact repository.
The controller still requires `PHUB_MIGRATOR_ENABLED=false`, refuses an active migrator and can
activate only API/Web with `--no-deps`. No migration is executed. The verifier scripts are operator
control-plane code, absent from candidate API/Web final images; the executing verifier is always
from the reviewed, pinned root-owned controller checkout. This runtime exception itself does not relax provider monitoring, alert delivery, backup,
rollback, excluded component or secret-lineage checks. The separate owner-approved callback
observation policy below changes only its two explicitly named provider evidence requirements.

Publish the exact candidate while it is current main, then merge and enroll the reviewed
controller-only compatibility change. Candidate-to-controller ancestry must still contain only
`CONTROLLER_FILES`; a later active contact reader (including PR #344), package export, API contract
or any unrelated product change stops this rollout. The controller change has its own full CI and
review; source publication and controller enrollment remain distinct authorized transitions.
The candidate also contains the reviewed runtime `@grpc/grpc-js` patch, so full API CI and the
900-second API/Web observation are required. Worker/Realtime, secrets, ingress and provider
configuration remain outside this operation.

Any other product, dependency, workflow, Compose, manifest validator or runtime-contract drift stops the
operation. Source main CI and canonical publication custody are checked independently.

The operator installs the original archive at the fixed candidate release path
`releases/<candidate-sha>-<publication-run>-1/artifact/canonical-artifact.zip` under the beta root,
with root-owned non-writable parents and a single-link `0600` file. The controller reads public
GitHub metadata without credentials, verifies the exact run/artifact identity and archive digest,
and accepts exactly `release-manifest.json` plus `release-manifest.sha256`. All five canonical
image entries remain required. No GitHub token is provisioned on the host. GHCR pulls use the
existing Docker configuration or anonymous access; missing access stops before activation.

The fixed root-only request `/opt/phub/timeweb-beta/operator/api-web-upgrade.json` contains exactly:

- `schema`: `PHUB_TIMEWEB_API_WEB_OPERATION_V1`;
- `target`: `lk2.padlhub.su`;
- `controllerSha`, `candidateSha`, `candidateTree`: full Git identities;
- `sourceCiRunId`, `publicationRunId`, `artifactId`: decimal strings;
- `artifactDigest`: GitHub archive `sha256:` digest; `manifestSha256`: manifest checksum;
- `expectedApi` and `expectedWeb`: each actual prior container `id`, immutable `image`, and `releaseId`;
- `confirmation`: `DEPLOY_API_WEB_<CANDIDATE12>_FROM_<API12>_<WEB12>` using uppercase SHA prefixes.

The previous API and Web releases are independent. Success installs a root-only
`installed-components.env` descriptor bound by checksum to the successful rollout receipt. It records
the updated API/Web and actual unchanged Worker/Realtime digests plus `PHUB_RUNTIME_SECRET_SET_RELEASE_ID`
for the existing secret set. Both automatic and manual controllers validate this descriptor on the
next release. The original five-image canonical manifest remains untouched and separate; the descriptor
never represents itself as that manifest. The current API release environment supplies
unchanged runtime paths and excluded component declarations. Separate previous overlays preserve
each service's actual release label and digest. The runtime-secret files and `.release-identity.json`
remain byte-identical and bound to that baseline secret set; a successful component update does not
claim to have rotated the complete runtime secret set.

Before activation, create root-owned `0700`
`backups/<candidate-sha>-<publication-run>-1-api-web` under the beta root. Required inputs are:

- `database.pgcustom` (`0600`) and `database-backup-receipt.json` (`0600`), with schema
  `PHUB_TIMEWEB_DATABASE_BACKUP_RESTORE_V1`, `baselineReleaseId`, fresh `completedAt` (at most one hour),
  exact `backupFile`, `backupSha256`, `restoreVerified: true`, immutable PostgreSQL `restoreImage`,
  and identical `restoredLedgerSha256`/`sourceLedgerSha256`. The backup must have been independently
  restored into an isolated disposable database. Backup hashing streams files up to 64 GiB in
  bounded memory and rejects descriptor changes during the read. Binary rollback never restores the live database.
- For V1, the existing canonical provider inputs under `observability/timeweb-monitor-readback.json` and
  `observability/alert-test-readback.json` (root-only `0600`). The controller reuses their original
  strict validators: project `262717`, exact intended API/Web monitor IDs, configuration, at least
  two regions, three healthy rounds, no incident, fresh provider capture (at most 30s), and recent
  real email/Telegram delivery, release-owner acknowledgement and recovery proof. All prior alert
  deadlines remain enforced. No alternate timestamp-only PASS schema is accepted.

The shared `standard/active` path excludes all standard/manual releases: the automatic route owns a
directory; this manual route atomically installs a single-link root-only pointer file. Each route
refuses an existing path of either type. The operation copy is durable before atomic lock acquisition; the plan, overlays, backup marker and
`PREPARING` journal are written only by its winner and must be complete before activation. A losing
contender writes no plan/journal. A crash during preparation is recoverable from the operation copy:
verify the exact unchanged previous pair, remove only the incomplete controller metadata, record
`preparation-aborted.json` and fsync release of the owned pointer, without restarting a service. The controller writes an
immutable `plan.json`, previous overlays, baseline/configuration hashes and `backup.complete`, then
journals `PREPARED` before the first container change. A pre-activation failure attests the exact
unchanged previous pair, writes `ABORTED` and releases the manual lock; it never restarts a service. It pulls and smokes API/Web offline with read-only artifact filesystems. The Web configuration
check receives only bounded, ephemeral tmpfs scratch paths (`/run`: 1 MiB, `/var/cache/nginx`: 8 MiB),
with noexec/nosuid/nodev; nginx needs these for its pid/cache checks. No runtime environment, host
volume or published port enters the smoke container. The controller starts API with
`--no-deps`, waits for exact identity/readiness, then starts Web with `--no-deps`. Read-only
`compose config --format json` enables all profiles with `--profile '*'` to validate all five service
definitions, including Worker and Migrator. `pull` and `up` keep profiles disabled and target only
API/Web. Durable intent
phases bracket both actions. Every boundary attests unchanged non-target containers and runtime
files. No profile activation, dependency restart, migration, ingress or provider write is available.

After startup, the controller observes both private readiness and public HTTPS routes for 900s with
61 samples/service. Any failed probe, container restart/replacement, excluded-state drift, missing
fresh canonical provider readback in V1 or API p95 above 1500ms/Web p95 above 1000ms triggers restoration. This
mode stops on the first failed probe, which is stricter than the existing error/readiness thresholds.
`SUCCESS` is written only after final attestation; the successful receipt then releases the lock.

```sh
/usr/bin/env -i PATH=/usr/bin:/bin HOME=/root \
  /usr/bin/node /opt/phub/timeweb-beta/standard/source/scripts/run-timeweb-standard-delivery.js \
  --critical-api-web /opt/phub/timeweb-beta/operator/api-web-upgrade.json
```

On handled failure the controller restores previous Web first, then previous API, proves their
exact image/label/health and unchanged runtime files/non-target services, and records `ROLLED_BACK`.
A failed restore records `ROLLBACK_FAILED`. Both retain the exclusion lock for reconciliation.
Interrupted transactions cannot start a new candidate. The shared lock points to the transaction-owned
operation copy and durable plan, so rotating the live request cannot remove recovery custody. They
permit only explicit convergence to the recorded previous pair:

```sh
/usr/bin/env -i PATH=/usr/bin:/bin HOME=/root \
  /usr/bin/node /opt/phub/timeweb-beta/standard/source/scripts/run-timeweb-standard-delivery.js \
  --critical-api-web-recover /opt/phub/timeweb-beta/operator/api-web-upgrade.json
```

Recovery consumes locally retained previous images and never republishes or replaces the archive.
A foreign runtime image, altered request/plan/overlays, secret drift or incomplete journal is STOP.
Keep the lock and root-only evidence until the release owner reconciles them; do not delete the
lock to make a retry pass. A successful API/Web receipt does not attest Worker/Realtime promotion,
new identity enrollment, provider login, APK installation on a physical phone or any migration.

Terminal `SUCCESS`/`ROLLED_BACK`/`ABORTED` receipts with a surviving lock use
`--critical-api-web-reconcile` with the same fixed request path. This readback-only mode validates
receipt/plan/overlay hashes, exact healthy terminal pair, runtime-secret lineage and excluded states,
then durably records `RECONCILED` and removes/fsyncs only its own pointer. It runs no `up`, and permits
retrying reconciliation after a crash between terminal journal and lock removal. Unknown or nonterminal
states require recovery and retain their lock.

For V1, the existing provider inputs must be maintained by the release owner's approved readback collector:
read current authenticated monitor results at least every 15s, write a root-only temporary file in
the canonical observability directory, fsync and atomically replace the existing readback. No
monitor/alert configuration or provider mutation is performed by the deployment controller. Without
available approved readback tooling and real current alert proof, stop before activation; never
keep `readAt` fresh by merely changing its timestamp. Final canonical input snapshots and the raw
observation are stored under the transaction and checksum-bound into `SUCCESS`, together with the
installed descriptor.

## API/Web rollout with a verified restore checkpoint

The manual operation `PHUB_TIMEWEB_API_WEB_APP_ONLY_OPERATION_V1` uses a fresh,
integrity-checked dump and an independently restored checkpoint. It compares the
complete candidate diff against **each** running API and Web source. The initial
scope admits regular Markdown documentation and Web CSS changes plus the exact
reviewed before/after blobs for the station-cover read path, its tests and User
OpenAPI. The policy scripts and their tests may change in the separately
reviewed and enrolled controller source. New API changes require reviewed
scope in that policy. Changes to migrations, database privileges, durable writes, payment,
dependencies, containers, secrets or routing require their existing release procedure.
The request cannot widen this list. When introducing this controller, use the
existing release procedure for any cumulative diff outside the list.

1. With an approved operation for the exact target, use the enrolled candidate's
   root-owned backup helper to create the first **restore checkpoint**. Run the
   read-only preparation below with `-` as the third argument. Review the JSON
   and its confirmation before placing it at the fixed root-only
   `operator/database-backup-restore.json` request path. Run the established
   `--plan`, `--execute`, and, after an uncertain acknowledgement,
   `--reconcile-disk` entry points with the same request. Checkpoint execution has
   up to two hours. It uses the isolated encrypted-disk restore, then compares the restored migration ledger,
   account witness, schema, object owners and grants to the source snapshot.
   The isolated cluster recreates the admitted roles without login credentials.
   The checkpoint also records a source fingerprint of role attributes,
   memberships and settings to detect later drift. Keep the whole
   `backups/<checkpoint-release-id>-app-restore` directory and its transaction
   journal and tool installation. A checkpoint alone grants no rollout authority.
2. For a qualifying release, use the same preparation command with the retained
   checkpoint release ID as the third argument. The helper verifies the terminal
   checkpoint and requires the same database identity, PostgreSQL image,
   migration ledger, schema and source permissions. The rollout deadline must
   fall within 30 days of checkpoint completion. Run the same plan and
   execution sequence under exact authority to produce
   `backups/<candidate-release-id>-api-web`. Its repeatable-read dump has a
   SHA-256, a successfully parsed PG16 archive table of contents, and a bound
   checkpoint reference. Its receipt records `freshDumpRestored: false`. Keep
   the archive and its sealed evidence while this release is an installed baseline.
3. Build the manual request using the V1 fields with schema
   `PHUB_TIMEWEB_API_WEB_APP_ONLY_OPERATION_V1`, the exact fresh operation
   `backupOperationSha256`, and `expiresAt` (UTC with milliseconds) no later
   than the backup operation deadline. Use the V1 confirmation with suffix
   `_APP_ONLY_PRIOR_RESTORE`. The reviewed controller SHA must equal the
   canonical publication source. Activation uses the same `--critical-api-web`
   command, with independent immutable API/Web identities, fresh Timeweb
   monitor and alert evidence, and the same 900-second observation. The approved
   monitor collector must refresh the canonical readback throughout this window.
4. Reconcile the terminal receipt using `--critical-api-web-reconcile`. The
   controller retains the lock until terminal reconciliation. On failure it
   returns the previous Web and API images in that order. An interrupted
   transition uses the existing `--critical-api-web-recover` entry point.
   Rollback is limited to images and their release labels.

This preparation prints the root-only operation JSON. It does not install the
request or write a dump.

```sh
/usr/bin/python3 -I -S -B \
  "/opt/phub/timeweb-beta/operator/tools/${sha}/control-timeweb-database-backup.py" \
  --prepare-app-only "$sha" "$publication_run" "$checkpoint_release_id"
```

## LK2 CUP conversations pilot

Use `PHUB_TIMEWEB_API_WEB_APP_ONLY_OPERATION_V1` only with the exact active
API/Web predecessors pinned in the controller and the canonical publication of
the reviewed controller source. Set the confirmation suffix to
`_CUP_REPLIES_FRESH_DUMP` and add `cupReplies` with `pilotUserId`, `tokenSha256`,
`tlsSha256`, and `ownerRestoreDecisionSha256`. The operator identifies the
pilot from the signed-in owner's account. Keep the UUID and credential
digests in the root-only request.

Provision a separate CUP STAGING bearer and a single-host self-signed TLS
leaf. On Amsterdam, accept connections from Timeweb's `103.88.243.171/32`
to TCP 19446 only. Proxy exactly the two LK2 internal POST paths, preserve
the bearer header, and reject requests with browser Origin or Cookie.
Confirm MAX's separate listener on 19445, including its access rules,
alongside the cross-port negative probes. The LK2 API is the only container
with the alias and read-only mounts. Place the token under root-only
`/etc/phub/timeweb-cup-replies` as `token` owned by UID 0 and GID 1001, mode
`0440`. Place the public leaf there as `server.crt`, root-owned mode `0444`.
The controller attests the bytes, mounts, environment and API connectivity.

Keep the exact user decisions in the root-only operator files
`cup-replies-restore-waiver.txt` and `cup-replies-direct-observation.txt`, in
UTF-8 without trailing newlines. Use the current backup tool with
`--prepare-app-only <candidateSha> <publicationRunId> cup-replies-integrity-only`.
Keep the existing 5.25 GiB reserve and require 2 GiB additional space for the
bounded dump before execution. The backup retains PostgreSQL source witnesses,
the SHA-256 and the PG16 TOC verification. Its receipt records
`freshDumpRestored: false`. Supply the hash of the sealed
`owner-restore-decision.json` in the operation and preserve the full receipt set.

Run the existing `--critical-api-web` and reconciliation commands. Automated
direct observation makes 61 public and private probes for each service over
at least 15 minutes. The receipt records the approved replacement of provider
and alert evidence. A failed deployment restores the previous Web and API
images using the base Compose definition. Verify the pilot from its real LK2
session by exchanging a customer message and a staff reply in one ticket.

## One-time callback direct observation

On 2026-10-03 the release owner explicitly approved replacing the unavailable automatic Timeweb
monitor readback and recent Email/Telegram delivery/recovery test for the already-published Android
callback fix. This is an explicit selection, never a fallback when a V1 readback is absent, invalid
or stale. Timeweb monitoring and Email/Telegram configuration stay enabled and the owner watches
them; this context is not a provider PASS and does not prove notification delivery or regional
availability. Every other V1/automatic eligibility and evidence requirement remains unchanged.

After the original window elapsed without activation, the release owner must explicitly renew
the deadline to `2026-10-06T00:00:00.000Z` (6 October 03:00 Moscow) before activation. The expired
operation is not replayed; the renewed request and reviewed controller must agree on this deadline.
Artifact, target, previous pair and all other gates stay fixed.

The same root-only request uses `PHUB_TIMEWEB_API_WEB_OPERATION_V2`, adds `evidencePolicy:
CALLBACK_DIRECT_OBSERVATION_V1` and fixed `expiresAt: 2026-10-06T00:00:00.000Z`, and extends
confirmation with
`_DIRECT_15M_NO_PROVIDER_EVIDENCE`. It is closed to all of these identities:

- candidate `0d6078be7a50ed3f5761d66071527be003bd568f`, tree
  `5e50be3cb680e0c9db5faf3fcf3fca57ccdedaa4`, source CI `37034485776`;
- publication `37038298584`, artifact `11241473445`, archive SHA-256
  `64b2cbf7f6613d62f3aa08d6da6c65c6d5ff50ebc88e19c5bcbd2239237913e9`, manifest SHA-256
  `9d631c9adf4ffce0ab68527bcf99828faa72ee1c51f655bf5325c97f435d042e`;
- both previous releases `c43e9dc8da3eb19a1684ed28e989aafacdb5d8bf-36629104876-1`, previous API
  digest `sha256:c798c0f881daecca72500d0e3e2d525f77ee4df500c2f662a346b521fa9d1681` and Web digest
  `sha256:887455ea273abc6138bdb176f4af82295c37d56ac9a7a96b83c006e5f4d72b9e`.

Fresh expected container IDs, no restarts, exact target and all canonical custody checks still
apply. Deployment and the complete observation must finish before `2026-10-06T00:00:00.000Z`.
This permission expires naturally after the previous pair changes; no other artifact, candidate,
previous source or target can use it. Expiry never prevents restoration of the recorded previous
pair or verification of historically successful evidence.

The controller durably creates a transaction-owned root-only `release-owner-observation.json`
attestation bound to the operation bytes, exact controller/candidate/tree/publication/previous pair
and explicit override. V2 plan and receipts identify the policy; SUCCESS additionally binds that
attestation, real direct observation and installed descriptor by checksum. They honestly record
`NOT_COLLECTED_EXPLICIT_OVERRIDE`; no provider/alert readback files or fake provider hashes are
created. Legacy V1 SUCCESS continues to require its original provider files/hashes. Mixed receipt
shapes, policy swaps and changed attestation/observation bytes reject. Shared installed-baseline
validation understands both shapes, preserving secret lineage and later standard Web compatibility.
Rollback does not depend on availability or freshness of the owner attestation.

API/Web activation still requires a fresh independently restored database backup, immutable
rollback images, unchanged runtime secrets/excluded services, no migrator, shared lock and durable
intent. After Web startup, require the code-free HTTPS `/android/oauth/yandex` response to be 200,
without Location/redirect and with the expected history-clearing fallback HTML. Then measure at
least 900 real seconds and 61 rounds/service of private readiness and public HTTPS probes, recording
individual timestamps and both latencies. API/Web p95 use the slower of those probes (limits
1500/1000 ms). Any probe, identity/restart, attestation, policy-window or latency failure follows
the existing Web-then-API rollback. No env/request setting can shorten the production window.

### Pin the reviewed controller after unrelated main drift

For this one-time policy, active contact reads from PR #344 are outside the candidate runtime.
Prepare the controller task commit T from exact reviewed `a351052475c00387a1c12eabedef71b1e28ad583`.
Merge normally so T remains an ancestor of main, but enroll detached T, never the containing merge
or newer main. Candidate 0d must be an ancestor of T; its entire no-renames delta must remain within
the existing CONTROLLER_FILES set. Do not widen that set or admit PR #344 through another bridge.

Before enrollment, independently verify first-attempt full automatic PR-head CI for exact T and
first-attempt full main CI for current containing merge M. Verify T is an ancestor of M, T descends
from exact a351, and every controller/test/rehearsal/runbook blob changed by the task is identical
in T and M. Record T, M, both CI runs and these identity checks in a root-only enrollment receipt.
Install a clean root-owned detached checkout at T; config `controllerSha` must equal T, preserving
owner/enabled fields. Drift requires a fresh containing-main check; it never changes the controller
pin or the application candidate. All original candidate/controller and runtime delta validators
continue to run before any pull/up. No image republication, migration, contact-reader activation,
Worker/Realtime promotion, provider write, secret, signing or ingress change is authorized here.

## Closed manual Web compatibility bridge for the profile overflow fix

`--critical-web` is a separate manual mode of the same enrolled controller. Numeric CI-run
invocations retain the existing cumulative automatic policy. This mode never dispatches a
publisher, downloads an archive, uses a GitHub token, starts API/Realtime/Worker/Migrator, changes
secrets, or writes `installed-components.env`. It consumes the already transferred canonical V2
archive and public first-attempt metadata through the existing custody validator.

The reviewed API baseline is `0d6078be7a50ed3f5761d66071527be003bd568f`, tree
`5e50be3cb680e0c9db5faf3fcf3fca57ccdedaa4`. The reviewed whole-repository Web runtime anchor is
`8960afe24211372320006fc4c5b18905923672f5`, tree `bf0988012cfce0f14811491a14ae46fa57fe5541`.
The exact raw, no-renames, no-abbreviation, NUL-delimited baseline-to-anchor delta has SHA-256
`c71dcfeb564b648ff78305680af3d3a37477a2d54e1db8101662c2b1d6e11fec`. This is a closed reviewed
compatibility proof, not a directory heuristic or a user-supplied allowlist. The entire candidate
tree must differ from the anchor only in the eight named paths in `WEB_CONTROLLER_FILES`, each an
added/modified regular `100644 blob`. The six controller/test/rehearsal/runbook paths are joined only
by `.github/workflows/publish-timeweb-amd64-images.yaml` and
`scripts/timeweb-amd64-publication-workflow.test.ts` so the complete internal publication artifact
can retain every file referenced by its per-image checksum sidecars. The publisher YAML is excluded
from the Web build context by `.dockerignore`. Its test is not executed or imported by `npm ci`,
`contracts:generate`, `build:packages`, or the Web build, and the final nginx image copies only
`apps/web/dist`. Root dependencies/lockfiles, Dockerfiles, all other package/build inputs,
generated-contract inputs, application files, every other workflow, renames and deletions remain
forbidden in that tail. `COPY . .` therefore keeps all Web build inputs frozen.

Run `38053674241` attempt 1 published the five images and a valid canonical V2 pair for
`4df9a8512a4735af8eb33bd9b4085febfefec2cc`, but its internal artifact omitted 48 referenced BuildKit
readiness/provenance diagnostic files. The original same-run per-image artifacts retain those
bytes; they are incident evidence and cannot repair the immutable internal custody artifact. That
release is ineligible for deployment. The correction must pass source checks and merge before a
separately approved controller enrollment and a new exact-main publication; never rerun or replace
that run's artifacts.

The candidate must equal the executing enrolled controller commit and the exact current `main`
with successful full first-attempt push CI. Use a **merge commit preserving the runtime anchor**;
a squash or rebase that removes it from candidate ancestry is ineligible. Refresh these identities
before every transition. Publication occurs after this source merge, through the existing canonical
publisher at that exact current main. Publication, controller enrollment and Web activation each
retain their own authority and prerequisites. No existing merge/deploy approval enrolls this new
controller automatically. Any later product/build change requires a new compatibility review;
this bridge does not widen future automatic eligibility or support other baseline sources.

| Browser behavior in this anchor                                    | Compatibility with API baseline                                                                                                                                                                       |
| ------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Profile grid                                                       | Contains the merged screen-width correction.                                                                                                                                                          |
| Existing home/subscription/game reads                              | Existing API contracts; principal-generation guard prevents stale home responses after a session switch.                                                                                              |
| Advisory subscription quote                                        | Production gateway omits `getGameJoinConditions`; picker and panel stay absent. Synthetic preview gateways may still expose it. Enable later only with a separately reviewed deployed API capability. |
| Existing JOIN                                                      | Same `joinGame(gameId, revision, invitationId)` delegation and SDK wire body; no subscription selection is added to the command.                                                                      |
| Password-login, profile-contact and booked-operation SDK additions | No production Web gateway exposure or call sites. No API, auth owner or schema is activated by this Web rollout.                                                                                      |

The release includes the cumulative reviewed game rendering/navigation changes. Compatibility with
an unchanged API does not prove authenticated production journeys; collect product feedback after
activation. LOCAL fixtures and CI are separate from that evidence.

### Inputs and execution

The fixed root-owned `0600`, single-link request is
`/opt/phub/timeweb-beta/operator/web-upgrade.json`, with root-owned non-writable parents. It is read
once using `O_NOFOLLOW`, checked against its open descriptor, copied durably into the transaction,
and hashed. Unknown/duplicate fields reject. Its exact keys are:

- `schema`: `PHUB_TIMEWEB_CRITICAL_WEB_OPERATION_V1`;
- `target`: `{ "hostname": "lk2.padlhub.su", "serverId": 8886471, "projectId": 262717 }`;
- `component`: `web`;
- `controllerSha`, `candidateSha`: the same enrolled merged main SHA;
- `candidateTree`: its exact tree;
- `controllerSourceCiRunId`, `sourceCiRunId`: the same successful full first-attempt main-push CI ID;
- `publicationRunId`, `artifactId`: decimal strings naming the successful first-attempt canonical publication and archive;
- `artifactDigest`: GitHub archive `sha256:…`; `manifestSha256`: canonical manifest SHA-256;
- `expectedApi`, `expectedWeb`: exact `{ "id": "<container-id>", "image": "<immutable-component-ref>", "releaseId": "<installed-release-id>" }`, both from the pinned API baseline source;
- `expiresAt`: canonical UTC ISO timestamp, 20–60 minutes ahead before deploy/preflight/activation;
- `confirmation`: `UPGRADE_WEB_<CANDIDATE_FIRST_12_UPPERCASE>_FROM_<PREVIOUS_WEB_DIGEST_LAST_12_UPPERCASE>_KEEP_API_0D6078BE7A50`.

Prepare the canonical archive at
`/opt/phub/timeweb-beta/releases/<candidate>-<publication>-1/artifact/canonical-artifact.zip` using
existing custody procedures. Prepare a root-owned `0700` transaction directory
`/opt/phub/timeweb-beta/backups/<candidate>-<publication>-1-web` containing the existing
`database-backup-receipt.json` and `database.pgcustom` contract: independent verified restore,
matching source/restored ledger, exact API baseline, immutable restore image and completion within
one hour. The controller validates these inputs; it does not create a backup, restore a production
database or provision evidence. The canonical provider-monitor and alert readbacks remain mandatory
and must satisfy `api-web-observability.v1.json`; there is no direct-observation waiver.

After exact-source publication, reviewed controller enrollment and separately approved activation:

```sh
/usr/bin/node /opt/phub/timeweb-beta/standard/source/scripts/run-timeweb-standard-delivery.js --critical-web /opt/phub/timeweb-beta/operator/web-upgrade.json
```

The shared exclusion pointer binds the durable operation/plan before activation. Every preflight,
observation and recovery checks unchanged API identity/start time/restarts, all other running
containers (including ingress/dependencies/Realtime/Worker), the baseline env, controller Compose,
operation/plan and five secret-file hashes; an active migrator rejects. It validates the prior Web
image locally for rollback. It pulls only Web, verifies its immutable source/platform identity,
runs the existing network-none readonly Web smoke, journals `ACTIVATING`, and executes only
`up -d --no-deps web`. It then observes 61 rounds over at least 900 seconds, with private/public
API/Web readiness and latency, fresh strict monitor readbacks, and unchanged backend/secret state.
The durable receipt binds plan, operation, artifact/manifest, backup proof, final monitor/alert
snapshots and observation digest. Canonical backend image entries remain unused; the backend
release descriptor remains unchanged. Health/latency success still requires profile/product QA.

### Interrupted and failed operations

No failed or uncertain attempt is automatically replayed. An activation/observation failure
journals rollback intent and restores only the exact recorded previous Web digest/release label.
`ROLLED_BACK`, preparation failure or rollback failure retains the pointer for owner reconciliation.
`SUCCESS` releases it only after durable receipt. A lock-release/fsync failure after success never
starts an extra rollback.

```sh
/usr/bin/node /opt/phub/timeweb-beta/standard/source/scripts/run-timeweb-standard-delivery.js --critical-web-recover /opt/phub/timeweb-beta/operator/web-upgrade.json
/usr/bin/node /opt/phub/timeweb-beta/standard/source/scripts/run-timeweb-standard-delivery.js --critical-web-reconcile /opt/phub/timeweb-beta/operator/web-upgrade.json
```

These are separately authorized recovery actions. Recovery reads the pointer-bound operation copy,
not the mutable request; expired deployment authorization permits only restoring the recorded prior
Web. `PREPARED`/`PREPARATION_FAILED` can be aborted after exact prior-runtime readback without `up`.
`ACTIVATING`/`OBSERVING`/`ROLLBACK_INTENT`/`ROLLBACK_FAILED` permit one previous-Web restoration;
unknown Web images or changed non-target state stop. Reconciliation accepts only success, proven
rollback or proven preparation abort, attests its corresponding runtime, writes a durable reconciled
receipt and releases the owned pointer without service mutation. A fully prepared plan without an
acquired pointer has never activated a service; it remains an orphan for an explicit owner audit,
not a reusable deployment input. Keep all operation/plan/receipt/evidence files for that audit.

## Explicit Android API + Worker bridge and recovery

The enrolled controller has a separate manual `--critical-api-worker` mode for the reviewed
Android release `11954ffd6d7bf7bd9b198e7e68d2123011f091c1-38144582876-1`. Numeric CI callbacks
and the forced SSH operator entry remain Web-only. Merge, publication, source preparation,
controller enrollment, migrations, credential custody, deployment and provider activation are
separate operations. This source change grants none of those live permissions.

The closed bridge accepts only the API `0d6078be.../37038298584` and Worker `ff42c9e9...`
preimages pinned in `scripts/timeweb-api-worker-contract.js`. The operation also binds their
fresh complete container identities, the actual current secret-set release ID, candidate
secret-file hashes, target server `8886471`, project `262717`, `lk2.padlhub.su`, controller
source CI, canonical publication/artifact/manifest and a 20–60 minute expiry. Changing the
source, target, preimage or environment requires a newly reviewed bridge. There is no general
compatibility override.

Before an approved execution:

1. Enroll the reviewed controller source through the existing enrollment procedure; its delta
   from the published candidate may contain only the named controller, test and runbook files.
   Obtain exact deployment authority for mounting and reading the existing FCM credential,
   enabling global FCM runtime, updating API and Worker, and receipt-bound failure recovery.
2. Separately complete approved migrations `0096` and `0097`. The controller runs no migrator
   and requires the complete 101-row checksum ledger, without unknown or legacy entries.
3. Produce the existing fresh database backup and isolated restore proof **after** those
   migrations, in `<candidate>-api-worker`. Both proof ledger digests must equal the candidate
   ledger; a backup containing 99 migrations cannot pass. Retain the previous API/Worker images
   locally and collect the existing monitoring and alert-test evidence. No database restore is
   automatic in this operation.
4. Through separately authorized secret preparation, use the existing provisioner to produce
   `/etc/phub/timeweb-beta-candidates/<candidate-release-id>/timeweb-beta`. First prepare its
   existing parent `/etc/phub/timeweb-beta-candidates` as a root-owned `0700` directory; the
   provisioner creates only its immediate release parent. The candidate set uses root `0700`
   directories and five regular root-owned `0600` files. Its API/Worker environments must differ
   from the installed set only in `FCM_ENABLED`, `FCM_PROJECT_ID`, `FCM_APP_ID`,
   `FCM_ENVIRONMENT` and `FCM_CREDENTIAL_FILE`. Previous FCM is disabled; candidate FCM is
   enabled for `padlhub`, `ru.padlhub.app`, `SANDBOX`. Realtime/migrator bytes, endpoint
   encryption keys and all other settings remain identical. The preparatory provisioner's
   exported API requires both `targetDir` set to that isolated destination and `backupRoot`
   set to `/etc/phub/timeweb-beta-candidates/<candidate-release-id>/backups` (beneath the same
   private parent). The default `/etc/phub/timeweb-beta-backups` is invalid for this isolated
   target. Pass `expectedCurrentReleaseId: null` for a new candidate staging directory, alongside
   the existing approved input set. Import that export from a separately prepared clean frozen
   candidate checkout at
   `/opt/phub/timeweb-beta/releases/11954ffd6d7bf7bd9b198e7e68d2123011f091c1-38144582876-1/source`,
   with `expectedSourceSha=11954ffd6d7bf7bd9b198e7e68d2123011f091c1`,
   `expectedSourceTree=f5f5b2b5227018cf237de4fb8d7fe0f8ef53d1d5` and that exact candidate
   `releaseId`. Frozen-source validation binds the importing module's actual Git HEAD/tree.
   `sourceDir` is the approved directory of four secret environment inputs. The enrolled
   controller activates the already prepared candidate set; it does not produce that set or
   rewrite its release identity. The provisioner CLI does not accept a `--target-dir` argument.
5. Provision the FCM file under its existing separate custody policy. The controller checks
   metadata only, never reads, hashes, prints or copies the private key. Worker mounts it
   read-only and parses it when global FCM starts. The API receives no credential mount.
6. Keep Android tenant runtime gates off, active `ru.padlhub.app/SANDBOX` FCM providers absent,
   and live FCM delivery leases at zero. Suspend tenant creation and direct/admin SQL changes
   during the operation. The controller holds the same per-tenant advisory locks used by the
   normal notification-runtime and Android-provider commands, on one READ COMMITTED/READ ONLY
   PostgreSQL session through activation and observation. This fences those canonical commands;
   it does not constrain an administrator bypassing them.

Write the reviewed root-only operation to
`/opt/phub/timeweb-beta/operator/api-worker-upgrade.json`. Its schema is
`PHUB_TIMEWEB_API_WORKER_OPERATION_V1`; copy exact fields from `validateApiWorkerOperation`,
not a historical screenshot. The confirmation is
`UPGRADE_API_WORKER_11954FFD6D7B_FROM_0D6078BE7A50_FF42C9E9A238_GLOBAL_FCM_ON_TENANT_PROVIDER_GATES_OFF_NO_SEND`.
The enrolled Linux host must provide `/usr/bin/flock`; an empty, private executor file stays
in `standard` permanently. The kernel lock is retained by the parent descriptor, survives the
acquisition child's exit and is released on controller exit/crash. No PID-file deletion or
stale-owner takeover is used.

Only after exact live approval, invoke the enrolled runner:

```sh
/usr/bin/node /opt/phub/timeweb-beta/standard/source/scripts/run-timeweb-standard-delivery.js \
  --critical-api-worker /opt/phub/timeweb-beta/operator/api-worker-upgrade.json
```

The controller persists a complete atomic preparation capsule before the shared pointer. An
exact orphan capsule can resume only while the original request, preimages and custody remain
unchanged and no materialized plan, journal, lock or secret-set backup directory exists. Once the pointer exists,
recovery can discover the capsule even if materialized operation/plan/journal files are missing.
There is no automatic retry after mutation intent or ambiguous completion.

The forward sequence is: pull immutable API/Worker images and check packaged entrypoints;
stop Worker; move the old secret directory to its deterministic backup; install the prepared
set; update API; update Worker with `background` and `--no-deps`; observe 61 rounds over at
least 15 minutes; persist the mixed installed-component baseline; release the database fence;
write `SUCCESS`. Each round pins full candidate container identities and the credential mount,
checks private readiness, excluded containers, settings custody, DB gates and monitoring.
Web, Realtime, migrator, dependencies and ingress are never restarted by this mode.

For a nonterminal failure/crash, the approved recovery mode is:

```sh
/usr/bin/node /opt/phub/timeweb-beta/standard/source/scripts/run-timeweb-standard-delivery.js \
  --critical-api-worker-recover /opt/phub/timeweb-beta/operator/api-worker-upgrade.json
```

It acquires local exclusive ownership, validates the secure capsule/receipt, and stops a
recognized Worker **before** checking GitHub, PostgreSQL, credential metadata or other runtime
drift. PostgreSQL and GitHub are not required for restoration. If proof has drifted, it leaves
Worker stopped and the shared locks/evidence retained. It never stops a foreign Worker.
`PREPARING`/`PREPARED` can abort by attesting the untouched previous runtime without requiring
candidate staging or credential custody. When no shared pointer exists, the same recovery
command accepts only a byte-identical request/capsule, even after expiry. It proves the original
runtime and settings unchanged and every shared/materialized rollout path absent, durably saves
an `orphan-abort-<capsule-sha256>.json` audit containing the complete capsule, then removes only
that exact `preparation.json`. This is terminal `RECONCILED/ABORTED` with no service action. An
interruption before removal can repeat the same recovery; an expired request never activates a
service. A newly authorized request with fresh expiry can be prepared after this exact cleanup.
The marker records only that this orphan never owned the shared pointer and never mutated
runtime at its attested point. A matching marker permits retrying exact capsule cleanup, including
after unlink completed but the response was lost; it makes no new claim about later runtime.
Keep the orphan audit permanently; foreign rollout state or drift prevents an initial abort,
and malformed or duplicate matching audit records fail closed.

A mutating recovery first contains Worker, then returns the exact old secret inode and bytes,
restores API and Worker from their previous immutable images, verifies readiness, and removes
only its exact candidate installed baseline. Recorded Compose configuration hashes identify
controller-created replacements across interrupted rollback. The previous Worker mounts
`/dev/null` and global FCM returns to disabled. The separately provisioned FCM credential stays
in its private custody location; rollback does not delete it, change provider records, restore
business data or undo a sent push. Repeated recovery after partial restoration is idempotent.
A `SUCCESS`/`RECONCILED` receipt requires a separately reviewed rollback decision; this recovery
command does not roll back a terminal successful deployment.

`SUCCESS`, `ROLLED_BACK` and `ABORTED` retain the shared/provision exclusion until explicit
terminal reconciliation:

```sh
/usr/bin/node /opt/phub/timeweb-beta/standard/source/scripts/run-timeweb-standard-delivery.js \
  --critical-api-worker-reconcile /opt/phub/timeweb-beta/operator/api-worker-upgrade.json
```

Reconciliation verifies the terminal runtime/evidence, writes `RECONCILED`, then removes only
the proven provision lock and shared pointer. A crash between those releases can reconcile
again without deleting a foreign lock. A rollback/abort reconciliation needs no DB/provider
fence. Mixed baselines are consumed by the existing shared reader through an exact API_WORKER
receipt dispatch; unchanged Web/Realtime/migrator digests are bound into the receipt plan.

This establishes server rollout/recovery evidence only. Tenant/provider activation, real FCM
calls, token registration, remote push delivery and device acceptance remain separately approved
and verified steps. LOCAL mocked adapter/rename checks and Linux CI lock checks do not establish
STAGING or PRODUCTION execution.

### Frozen CI download recovery for the Android bridge

A transient GitHub HTTP 504 while downloading the pinned Buildx binary fails source CI.
A rerun is not eligible source authority: retain the failed attempt and produce a reviewed
source correction followed by a new full first-attempt main-push run. The correction retries
only the immutable HTTPS GET, with three retries, a 10-second connect deadline, 30-second
per-attempt deadline and 100-second retry budget. Curl truncates output before retries;
an EXIT trap removes the temporary download. The frozen version, URL, SHA-256, installation
readback, BuildKit identity, build/provenance checks and final gate remain mandatory.
Checksum, install and build failures are not retried by this change.

For the existing `11954ffd…/38144582876` Android artifact only, all four controller-delta
checks admit one exact atomic pair of regular `M` Git blobs: the PR CI workflow and its
workflow test. `API_WORKER_CI_DOWNLOAD_PATCH` pins old/new object IDs and `100644` modes;
these paths remain excluded from both generic controller allowlists. Missing peers, extra CI
paths, additions, deletion/rename, executable/symlink modes and changed blobs reject.
The migration BASE closure and independent Python post-migration producer additionally
require the five exact API/Worker and public-PR reader/test blobs as part of one atomic seven-blob group. These
reader paths remain outside the generic migration allowlist; the wider candidate-to-controller
API/Worker closure already owns them and still applies the exact two-blob CI exception. Runtime image,
manifest, migrator and APK identities are unchanged. This exact-source exception grants no
enrollment, migration, credential, publication or deployment authority. The legacy CI authority
path rejects PR events, reruns and mismatched controller SHAs; the separate controller-promotion
path below requires both exact PR CI and main merge CI. Future CI modifications need a new reviewed
compatibility decision; do not update these pins from live input.

### Controller-only promotion for the frozen Android release

The existing main-only verifySourceCi contract remains available unchanged. An operation
using controllerPromotion takes a separate fail-closed path: full first-attempt PR CI
confirms the exact controller head/branch, while full first-attempt main-push CI confirms
its actual merge commit. The merged PR must belong to this repository, target main,
and bind that same head and merge SHA. This mode requires the ordinary merge-commit method:
the raw merge object has exactly the ordered parents [baseSha, controllerSha].
Record this method in the exact merge approval. Repository settings are not changed.

The strict promotion object has schema: 1, controllerSha, controllerTree, prNumber,
headBranch, baseSha, prCiRunId, mergeSha, mergeTree, mainCiRunId,
executableManifestSha256, resolutionManifestSha256, and sha256. Its digest is SHA-256
of sorted-key JSON without sha256, followed by one newline. controllerSourceCiRunId
equals prCiRunId; API/Worker and migration plans additionally bind
controllerPromotionSha256. The same digest must travel through enrollment/source proof,
helper installation and post-migration backup proof. A missing, partial, null, foreign,
or mixed proof rejects before activation.

The readControllerSourceAuthority function recomputes the execution manifest from held Git
objects: the fixed entrypoint/import closure, required deployment data and dependency lockfiles,
and exactly the frozen 101 SQL files from 11954ffd. All execution blobs/modes must equal
the main merge tree. The separate resolution manifest records the exact non-runtime
first-parent-to-merge patch tuples, so current-main fixture/documentation changes can be
reviewed without replacing the frozen executable source. Its digest is computed from
path-sorted JSON rows plus one newline. Keep both derived manifests with the reviewed
promotion receipt. Main-only 0098_support_tickets.sql never enters the controller source.
Do not check out the main merge tree as the frozen controller.

The source bundle must explicitly advertise both the exact controller head and merge commit
under deterministic refs, and include their base and reachable objects. A single controller-head
bundle cannot carry its descendant merge. Verify all three commits in an isolated clone.
The held runtime must have the lockfile-pinned local TypeScript dependency before importing the verifier.
Git proof rejects shallow, alternate, grafted, included or promisor/partial-clone metadata;
the adapters disable lazy/promisor fetch, replacement/graft history and all Git transport.
Before any repository-aware Git call, validate the dedicated root-owned source and regular
config file, then read it with a neutral git-dir, explicit file, no includes and a fixed non-repository
working directory/environment. Reject unsafe config and identity drift. Exclusive controller
ownership is a prerequisite; concurrent root mutation invalidates the custody proof.
Parents and ancestry are read from raw commit objects. GitHub access is limited to the
existing fixed read-only run/job/artifact routes plus GET /pulls/<positive-number>.
A completed merged PR run may have an empty pull_requests array; exact PR metadata and
run head/repository/workflow bindings remain mandatory.

Candidate-relative enrollment has exactly 50 changed paths: the earlier 47 plus the atomic
verify-source-ci.js/test pair and one exact Android chat-test timing correction.
The two new patch groups and five-file CI reader patch use reviewed
path/status/mode/oldOID/newOID tuples in both JS delta reducers and the independent Python
migration-base validator. Generic source allowlists remain unchanged. Refresh these pins
only from the reviewed final source, never from a live request.

Prepare the final promotion proof after the separately approved merge and successful
main CI, then freeze its manifests/digest into the exact enrollment/helper packets.
Source readiness or a green PR CI grants no enrollment, backup, migration, deploy, key,
provider activation or notification-send authority.

### Migration-only and API/Worker backup preparation

The Android API/Worker bridge requires a post-101 backup, while the current database can still
have exactly the pre-99 ledger. Treat the migration and the post-migration backup as separate
approved operations, before activating the prepared FCM runtime set. The application candidate
remains publication `11954ffd6d7bf7bd9b198e7e68d2123011f091c1-38144582876-1`; changing the
controller does not require rebuilding or republishing those images.

Enroll the final reviewed controller X with its exact source CI. The previous controller is
`72ca7789b2a4cd93537b442f75c1b8258fce13a0`, tree
`8a79178d7e340c4ce7008bbf2c0b2b411e704572`. Base-to-X lineage permits only unique regular
`100644` A/M entries from the exact controller/test/runbook allowlist. Delete, rename, mode/type
change, symlink, unrelated files and dirty source are rejected. CI binds the actual X/tree,
not an assumed future head. During separately approved enrollment, preserve root-private source
custody and normalize tracked regular source files to 0644 and executable source files to 0755
inside root-owned source directories. Do not apply those modes to secrets: runtime files stay
0600 and runtime directories stay 0700. A source checkout saved with umask 077 can otherwise fail
an explicit `readUpgradeFile(..., 0644)` gate.

The pre-migration backup uses the existing Web producer operation and its original
`backups/<X>-<controller-source-CI>-1-web` directory. Its receipt must pass the complete canonical
validator: root custody, freshness, exact dump path and SHA, baseline identity, immutable restore
image, and matching pre-99 source/restored ledger. The migration does not copy that backup into
another transaction directory or rewrite its receipt.

A migration-only transition must preserve current API/Worker container identities and healthy
state, excluded services, PostgreSQL identity and the complete current secret-set inode/file
hashes. Current secret-set identity is independently observed and need not equal the API release.
The one-shot migrator consumes only current `migrator.env`; no candidate secret swap, API/Worker
restart or FCM credential read/mount belongs to this transition. Verify its actual connection,
restricted role, target cluster/database and the precise DDL/reference/trigger permissions for
0096/0097. Also verify runtime/default ACL compatibility for new tables in `profile` and `identity`;
a generic notification-schema role check is insufficient. Missing role or target proof fails
closed, without granting permissions as part of the migration controller.

Save immutable operation/plan and the complete private preparation capsule before publishing
shared ownership. Persist create/start intent before Docker mutation, identify an ambiguous
create by exact deterministic name/operation label in **all** container states, and separate
start acknowledgement from bounded waiting. Never infer that a container is absent from
`docker ps` alone. A partial ledger (including 100), foreign/multiple container, running migrator,
nonzero/unknown exit or runtime/secret drift preserves locks and evidence for an operator decision.
There is no automatic DDL retry or database rollback. Retain exact terminal containers as evidence;
terminal reconciliation does not authorize replay or deletion. Only an explicit reconciliation
reattests the unchanged boundary and removes proven owned locks, durably and resumably.

After proven exit 0 and the exact 101-row ledger, produce a **new** post-migration backup with
`PHUB_TIMEWEB_BACKUP_OPERATION_API_WORKER_V2`. It targets only the fixed published candidate and
`backups/<candidate-release-id>-api-worker`, and binds X/tree/source-CI to the immutable migration
capsule/plan and successful receipt. The expected JSON tuple ledger digest is
`34e0fb1115e0066733c6ede34ab1d9fb8fcc2842f2df192fbaefc03a97ce1c2d`; it differs from the
text migration-manifest digest used by the packaged-ledger validator. Both source/restored
ledger proofs must match. V1 Web backup behavior remains unchanged. Moving a Web dump or editing
its receipt is not compatible backup custody.

The existing V1/V2 tmpfs capacity guard remains mandatory and unchanged. It needs at least
`databaseBytes * 3 + 256 MiB` tmpfs, plus 2 GiB available-memory headroom; disk requires
`databaseBytes * 2 + 5 GiB`. Its failure never selects another storage mode automatically.
Increasing Timeweb RAM is a separately approved infrastructure change and reboots the VM,
invalidating startedAt/restart preimages; refresh and review those inputs rather than silently
rebasing an operation. The manual encrypted-disk alternative below has separate request schemas
and requires its own reviewed storage prerequisites and exact live authority.

### Manual encrypted-disk backup restore for pre-99 and post-101

This controller-source mode preserves the APK and all published API/Worker/migrator image
digests. It is not an app-image release or permission to operate the server. Use it only after a
physical rehearsal on an isolated, disposable Linux amd64 host and a fresh read-only target
preflight. Source/LOCAL mock tests and CI cannot establish production loop/LUKS/kernel behavior.
Missing tools, capacity or namespace proof is STOP; this producer never installs packages,
loads modules, changes swap/propagation, restarts Docker or falls back to plaintext storage.

The root-only fixed request remains `operator/database-backup-restore.json`. It accepts no
operator-authored paths, loop devices, sizes, mount options or container IDs. Copy its exact
fields from `validate_operation`; the two new closed schemas are:

- `PHUB_TIMEWEB_BACKUP_OPERATION_MIGRATION_PRE99_DISK_V1`: the common Web custody fields plus
  `controllerSourceCiRunId` and the fixed pre-99 JSON ledger SHA
  `025c5ee129bd583131192439d991f0dbbba4fbd19c31c1215bca5adcee9ce17c`.
  `toolCommit == controllerSha` and `releaseId == <controllerSha>-<source-CI>-1` are mandatory.
  Confirmation: `BACKUP_RESTORE_PRE99_DISK_LUKS2_KEEP_API_0D6078BE7A50`.
- `PHUB_TIMEWEB_BACKUP_OPERATION_API_WORKER_DISK_V1`: the existing V2 candidate, controller and
  successful migration capsule/plan/receipt bindings, with the exact post-101 ledger above.
  Confirmation: `BACKUP_RESTORE_API_WORKER_DISK_LUKS2_11954FFD6D7B_KEEP_API_0D6078BE7A50`.

Both require the unchanged pinned API/PostgreSQL baselines, enrolled clean controller source,
standalone helper Git-object proof and installation custody, current full-container boundary
digest, and a fresh 20–60 minute expiry. Do not replace these identities after a reboot to make
an old operation pass. Pre-99 does not invent a successful migration proof; post-101 consumes
the existing owning Node validator. Its hash-only disk exclusion cannot be downgraded to the
legacy caller-ID reference. Node independently compares helper bytes to the clean controller
checkout, then verifies fixed request/plan/storage/kernel fields and rereads actual mountinfo.

Linux prerequisites are fixed root-owned `losetup`, `cryptsetup`, `mke2fs`, `mount`, `umount`,
`findmnt`, `blkid`, `blockdev`, `dmsetup`, `systemctl` and `dockerd` binaries; loaded loop,
device-mapper/dm-crypt, ext4 and registered `xts(aes)` support; and `renameat2(RENAME_NOREPLACE)`.
Require no active swap. The operator disables its core dump and locks its Python pages before
generating the 64-byte random key. The key is passed only through cryptsetup stdin, never a
file, argv, env, journal, digest or report. Python zeroization and cryptsetup/kernel memory
zeroization are not claimed. An active swap or failed memory-lock gate stops before dump.
The canonical custom-format backup itself remains a root-private plaintext backup under the
existing backup policy; LUKS protects only the temporary restored PGDATA.

Before any database writer, prove that this process and the fixed systemd Docker daemon share
the same mount namespace and that the work directory's parent mount is private. Bind the daemon
PID/start ticks/namespace to the operation and recheck before create and start. A daemon in a
different namespace could otherwise see the unmounted underlying directory; refusal must
precede PostgreSQL initialization. No global `mount --make-private` change is permitted.

Capacity uses current read-only `pg_database_size` and available host RAM:

- Restore container memory and swap cap: exactly 2 GiB, with at least another 2 GiB available
  host memory. This is a bounded restore process, not a Timeweb RAM resize.
- Restore data target: `max(512 MiB, databaseBytes * 3 + 256 MiB)`.
- Preallocated LUKS image: that target plus `max(512 MiB, ceil(target / 20))`, rounded up to 4 MiB.
  Verify actual allocated blocks, device size and mounted free capacity; sparse allocation fails.
- Before dump, require `min(64 GiB, databaseBytes * 2 + 256 MiB) + 5 GiB` free disk and bound the
  dump process file size. After the actual dump, require the complete image size plus 5 GiB
  still free. Full allocation and the remaining reserve are rechecked. Neither estimate permits
  an oversized real dump or an unbounded Docker log.

The image is a regular root-owned 0600 file inside
`backups/.disk-restore-<sha256-of-exact-request-bytes>/` (0700). Its unique loop binding must match
backing dev/inode, offset, size and flags. LUKS2/ext4 UUIDs, mapper name, mountpoint and restore
container name derive from those immutable bytes. The private ext4 mount uses
`rw,nosuid,nodev,noexec,noatime`. Docker gets exactly that PGDATA bind with `rprivate`, two
16-MiB tmpfs mounts, no network/ports/devices/socket/env-file, read-only root, user `postgres`,
all capabilities dropped, no-new-privileges, 1 CPU, 128 PIDs, no restart and `--log-driver none`.
Check fixed entrypoint/command, image-default env plus four fixed restore variables, the exact
operation label and complete containment both before start and during lost-ACK cleanup. Actual
host/container mountinfo must prove the same mapper device, filesystem root, private propagation,
namespace inodes, PID and start timestamp; Docker inspect alone is insufficient.

The private work directory holds exact request/plan, hash-only unrelated-container boundary,
chained metadata events and storage proof. It never saves unrelated container labels, database
bytes in metadata, keys or command stderr. Metadata is fsynced to a private temporary inode,
then atomically renamed without replacement; partial `.disk-write-*.tmp` files remain incident
evidence and are not committed journal events. A separate persistent root-private process lock
uses nonblocking `flock` to exclude concurrent execute/reconcile invocations. Read-only
`--attest-disk` deliberately takes no mutation lock because the Node proof calls it recursively.

After pg_restore TOC validation, successful isolated restore and equal source/restored ledger,
prepare the existing nine-field `PHUB_TIMEWEB_DATABASE_BACKUP_RESTORE_V1` receipt. Remove only
the proven owned restore container, unmount, close mapper, detach loop and unlink the image.
Publish the receipt and dump together by atomic no-replace directory rename only after cleanup
readback and a fresh guard. Canonical consumer paths stay:

- pre-99: `backups/<controllerSha>-<source-CI>-1-web`;
- post-101: `backups/11954ffd6d7bf7bd9b198e7e68d2123011f091c1-38144582876-1-api-worker`.

The receipt's canonical dump path, SHA, baseline, immutable PG image, freshness and ledger
checks are unchanged. No receipt is admitted while cleanup is incomplete. Long reconciliation
can leave a correctly published but expired receipt; never refresh its timestamp or reuse it
by editing the receipt. A renewed backup needs a separately reviewed operation.

Only after exact live authority, invoke the enrolled helper with the frozen request:

```sh
/usr/bin/env -i PATH=/usr/bin:/bin HOME=/root /usr/bin/python3 -I -S -B \
  /opt/phub/timeweb-beta/operator/tools/<controllerSha>/control-timeweb-database-backup.py \
  --execute /opt/phub/timeweb-beta/operator/database-backup-restore.json
```

On an uncertain outcome, never rerun execute. Inspect custody and journal, then obtain exact
reconciliation authority for the same request. Expired requests may reconcile. Substitute
`--reconcile-disk` above; it never dumps/restores/formats/opens a mapper/starts a container.
It cleans only independently proven owned resources and either publishes an already durable
`PUBLISH_READY` pair or marks the operation aborted while retaining the dump privately. Intent
must precede each removal; missing resources/locks without a prior removal/unlock intent fail.
Replay, unrelated cleanup and destructive rollback are not authorized by reconciliation.

Recovery has explicit manual-stop windows: work/capsule or pending lock creation before custody
is durably recorded, image open before inode proof, mountpoint mkdir before inode proof,
corrupt committed journal, foreign entries, changed source/runtime/secrets, reboot or namespace
drift. Tests require STOP and preservation in these windows; automatic recovery is not claimed.
Never infer ownership from a matching path, remove an unproven object, rewrite a journal or
silently reset a baseline. Keep incident evidence for a separately scoped operator decision.

LOCAL checks use synthetic fixtures: both canonical consumer validators, capacity/containment,
namespace refusal, concurrent mutation refusal, partial journal writes, before/after command
ACK loss and durable-phase faults. Physical Linux rehearsal must separately verify real pinned
PG dump/restore, loop/LUKS/ext4 and kernel bind visibility, sparse/capacity refusals, ownership
drift and interrupted cleanup with exact pre/post inventory of its owned devices/mounts. Use a
disposable host, no production datasets, credentials or daemon socket sharing. A macOS mock or
a privileged Docker Desktop guest is not exact target/kernel or immutable-image admission proof.
This source preparation changes no live backup, migration, IAM key or notification state.

The migration request is the root-only file
`/opt/phub/timeweb-beta/operator/api-worker-migration.json`, schema
`PHUB_TIMEWEB_API_WORKER_MIGRATION_OPERATION_V1`. Copy exact fields from the owning validator;
include the fresh API/Worker identities, actual secret-set release ID and five file hashes,
controller X/tree/source-CI, the fixed publication/artifact tuple and a 20–60 minute expiry.
It contains no caller-authored role PASS flag. Its confirmation is
`MIGRATE_0096_0097_11954FFD6D7B_FROM_0D6078BE7A50_NO_API_WORKER_SECRET_OR_FCM_CHANGE`.
Only after exact live authority, invoke:

```sh
/usr/bin/env -i PATH=/usr/bin:/bin HOME=/root /usr/bin/node \
  /opt/phub/timeweb-beta/standard/source/scripts/run-timeweb-standard-delivery.js \
  --critical-api-worker-migration /opt/phub/timeweb-beta/operator/api-worker-migration.json
```

The sealed private plan precedes the shared pointer and provision fence. Two deterministic
read-only role-probe containers use the pinned migrator image with current API/migrator env
files and catalog queries only. They verify cluster/database, wire/session roles and required
capabilities/default ACLs. Missing `pg_control_system()` permission is `ROLE_PROOF_UNKNOWN`,
not a reason to grant it. Probe and one-shot migrator containers are retained and never replayed.
The actual Docker config image ID is read locally and bound into the plan; it is not the OCI
index digest from the published reference. Runtime env values are compared in memory and never
saved in the evidence files. This operation creates no FCM credential mount.

The immutable `migration-success.json` binds the exact container and derived `role-proof.json`;
`migration-receipt.json` remains the strict mutable phase journal. `SUCCESS` retains ownership.
After explicit reconciliation authority, use the same frozen request (expired requests may only
reconcile):

```sh
/usr/bin/env -i PATH=/usr/bin:/bin HOME=/root /usr/bin/node \
  /opt/phub/timeweb-beta/standard/source/scripts/run-timeweb-standard-delivery.js \
  --critical-api-worker-migration-reconcile /opt/phub/timeweb-beta/operator/api-worker-migration.json
```

Reconciliation proves exact exited-zero/post-101 success or untouched pre-99 with no mutating
start before `RECONCILED`; running/partial/unknown outcomes retain ownership. A capsule orphan
before publication can abort only with unchanged preimages and no started migration. Keep all
terminal evidence and containers; an aborted operation cannot be replayed or silently replaced.
A renewed attempt or cleanup is a separately reviewed decision.

V2 backup pins `controllerSourceCiRunId`, `migrationPlanSha256` and
`migrationSuccessSha256`. The enrolled Python tool reuses the source-controlled Node proof
validator instead of trusting a root-written status boolean or duplicating role schemas. Its
Node reader receives bytes through stdin and a clean environment, without ambient Docker/Compose
or Node overrides. It checks exact proof bytes/custody, actual retained migration/probe containers,
unchanged runtime/secrets and post-101 ledger at each guard. For tmpfs, only the producer's exact owned
restore ID/operation is excluded from that unchanged boundary. The disk mode instead requires
its fixed hash-only reference, source-anchored helper, and independently read kernel proof. A changed proof fingerprint stops
backup; no file relocation or receipt rewriting is available.

The mapper readback accepts cryptsetup's exact 512-bit displays `512 bits` and
`512 [bits]`. Cipher, backing loop, read/write mode, LUKS UUID, device numbers and
kernel mapper UUID remain mandatory. A different size, unit or trailing content
is a custody failure; formatting compatibility never authorizes a new mapper or
replay of an interrupted operation.

### Private mount namespace and temporary Docker runtime (V2)

Shared host mounts make the V1 disk mode ineligible: even a bind followed by `--make-private`
can propagate the initial bind before privatization. V1 keeps its refusal. The new namespace
mode creates a PID1-owned supervisor, unshares only its mount namespace, then runs
`mount --make-rprivate /` inside that namespace before creating storage. It never changes host
propagation or restarts the system Docker daemon. A parent crash leaves the supervisor holding
the namespace for a separately authorized reconciliation; it does not replay the operation.
The supervisor unit must also carry `PrivateMounts=no` (the renderer pins it): on systemd 259 a
`PrivateNetwork=yes` unit otherwise receives its own mount namespace, which contradicts the
frozen initial-mount-namespace proof and stops the operation with
`NS_SUPERVISOR_INITIAL_NAMESPACE`. `PrivateMounts=no` keeps the required private network namespace;
the supervisor still creates its private mount namespace explicitly with `unshare` and
`mount --make-rprivate /`, so host propagation is never changed.

The fixed request fields remain closed. These distinct schemas and confirmations are required:

- `PHUB_TIMEWEB_BACKUP_OPERATION_MIGRATION_PRE99_DISK_NAMESPACE_V2`, confirmation
  `BACKUP_RESTORE_PRE99_PRIVATE_NAMESPACE_ISOLATED_DOCKERD_KEEP_API_0D6078BE7A50`;
- `PHUB_TIMEWEB_BACKUP_OPERATION_API_WORKER_DISK_NAMESPACE_V2`, confirmation
  `BACKUP_RESTORE_API_WORKER_PRIVATE_NAMESPACE_ISOLATED_DOCKERD_11954FFD6D7B_KEEP_API_0D6078BE7A50`.

All earlier source, installation, expiry, server, ledger, lock and immutable image gates apply.
The supervisor and both Docker clients are bound to the original system daemon PID/start ticks
and mount namespace recorded before lock publication. A restart is drift, never a new baseline.
The parent may enter only from this frozen source namespace, through a pinned namespace FD,
and must prove its return. Namespace FDs and the mutation flock never pass to daemon children.

Before creating runtime control directories or journaling a start intent, query the exact service
and slice names with non-loading systemd listings of loaded units and unit files; both must be
absent. Query loaded units by exact name. Read a bounded, strictly parsed full unit-file inventory
and compare its first column by exact equality: systemd 259 returns exit code 1 for an empty
filtered unit-file result, and command errors must never count as absence. Reject malformed,
empty, duplicate or unknown inventory rows. Do not use `systemctl show` or `LoadUnit` for this admission: querying an implicit slice
can load an inactive default unit and make the absence probe reject its own lookup. Reject every
already loaded or file-backed name, including inactive units. Keep transient creation in `fail`
mode and attest the exact properties and cgroup limits only after creation. A start ACK loss keeps
the durable intent and requires exact-owner reconciliation; an unowned implicit slice is preserved.

The operation creates one transient root slice named `phubdiskrestore<operation-sha-prefix>.slice`
through fixed typed `StartTransientUnit` D-Bus properties. The name has no parent slice hierarchy.
Its aggregate cap is 4 GiB, 384 tasks, 2 CPUs and no swap. The supervisor service cap is 2 GiB,
256 tasks, 1 CPU; the restore scope cap is 2 GiB, 128 tasks, 1 CPU. Both are inside this slice.
Before mutation, read back systemd properties and kernel cgroup limits. No persistent drop-in,
restart, ambient unit property or caller-selected cgroup parent is accepted.

The temporary root Docker daemon uses only an operation-derived Unix socket, vfs storage,
data/exec roots inside the private LUKS mount, and fixed root-private configuration. It has no
bridge, iptables, IP forwarding, live restore or logs. The generated managed-containerd config
must bind its root/state/socket to these same paths with CRI disabled and no imports or proxy
plugins. Prove dockerd/containerd/shim executable, full argv, owner, start ticks, namespace,
service cgroup and complete member inventory. Unknown generated config or runtime version stops.
Runtime binaries, systemd and Docker parent behavior require physical admission before use.

Linux filesystem Unix-socket addresses have a 107-byte pathname limit. The alias-specific
`SYSTEMD_SUPERVISOR_PRIVATE_ALIAS_V1` strategy uses fixed `/media/.runtime/**` paths for
Docker API, managed containerd, shims, data root and exec root. `/media` must already be a
real empty root-owned 0755 directory without a mount or descendants; the producer never
creates or changes this host directory. It binds only the owned encrypted mount to `/media`
inside the proven private namespace, journals `ALIAS_MOUNT_INTENT` and `ALIAS_MOUNTED`, and
checks the mapper, mountinfo, device/inode, secure options and original source-namespace
baseline before any runtime write or client call. The independent Node consumer repeats
these alias, daemon cwd and host-absence checks before and after reads. Cleanup first removes
the restore container and stops all managed runtime processes, then journals and unmounts
the fixed `/run/containerd` mask first and the exact `/media` alias second before original
storage cleanup. The mask hides host containerd endpoints and keeps shim sockets on the
encrypted filesystem. Its host baseline is a real root-owned 0711 or 0755 directory with no
mount at or below it; live contents are never copied, hashed or changed. The unit also requires
`PrivateNetwork=yes`, with independently proven source and supervisor network namespaces,
so temporary runtime listeners cannot share the host network. Host-address checks run only in
the outer producer entry, where both pinned host addresses must be visible before any mutation.
The isolated supervisor keeps the common hostname/architecture checks and binds to the exact
request, tool, capsule, frozen source daemon, admitted unit/cgroup and source/supervisor network
namespace proofs; it must not query its private network for the host addresses. These checks do
not authorize retry or reconciliation of a unit that stopped before its durable receipt.
The producer and consumer check
managed containerd argv and full CRI plugin URI against Docker 29/containerd 2.3 semantics.
An unverified plugin-namespace JSON override is omitted; each runtime uses its own data/state
and the operation-bound task namespace. An intent with the exact owned alias
can be adopted for cleanup; absent-after-ready without an unmount intent, foreign mounts,
changed baseline or supervisor loss remain manual STOP. Old strategy artifacts fail closed;
old exact-pinned helpers remain available for their own incident recovery.

Docker 29 creates only two admitted descendants below the private alias: its exact data-root
self-bind, with one private-namespace shared peer group, and the single `nsfs` mount for the
restore container after `RESTORE_START_INTENT`. Running proof binds the latter to Docker's
`SandboxKey`, the exact container PID/start ticks and its network-namespace device/inode.
Created and exited containers have no network mount; stop/remove intent windows allow only
the bounded acknowledgement transition. Unknown descendants and unbound namespaces stop
the operation. Cleanup never unmounts these descendants directly and requires them absent
before removing the mask and alias. Python and the independent Node reader compare fresh
mount, process, container and namespace snapshots before and after reads.

Validate the fixed dockerd configuration before starting it. The supervisor drains startup
stderr with a bounded per-iteration budget and retains at most 64 KiB in memory; durable
failure receipts contain only a fixed code, exit status, byte count, truncation indicator and
SHA-256. Raw stderr, keys and database bytes never enter those receipts. A failed or unknown
daemon start keeps the operation fenced for exact-owner reconciliation.

The source client always reads the fixed system Docker socket; the restore client always names
the temporary socket. There is no fallback. Stream only the already admitted pinned PostgreSQL
image between clients, with a byte cap, timeout, bounded relay memory and parent-death signal.
No image tar or credential enters the work directory. Import admission compares ordered rootfs
layers, platform, size and image environment with the admitted source; retained RepoDigests are not
assumed. The exact private-store image ID may differ from the host-visible ID: a host Docker daemon
on the containerd image store reports the manifest digest while the isolated classic store assigns
the config digest. The accepted private ID is recorded by the `IMAGE_LOADED` journal event and is
the only ID used for container creation, stop/remove and every readback custody check. Create by
that recorded ID with `--pull never`, retaining the existing container containment contract.

Capacity requires 6 GiB available RAM: restore 2 GiB, daemon 2 GiB, host headroom 2 GiB.
The encrypted image additionally reserves `max(512 MiB, image.Size * 3 + 256 MiB)` for vfs.
Retain the full dump/file/allocation/free-space checks and 5 GiB disk reserve; the mount root
is 0700 and only its `pgdata` subdirectory is made accessible to the PostgreSQL user.

Post-101 uses `PHUB_TIMEWEB_DISK_RESTORE_EXCLUSION_V2` with the exact storage-proof hash.
Despite the historical reference name, namespace V2 excludes no container from the host
boundary. Node independently rereads unit properties, cgroup bounds and members, process
identities, containerd config hash, image/container inspect, socket custody and mountinfo.
Broker/daemon/restore must see the proven mapper with private propagation; the system daemon
must see no mapper mount or device. Older references and caller IDs cannot downgrade this proof.

Cleanup removes the owned container, proves empty restore scope, stops only the pinned daemon,
proves no managed children/socket/pidfile, then cleans mount/mapper/loop/image. Only after durable
storage cleanup may it stop the proven supervisor, prove the slice empty and remove that transient
slice. Publication and shared-lock release remain last. Exact start/stop/exit receipts bind the
request and plan. A fixed-code supervisor terminal receipt reports `MANUAL_STOP`, without stderr.

Reconciliation never starts a daemon or recreates storage. A start intent without a published
start request can prove absence; a clean exit receipt and durable stop intent can finish readback;
a collected unit after a durable release intent can prove terminal absence. Missing namespace
receipt, daemon request published without readiness, slice creation without durable identity,
unexpected supervisor exit, PID reuse, changed source or foreign members are manual-stop windows.
Preserve the lock and all incident evidence rather than guessing ownership or repeating execute.

LOCAL mock and cross-language tests do not establish Linux support. Before any live enrollment
or backup, obtain a separately authorized disposable Linux amd64 rehearsal covering real
systemd/Moby/containerd versions, pinned PG restore, shared-host mount non-propagation, aggregate
cgroup caps, caller crashes, relay parent-death custody, every manual-stop window and cleanup
inventory. A fresh production resource/tool preflight is then required. This source mode grants
no VM order, server preparation, migration, FCM activation or push authority.

Controller source compatibility additionally admits the atomic 20-file native-bookings patch
whose exact old/new object IDs and modes are pinned independently in Node and Python. All 20
must match; missing files, extra paths, mode/status/OID drift fail. Ordinary mobile/ADR paths
are not added to the controller allowlist. The already published app/migrator images remain
frozen; this source exception does not upgrade an installed APK.

### Terminal slice proof on systemd 259

After the owned transient restore slice is stopped, `systemctl show` may synthesize a
`loaded/inactive/dead` implicit slice. The active slice identity and durable journal shape remain
unchanged. Terminal proof accepts only the exact default non-transient form: empty cgroup,
fragment/source/drop-ins/unit-file state/job/invocation, all resource limits `infinity`, no unit-file
inventory entry, no cgroup path and no members. It requires the existing owned release intent and
storage/unit cleanup history. The implicit branch never stops or adopts a unit. A legacy operation
stopped at that proof needs fresh exact-owner continuation custody; never replay its execute or
silently replace its installed helper, request or recovery claim.

The disposable Compose unavailable-Web check requires either Compose exit status 1 or an actual
owned strict HTTP-helper rejection immediately after Compose returns before readiness. A module-local
error brand distinguishes that rejection from generic errors, missing errors or spoofed names/codes.
Both paths require the exact newly recreated owned running `sleep 60` fixture with `starting` or
`unhealthy` health. Unexpected exit/status/identity/command/health fails with bounded diagnostics. A failed first-attempt main CI remains ineligible; rerunning it does not grant delivery.

## Closed Web rollout for the game creation wizard in PR #712

Use schema `PHUB_TIMEWEB_CRITICAL_WEB_712_DIRECT_OPERATION_V1` with the existing
`--critical-web`, `--critical-web-recover`, and `--critical-web-reconcile` entry points.
The request remains at `/opt/phub/timeweb-beta/operator/web-upgrade.json`. This profile
binds the serving API and Web to the known `492937113c0f…-45892594868-1` release and
its exact immutable image references. Read the current container IDs before minting the request.

The application anchor is `323afc7c83cf43764940c7562c54c5ad21fc20c0` and only its six
reviewed Web changes may differ from the installed source. The controller successor may
modify only `scripts/timeweb-critical-web.js`, the backup producer
`scripts/control-timeweb-database-backup.py`, their tests, and this runbook. It must be the
exact current `main` with full first-attempt CI. Publish that same successor through the
canonical V2 publisher so the controller, candidate, source CI, and manifest agree.

Retain the exact owner messages as UTF-8 without a trailing newline in root-only `0600`
`operator/web-712-restore-waiver.txt` and `operator/web-712-direct-observation.txt` under
the Timeweb root. The source pins both messages separately. The backup waiver applies to
control restoration only and is scoped to the exact operation, predecessor, and post-0120 ledger.

Use the existing production backup tool's
`--prepare-app-only <candidateSha> <publicationRunId> web-712-integrity-only`.
Its plan, execution, and terminal reconciliation must prove a fresh dump with its SHA-256,
PG16 table-of-contents check, and source schema/security/account evidence. The dump ceiling is
4 GiB and the disk reserve remains 5.25 GiB. Pass the resulting `backupOperationSha256` in
the Web request and set the Web deadline no later than the backup operation deadline.
The receipt records `freshDumpRestored: false`. The controller verifies the terminal journal,
dump hash, and live ledger before acquiring the Web lease. While holding that lease it
rechecks the sealed evidence and database identity before activation. The backup and Web
transaction directories use the same release ID with suffixes `-api-web` and `-web`.

Set the confirmation to
`UPGRADE_WEB_712_DIRECT_<CANDIDATE_FIRST_12_UPPERCASE>_FROM_<PREVIOUS_WEB_DIGEST_LAST_12_UPPERCASE>_KEEP_API_492937113C0F`.
The profile runs the existing Web image smoke and 61 rounds of direct private/public API and Web
checks over 15 minutes. Failure triggers rollback to the exact previous Web image. Receipts
record Timeweb monitoring and Email/Telegram alert delivery as unverified with the owner's
explicit exception. The activation scope is Web only.

## Closed Web-only release over installed API 8158

This source preparation does not enroll a controller/helper, publish images, produce a live backup,
activate Web, migrate, send notifications, change permissions/secrets or modify routing. Those
transitions keep their exact-target authority and fresh host prerequisites. Automatic eligibility
and the original critical-Web V1 pins are unchanged. PR #374 and #401 are historical patterns, not
eligible sources for this mixed installed runtime.

The separate `PHUB_TIMEWEB_CRITICAL_API8158_WEB_OPERATION_V1` schema uses the same request keys and
manual `--critical-web` / recovery / reconcile entry as V1. It pins API release
`8158ac445c9ff3e4b4bcee95bbd8e10c564b9a8d-39366813227-1` and API digest
`sha256:47bce1fab22cb47d99fa5391764dd20c8c1f53a31550eab2a759b512a4411839` independently of Web
rollback release `0d6078be7a50ed3f5761d66071527be003bd568f-37038298584-1`, source
`0d6078be7a50ed3f5761d66071527be003bd568f`, tree
`5e50be3cb680e0c9db5faf3fcf3fca57ccdedaa4`, Web digest
`sha256:af11244292c1e0d50308eff3794fc643a97c551ceb263a05a58ead4e22f04127`.
Its reviewed whole-runtime anchor is `af25d36a7d6dc81247215192c5bc3263b9eef62a`, tree
`4ad17fbb9313787049633362af8d88b7ec84857e`; exact trimmed raw no-renames NUL delta from Web baseline
has SHA-256 `dab37af6a0c7c7db4f9bb0a452cce57ecb4dcf14315978b5de08998f8d3a6e37`. The anchor contains
merged PR #449 (OAuth fallback page), PR #450 (closed Web route) and PR #451 (trigger communications)
with its later reviewed Web merges. Its Web runtime/bundle delta is the previously reviewed static
`apps/web/public/android/oauth/yandex/index.html` fallback page plus the reviewed Web advance below.
Pairing with the app build is explicit: the page's primary return action completes login only on APKs
that contain PR #449 (`padlhub://oauth/yandex` intent filter and FALLBACK parser); older app builds
receive only the retry link, supported-links/VPN/update guidance and the SMS alternative, and the
existing https App Link remains the primary return path in every case.

The renewed review for this advanced anchor records that the Web advance is not reachable over
installed API8158 and that `paid JOIN stays disabled over API8158`:

- paid JOIN is dead code in the production browser gateway: `apps/web/src/auth-gateway.ts` only
  declares the optional `getGameJoinConditions` method and never implements it, so `canPaidJoin` in
  `apps/web/src/GamesPage.tsx` is false, the paid entry point is unreachable and the legacy free
  JOIN/LEAVE/waitlist path is unchanged. The API side is double-gated as well: API8158 sets
  `priceSummary: null`, adds `PAY` only for `SEAT_RESERVED`, and has no production seat-reservation
  writer, so no game can request the paid flow. `GET /games/{id}/join-operation`,
  `requiresPriceConsent` and the commercial join body do not exist in API8158 and are never emitted
  by the shipped Web.
- notification `EMAIL` channel and the new categories are hidden by server data: only channels and
  categories returned by the installed API are rendered and echoed back, and API8158 returns only
  `IN_APP`/`PUSH`; the settings PUT is unchanged from the previous anchor. The iOS push endpoints
  are SDK-only additions and are not referenced by the Web client.
- `packages/api-sdk/src/index.ts`, `contracts/openapi/user/v1/openapi.yaml` and `package-lock.json`
  advanced with main and are intentionally no longer byte-identical to API8158; the reviewed guards
  are the Web build input equality for `apps/web/Dockerfile`, the static dead-capability assertions
  in `scripts/timeweb-critical-web.test.ts` and the existing gateway test that asserts
  `getGameJoinConditions` is undefined. No new Web runtime dependency, Dockerfile, deploy or routing
  input changed. Enabling the paid JOIN capability requires a separate API release and its own
  review; this bridge never widens it.

A containing merge must preserve that anchor and change exactly three existing regular `100644`
files: `scripts/timeweb-critical-web.js`, `scripts/timeweb-critical-web.test.ts` and this runbook.
Additions, subsets, duplicate paths, renames, deletions, other build/runtime/workflow changes reject.
Later main drift requires renewed compatibility review; never advance pins merely to pass a gate.
Candidate/controller must equal exact current main and have full first-attempt push CI.
Confirmation is `UPGRADE_API8158_WEB_<CANDIDATE12>_FROM_<PREVIOUS_WEB_DIGEST_LAST12>_KEEP_API_8158AC445C9F`
with uppercase hexadecimal segments.

The Web uses the existing Home subscription selection (not a complete canonical subscriptions list),
existing JOIN/LEAVE delegation, and branding/participant rendering. SDK, user-v1 OpenAPI, lockfile and
Web Dockerfile match API8158. Production Web omits the advisory join-conditions capability. No password
login/reset/contact writer is exposed. Support routes exist in API8158, but before activation obtain
fresh read-only proof of migration `0098_support_tickets` and its live tables/role boundary. Missing
support schema is not authority to migrate as part of this Web-only release. Authenticated product
journeys and native/store acceptance remain separate from source/CI/HTTP health evidence.

### Current-API backup producer

The canonical producer adds two explicit, production-only schemas:

- `PHUB_TIMEWEB_BACKUP_WEB_API8158_V1`: existing network-none tmpfs restore engine.
- `PHUB_TIMEWEB_BACKUP_WEB_API8158_DISK_NAMESPACE_V1`: existing encrypted-disk restore in the private
  systemd/Docker namespace, with existing custody, cleanup, uncertainty and reconciliation gates.

Both use the common V1 backup request fields plus mandatory `profile: "production"`, `releaseId`,
`controllerSourceCiRunId`, `expectedLedgerSha256`. `toolCommit == controllerSha`, and `releaseId` is
`<controllerSha>-<controllerSourceCiRunId>-1`, NOT the publication release id. The ledger is exactly
102 rows with canonical tuple digest
`b9bfd91a3985de51b323d9955325b5edabc22b42cfc350bddebe811ca42c2f85`.
No new migration proof fields belong in these Web schemas. Bind fresh complete API/Postgres snapshots
(id, image, imageId, releaseId, revision, zero restarts, startedAt); the API source/release/digest and
Postgres image are pinned, while snapshot identities are reattested exactly throughout. Before
executing installed JavaScript, the producer authenticates the root-owned controller checkout,
HEAD/tree, clean status and every tracked file, then invokes the fixed source validator with clean
environment/JSON stdin. It rejects an active migrator or any unrelated container-boundary drift.

Choose the schema from fresh raw database size, available memory, disk and immutable restore-image
facts using the producer's pure `web8158_restore_schema` function: tmpfs if its existing capacity
formula passes, otherwise private namespace only if `namespace_sizing` passes. The legacy restore
planner's schema and ambiguous `namespace`/`disk` labels must NOT be copied into this request.
There is no automatic fallback after a failed execution. Insufficient capacity/custody stops before
activation; a local capacity calculation does not prove Linux restore capability.

Confirmations are `BACKUP_RESTORE_WEB8158_<CONTROLLER12>_KEEP_API_8158AC445C9F` for tmpfs and
`BACKUP_RESTORE_WEB8158_PRIVATE_NAMESPACE_<CONTROLLER12>_KEEP_API_8158AC445C9F` for private disk.
Existing standalone tool source-proof/installation, operation expiry, exact command/target and manual
entry rules remain mandatory. Live tool installation and backup/restore execution require separate
authority. Never retimestamp, copy or rewrite a previous receipt to fit the new request.

Both producers retain the validated request bytes as `backup-operation.json` beside the canonical
receipt/dump under `backups/<controllerSha>-<sourceCiRunId>-1-web`. The receipt binds installed API8158
and the exact restored/source ledger. A namespace publication carries that unchanged request only
after verified restore and storage cleanup. The Web transaction remains
`backups/<candidateSha>-<publicationRunId>-1-web`; it reads the original producer directory and binds
receipt, dump hash, request hash, source/controller/CI and complete API snapshot. Recovery uses the
same immutable binding. A missing, stale, copied, foreign, degraded or different-ledger proof rejects.

### Strict observation and activation prerequisites

The closed Web route explicitly requests production backup validation, including the original V1.
It reads the tracked observability contract as `0644`, provider/alert inputs as root-only `0600`,
and validates their contents against actual wall time. Shared beta defaults cannot weaken this route.
The approved trusted provider-readback process must refresh snapshots within the existing 30-second
freshness budget through preparation, activation, all 61 rounds over 900 seconds, and final receipt.
A one-shot snapshot is insufficient. Missing/stale provider data, active incidents, invalid alerts
or credentials in readback stop; no direct-observation or degraded-backup waiver is introduced.

Before live execution verify the installed API_WORKER descriptor/receipt, full unchanged API/Worker/
Realtime/ingress/dependency identities, secrets, no active lock/migrator, canonical same-run artifact,
prior Web image, fresh current-API backup, and actual Compose rendering with the installed descriptor
and existing FCM credential source. Pull/smoke/up remain Web-only; `up -d --no-deps web` never applies
rendered backend labels/images. Retain the exact prior Web digest for rollback. Product QA includes
Home/profile/subscriptions/support; health checks do not prove those authenticated journeys.

## CUP Support STAGING from the current LK2 session

Use `PHUB_TIMEWEB_API_WEB_CUP_SUPPORT_OPERATION_V1` with the existing `--critical-api-web`
entry point. Start with the production API/Web request and add `backupOperationSha256`,
`ownerRestoreDecisionSha256`, `ownerAlertDecision`, `expectedCurrentSecretSetReleaseId`, `candidateSecretHashes`
(all five secret-set files), and `expiresAt` in canonical UTC. Append
`_CUP_SUPPORT_STAGING` to the confirmation. The published
candidate and enrolled controller must be the same exact commit. Keep application commit
`62da4b92e65a02488f893b7ebc53d8b86faca9c9` in its history through a merge that preserves the
commit. The profile admits the pinned OpenAPI and runtime environment contract blobs and the
reviewed controller files. It accepts only the installed API/Web predecessor
`b81a2ec93f384d3d40aeb9b39eabdeaa4929ff61-45606826648-1` and its known runtime secret set.

The owner waived physical database restoration for this specific release. Use the existing
backup controller with `--prepare-app-only <candidateSha> <publicationRunId> cup-support-integrity-only`.
Place the exact UTF-8 owner message bytes in the root-owned `0600` file
`operator/cup-support-restore-waiver.txt` without adding a newline. This input is required for
plan and dump creation. The resulting request must name the pinned predecessor and uses
`PHUB_TIMEWEB_CUP_SUPPORT_FRESH_BACKUP_V1`. Run the existing backup plan, execute, and terminal
readback before the rollout adds its plan and receipt to the same backup directory. The helper
takes a fresh candidate-bound database dump, validates SHA-256 and the PG16
table of contents, and records `freshDumpRestored: false`. Use the hash of the resulting sealed
`owner-restore-decision.json` for `ownerRestoreDecisionSha256`. The fresh dump preflight requires
11.75 GiB free. Keep the previous API and Web images and the predecessor's sealed release evidence,
including the Station archive, available for recovery.

For this release the owner replaces the notification delivery and recovery drill with direct HTTP
observation. Store the exact approval message bytes in the root-owned `0600` file
`operator/cup-support-alert-waiver.txt` without a trailing newline. The request's
`ownerAlertDecision` uses `PHUB_TIMEWEB_CUP_SUPPORT_ALERT_DECISION_V1`, authority
`ROOT_OPERATOR_ATTESTED_OWNER_MESSAGE_V1`, the `messageSha256`, its `codex-user-message-sha256:`
reference, `receivedAt` in canonical UTC, and `scopeSha256` from
`cupSupportAlertScopeSha256(operation)`. The operation, current predecessors and published package
are bound together.

The owner separately authorized substituting the Timeweb monitoring readback with the same
direct HTTP observation for this release. For this option, store the exact second approval in
root-owned `0600` `operator/cup-support-provider-waiver.txt` without a trailing newline. Add
`ownerProviderDecision` with schema `PHUB_TIMEWEB_CUP_SUPPORT_PROVIDER_DECISION_V1` and the same
authority and scope format, using the second approval's digest and timestamp. The controller
verifies both messages separately and includes both decision digests in the release evidence.
It leaves provider monitoring settings enabled and records
`NOT_CHECKED_OWNER_APPROVED_DIRECT_HTTP` without a provider readback hash.

Operations using only the alert decision refresh the existing Timeweb monitoring readback before
and throughout the rollout. A provider capture that reports HTTP 2xx can enter this profile only through the
existing independently reviewed native capture and trace. Publish the three original JSON
strings as `captureBundle`, `captureReview`, and `captureTrace` under schema
`PHUB_TIMEWEB_CUP_SUPPORT_NATIVE_MONITOR_EVIDENCE_V1` in
`observability/cup-support-native-monitor-input.json`. Refresh this root-owned file atomically;
when present, a stale or invalid native file fails admission. The native provider evidence
keeps its HTTP 2xx semantics. The direct application checks require exact HTTP 200.
The executor records 61 private and public API/Web HTTP samples over at least 900 seconds,
including both latency series, and rolls back on a failed HTTP probe or another rollout guard
failure. The terminal receipt binds the direct HTTP observation and records the applicable
provider and alert evidence status.

Provision one independent 32-byte key for the LK2 API and the CUP Support STAGING verifier.
Use the same canonical unpadded base64url key on both sides, keeping the Support form behind
its existing access gate. Place the key with one trailing LF in the root-only `0600` file
`/etc/phub/timeweb-beta-candidates/<releaseId>/cup-support-handoff.key` under a root-owned
`0700` directory. From the enrolled clean source, call
`provisionTimewebCupSupportHandoffRuntimeSecrets({ releaseId, expectedSourceSha, expectedSourceTree })`.
The helper stages the original files byte for byte and appends only the handoff flag and key to
`api.env`. It changes no active settings. Seal the staged file hashes from
`describeTimewebRuntimeSecretSet` before execution. Key material stays out of command arguments,
receipts and logs. Remove the temporary key input after verifying custody of both staged copies.

The executor journals the configuration swap, starts API then Web, and checks the complete running
API environment against the exact image defaults and configuration. Worker, Realtime, migrator,
database and ingress remain outside the transition. Use the normal `--critical-api-web-recover`
for an interrupted or failed rollout and `--critical-api-web-reconcile` for terminal evidence.
Recovery restores the original environment before restoring the old API image. A proof already
issued may remain valid for up to 90 seconds, so keep or return the Support ingress to its closed
state during recovery. Confirm the test account can create exactly one request through its current
LK2 session and see the request in Staff before opening the Support form.

## Dormant JOIN Web/env transition after notification 0105

This is a bounded profile of the existing `--critical-api-web` executor. Source preparation
is not permission to publish images, enroll a controller, provision secrets or change Timeweb.
The operator must first receive explicit authority for the exact candidate and staging target,
and exclusive custody from the active backup/deploy owner. JOIN and live remain disabled.

The fixed request path remains `/opt/phub/timeweb-beta/operator/api-web-upgrade.json`.
Use schema `PHUB_TIMEWEB_JOIN_DORMANT_API_WEB_OPERATION_V2` with the exact fields validated by
`scripts/timeweb-join-dormant-profile.js`: target `lk2.padlhub.su`, enrolled `controllerSha`,
canonical `candidateSha`/`candidateTree`, green `sourceCiRunId`, first-attempt `publicationRunId`,
`artifactId`, `artifactDigest`, `manifestSha256`, actual `expectedApi` and `expectedWeb`
(each `id`, immutable `image`, `releaseId`), `expectedCurrentSecretSetReleaseId`,
`candidateSecretHashes` (all five existing secret-set files), `verifierPublicKeySha256`,
`notificationBundleSha256`, `expectedExcludedSha256`, `post105BackupOperationSha256`, canonical UTC `expiresAt`, and confirmation
`DEPLOY_DORMANT_JOIN_API_WEB_<CANDIDATE12_UPPER>_FROM_<OLD_API12_UPPER>_NO_JOIN_NO_PROVIDER_WRITES`.
Forward execution requires an unexpired window of at most one hour. Recovery uses the sealed
operation even after expiry and does not need GitHub availability.

Prerequisites are deliberately strict:

- A clean, reviewed, merged controller with main CI; one immutable canonical candidate and
  first-attempt publication, with image provenance and offline API/Web smoke. Runtime is frozen
  at source `518be74e95b1f00f0d04671b343318143a759e9c`. Both the terminal notification API source
  and the new candidate must descend from this anchor. An older notification source such as
  `6500726d` deliberately fails; it needs a separately reviewed compatibility proof. Later source
  may change only the explicit
  controller/test/runbook files in `JOIN_CONTROLLER_FILES`, including the separately owned Python
  backup fixes. Application code, SQL, dependencies, Compose, executable modes, symlinks and
  renames fail this profile. The old profiles and their closed historical proofs are unchanged.
- PR468's notification-prefetch CLI and migration declarations have one closed compatibility
  bridge in `validateJoinRuntimeTail`: both exact `100644/M` blob transitions must be present
  together. The runner is pinned from `8489049616f991e019b70a8199fcaa5dd4650aa8` to
  `13cae992f42fb040f221299eecb09ca98896ac39`; the migration declaration is pinned from
  `9f776e939e9880fecf65738ec4c4f52923afe591` to `02465a0e0f2812efc547380729405199fda5e3f1`.
  Neither path enters `JOIN_CONTROLLER_FILES`; partial pairs, duplicate entries and any later
  blob, mode, status or object-type change still stop. This bridge applies to both the
  candidate/controller tail and the anchor/terminal-notification tail. It supplies no migration,
  enrollment or deployment authority and does not adopt any unverified runtime or backup.
- PR469's Zod security/runtime patch has a separate closed fourteen-blob compatibility group:
  eleven exact Zod 4.6.7 workspace pins, their root lock, the rebuilt trusted-inventory runtime and
  the gift-catalog bounded-input regression. These paths stay outside `JOIN_CONTROLLER_FILES`.
  The group is admitted only with held Git context from anchor `518be74e95b1f00f0d04671b343318143a759e9c`
  to merged source `cccae751ad4134382b2e350db30e93e47099209d` / tree
  `0403f08abcefdce80b7d9974e630238de6ac8eb0`. Every path must occur exactly once with the pinned
  old/new blob OIDs and `M/100644/blob` metadata. Missing/duplicate peers, any later source/tree,
  reverse transitions or changed bytes/status/type/mode fail closed. The two-file PR468 bridge
  remains independently atomic. The candidate-to-controller call supplies no runtime-source
  context and cannot consume the fourteen-file dependency/runtime exception. Only the
  anchor-to-candidate and anchor-to-terminal-notification checks supply context derived from
  held Git objects. This is adoption of one reviewed runtime security patch, not a generic
  dependency allowlist or a new runtime anchor. Full green main CI, deterministic generated-bundle
  rebuild/direct-execution denial and one canonical five-image publication for that exact source
  remain required. This bridge grants no publication, enrollment, migration, secret or deployment
  authority and cannot substitute earlier notification or POST105 receipts.
- A terminal `RECONCILED/SUCCESS` notification-0105 baseline. Hash the eight exact files
  `operation`, `plan`, `capsule`, `receipt`, `observation`, `descriptor`, `apiIdentity` and
  `workerIdentity` as done by `validateJoinNotificationBinding`; the operation binds the resulting
  bundle digest. Actual API/Web and every excluded component must match that sealed lineage.
  Worker, Realtime, Postgres and infrastructure cannot be adopted from an unverified live state.
- A fresh strict backup independently restored against the exact **post-0105** ledger, with both
  `sourceLedgerSha256` and `restoredLedgerSha256` equal to `NOTIFICATION_POST_LEDGER`. Existing
  backup file hash, size, freshness and service identity checks still apply. There is no degraded
  fallback. Use the original rich POST105 producer receipt and terminal attestation described below;
  a PRE102 receipt, projection, renamed directory or generic V1 receipt cannot satisfy this gate.
- A separately authorized, securely prepared candidate secret directory at
  `/etc/phub/timeweb-beta-candidates/<candidate-release-id>/timeweb-beta`. The profile never
  creates keys or credentials. Old `api.env` bytes are an immutable prefix; append only the
  missing JOIN/owner/delegation fields. Require `GAME_COMMERCIAL_JOIN_ENABLED=false`, existing
  `SUBSCRIPTION_RUNTIME_WARN_MODE=OFF`, owner/quote base URLs, integration token, canonical RSA
  private keyring, active key ID, issuer and audience. The active public SPKI DER fingerprint must
  equal the separately approved verifier on `lk-primary-147`, even while JOIN is disabled.
  Existing fields cannot be overwritten. Worker/Realtime/migrator env bytes remain identical;
  only the release identity marker changes. Do not log any env values or key material.
- Fresh strict provider monitoring and alert delivery evidence, the normal root-owned path and
  filesystem checks, no migrator, no ambient Compose overrides, free shared deployment/provision
  locks, and the verified rollback images. Profile evidence strictness uses the existing
  `production` validators; the selected runtime remains staging and is not promoted to live.

Under separately granted execution authority, invoke the unchanged controller entry points:

```sh
node /opt/phub/timeweb-beta/standard/source/scripts/run-timeweb-standard-delivery.js \
  --critical-api-web /opt/phub/timeweb-beta/operator/api-web-upgrade.json
```

The sealed plan binds the old descriptor, exact secret inode/device/file hashes, excluded
runtime, candidate digests, backup and notification bundle. The executor obtains both locks,
journals `SECRET_SWAP_INTENT`, uses the existing recoverable secret-directory swap, starts API
then Web with `--no-deps`, and never restarts Worker/Realtime. Actual API process env is checked
before and after activation and on every observation. It records 61 private and public samples
per service across at least 900 measured seconds, separated by at least 15 seconds, with no
restart or configuration drift. Both p95 values must be strictly below API 1500 ms / Web 1000 ms.
The proof binds operation, plan, candidate and original authorization window. No provider-write
or booking/debit probe belongs to this smoke. Use GET/OPTIONS contracts only; keep JOIN false.

Before installing the descriptor it journals `BASELINE_INTENT`. The installed kind is
`API_WEB_JOIN_DORMANT_0105`, retaining the verified Worker/Realtime digests and referencing
separate operation/plan/observation/provider/alert evidence. It does not claim a canonical
all-component release. `SUCCESS` retains both locks until explicit readback reconciliation:

```sh
node /opt/phub/timeweb-beta/standard/source/scripts/run-timeweb-standard-delivery.js \
  --critical-api-web-reconcile /opt/phub/timeweb-beta/operator/api-web-upgrade.json
```

Reconciliation validates the measured proof and exact terminal runtime/secret/descriptor state,
writes `RECONCILED`, then releases owned locks. Repeating an already reconciled readback with
the exact original request performs no activation and does not rewrite the receipt.

For a failed or interrupted transaction, use `--critical-api-web-recover` and the same fixed
request path under recovery authority. Recovery follows the sealed plan, restores Web and the
old secret directory **before** restoring the old API, and removes only the exact owned candidate
descriptor. A lost acknowledgement of either rename is resolved from exact inode layouts,
including the temporary missing-target GAP. If Web restoration fails, API restoration is still
attempted after secret restoration. If secret restoration fails, the old API is not started.
Foreign files, inode drift or ambiguous layouts retain custody and fail closed. Partial recovery
leaves `ROLLBACK_FAILED` and locks held. Missing sealed preparation evidence likewise preserves
locks as `join_incomplete_preparation_preserved`; do not delete locks or retry deployment by hand.
No part of this source profile authorizes JOIN activation, live rollout, real bookings or debits.

### Post-0105 restore proof for dormant JOIN

The existing Python namespace backup engine has the bounded production profile
`PHUB_TIMEWEB_JOIN_POST0105_BACKUP_NAMESPACE_V1`. It does not enroll itself or grant host authority.
After the current backup/deploy owner releases custody and notification migration/API-Worker rollout
is terminal `RECONCILED/SUCCESS`, obtain separate authority for this exact backup request and target.
Keep JOIN, live and provider writes disabled throughout. Source tests alone are not a restore proof.

Use the existing fixed request `/opt/phub/timeweb-beta/operator/database-backup-restore.json` and
installed helper entry point. The request has the PRE105 tool/source/installation/config/boundary
fields plus `notificationBundleSha256`, production `profile`, exact current seven-field API and
Postgres snapshots, and `expectedLedgerSha256=NOTIFICATION_POST_LEDGER` (105 entries).
`releaseId` is `<controllerSha>-<controllerSourceCiRunId>-1`; `toolCommit=controllerSha`;
`confirmation=BACKUP_RESTORE_JOIN_POST105_PRIVATE_NAMESPACE_KEEP_RUNTIME`.
`controllerPromotion` is forbidden. The original notification bundle authenticates the API baseline;
there is no fallback to the old API8158 pin. Postgres retains its existing immutable identity pin.

Before the first work-directory/lock write the producer requires fresh source CI, exact enrolled
controller config bytes, original terminal notification evidence, full API identity, unchanged Web
container identity, and the original runtime secret-set inode/file descriptor. Its durable
`POST105_BASELINE_ADMITTED` record binds those hashes to the raw backup operation and is itself
bound into the networkless supervisor handoff. After the dump, the same baseline and post-0105
catalog/ledger/role/security preimage must still match before storage creation or restore.
`POST105_BASELINE_RECHECKED` seals that second observation. Drift preserves the owned transaction
for guarded recovery; it never retries dump/restore or adopts a new baseline.

The producer uses the existing isolated namespace/daemon and full owner/ACL dump, prepares only
allowlisted roles in the fresh restore cluster, restores in a single transaction, and compares the
restored ledger, owners, ACLs and role closure to the original preimage. The original canonical
`backups/<releaseId>-join-post105/` directory contains exactly `backup-operation.json`,
`preimage-proof.json`, `database-backup-receipt.json` and `database.pgcustom`. The rich receipt schema
is `PHUB_TIMEWEB_JOIN_POST105_BACKUP_RESTORE_V1`; it binds the operation, notification bundle,
post-0105 preimage, package/catalog descriptors, restored security/role hashes and actual dump.
Completion must fall within the operation expiry; the JOIN consumer also requires receipt age
at most one hour. Recovery never refreshes that timestamp or mints new forward authority.

The same installed helper's existing `--attest-disk` entry returns
`PHUB_TIMEWEB_JOIN_POST105_BACKUP_TERMINAL_V1` only after exact journal/handoff verification,
restore/security verification, publication/reconciliation, and absence of the owned unit, slice,
cgroup, mount, loop and mapper. This terminal check is read-only and uses the original artifacts;
it does not call GitHub, inspect the former API/env baseline, or repopulate forward CI authority.
A subsequent dormant JOIN API/env transition under the **same enrolled controller** leaves it
verifiable. A later controller enrollment is outside that historical scope and requires an explicit
custody/proof transition. Do not silently adopt a newer source/config.

The JOIN V2 operation binds the raw backup request digest in `post105BackupOperationSha256`.
The JS consumer reads the original four files, hashes the actual dump and installed helper receipt,
requires the terminal attestation, and reattests this sealed reference before activation, before
installed-baseline publication and during reconciliation. Legacy V1/degraded/PRE102 consumers and
the frozen one-operation early-exit recovery remain unchanged. No staging readiness claim may be
made until this producer actually completes its isolated restore and the dormant rollout/smoke
has passed on Timeweb.

## One-time adoption of a manual Compose baseline (beta only)

The running beta was promoted by hand outside the enrolled controller, so its installed descriptor
carries the manual kind `SIMPLIFIED_FULL` and no canonical rollout receipt exists; meanwhile
`readInstalledApiBaseline()` refuses that kind and blocks every controller route on that host.
Adoption is the explicit one-shot bridge: it verifies the already-running promotion and records it
as the canonical installed baseline, without activating, pulling, restarting, migrating, restoring or
writing a receipt it did not observe.

Authority: beta only (`profile: "beta"`); production is refused before any read. The entry point is
the adoption module's own executable, deliberately outside the enrolled
`run-timeweb-standard-delivery.js` runner (the PR468 JOIN bridge pins that runner's Git blob, so a
one-shot adoption must not edit it). It runs as root on the enrolled host against the fixed path
`/opt/phub/timeweb-beta/operator/adopt-manual-baseline.json`,
target `lk2.padlhub.su`/`8886471`/`262717`, `expiresAt` 20-60 minutes ahead (an adopted baseline stays
readable after expiry) and
`confirmation=ADOPT_MANUAL_BASELINE_<sha12UPPER>_KEEP_SECRETS_<secretSet.releaseId12UPPER>`.

```
{ "schema": "PHUB_TIMEWEB_ADOPT_MANUAL_BASELINE_V1", "profile": "beta",
  "controllerSha": "<40-hex reviewed controller sha>", "controllerTree": "<40-hex controller tree>",
  "target": { "hostname": "lk2.padlhub.su", "serverId": 8886471, "projectId": 262717 },
  "release": { "releaseId": "<sha>-<publicationRunId>-1", "sha": "<40-hex>", "tree": "<40-hex>",
               "sourceCiRunId": "<run>", "publicationRunId": "<run>", "artifactId": "<id>",
               "artifactDigest": "sha256:<64-hex>", "manifestSha256": "<64-hex>" },
  "images": { "api": "sha256:<64-hex>", "web": "sha256:<64-hex>", "realtime": "sha256:<64-hex>", "worker": "sha256:<64-hex>", "migrator": "sha256:<64-hex>" },
  "containers": { "api": { "id": "<64-hex>", "image": "ghcr.io/z6v6e6r/phub-api@sha256:<64-hex>" }, "web/realtime/worker": "same digest-bound id+image shape" },
  "expectedCurrentBaseline": { "releaseId": "<previous canonical release>",
                               "descriptorSha256": "<64-hex>", "currentDescriptorSha256": "<64-hex>" },
  "secretSet": { "releaseId": "<previous canonical release>", "files": { ".release-identity.json": "<64-hex>", "api.env": "<64-hex>", "worker.env": "<64-hex>", "realtime.env": "<64-hex>", "migrator.env": "<64-hex>" } },
  "expiresAt": "<now+30m ISO-8601>",
  "confirmation": "ADOPT_MANUAL_BASELINE_<SHA12>_KEEP_SECRETS_<SECRETRELEASE12>" }
```

`expectedCurrentBaseline.releaseId` must differ from `release.releaseId`; `secretSet.releaseId` must
equal it because adoption keeps the installed secret set byte-for-byte.

A previous adopted baseline is a canonical parent too: consecutive manual Compose promotions can be
adopted one on top of another while a controller-source delivery route does not exist. The receipt
records the adopted parent release id and its exact `previousBaselineSha256`, so the chain is explicit.

Precondition (P1.4): run the command from a clean, root-owned checkout of exactly the reviewed
`controllerSha` at `/opt/phub/timeweb-beta/releases/<releaseId>/source`. The current beta host does not
yet have that checkout; creating it is the P1.4 step and is not performed by this script. Before any
evidence collection or write the script reads its own checkout (`git rev-parse HEAD`,
`HEAD^{tree}`, `git status --porcelain --untracked-files=all`) and refuses a dirty or different
source (`controller_source_dirty` / `controller_source_mismatch`). There is deliberately no
`--expected-source-sha` flag: the request's `controllerSha`/`controllerTree` bind the exact executed
source in code and in the receipt. Run:

```
/usr/bin/env -i PATH=/usr/bin:/bin HOME=/root /usr/bin/node \
  '/opt/phub/timeweb-beta/releases/<releaseId>/source/scripts/timeweb-adopt-manual-baseline.js' \
  /opt/phub/timeweb-beta/operator/adopt-manual-baseline.json
```

Before writing it binds the executed controller checkout as above, then re-verifies the source CI
run with the same job-level checks as the canonical `verifySourceCi()` (push on main, attempt 1,
success, repository identity and exactly one successful `ci-plan`, `source-quality`, `quality-full`,
`quality`, `dependency-security`, `secret-scan`, `deployment-contract`, `docker-build`, `pr-gate`
job) and the single-attempt `workflow_dispatch` publication run (publisher path, canonical artifact
name/digest/id), the previous descriptor hash and kind, the
five secret-file hashes plus identity marker, and every running container (declared digest,
`org.opencontainers.image.revision` equals the release SHA, API/Web `phub.release-id` equals the
release id, healthy, zero restarts). The `SIMPLIFIED_FULL` descriptor must match
`currentDescriptorSha256`; a foreign kind or any drift stops the run.

It writes only under `/opt/phub/timeweb-beta/releases/<releaseId>/`: request copy and
`adoption-receipt.json` exclusively, the manual descriptor preserved once as
`installed-components.pre-adoption.env`, then the new descriptor atomically. Files stay root-owned
0600 and an existing artifact is never silently overwritten (`artifact_conflict`); no runtime
secret, container, database or GitHub write is touched. The receipt records
`runtimeEvidence.rolloutReceipt: "absent-manual-compose"`, so no canonical receipt is fabricated, and
lists `declaredUnverifiedInputs: ["manifestSha256", "tree", "images.migrator"]`: those values are
operator-declared, not observed by this mode. Adoption writes the installed descriptor with kind
`ADOPTED_MANUAL_FULL`; a later canonical API/Web rollout on top of it writes `API_WEB` without any
`PHUB_ADOPTION_*` key, so every later baseline stays readable.
Re-running verifies the recorded request/receipt/descriptor and returns the same receipt without
container or GitHub reads; if only the receipt was lost after the descriptor write, the same verified
evidence completes it. Any drift, partial write or conflict fails closed for manual reconciliation:
do not delete custody artifacts or hand-edit the descriptor. Production never uses this route.

## Production cutover from the retired beta lane

The November 13 owner request authorizes repairing the production baseline and deploying LK2 while
preserving all data and accounts. The observed predecessor is `lk2-beta-759083e37b40`, built by Test
stand run `43202079490` from main `759083e37b4026f9690a3775a391f59f68f716a5` after successful first-attempt
main CI `43199615483`. This predecessor has no OCI revision labels. It is not a canonical production
publication and must never be relabeled or passed to the ordinary baseline reader.

Use the existing `--critical-api-web` entry with operation schema
`PHUB_TIMEWEB_API_WEB_PRODUCTION_CUTOVER_V1`, `profile: production`, and identical current-main
candidate/controller SHA. The new candidate still needs the canonical five-image publication and
first-attempt source CI. The cutover admits only the named historical predecessor. It never runs
migrations, restores the live database, normalizes ACLs, changes keys, restarts Worker/Realtime,
or changes ingress/provider configuration.

`legacyBaseline` is a private `LEGACY_TEST_STAND_RUNTIME_V1` snapshot: exact four container IDs,
immutable image refs/image IDs, real labels, null revisions, start times and zero restarts; source
SHA/tree and successful CI/Test-stand runs; all five build records with artifact ID/name/archive
SHA-256 and result digest; exact lane current/history/env hashes; fixed runtime paths; secret-set
identity and hashes of all five existing secret files; database target/ledger hash; and the excluded
container boundary. The actual Actions build records for this run are gzip OCI archives despite the
`/zip` endpoint. Validate their GitHub archive digest, OCI blob hashes, exact builder/source/Dockerfile
and result digest without extracting files. Mutable tags are not evidence.

Before activation:

1. Install/enroll the reviewed clean controller through the existing root-owned source process.
   Keep the old source/configuration as recovery evidence. This is control-plane installation;
   no application or runtime-secret change follows from it.
2. Read the target and runtime afresh. Stage only the five authenticated legacy build archives at
   `legacy-baselines/<legacy-source-sha>/build-<component>.tar.gz`, root-owned `0600` under `0700`
   directories. Capture the private predecessor snapshot from the actual trusted inspect helpers.
3. Select the existing backup producer's tmpfs
   `PHUB_TIMEWEB_BACKUP_ATTESTED_BETA122_API_WEB_V1` profile, or explicitly choose the bounded Disk V1
   `PHUB_TIMEWEB_BACKUP_ATTESTED_BETA122_DISK_V2` profile described in
   [prerequisite producers](timeweb-prerequisite-producers.md#bounded-disk-profile-for-the-legacy-cutover).
   A failed capacity gate never chooses another profile automatically. Its candidate release ID uses the new
   canonical publication run; `baselineReleaseId` stays the actual legacy label. Independently
   restore the complete dump with `pg_restore --exit-on-error` and verify the unchanged 122-row
   ledger plus aggregate account/profile/session/delegation identity witnesses. No raw identity,
   phone, token or ciphertext is printed. The bounded disk profile binds witnesses and dump to one
   exported snapshot; the older tmpfs profile can safely abort on concurrent identity/session changes.
   On failure retain the journal and use the exact profile's reconciler, never replay.
4. Bind the retained `backup-operation.json` SHA-256 into `backupOperationSha256` of the cutover
   request. Admission verifies the exact producer profile, tool Git-object/installation custody,
   current API/PostgreSQL identities, candidate release, target, ledger, attestation, fresh receipt,
   terminal cleanup and securely streamed dump hash.
5. Refresh production monitoring and alert-delivery evidence. The snapshot must be current at
   admission, with the existing required healthy rounds, Email/Telegram delivery, owner observation
   and recovery. Notification drills need explicit owner authority. Do not retimestamp old evidence
   or use a beta/direct-observation override. Seal these readbacks for the transaction; direct
   private/public probes and unchanged-state checks continue for all 61 rounds over 900 seconds.
6. Set a fresh expiry and exact confirmation
   `CUTOVER_PRODUCTION_<CANDIDATE12>_FROM_<ATTESTATION12>_KEEP_DATA_AND_ACCOUNTS`.
   The controller atomically journals the operation, predecessor attestation, overlays and plan.
   It pulls canonical digests and activates API first, then Web, using `--no-deps`.

On failure, restore Web then API using the sealed predecessor digests, original beta label, null
revision and exact image IDs. Container IDs/start times necessarily change after recreation; the
new runtime must still match the recorded image/label/revision/health and zero-restart expectation.
Binary rollback never restores the database. Preserve failed-operation evidence and use the existing
recovery/reconciliation entry; never delete a foreign lock or repeat an uncertain command.
Loss of the dump or rotation of monitoring readbacks blocks forward admission and success, but
does not block verification/reconciliation of `ABORTED` or `ROLLED_BACK`. Predecessor/configuration,
secret and excluded-container custody still apply during recovery. A retained predecessor
attestation from interrupted preparation is reused only when its bytes match exactly; it is
checked before acquiring the rollout lock.

Success emits an ordinary canonical `API_WEB` installed descriptor and a distinct
`PHUB_TIMEWEB_API_WEB_CUTOVER_RECEIPT_V1`. `PHUB_LEGACY_PREDECESSOR_*` binds the retained noncanonical
attestation; rollback mode is `attested-previous-runtime`, not a fabricated canonical previous
release. The installed reader verifies this lineage before a subsequent ordinary release. A later
successful release removes those one-shot predecessor fields and uses its own canonical predecessor.

### Worker-aware roster cutover

For an approved roster synchronization repair requiring the candidate Worker, select
`PHUB_TIMEWEB_API_WORKER_WEB_PRODUCTION_CUTOVER_V2` through the **same** `--critical-api-web`
entry, request path, shared lock and retained transaction. V1 remains API/Web-only. V2 additionally
requires `expectedWorker` with the exact legacy Worker ID, digest and truthful `releaseId: null`.
Use confirmation
`CUTOVER_PRODUCTION_API_WORKER_WEB_<CANDIDATE12>_FROM_<ATTESTATION12>_KEEP_DATA_AND_ACCOUNTS`.
The five-image canonical publication, full backup/restore, account witnesses, fresh monitoring,
unchanged secrets and no-migrator gates above still apply.

Before approving this package, review the complete Worker dependency delta and read back the
existing enabled job/provider channels. Preserve the exact `worker.env` bytes and mounted credentials;
do not enable a channel or infer that the Android FCM gate holds APNS, Web Push, SMTP or provider
writes. An API/Web-only approval does not authorize Worker activation. The exact three-service
package must explicitly cover resuming its existing channels; any new side effect needs separate
scope and evidence. V2 grants no configuration, provider, migration or identity-change authority.

The sealed V2 plan contains all three previous and candidate identities and only Realtime in
`unchangedServiceImages`. Candidate Worker has OCI revision equal to the candidate SHA and no
`phub.release-id` label, matching the existing Compose definition. Offline smoke uses no network and
checks both Worker `main.js` and `repair-legacy-game-rosters.js` without executing their business logic.

After preflight/pull/smoke, the controller journals `WORKER_STOP_INTENT`, stops only a recognized
previous/candidate Worker and verifies it exited, then records `WORKER_STOPPED`. API activates first,
then Worker under the existing background profile with `--no-deps`, then Web. Durable
`WORKER_INTENT`/`WORKER_ACTIVE` phases fence the ambiguous Worker activation. All 61 observation
rounds check Worker immutable identity, zero restarts and private readiness in addition to the
existing API/Web private/public probes and unchanged Realtime/secrets. `BASELINE_INTENT` precedes
the distinct `API_WORKER_WEB_PRODUCTION_CUTOVER` installed descriptor. The receipt schema is
`PHUB_TIMEWEB_API_WORKER_WEB_CUTOVER_RECEIPT_V2`; never label the result `API_WEB`.

After any activation intent, recovery contains a recognized Worker before restoring Web, API and
Worker from the sealed predecessor images. It attempts independent component restores even after
one fails after successful containment; a containment failure prevents every component restore. Any partial failure retains
`ROLLBACK_FAILED` and the lock. Recovery verifies old Worker null labels/revision and exact image ID;
it does not restore the live database. Pre-intent abort attests all three original containers.
Use the existing recovery/reconciliation entry with the retained exact operation, never chain the
historical API/Worker and API/Web executors.
V2 retains the shared lock after `SUCCESS`, `ROLLED_BACK` or `ABORTED`; only exact terminal
reconciliation verifies all three services and releases it. A successful installed reader also
checks the distinct kind/receipt, Worker identity and real 61-sample, at-least-900-second observation.

Only after rollout and successful reconciliation, perform each separately authorized exact roster
repair using the [existing repair command](games-legacy-server-migration.md). Run one canonical Game
UUID per operation in the exact verified Worker container, inspect its read-only plan, and apply
only that plan hash. Seal operator identity/approval, protected roster preimage and compensating
rollback before apply. No blanket conflict clearing, alias reassignment, user creation or direct SQL
is part of this route. Verify canonical participants, projection and the authenticated Web/Android
view separately before claiming recovery.

### Owner-authorized cutover without an induced alert drill (November 15)

The owner explicitly requested completing this LK2 deployment without the declined alert test,
while preserving all data and accounts. This authorizes no monitor setting, recipient, provider,
notification, secret, ACL, migration, reset or database-restore change on the live database.

Select only `PHUB_TIMEWEB_API_WORKER_WEB_PRODUCTION_CUTOVER_ALERT_WAIVER_V3` through the existing
`--critical-api-web` entry. Ordinary V1/V2, JOIN, beta and direct-observation routes retain their
existing checks. V3 has distinct plan/receipt schemas and installed kind. It can consume only the
already attested legacy predecessor; a successful canonical transition prevents its reuse as a
standing waiver for later releases.

The exact nested `alertWaiver` binds the target/server/project, controller/candidate/tree, source CI,
publication/artifact/manifest, legacy baseline, full backup operation and outer expiry. Its scope is
`INDUCED_ALERT_DRILL_ONLY`; status is `NOT_TESTED_OWNER_DECLINED`. It binds a canonical root-only
`PHUB_TIMEWEB_OWNER_MESSAGE_RECEIPT_V1` carrying the original message digest, original received time
and actual chat/message reference. Its `scopeSha256` binds the exact operation authorization fields
(excluding the receipt hash to avoid a cycle); the same retained receipt cannot authorize a later source,
publication, backup or expiry. This is honestly root-operator-attested owner authority, not a
cryptographic claim of chat origin. Private references and original message bytes stay outside Git.
Use the distinct confirmation:

`CUTOVER_PRODUCTION_API_WORKER_WEB_WITHOUT_INDUCED_ALERT_KEEP_OTHER_GATES_<CANDIDATE12>_FROM_<LEGACY12>_KEEP_DATA_AND_ACCOUNTS`.

Fresh first-attempt main CI, immutable five-image publication, complete dump/unfiltered isolated
restore, ledger/account/session/delegation witnesses, unchanged secrets and Realtime, exact legacy
rollback images, no migrator, Worker containment, 61 rounds over at least 900 seconds and retained
terminal reconciliation remain mandatory. The restore image is 19 GiB with an 18 GiB database
admission cap; dump cap, memory and 5 GiB plus 256 MiB host reserve are unchanged. Recheck actual
capacity immediately before the backup. Do not reduce the full restore or witnesses to fit a disk.

V3 consumes real native Timeweb configuration, complete statistics and complete incident inventories
for both existing monitors through the versioned pure native adapter/review validators. Provider
success is truthfully `HTTP_2XX`; application private/public probes continue to require exact 200.
It never synthesizes V1 `expectedStatus: 200`, an alert readback or a delivered/PASS result.

After final source freeze/enrollment, prepare the exact operation and all expensive prerequisites.
The existing controller acquires its own lease, emits `PHUB_NATIVE_INPUT_REQUIRED` and waits up to
120 seconds for one root-owned `0600` canonical `operator/native-monitor-inputs.json` under `0700`
parents. This bounded wait does not widen the initial 30-second capture freshness requirement.
Stage one complete `PHUB_TIMEWEB_NATIVE_INPUT_ENVELOPE_V1` atomically, never file-by-file inputs:

- `operationSha256` is the hash of the exact operation bytes;
- `files` contains the exact canonical UTF-8 strings for `native-monitor-capture.json`,
  `native-monitor-review.json`, `native-monitor-public-trace.json`, and `owner-alert-waiver.json`;
- envelope maximum is 16 MiB; each embedded canonical file is at most 4 MiB;
- the capture has the exact final producer SHA, source-pinned redactor and five actual GET requests;
- the independent review binds the complete actual public I/O projection and exact source hashes.
  Redact configured Authorization inside the collector before emitting or persisting it. No value
  or digest of the credential is retained. Internal framework metadata is intentionally excluded;
  this is approved collector/root-input custody, not provider-origin authentication.

The original `PHUB_TIMEWEB_NATIVE_MONITOR_CAPTURE_V1` keeps five distinct actual CUA call IDs.
For one bounded call use `PHUB_TIMEWEB_NATIVE_MONITOR_CAPTURE_BATCH_V2`,
`PHUB_TIMEWEB_NATIVE_CAPTURE_BATCH_REVIEW_V2` and
`PHUB_TIMEWEB_NATIVE_CUA_BATCH_PUBLIC_TRACE_V2`. The pure source function
`nativeBatchCuaArguments()` returns the exact approved CUA code, title and timeout. Prepare the
existing authenticated opaque client as `phubNativeTimewebClient` and CDP session as
`phubNativeMonitorCdp` before starting capture; never extract credentials. The function performs
only the five fixed GETs concurrently with an 8-second timeout each. It redacts configuration
inside the browser realm and emits one `PHUB_TIMEWEB_NATIVE_CUA_BATCH_RESULT_V1` only after all
requests succeed. Any error emits no partial evidence and exposes only a fixed failure code.

Retain exactly one actual public request/response pair, with its original arguments string and
output. All five ordered captures truthfully share that one actual call ID and retain five
unique native response IDs. The independent reviewer must compare the actual request against
`nativeBatchCuaArguments()` and map every output field; copying one call into five invented
trace entries is forbidden. The batch changes no 30-second capture/query freshness, 120-second
controller wait, provider health, credential, independent review or aborted-operation gate.
The original V1 path and schema checks remain supported. A source change needs a new candidate
and canonical publication; it cannot replay a previously preparation-aborted release identity.

One FD snapshot verifies ownership, mode, single link, no symlink and unchanged inode/content.
The controller validates those exact Buffers under its existing lease and durably retains the four
inputs, envelope and derived readback before sealing its plan and issuing any activation intent.
After sealing it never rereads operator inputs. A missing, stale, substituted, unreviewed or
credential-contaminated input stops before activation. Incomplete preparation is retained for exact
recovery; a preparation-aborted V3 transaction cannot be replayed under the same release identity.

The plan binds the admission version/policy, actual admission/readAt times, operation/source/tree/CI,
adapter/review-validator hashes, all retained-byte hashes and waiver hash. Forward rechecks use the
sealed admission time without retimestamping; direct readiness continues throughout observation.
SUCCESS and RECONCILED/SUCCESS receipts retain explicit native admission hashes and
`NOT_TESTED_OWNER_DECLINED`, never V1 provider/alert hashes.

Installed V3 readback verifies the successful receipt, operation/plan lineage and every retained
byte hash as historical admission. It does not call the current redactor, current clock or current
Git/config to reconstruct an old admission. This permits a later approved controller enrollment
without making its predecessor unreadable. It grants no freshness or authority to another rollout;
new forward admission still needs its own fresh source-bound native capture. Runtime secret,
Worker identity, observation, backup and rollback checks remain separate. Recovery and non-success
reconciliation do not depend on fresh monitoring inputs or an unexpired waiver.

### Owner-directed legacy roster cutover V4 (November 15)

For the explicitly authorized LK2 legacy cutover, the owner removed the Timeweb provider
monitoring check from the mandatory pre-switch procedure and declined another induced alert
exercise. The owner separately instructed that the already successful full trial restore must
not be repeated. Use `PHUB_TIMEWEB_API_WORKER_WEB_OWNER_DIRECTED_CUTOVER_V4` for these decisions.
V1/V2/V3 retain their existing contracts; do not manufacture their missing evidence.

The V4 operation contains three closed `ownerDecisions` receipts: `alertDrill`,
`providerMonitoring`, and `repeatedRestore`. Each is root-operator attested, identifies the exact
original human message and timestamp, and binds the current target/server/project, source/tree,
source CI, publication/artifact/manifest, backup operation, legacy baseline and expiry through
`ownerDirectedScopeSha256`. This is operator-attested owner authority, not provider evidence.
The monitoring choice cites the exact answer “Проверку мониторинга перед переключением”; the
restore choice cites the complete original instruction including its trailing newline.

No Timeweb monitor capture, native input envelope, provider readback, alert exercise or monitoring
inbox wait is required or performed by V4. SUCCESS/installed/reconcile receipts state
`providerMonitoringStatus=NOT_CHECKED_OWNER_SKIPPED` and
`alertTestStatus=NOT_TESTED_OWNER_DECLINED`; neither means PASS. They separately record
`restoreAdmissionPolicy=EXACT_PRIOR_FULL_RESTORE_OWNER_WAIVER_V1` and
`repeatRestoreStatus=NOT_REPEATED_PRIOR_FULL_RESTORE_VERIFIED`.

V4 still requires the same successful exact-main CI, one canonical first-attempt immutable
five-image publication, verified predecessor/rollback images, fresh complete dump and integrity
receipt, 122-row schema ledger, account/session/delegation witnesses, unchanged secrets/settings,
Worker containment, API/Worker/Web private readiness and API/Web public exact-200 checks. The
61-round observation must last at least 900 seconds and retain latency/restart/error thresholds.
No migration, account reset, result replay, LK1 bridge change or provider write is authorized by
these procedural choices. Whole-five notification provisioning follows SUCCESS plus terminal
reconciliation and its own existing authority.

The fresh dump policy is described in [prerequisite producers](timeweb-prerequisite-producers.md#fresh-dump-with-the-exact-prior-full-restore).
Freeze one source containing this procedure, Docker Hub redirect correction and CI finalization
budget; publish and enroll that same source. Never mix the failed partial 758 publication with
new images, replay the aborted 857 transaction, retimestamp its backup receipt, or relabel the
fresh dump as restored. A failed or uncertain new transaction uses its own reconciliation entry.

### Canonical predecessor roster upgrade V5

`PHUB_TIMEWEB_API_WORKER_WEB_CANONICAL_UPGRADE_V5` is the single-operation successor for the
installed canonical `4b8dbaa12c1e…-43751306581-1` API/Worker/Web release. It reuses this controller's
three-service phase machine, immutable publisher, backup entry and rollback. It does not admit an
arbitrary predecessor or relabel the canonical release as legacy 759. V1–V4 keep their original
schemas, policy binding and validation. A new exact source package needs its own owner approval;
merge of the product fix alone is not approval of changed controller source.

V5 binds a closed `canonicalBaseline`: exact source/tree, CI/publication/artifact/manifest,
installed descriptor and completed V4 operation/plan/receipt/observation/backup hashes, all four
runtime identities, excluded containers, secret-set hashes, database system identity and unchanged
122-row ledger. Forward admission validates the actual installed 4b8 terminal closure and running
API/Worker/Web/Realtime. Its API/Worker/Web OCI revisions are non-null. No secrets, migrations,
account creation, payment state, provider writes or Realtime transition are part of this profile.

The outer plan and receipt use `PHUB_TIMEWEB_API_WORKER_WEB_CANONICAL_PLAN_V5` and
`PHUB_TIMEWEB_API_WORKER_WEB_CANONICAL_RECEIPT_V5`. The installed descriptor records
`API_WORKER_WEB_CANONICAL_UPGRADE`, `PHUB_CANONICAL_PREDECESSOR_SHA256`, release ID and the exact
retained attestation pointer. The owner-policy binding is V2; it records skipped provider monitoring
and declined alert drill truthfully, without a PASS claim. Existing source-bound owner decisions are
carried into the new package and expire with it. The canonical prior-restore policy is
`EXACT_CANONICAL_PRIOR_FULL_RESTORE_OWNER_WAIVER_V1`.

Retain `canonical-predecessor.env` and `canonical-predecessor-attestation.json` before activation.
Recovery and terminal reconciliation validate those retained bytes rather than the old live 4b8
runtime. Canonical rollback contains the Worker first and restores all three recorded images through
the same engine; no manual Worker update is allowed. A completed V5 transaction can be reconciled
again without a shared lease, but only from its exact retained RECONCILED operation and receipt.
Foreign or changed predecessor bytes, receipt/pointer/schema mismatches and failed identity checks
retain the lock/evidence and stop. Reconciliation never restarts deployment or repeats a dump.

The existing 61-round, at least 900-second observation, private readiness, public exact-200 checks,
image entrypoint smoke, zero unexpected restarts, unchanged excluded services and tested rollback
remain required. See the [canonical fresh backup profile](timeweb-prerequisite-producers.md#canonical-predecessor-fresh-dump)
for historical restore custody. Keep LOCAL, CI, publication and PRODUCTION proof distinct.

### Whole-court checkout application release

The canonical API/Worker/Web upgrade admits the #693 application tree from the
installed `0a4d640965e9` predecessor. The controller verifies the #693 Git ancestry
and allows only its listed controller files after that application tree. The two
OpenAPI files and the runtime environment contract are matched by their exact old
and new blobs. The generic restrictions on runtime definitions and migrations apply
to all remaining paths. The application and controller use the same final main
revision and canonical manifest. The usual backup, health, observation and rollback
checks apply.

Install this release with the whole-court pilot absent from the runtime secret set.
The API environment contract recognizes `GAME_WHOLE_COURT_CHECKOUT_PILOT`,
`GAME_WHOLE_COURT_CHECKOUT_OWNER_URL` and `GAME_WHOLE_COURT_CHECKOUT_TIMEOUT_MS` for a
separately guarded activation. Validate the exact actor, court, time and price
against the matching LK1 target, the installed signing boundary and the provider
quote. The canonical application upgrade preserves the existing secret set.
Keep both sides of the original checkout available until its transaction is
resolved. A release rollback cannot reverse a provider booking or payment.

### LK1 schedule and booking wizard (#695)

The `--critical-api-web` schedule-read profile updates API and Web in that order.
It accepts only the installed `0a4d640965e9` predecessor, the reviewed #695
application tree and the exact controller files named by the bridge. It checks
the original and candidate blobs of the two OpenAPI files and the runtime
environment contract. Publish the final main revision and enroll that same SHA.
Worker and Realtime keep their existing identities. The migrator stays off.

Before activation, verify the LK1 schedule reader from Timeweb. The exact
route must return 401 without a signature, even when a bearer is present.
LK1 needs the public fields matching the existing Timeweb RS256 actor signer.
Verify the key fingerprint, issuer, audience and key ID. Keep private signing
material on LK2. The schedule scope binds the actor, session, bearer and full
query. After API activation, confirm an authenticated browser session receives
real schedule slots. A missing Residency quote does not prevent schedule use.

Install the reviewed backup helper with its normal source and installation
proof. Use `PHUB_TIMEWEB_BACKUP_SCHEDULE_0A4_DISK_V1` on Timeweb when the
bounded disk profile fits. It requires 42,681,237,504 free bytes on the
filesystem shared by the Timeweb delivery root and its backups directory,
at least 4 GiB of available memory, and a database of at most 24 GiB.
This schedule profile allocates a 28 GiB restore image and keeps the existing
6.5 GiB dump cap and 5.25 GiB filesystem reserve.
Confirm actual placement and capacity before executing.
Bind the exact current API and PostgreSQL identities, database target, 122-row
ledger hash, controller source, candidate publication run and expiry. In this
profile the predecessor attestation hash is the exact container-boundary
hash. The confirmation is
`BACKUP_RESTORE_SCHEDULE_DISK_<CANDIDATE_FIRST_12_UPPER>_KEEP_API_0A4D640965E9`.
The bounded engine uses a serial read-only dump, an encrypted temporary restore
volume, an isolated PostgreSQL container and matching account and ledger
witnesses. It publishes the V2 receipt only after cleanup and writes into
the candidate `-api-web` directory. After an interruption use
`--reconcile-disk` against the retained request. It never repeats the dump.

Select `PHUB_TIMEWEB_BACKUP_SCHEDULE_0A4_API_WEB_V1` explicitly only if the
tmpfs profile's measured memory and disk requirements are both met.
Its confirmation omits `DISK_` and its recovery uses
`--reconcile-cutover-tmpfs`. No profile automatically falls back to another.

If the owner explicitly waives a repeat restore for this schedule rollout,
reuse the canonical fresh-dump producer with the exact installed `0a4d640965e9`
baseline. Build the request from the retained installed backup template with
`build-timeweb-canonical-backup-request.py --schedule-owner-approved-at <UTC>`.
The producer binds the authorization, prior verified restore legacy ledger,
database identity and exact new release. It takes a new snapshot, reads the dump
table of contents with PostgreSQL 16, and retains the prior full restore proof.
Its receipt records `freshDumpRestored: false`. The producer requires the 6.5 GiB
dump budget and 5.25 GiB filesystem reserve before it starts. Use the canonical
fresh-dump reconciliation after interruption, with the exact retained request.

The API/Web request includes `backupOperationSha256`. The controller checks
the retained request, the dump and fresh receipt, helper custody and the
terminal cleanup record against that hash.

Prepare a candidate runtime set
with only `GAME_CREATE_SCHEDULE_LK1_URL=https://padlhub.su/` appended to `api.env`
and the new release identity. Worker, Realtime and Migrator environment bytes
must match the installed set. The controller rejects the QA loopback setting
and active paid-create flags. The specific installed secret set
`8158ac445c9ff3e4b4bcee95bbd8e10c564b9a8d-39366813227-1` may carry its existing
comments, station media, game test courts, LK1 result bridge and result
autoconfirm settings. The worker's enabled game commands and the API's
absent phone-link flag match this predecessor's current behavior. The
compatibility validator preserves the original bytes and rejects other keys.

Verify the existing runtime files against running containers. Before preparing
the candidate, inventory inactive `api.env.bak-*` and `worker.env.bak-*` files
and the duplicate `lk1-result-bridge.token` sidecar. Verify that no process,
mount, operator configuration or retained restore proof depends on those paths,
and that the sidecar token exactly matches the active inline Worker token.
Preserve only the exact inventoried sidecars by same-filesystem exclusive rename
into the root-owned `0700` directory
`/etc/phub/timeweb-beta-backups/<candidate-release-id>-preexisting-sidecars`.
Record and recheck the file names, inodes, modes and hashes. This archive is the
retained location for those historical rollback files. Application rollback
restores the previous canonical runtime files. An independent archive restore
uses the recorded inventory and the same verified, exclusive renames in reverse.
For this secret-set identity, bind `archive-receipt.json` using
`preexistingSidecarArchiveSha256` in the schedule operation. The receipt uses
`PHUB_TIMEWEB_SCHEDULE_SIDECAR_ARCHIVE_V1` with status `ARCHIVED`, the exact
`releaseId`, `previousSecretSetReleaseId`, `archivePlanSha256`, `activeFiles`
holding the five preimage hashes, and `archivedFiles: 15`. The controller
checks it during forward admission and observation. Rollback restores the
sealed runtime set if archive evidence becomes unavailable.

Use the exported `provisionTimewebScheduleRuntimeSecrets` function from the clean
candidate checkout under `/opt/phub/timeweb-beta/releases/<candidate-release-id>/source`.
Pass the candidate `releaseId`, exact `expectedSourceSha` and `expectedSourceTree`.
The function prepares `/etc/phub/timeweb-beta-candidates/<candidate-release-id>/timeweb-beta`
from the installed, root-owned, five-file runtime set. It copies the four files
from their byte preimages and appends only the canonical schedule URL to API.

Prepare the usual V1 API/Web inputs using
`PHUB_TIMEWEB_API_WEB_SCHEDULE_READ_OPERATION_V1`, `profile=production`,
`expectedCurrentSecretSetReleaseId`, all five `candidateSecretHashes`, and the
`_SCHEDULE_READ` confirmation suffix. Set `expiresAt` in UTC with 20–60 minutes
remaining at entry and allow time for the complete observation window. The
operation binds the candidate set and
the controller records the previous and candidate files in the plan. The
existing atomic swap runs before API activation. On failure it restores the
previous runtime set before restoring the previous API. The shared and
provisioner locks remain held until terminal reconciliation attests the
matching release and runtime set. Verify live slots, tournaments and the
absence of the payment pilot after activation, without creating a booking.

For the owner-authorized #695 rollout from the pinned `0a4d640965e9` predecessor,
use `_SCHEDULE_READ_WITHOUT_PROVIDER_MONITORING` and include an
`ownerProviderMonitoringWaiver` in the root-owned operation. Its closed schema is
`PHUB_TIMEWEB_SCHEDULE_PROVIDER_MONITORING_WAIVER_V1` with authority
`ROOT_OPERATOR_ATTESTED_OWNER_MESSAGE_V1`, `messageSha256`, `reference`,
`receivedAt` and `scopeSha256`. Bind the original owner message digest and
`codex-user-message-sha256:<messageSha256>` reference. Compute `scopeSha256`
using `scheduleMonitoringScopeSha256` over the exact operation. This binds the
decision to the target, candidate and controller, publication, manifest,
predecessor, runtime set, backup and expiry. The decision expires with the
operation, within 24 hours of receipt. Other releases keep their own policies.

The controller skips Timeweb provider readbacks and the alert drill in this
mode. It still requires 61 private and public API/Web probe rounds over at
least 900 seconds, p95 latency below 1500 ms for API and 1000 ms for Web, and
the existing runtime, backup, unchanged-component and rollback checks. The
receipt binds the waiver digest and records `NOT_CHECKED_OWNER_SKIPPED` for
provider monitoring and `NOT_REQUIRED_OWNER_WAIVED` for the alert test.
Successful reconciliation verifies the retained direct observations, waiver
and installed runtime evidence. Standard schedule operations retain the
required Timeweb evidence and the `_SCHEDULE_READ` suffix.

## One-off station release with the 25 November manual dump

`PHUB_TIMEWEB_STATION_ROLLOUT_OPERATION_V2` is limited to the station release
anchored at the #702 merge `3c7373a543d8` and its reviewed descendant.
The permitted delta covers the rollout controller and the exact generated Jetson
bundle regenerated from #702's station-cover schema. Publish the final enrolled
controller SHA from green `main` using the
canonical workflow. The request binds that exact source, CI run, publication,
artifact and manifest to the three pinned predecessor containers. A release owner
must approve those exact inputs and the use of the named archive without a
restore. The regular API/Web checkpoint policy has its own request schema.

This V2 admission replaces the unused V1 station admission. Before
enrollment, verify that the pinned predecessor is still running and that no
V1 station request, active lease, consumed reservation, transaction capsule or
installed descriptor exists.

With that approval, use the root-only `operator/api-web-upgrade.json` and the
usual `--critical-api-web` entry point. Start with the production V1 request,
replace its schema, add `expectedWorker` from the pinned predecessors and
`expiresAt` in UTC with milliseconds. Use the normal confirmation with suffix
`_ONE_OFF_STATION_MANUAL_DUMP`. In `ownerDecision`, use schema
`PHUB_TIMEWEB_STATION_OWNER_DECISION_V2`, authority
`ROOT_OPERATOR_ATTESTED_OWNER_MESSAGE_V1`, and decision
`DUMP_INTEGRITY_ONLY_OWNER_ACCEPTED`. Use the enrolled `STATION_WAIVER_SHA256`
as `waiverMessageSha256` and prefix it with `codex-user-message-sha256:` for
`waiverReference`. This records the owner's decision to omit a restore.
Set `alertWaiverMessageSha256` to the enrolled `STATION_ALERT_WAIVER_SHA256`,
which hashes the exact UTF-8 owner reply without an added newline or text
normalization. This decision waives the Email and Telegram delivery and recovery drill for
this operation. The journal records `NOT_REQUIRED_OWNER_WAIVED` and retains
the checksum of the actual Timeweb monitor readback.
Separately retain the explicit release-owner authorization for activation in
the transaction's root-only `owner-authorization.txt`. Set
`releaseAuthorizationSha256` to the hash of those bytes and `receivedAt` to the
UTC time of approval. The owner must approve how old this specific dump may be
at the operation deadline. Put that limit in `acceptedSnapshotAgeSeconds`,
between the exact elapsed age at expiry rounded up and 86,400 seconds.
Use `stationScopeHash` from the enrolled module to compute `scopeSha256`.
The request window is at most one hour and must end by
**2026-11-26 09:33:03.301 UTC**. Allow at least 25 minutes
at entry, 20 minutes before Worker containment, and 17 minutes at the start
of the 900-second observation so probes and attestations have time to run. Refreshing this
specific archive or extending this deadline requires a new reviewed decision.

The controller checks the original archive bytes, custody, a new PG16 TOC parse against the retained TOC,
and the live PostgreSQL identity and committed 0119 catalogue and ledger. The
admission plan records that restore and snapshot-time catalogue were unverified.
It uses its own `admission.complete` marker and a fixed one-use reservation in
the standard directory. Keep the original dump and the transaction evidence.
A consumed reservation remains closed after a success, abort or rollback.

Fresh Timeweb monitor readback for both real monitors is required before
activation and through all 61 health samples in the 15-minute window.
Provider monitor identity, health, freshness and active-incident checks still
gate the release. Use the established alert evidence requirements for other
operation profiles. The controller stops the
old Worker, activates API, Worker and Web in order, and checks the three runtime
identities, running configuration, and the public API and Web routes. Realtime,
dependencies, runtime secrets and the database schema and migration ledger stay
as established at preflight. The migrator must be absent throughout. API and
Worker can still perform their normal business operations during observation.
Image rollback leaves those writes and any provider effects in place.

On failure after activation intent, the controller contains Worker and restores
Web, API and Worker from the pinned previous images. If interrupted, use
`--critical-api-web-recover`; use `--critical-api-web-reconcile` for a terminal
receipt. Keep the lease until reconciliation, and keep the durable one-use
reservation thereafter. A failed rollback keeps the lock and its evidence.

### Direct observation for published `b81a2ec93f38`

The owner authorized this exact publication to use direct observation after
activation. Use the original canonical artifact `15019410371` from publication
run `45606826648` and candidate main CI `45604315153`. The enrolled controller
must be a reviewed descendant of this publication source with the exact
controller, tests and runbook file scope. Set `controllerSourceCiRunId` to the
controller's own successful first-attempt main CI and `controllerSha` to its
commit. Supply the merged PR number as `controllerPullRequestNumber` and the
successful first-attempt PR-head check as `controllerPrCiRunId`. The controller
verifies the exact PR branch, both merge parents and matching PR-head and merge
trees before starting. Candidate, artifact, manifest and image digests come from
the original publication.

Set `ownerDecision.providerMonitoringWaiverMessageSha256` to the enrolled
`STATION_PROVIDER_WAIVER_SHA256`, the SHA-256 of the exact UTF-8 owner request
with no appended newline. Compute the operation scope with `stationScopeHash`.
The one-use reservation, dump and expiry above still apply. The release approval
binds the published artifact, enrolled controller and maximum age of the named
dump at expiry. This exception cannot apply to another candidate or publication.

The plan and receipt record
`providerMonitoringStatus: NOT_COLLECTED_EXPLICIT_OVERRIDE`. Direct checks
sample public and private API and Web and private Worker 61 times over at least
900 seconds. A failed check rolls back Web, API and Worker. The terminal receipt
binds the direct observation by checksum. The observation records its exact
operation, plan and candidate, which are verified during reconciliation. After a successful reconciliation, open the game wizard and verify
read-only available slots for Seliger through LK1.

## Level history #820 over the retained #816 Web

This production profile is for one transition on lk2.padlhub.su. Enrollment, host preparation
(including pull, stage, backup and isolated restore), activation and recovery require the
corresponding operator authority. Merging this change performs none of them. The standard
numeric entry and earlier critical profiles retain their eligibility rules.

### Source and custody

- Installed API, Worker and Web must be on #816, publication 52102156917. Preserve Realtime,
  the database and all other running containers. The installed Web uses a fixed Docker name
  and address without Compose release labels. Preserve that container for rollback.
- Use the existing canonical pair from [publication 52163065600](https://github.com/Z6v6e6r/lk2/actions/runs/52163065600),
  attempt 1, source and workflow `8cd1b6057d05eeb95be76438bb8e2bbcc5487141`,
  source CI 52116579056. The Web subtree matches #820. The API, config, database and test
  changes in #822 and #823 are outside this activation. Never roll out the other four images.
- The controller must be the reviewed merge on current main with its own first-attempt
  full push CI. Preserve ancestry. Only this runbook, the critical Web controller, its test
  and the added 820 adapter may differ from the published tree. Review the four blobs before
  enrollment. A later change requires a new review. Remove the profile after the rollback window.
- Verify the original canonical archive, internal publication evidence, provenance, SBOM and
  image digests. Transfer the unchanged archive to the standard artifact path above. Match every
  field of `publication820` in `scripts/timeweb-web-820.js`. Do not republish the controller
  as a substitute application.

### Operator preconditions

1. Confirm standard enrollment, protected checkout, approved management path, current monitoring
   and tested alerts. Stop on any missing prerequisite. Do not repair access, relabel containers,
   modify secrets, change networking or run migrations as part of this transition.
2. With the existing host lock and no competing lease, capture the full current API and Web
   container IDs. Verify the retained Web image, configuration and readiness. Rehearse restoring
   this exact container before the live window. Use an independently verified fresh #183-style
   D1/D2 checkpoint from the running PostgreSQL container. Under the candidate transaction
   directory retain `started` (Unix seconds), `D2-verified.json` and the sealed `archive` including
   the source container and image records. Require 149 migrations, 19 controls, 19 schema pairs,
   verified grants and RLS. Check the original files and backup checksum. Never reuse the old
   #183 checkpoint or run its application switch. Do not restore into production. The controller
   verifies all 20 sealed files and repeats a read-only query of the current ledger before activation.
3. Stage **only** the exact Web digest in `WEB820.nextImage` as a stopped, never-started
   `phub-web-820`. Use the reviewed #816 Web container settings, the same network, static IP and
   aliases. No mounts, privilege, host ports or runtime overrides. Compare the image, runtime
   descriptor and effective configuration before proceeding. The controller checks this staged
   input and performs the isolated image smoke test. It never creates or removes containers
   in the production pair.
4. Use the existing protected Web operation file and production target. Set schema
   `PHUB_TIMEWEB_CRITICAL_WEB_820_OVER_816_V1`, component `web`, the distinct controller SHA
   and controller CI, and all fields of `publication820`. Bind expectedApi and expectedWeb to
   the actual IDs and the image and publication identities in `WEB820`. Bind `stagedWebId`
   to the full staged ID and `restoreSha256` to the verified D2 bytes. Bind `backendSha256`
   to the SHA-256 of the independently reviewed UTF-8 JSON snapshot in `verify820Backend`.
   Capture all running non-Web containers in full ID order and check each against the approved
   inventory, including PostgreSQL and Realtime. Keep the snapshot private. Set a canonical UTC expiry with
   enough time for the 20-minute activation margin and 15-minute observation, at most one hour.
   Use `UPGRADE_WEB_820_OVER_816_8CD1B6057D05_FROM_9AA65F5900BC_KEEP_API_FCAB7C1346E0`
   only after exact approval.

### Activation and recovery

Hold the existing exclusive flock on descriptor 9 throughout each invocation. Open the existing
root-owned lock read-only and refuse contention. Invoke the standard manual controller with
the fixed request path shown above. Recovery uses the same lock and the durable plan.

```sh
(
  flock -n 9 || exit 1
  exec /usr/bin/node /opt/phub/timeweb-beta/standard/source/scripts/run-timeweb-standard-delivery.js \
    --critical-web /opt/phub/timeweb-beta/operator/web-upgrade.json
) 9</run/lock/phub-level-p0-backup.lock
```

The transition stops the old Web, retains it as `phub-web-816-retained`, renames the staged
container to `phub-web` and starts it by ID. Verify both private and public release markers,
the history route, JavaScript, stylesheet and court image. The standard 61 observations,
latency gates, immutable backend snapshot, provider and alert checks remain mandatory.
Confirm the authenticated history and share card separately with an authorized account.

A failed activation uses the retained Web, with no tag lookup or backend restart. After an
interruption inspect the receipt first. Use the existing `--critical-web-recover` for eligible
unfinished phases and `--critical-web-reconcile` for verified terminal state. Preserve the lock
on unexpected identities or failed rollback. Never launch a second deployment to clear a lock.

## Single-use direct observation for Web #820 over #816 after #828

Select `PHUB_TIMEWEB_CRITICAL_WEB_820_OVER_816_DIRECT_V2` explicitly. This profile preserves
the #824 Web transaction, publication 52163065600, source CI 52116579056, digest, host, baseline,
container IDs, D1/D2, ledger, smoke and recovery requirements above. It replaces only operator
enrollment and monitoring for this one installation. No fallback from failed standard validation.
Do not install packages, edit APT sources, enable a runner, change SSH keys, issue credentials,
modify networking or induce incidents. No other component or later publication is eligible.

### One new operation after the #828 rollback

The V1 operation ended in a reconciled rollback. Its exact production error is unknown.
Preserve the #828 checkout and runtime, original operator files, stopped `phub-web-820`,
archive and `backups/8cd1b6057d05eeb95be76438bb8e2bbcc5487141-52163065600-1-web`.
The controller checks that directory's pinned terminal receipt against the sealed plan and
operation before deployment. Never reset, rename or reuse that transaction. Use only a newly
created `phub-web-820-after-828` and a separate
`backups/8cd1b6057d05eeb95be76438bb8e2bbcc5487141-52163065600-1-after-828-web`.
Create new operator files exclusively. Require fresh owner authorization after reconciliation,
a new controller and CI run, unchanged API, backend and #816 Web identities, a new D1 seal and
a newly verified isolated D2 restore. Seal the D1 receipt as `D1.json` with `release` (controller
SHA), `staged` (new container ID), `started` (Unix seconds matching the started file, after the
rollback), `dump` and `seal`. Both digests must differ from #828. Bind these same digests and
the SHA-256 of the entire D1 receipt as `d1` in `D2-verified.json`. Check available space and the capture process file-size
limit before starting D1. The previous dump exceeded 64 MiB. Never change host limits.
Neither an old decision nor a rehearsal permits another activation.

### Prepare and verify offline

1. Review the merged controller against application source `8cd1b6057d05eeb95be76438bb8e2bbcc5487141`.
   The controller must descend from #821 (`ec31c27ba249d05f94a3f9646c0df5e2e5e9c95d`, tree
   `2a1e56d161ba0ea93d119c1fdaea3f00b983df1d`). This pins the already merged station support
   changes to source only. Keep the #816 API running. From that tree require modifications to
   exactly the four #824 paths, shared API/Web archive reader and runtime launcher. No API paths
   are eligible. Require full first-attempt push CI, exact current main and separate approval for
   this direct profile. The controller and application have different SHAs. Never rebuild Web.
2. On an unprivileged workstation obtain `node-v22.24.0-linux-x64.tar.xz` from
   [the official distribution](https://nodejs.org/dist/v22.24.0/). Verify the release checksum.
   Fetch only the six `resolved` archives for `typescript`, `yaml`, `postcss`, `picocolors`,
   `source-map-js` and `nanoid` from their root entries in the reviewed package-lock.json.
   Keep the original basenames in one private input directory. Run from the trusted merge.

```sh
python3 -I -S -B scripts/timeweb-web-820-runtime.py assemble "$inputs" "$new_output"
```

The assembler checks the pinned Node archive and binary, registry URLs, lockfile SHA-512
integrities and a deterministic digest of the installed module files. It extracts regular files
only and never executes package lifecycle scripts. Keep the output private and outside Git.
On an isolated amd64 Linux rehearsal host prove imports using the complete payload as
`node_modules` in a clean checkout. Use that directory's `.web-820-node --no-global-search-paths`
with `--input-type=module -e "await import('./scripts/run-timeweb-standard-delivery.js')"`.
A successful import does not authorize deployment.

### Temporary operator and decision

- Use an independently verified, owner-approved management path for this host and window,
  including recovery. Match provider server 8886471 and project 262717, approved address and
  ED25519 fingerprint before login. Require strict host key checks on every hop. Keep the
  standard automatic delivery disabled. This route does not use a privileged CI token.
- Under the existing exclusive host lock verify no competing lease, pending transaction or
  active rollout. Preserve earlier checkouts. Prepare a root-owned, detached full-history clone
  of the approved merge at `/opt/phub/timeweb-beta/standard/source` with clean Git metadata.
  Do not overwrite or reset a previous checkout. When replacing the inactive #828 preparation,
  preserve it separately under the same lock and verify the replacement before publication.
  Independently match HEAD, tree and the launcher bytes to the reviewed merge before invoking
  Python. Require the Ubuntu-owned system Python, safe paths and no untrusted writers.
- Transfer the assembled directory including the hidden binary to a new root-only
  `/opt/phub/timeweb-beta/standard/web-820-after-828-incoming` on the same filesystem. Require root:root,
  directories and binary 0700, module files 0600. Create `/opt/phub/timeweb-beta/operator`
  with mode 0700 if absent. Persist the independently reviewed runtime receipt there as
  `web-820-after-828-runtime.json`, root:root 0600, canonical sorted compact JSON with one trailing LF.
  Fields are `schema` = `PHUB_WEB_820_RUNTIME_V1`, `controllerSha`, `controllerTree`,
  `modulesSha256` and `nodeSha256`. Use the approved merge, its tree and the launcher pins
  `MODULE_HASH` and `NODE_HASH`. This receipt permits no activation on its own.
- Invoke the launcher below with `install`. It verifies custody and content, syncs and renames
  the whole payload into the absent `source/node_modules`. A retry after interruption accepts
  only the identical complete installed payload with no incoming directory. Exact re-verification
  is the completion evidence. The authorization file alone never proves installation. Verify the
  Ubuntu-owned Python and Git executables against the restored system inventory before use.
  Quarantine partial incoming transfers for
  investigation before restaging. Never overwrite an unexpected installed tree.
- Follow the #824 staging procedure above. Verify the existing original canonical archive in
  `releases/8cd1b6057d05eeb95be76438bb8e2bbcc5487141-52163065600-1/artifact/canonical-artifact.zip`
  under the release root. The controller reads the two verified ZIP members in memory using
  isolated Python. Require a new stopped candidate, retained Web rollback rehearsal, fresh
  verified D1/D2 restore, 20-file seal, 149 migrations and reviewed non-Web snapshot. Existing
  legacy service files are hashed, absence is recorded, and any change stops the transition.
  Never create placeholder secrets. Verify both private and public readiness before activation.
- Use the #824 operation fields, new direct schema, operationId = `web-820-after-828` and exact confirmation
  `UPGRADE_WEB_820_AFTER_828_OVER_816_8CD1B6057D05_FROM_9AA65F5900BC_KEEP_API_FCAB7C1346E0`.
  Preserve the 20–60 minute admission window and the protected `operator/web-820-after-828.json` path.
  After explicit owner approval for these exact inputs, independently write
  `operator/web-820-after-828-direct.json` under the same custody. Its only fields are `schema` =
  `PHUB_WEB_820_DIRECT_DECISION_V2`, named `owner`, exact `controllerSha`, same `expiresAt` and
  `operationSha256` of the complete operation file bytes, `providerMonitoring` =
  `DIRECT_API_WEB_900_SECONDS`, `alertTest` = `NO_INDUCED_INCIDENT`, original `messageRef`,
  canonical UTC `receivedAt` and `ownerMessageSha256`. Record the original owner authorization
  bytes in `operator/web-820-after-828-owner.txt` under the same custody. Verify that the message authorizes
  this precise rollout and both monitoring decisions. This is a root-operator attestation.
  Approval for PR preparation alone is insufficient. The operation must expire within 24 hours
  of the message. Recheck the request, message and decision throughout deployment. Retain the
  decision and message hash in the sealed plan. A changed or expired decision never authorizes a retry.

### Docker checks for the direct profile

Use the approved controller's `snapshot820Backend(rows, WEB820_DIRECT_SCHEMA)` on the independently
reviewed non-Web inventory in ascending full container ID order. Keep the snapshot private.
It sorts a copy of each Docker mount list by unique absolute destination before hashing all fields.
Reject duplicate destinations or container IDs. Compare repeated reads before sealing the request.
Never reuse an earlier backend digest or change the approved value during the rollout.

On cgroup v2 Docker may report `HostConfig.OomKillDisable` as `false` on a created candidate
and `null` on the running or retained Web. This specific difference is allowed only before
the candidate's first start. Require all remaining host settings to match, reject disabled
OOM killing and unexpected container labels. After start compare the full host configuration.
Rehearse creation, activation and return with the exact two Web images in an isolated network.
Before activation the original start time is pinned. After rollback verify the retained
container ID, image, revision, release and restart count. Only the start time may advance
when Docker starts that same container again.

### Run and recover

Choose one approved phase at a time. Hold the existing lock across each complete invocation.
Never pass a SHA, script, package path, environment file or arbitrary command to the launcher.

```sh
(
  flock -n 9 || exit 1
  exec /usr/bin/env -i PATH=/usr/bin:/bin HOME=/root LANG=C \
    /usr/bin/python3 -I -S -B /opt/phub/timeweb-beta/standard/source/scripts/timeweb-web-820-runtime.py "$phase"
) 9</run/lock/phub-level-p0-backup.lock
```

Use `deploy` only after all checks pass. Web checks close their HTTP connections.
After either switch, check the exact private manifest release before smoke. Only this readiness
GET retries transient transport failures (six attempts total, 1500 ms per attempt, 250 ms apart).
A wrong release, redirect, invalid JSON or bad status fails immediately. Smoke and observation
have no retries. On failure inspect the protected `failure-<status>.json` next to the receipt.
It records the plan digest, phase, step, allowlisted reason and timestamp when available.
Never log raw errors or responses. Diagnostic failure must not prevent rollback.

The direct window requires 61 rounds separated by
15 seconds, at least 900 seconds elapsed, four private/public API and Web responses per round,
ready API JSON, Web shell, stable identities and no restarts. Stop at API p95 ≥ 1500 ms or
Web p95 ≥ 1000 ms, or on any failed response. History and share assets are checked separately.
The receipt records provider monitoring as `NOT_COLLECTED_EXPLICIT_OVERRIDE` and alert testing
as `NOT_TESTED_EXPLICIT_OVERRIDE`. Keep Timeweb monitors enabled. No regional or alert delivery
claim follows from the direct window.

On failure after activation the controller attempts rollback to the retained Web by ID, preserving
the entire backend. On interruption inspect the durable receipt and use `recover` for eligible
unfinished phases, then `reconcile` for verified terminal state as above. Recovery uses the sealed
operation and decision in the plan even after expiry. Retain the exact source, runtime receipt,
payload, archive, backup, lock records and retained container through reconciliation and the full
rollback window. Escalate unresolved drift with the lock intact. No automatic cleanup or reuse.

## Clubs and communities #770 over the installed #820

This single-use profile extends the retained Web transaction. The new operator must have
separate approval for the controller, package, target, management path and direct observation.
Never reuse the #829 decision or launch files. The automatic route and old profiles do not
accept this publication.

### Immutable inputs

- Use the exact main merge `40af2a65b85c02816875a9b150935897d653d992`, tree
  `c667b620b23d2a4049ad2fffee84f391175bfacc`, source CI `52472070921`, publication
  `52474494360` attempt 1 and both verified artifacts. Verify every field of
  `publication770` and both Web digests in `WEB770`. Keep the canonical two-member ZIP
  at `releases/40af2a65b85c02816875a9b150935897d653d992-52474494360-1/artifact/canonical-artifact.zip`
  under the same root and custody as #829. Install only Web. The station-support API changes
  since #820 remain outside this operation.
- Use the approved controller merge at current main after successful first-attempt CI.
  Only the six modified files in `validateWebControllerDelta` may follow the candidate.
  Verify their blobs, the entire runtime delta, the controller tree and the launcher independently.
  Require the pinned #829 SUCCESS, its exact installed Web ID, revision, start time, image
  and zero restarts. Preserve the running API and other services. Recompute the sorted
  non-Web snapshot with `snapshot820Backend(rows, WEB770_SCHEMA)` and compare against #829.
  Stop on drift. Preserve both older stopped Web containers and all previous evidence.
- Follow the same offline assembly, isolated amd64 rehearsal, root custody and management
  checks above. Rehearse a switch, the full direct window with synthetic API, failed asset
  and return to #820 by ID. Keep the prior checkout intact under a distinct path when
  installing the clean controller under the host lock. Do not edit the existing enrollment,
  networking, credentials, monitors, APT, system packages or database.

### Fresh operation and recovery

1. Use the same verified launcher and lock invocation as above with phase `770-install`,
   incoming directory `standard/web-770-over-820-incoming`, and protected receipt
   `operator/web-770-over-820-runtime.json` with schema `PHUB_WEB_770_RUNTIME_V1`.
   Confirm the same measured Node and modules before any other phase.
2. Stage only `WEB770.nextImage` as a new never-started `phub-web-770`, matching the live
   #820 configuration, static IP, aliases and Docker checks above. Check both Web images,
   API readiness, free disk, file limits and absence of locks or competing rollouts.
   Under `backups/40af2a65b85c02816875a9b150935897d653d992-52474494360-1-web`
   require a fresh D1, complete 20-file seal, independent offline D2 restore, 149 migrations,
   reviewed access checks and D1/D2 bindings as above. The previous #829 transaction is
   read-only. Neither the prior dump nor seal is valid for this release.
3. Use the direct request fields above with schema `PHUB_TIMEWEB_CRITICAL_WEB_770_OVER_820_DIRECT_V1`,
   operationId `web-770-over-820`, component `web`, target `lk2.padlhub.su`,
   project 262717, server 8886471 and exact confirmation
   `UPGRADE_WEB_770_OVER_820_40AF2A65B85C_FROM_2FB81DB7615E_KEEP_API_FCAB7C1346E0`.
   Use new root-owned 0600 files `operator/web-770-over-820.json`,
   `operator/web-770-over-820-direct.json` (schema `PHUB_WEB_770_DIRECT_DECISION_V1`)
   and `operator/web-770-over-820-owner.txt`. Bind the exact new owner message and operation
   bytes with the same validity bounds. Require explicit acceptance of direct API/Web checks
   for at least 900 seconds and no induced alert test. No fallback on missing authority.
4. Use `770-deploy` once. Park #820 as `phub-web-820-retained`. Require the private and public
   Home entry, switch code and styles, level history assets, API readiness, stable backend,
   61 rounds and the same latency limits and evidence requirements as above. On failure
   restore the original #820 by ID and check its readiness and assets. With a held journal
   use only `770-recover` or `770-reconcile` for the applicable phase under the original lock,
   even after authorization expires. Never retry deployment, reuse a decision or release a
   lock manually. Keep all receipts and verify the terminal status before reporting success.

## Web #831 over installed #770 on lk2.padlhub.su

This profile is limited to the home and appearance release on project 262717, server 8886471. Keep the #816 API, worker and the other non-Web services unchanged. Apply the
same protected paths, mode checks, lock, offline runtime, independent amd64 rehearsal,
backup and direct observation requirements as #770 above. No automatic activation.

1. Match `WEB831` and `publication831` against main `2a4c2834ac4bc0e893598230e25c37187226e42b`,
   source CI `52525249115` and publication `52527393560` attempt 1. Verify both archives, all
   five pairs of digests, the exact source tree and raw delta. Keep the unmodified canonical
   ZIP at `releases/2a4c2834ac4bc0e893598230e25c37187226e42b-52527393560-1/artifact/canonical-artifact.zip`.
   Require the six modified controller files and the exact pinned Linux test correction
   in `scripts/test-timeweb-database-backup.py`. The backup implementation must be unchanged.
   The first main CI for #832 failed during a procfs read. Require explicit approval and
   successful first-attempt push CI for the corrected controller on current main.
2. Check #830 SUCCESS for #770 and its sealed operation, plan, observation and restore.
   Recheck the live Web ID, image, revision, start time, API, secrets, Compose and sorted
   seven-service snapshot with `WEB831_SCHEMA`. Preserve all existing receipts, backups,
   checkouts and stopped containers. Abort on any drift. Rehearse activation, 61 rounds with
   synthetic API and a failed final asset check with recovery to #770 by ID before installation.
3. With the verified management path and fresh preparation approval, install the new checkout
   under the host lock. Use `831-install`, `standard/web-831-over-770-incoming` and
   `operator/web-831-over-770-runtime.json` with schema `PHUB_WEB_831_RUNTIME_V1`.
   Stage only `WEB831.nextImage` as never-started `phub-web-831`. Confirm the rollback name
   `phub-web-770-retained` is free. Require a new D1, 20-file seal and isolated D2 restore
   under `backups/2a4c2834ac4bc0e893598230e25c37187226e42b-52527393560-1-web`.
4. Bind a new owner decision and exact operation bytes using the preceding direct profile's
   fields, lifetime and custody. Use component `web`, schema
   `PHUB_TIMEWEB_CRITICAL_WEB_831_OVER_770_DIRECT_V1`, operation ID `web-831-over-770`,
   confirmation `UPGRADE_WEB_831_OVER_770_2A4C2834AC4B_FROM_FB04E602F82B_KEEP_API_FCAB7C1346E0`,
   and protected files `operator/web-831-over-770.json`, `operator/web-831-over-770-owner.txt`
   and `operator/web-831-over-770-direct.json` (schema `PHUB_WEB_831_DIRECT_DECISION_V1`).
   Explicitly authorize the direct 900-second API/Web window without provider report or induced alert.
5. Run `831-deploy` once. Require the home switch, action buttons, profile appearance code,
   skin and accent styles, entry integrity and history assets on both origins, then the same
   61 rounds and final checks as above. On failure restore the original #770 by ID and verify
   readiness and assets. For an interrupted journal use only `831-recover` or `831-reconcile`
   as appropriate under the original lock. Never replay deploy or manually clear a lock.
   Verify the terminal receipt and unchanged backend before reporting the outcome.

## Station API #821 after the Web #832 rollout

This is a manual API operation for lk2.padlhub.su, project 262717, server 8886471.
It replaces the retained #816 API only. Web must already serve #831 under the successful
#832 controller. Leave all other services, old dialogs, permissions and payments unchanged.
The source includes #822 login behavior. Keep the existing identity settings and verify
the sign-in path during acceptance.

1. The #832 main check failed in the Linux backup test. Require the reviewed correction
   directly over #832 (4c72c4ffc), tree `66436c33d7545810daeb53350b9e8247cc002998`.
   Its successful Web rollout must name that same corrected controller as the first parent
   of this API release. Verify both controllers' successful first-attempt main CI, the
   reviewed eight-file API controller delta and current main at the approved API merge.
   Use the pinned #821 publication 52272219721, canonical archive 18042070131 and the original
   five-image manifest. Stage only its API image by index digest. The archive path ends in
   `ec31c27ba249d05f94a3f9646c0df5e2e5e9c95d-52272219721-1/artifact/canonical-artifact.zip`.
   Rehearse on isolated Linux amd64 with synthetic identities, both digests, restart failures
   and recovery by container ID before an authorized switch. Confirm the management path,
   server and fingerprint independently. Apply the same protected checkout, offline Node,
   advisory lock on fd 9 and exclusive operator procedures as Web #831 above. Use
   `821-install`, operation `station-api-821-after-832`, its own incoming directory and
   enrollment with schema `PHUB_STATION_API_821_RUNTIME_V1`.
2. Verify CUP, all writers, the five LK1 filters, the 13 operator routes and the four Academy
   connectors. Require two complete scans, current independent acceptance and both successful
   controls on the installed process. This controller cannot authorize a CUP switch, STOP,
   secret provisioning or directory write. Stop if any required operation lacks authority.
   With #816 still disabled, apply the separately approved [directory](station-support-directory.md)
   atomically and check its exact tenant and both directions. Never enable the game mapping
   fallback. Preserve the directory and history on recovery.
3. Stage a never-started `phub-api-821` at the retained API address with the same host config,
   hostname, aliases, mounts and application configuration. Change only the chat switch,
   exact endpoint, tenant, signed media host (`s3.twcstorage.ru`) and dedicated service credential. Provision the same fresh, independent
   32-byte base64url secret on the two APIs privately. Do not copy environment values into
   requests, receipts or logs. Keep the former API intact and disabled for chat. Require fresh
   D1 and isolated D2 in `backups/<candidateSha>-52272219721-1-station-api` as above, binding
   D1.staged to this API ID, D1.release to the controller and all 20 backup files to D2.
4. Under operator/ use the operation name as basename. The root-only 0600 request .json
   contains exactly the exported station821 fields plus controllerSha, controllerSourceCiRunId,
   expiresAt, apiId, stagedApiId, webId, excludedSha256 (snapshot820Backend with WEB831_SCHEMA
   over the sorted seven running non-API services), restoreSha256, priorReceiptSha256 (the
   successful corrected Web #831 rollout receipt) and cupReceiptSha256. Bind the independent CUP acceptance
   record in -cup.json to the approved #370 chat manifest and the checks in verifyCupReceipt.
   Use the current systemd InvocationID, two complete
   results from that generation, zero remaining and unverified payments, a verified
   `--accept` result and actual ISO verification time less than eight minutes before activation. Never generate
   a passing result from the intended plan. Bind the owner message and -direct.json to the
   request with PHUB_STATION_API_821_DECISION_V1. Require approval for direct observation,
   no induced alert, and return to #816 with chat disabled. Require at least 20 minutes remaining at activation.
5. Invoke `821-deploy` once. The retained transition records intent before switching, observes
   61 rounds over at least 900 seconds, checks the API, Web, directory and read-only CUP bridge,
   and retains both API containers. If interrupted, inspect the lock and journal and use
   `821-recover` for incomplete phases or `821-reconcile` for terminal phases under the same lock.
   Never force-unlock or deploy a second time. Recovery must leave the compatible CUP in place.
   On success, check 13 separate conversations with the owner's authorized accounts, including
   replies in reverse order, reload, isolation and private media. Write no legacy message.
