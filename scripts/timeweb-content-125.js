// Preparation only. No Docker socket, shell, database or production entry point.
import { checkContentCi, checkLocalContentTrees } from './verify-timeweb-content-publication.js';
import { runTimewebSourceGit } from './verify-timeweb-frozen-source.js';
import { createHash, verify } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import {
  extractCanonicalPredecessorArtifactPair,
  runApiWebTransition,
} from './timeweb-api-web-upgrade.js';
import { parseStrictJson } from './strict-json.js';
import { validateCanonicalManifest } from './timeweb-release-manifest-contract.js';

const installed = '23e4d545302c6c70f2ccca12579c2e60516957d7';
const previous = '7976243a38c21951af6ae465aae58b14298063b2';
const source = '96d164f35547bc7f911714dd22457171438764f4';

const ledger = '7b9817b01946dc34f2cd842219242c019de05ace707ddc69bccf1f792566274c';
const hash = (data) => createHash('sha256').update(data).digest('hex');
const services = ['api', 'web', 'worker', 'realtime'];
function requireProof(condition, reason) {
  if (!condition) throw new Error('CONTENT_125_' + reason);
}
function images(archive, expected, lock) {
  requireProof(hash(archive) === expected.archiveSha256, 'ARCHIVE');
  const files = extractCanonicalPredecessorArtifactPair(archive);
  const bytes = files.get('release-manifest.json');
  requireProof(
    hash(bytes) === expected.manifestSha256 &&
      files
        .get('release-manifest.sha256')
        .equals(Buffer.from(hash(bytes) + '  release-manifest.json\n')),
    'CHECKSUM',
  );
  const manifest = parseStrictJson(bytes);
  const schema = validateCanonicalManifest(manifest, {
    expectedBaseLockPath: lock,
    expectedPublication: {
      workflowSha: expected.workflowSha,
      runId: expected.runId,
      runAttempt: '1',
    },
  });
  requireProof(
    schema === 'PHUB_TIMEWEB_RELEASE_MANIFEST_V2' &&
      manifest.gitCommit === expected.source &&
      manifest.gitTree === expected.tree &&
      manifest.images.every((i) => i.revision === expected.source) &&
      new Set(manifest.images.map((i) => i.digest)).size === 5 &&
      new Set(manifest.images.map((i) => i.runtimeDigest)).size === 5,
    'MANIFEST',
  );
  return Object.fromEntries(
    manifest.images.map((i) => [
      i.component,
      { image: i.repository + '@' + i.digest, runtimeDigest: i.runtimeDigest },
    ]),
  );
}
export function contentRollback(archive, installedArchive, lock) {
  const prior = images(
    archive,
    {
      archiveSha256: '7602f34997b3098598926120b235fbb95543745b36571f772c3d85a3429ee0b2',
      manifestSha256: '33f3be5ceb686d3555805e3b8a1e45e87d1f0767c637b99077d0f0c71072673a',
      source: previous,
      tree: 'ab3adf9f63d89bff473b6ecafa9452aa944a5bd3',
      workflowSha: previous,
      runId: '46256408921',
    },
    lock,
  );
  const current = images(
    installedArchive,
    {
      archiveSha256: 'a57a3f91f2d0a22bf99c25266646a01bddc63f9ed0aaa51eed1294ab8c88f81c',
      manifestSha256: '0a5e6c87125c55a95ae8b724676f42153b123283c4c012ebfcb67331128a840c',
      source: installed,
      tree: '46fd7cc1baaec4f9cc2c43918da09b57635dde1d',
      workflowSha: '97ea32b32cbe25a47f8c8d77aeda984147f7e66f',
      runId: '48971132673',
    },
    lock,
  );
  return { ...prior, api: current.api, web: current.web };
}
// Run the canonical validator in the frozen publisher checkout. No weakening of HEAD binding.
export function contentCandidate(archive, receipt, lock) {
  const publisher = runTimewebSourceGit(['rev-parse', '--verify', 'HEAD']);
  requireProof(
    receipt.workflowSha === publisher &&
      receipt.mainCi !== '48959451318' &&
      receipt.sourceCi === '49346404493' &&
      receipt.runAttempt === '1' &&
      receipt.source === source &&
      receipt.tree === '4c5f53ca9534de8b8bc23e2bd602b45c48dff4f7',
    'SOURCE',
  );
  checkLocalContentTrees(source, publisher);
  checkContentCi(receipt.mainRun, receipt.mainJobs, receipt.mainCi, publisher, true);
  checkContentCi(receipt.appRun, receipt.appJobs, receipt.sourceCi, source, false);
  return images(archive, receipt, lock);
}
// Docker inspect Image is the config digest, not the OCI platform manifest digest.
function configDigest(raw, expected) {
  requireProof(Buffer.isBuffer(raw) && 'sha256:' + hash(raw) === expected, 'RUNTIME_DIGEST');
  const digest = parseStrictJson(raw).config?.digest;
  requireProof(/^sha256:[a-f0-9]{64}$/.test(digest), 'CONFIG_DIGEST');
  return digest;
}
function assertContinuity(evidence) {
  requireProof(
    evidence.ledgerCount === 125 &&
      evidence.ledgerHash === ledger &&
      evidence.migratorRunning === false,
    'LEDGER',
  );
  requireProof(
    evidence.callbackDurable === true &&
      evidence.unreconciled === 0 &&
      evidence.queueConsumers === evidence.baselineConsumers &&
      Number.isSafeInteger(evidence.queueConsumers) &&
      evidence.queueConsumers > 0 &&
      Number.isSafeInteger(evidence.oldestPendingMs) &&
      evidence.oldestPendingMs <= evidence.maxPendingMs &&
      evidence.oldestPendingMs >= 0 &&
      Number.isSafeInteger(evidence.maxPendingMs) &&
      evidence.maxPendingMs > 0 &&
      evidence.probeFailures === 0,
    'CONTINUITY',
  );
}
// Inspect objects and preimages are protected local inputs. Never serialize them into a receipt.
export function contentPlan(target, rollback, candidate, signature, operatorPublicKey) {
  const now = Date.now();
  // Public key must come from the enrolled operator, never from the input packet.
  const payload = Buffer.from(
    JSON.stringify(['LK2_CONTENT_125_V1', source, target, rollback, candidate]),
  );
  requireProof(
    operatorPublicKey?.type === 'public' &&
      operatorPublicKey.asymmetricKeyType === 'ed25519' &&
      Buffer.isBuffer(signature) &&
      verify(null, payload, operatorPublicKey, signature),
    'SIGNATURE',
  );
  const restore = target.restore;

  requireProof(
    restore?.database === 'phub_beta' &&
      restore.server === 8886471 &&
      restore.verifier === 'independent-restore' &&
      restore.outcome === 'RESTORED' &&
      /^[a-f0-9]{64}$/.test(restore.receiptSha256) &&
      /^[a-f0-9-]{36}$/.test(restore.runId) &&
      Number.isSafeInteger(restore.completedAt) &&
      restore.completedAt <= target.observedAt &&
      Number.isSafeInteger(restore.validUntil) &&
      restore.validUntil > now &&
      restore.ledgerHash === ledger &&
      restore.artifactSha256 === target.backupSha256 &&
      Number.isSafeInteger(target.observedAt) &&
      target.observedAt <= now &&
      now - target.observedAt <= 120000 &&
      /^[a-f0-9]{64}$/.test(target.backupSha256) &&
      target.restoredBackupSha256 === target.backupSha256,
    'EVIDENCE',
  );

  requireProof(
    target.project === 262717 &&
      target.server === 8886471 &&
      target.hostname === 'msk-1-vm-319v' &&
      target.database === 'phub_beta' &&
      target.tenant === 'local-padel',
    'TARGET',
  );
  assertContinuity(target);
  requireProof(
    target.restoredBackupLedger === ledger &&
      target.recoveryRehearsed === true &&
      target.privateSmoke === true &&
      target.exclusiveLock === true,
    'RECOVERY',
  );
  const ids = new Set();
  const plan = {};
  for (const name of services) {
    const value = target.inspect[name];
    const config = value.Config;
    const labels = config.Labels ?? {};
    requireProof(
      /^[a-f0-9]{64}$/.test(value.Id) &&
        !ids.has(value.Id) &&
        value.Id === target.expectedIds[name] &&
        value.State.Status === 'running' &&
        value.RestartCount === 0 &&
        (name === 'web'
          ? value.State.Health === undefined
          : value.State.Health?.Status === 'healthy') &&
        config.Image === rollback[name].image &&
        value.Image ===
          configDigest(target.previousManifests[name], rollback[name].runtimeDigest) &&
        labels['org.opencontainers.image.revision'] ===
          (name === 'api' || name === 'web' ? installed : previous) &&
        !labels['com.docker.compose.project'] &&
        !labels['com.docker.compose.service'] &&
        !labels['phub.release-id'] &&
        value.HostConfig.RestartPolicy.Name === 'unless-stopped' &&
        isDeepStrictEqual(Object.keys(value.NetworkSettings.Networks), ['phub-timeweb-beta']),
      'RUNTIME',
    );
    ids.add(value.Id);
    requireProof(
      !config.Env.some((v) => v.startsWith('LK1_DISCOVERY_')) &&
        (name !== 'api' ||
          config.Env.filter((v) => v.startsWith('GAMES_READ_ENABLED=')).join('') ===
            'GAMES_READ_ENABLED=true'),
      'DISCOVERY',
    );
    if (name !== 'api' && name !== 'web') continue;
    const binding = runtimeBinding(value);
    requireProof(
      Array.isArray(value.Mounts) &&
        value.Name &&
        value.Image &&
        value.NetworkSettings.Ports &&
        hash(JSON.stringify(binding)) === target.protectedHashes[name] &&
        target.preimagesRestorable[name] === true,
      'PREIMAGE',
    );
    requireProof(
      candidate[name].image !== config.Image &&
        candidate[name].image.startsWith('ghcr.io/z6v6e6r/phub-' + name + '@sha256:') &&
        /^[0-9a-f]{64}$/.test(candidate[name].image.split(':').at(-1)),
      'IMAGE',
    );
    plan[name] = {
      preimageSha256: target.protectedHashes[name],
      retainId: value.Id,
      from: config.Image,
      to: candidate[name].image,
      runtimeDigest: candidate[name].runtimeDigest,
      nextId: configDigest(target.nextManifests[name], candidate[name].runtimeDigest),
    };
  }
  return plan;
}

// Exercise the same transition and inverse ordering as the installed controller, in memory.
// Preserve the original containers by full ID. Unknown runtime identity stops recovery.
export async function rehearseContent(plan, observations) {
  const journal = [];
  const running = { api: plan.api.from, web: plan.web.from };
  const trace = [];
  try {
    await runApiWebTransition({
      preflight() {
        assertContinuity(observations.before);
      },
      pullAndSmoke() {
        for (const name of ['api', 'web'])
          requireProof(
            observations.pulled[name] === plan[name].nextId &&
              observations.smoked[name] === plan[name].nextId,
            'SMOKE',
          );
      },
      journal(phase) {
        journal.push(phase);
      },
      activate(service) {
        assertContinuity(observations[service]);
        trace.push('activate:' + service);
        running[service] = plan[service].to;
        requireProof(
          observations.ready[service] === true &&
            observations.active[service] === plan[service].nextId,
          'READY',
        );
      },
      observe() {
        assertContinuity(observations.after);
        requireProof(
          observations.discovery === 'DISABLED' &&
            observations.workerUnchanged === true &&
            observations.realtimeUnchanged === true,
          'POSTCHECK',
        );
      },
      attest() {
        requireProof(observations.monitoringPassed === true, 'MONITORING');
      },
      installBaseline() {},
      abort() {},
      restore(service) {
        if (running[service] === plan[service].from) return;
        requireProof(
          running[service] === plan[service].to &&
            observations.retainedIds[service] === plan[service].retainId,
          'UNKNOWN',
        );
        trace.push('restore:' + service);
        running[service] = plan[service].from;
      },
      attestRestored() {
        assertContinuity(observations.restored);
        requireProof(observations.originalConfigVerified === true, 'RESTORE');
      },
    });
  } catch (error) {
    if (journal.at(-1) !== 'ROLLED_BACK') throw error;
    return {
      journal,
      trace,
      running,
      outcome: 'ROLLED_BACK',
      failure: error.message,
      authorizesDeploy: false,
    };
  }
  return { journal, trace, running, outcome: 'REHEARSED', authorizesDeploy: false };
}

// Render against protected inspect bytes immediately before a switch. Never log the result.
// Keep the original stopped container and its mounts for reversal by exact ID.
export function renderContentReplacement(plan, service, value) {
  requireProof(service === 'api' || service === 'web', 'SERVICE');
  const step = plan[service];
  const binding = runtimeBinding(value);
  requireProof(
    value.Id === step.retainId && hash(JSON.stringify(binding)) === step.preimageSha256,
    'PREIMAGE_DRIFT',
  );
  const network = binding.networks['phub-timeweb-beta'];
  requireProof(
    binding.hostConfig.AutoRemove === false &&
      binding.hostConfig.Privileged === false &&
      binding.hostConfig.NetworkMode === 'phub-timeweb-beta' &&
      !binding.hostConfig.PublishAllPorts &&
      !binding.hostConfig.VolumesFrom?.length &&
      !binding.hostConfig.Links?.length &&
      binding.mounts.every(
        (m) =>
          m.Type === 'bind' &&
          m.Source &&
          m.Destination &&
          binding.hostConfig.Binds?.some(
            (b) =>
              b === m.Source + ':' + m.Destination ||
              b.startsWith(m.Source + ':' + m.Destination + ':'),
          ),
      ) &&
      !binding.hostConfig.Mounts?.length &&
      !Object.keys(binding.config.Volumes ?? {}).length &&
      !network.IPAMConfig &&
      !network.Links?.length,
    'UNSUPPORTED_TOPOLOGY',
  );
  for (const [port, addresses] of Object.entries(binding.ports)) {
    if (!addresses) continue;
    const requested = binding.hostConfig.PortBindings?.[port];
    requireProof(
      requested?.length === addresses.length &&
        addresses.every(
          (a) =>
            a.HostPort &&
            a.HostIp &&
            requested.some((r) => r.HostIp === a.HostIp && r.HostPort === a.HostPort),
        ),
      'PORT_DRIFT',
    );
  }
  const body = structuredClone(binding.config);
  body.Image = step.to;
  body.Labels['org.opencontainers.image.revision'] = source;
  body.HostConfig = structuredClone(binding.hostConfig);
  body.NetworkingConfig = {
    EndpointsConfig: {
      'phub-timeweb-beta': {
        Aliases: (network.Aliases ?? []).filter(
          (alias) => alias !== value.Id && alias !== value.Id.slice(0, 12),
        ),
      },
    },
  };
  const rollbackName = binding.name.slice(1) + '-rollback-' + value.Id.slice(0, 12);
  return {
    retainId: step.retainId,
    rollbackName,
    name: binding.name.slice(1),
    withPrivateRequest(consume) {
      return consume(body);
    },
    expectedImageId: step.nextId,
    restoreId: step.retainId,
    authorizesDeploy: false,
    toJSON() {
      throw new Error('CONTENT_125_PRIVATE_CONFIG');
    },
  };
}

function runtimeBinding(value) {
  return {
    id: value.Id,
    name: value.Name,
    imageId: value.Image,
    config: value.Config,
    hostConfig: value.HostConfig,
    mounts: value.Mounts,
    networks: value.NetworkSettings.Networks,
    ports: value.NetworkSettings.Ports,
  };
}
