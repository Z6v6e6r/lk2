import { describe, it, expect } from 'vitest';
import { createHash, generateKeyPairSync, sign, randomUUID } from 'node:crypto';
import {
  contentPlan,
  renderContentReplacement,
  rehearseContent,
  contentRollback,
  contentCandidate,
} from './timeweb-content-125.js';
const ledgerHash = '7b9817b01946dc34f2cd842219242c019de05ace707ddc69bccf1f792566274c';
const continuity = {
  ledgerHash,
  ledgerCount: 125,
  migratorRunning: false,
  callbackDurable: true,
  unreconciled: 0,
  queueConsumers: 13,
  baselineConsumers: 13,
  oldestPendingMs: 0,
  maxPendingMs: 1000,
  probeFailures: 0,
};
const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const seal = (...inputs: unknown[]) =>
  sign(
    null,
    Buffer.from(
      JSON.stringify(['LK2_CONTENT_125_V1', 'ebdace0c8ff2c450b18b969e4dd8ade6b9ceefff', ...inputs]),
    ),
    privateKey,
  );
function fixture() {
  const target = {
    ...continuity,
    restore: {
      database: 'phub_beta',
      server: 8886471,
      verifier: 'independent-restore',
      outcome: 'RESTORED',
      receiptSha256: 'c'.repeat(64),
      runId: randomUUID(),
      completedAt: Date.now() - 1000,
      validUntil: Date.now() + 60000,
      ledgerHash,
      artifactSha256: 'b'.repeat(64),
    },
    observedAt: Date.now(),
    backupSha256: 'b'.repeat(64),
    restoredBackupSha256: 'b'.repeat(64),
    project: 262717,
    server: 8886471,
    hostname: 'msk-1-vm-319v',
    database: 'phub_beta',
    tenant: 'local-padel',
    restoredBackupLedger: ledgerHash,
    recoveryRehearsed: true,
    privateSmoke: true,
    exclusiveLock: true,
    previousManifests: {} as Record<string, Buffer>,
    nextManifests: {} as Record<string, Buffer>,
    expectedIds: {} as Record<string, string>,
    inspect: {} as Record<string, { Config: { Env: string[] } } & Record<string, unknown>>,
    protectedHashes: {} as Record<string, string>,
    preimagesRestorable: {} as Record<string, boolean>,
  };
  const nextIds: Record<string, string> = {};
  const rollback: Record<string, { image: string; runtimeDigest: string }> = {},
    candidate: Record<string, { image: string; runtimeDigest: string }> = {};
  for (const [i, name] of ['api', 'web', 'worker', 'realtime'].entries()) {
    const id = String(i + 1).repeat(64),
      repo = 'ghcr.io/z6v6e6r/phub-' + name + '@sha256:';
    target.expectedIds[name] = id;
    const imageId = 'sha256:' + id;
    const manifest = (digest: string) => Buffer.from(JSON.stringify({ config: { digest } }));
    const runtime = (raw: Buffer) => 'sha256:' + createHash('sha256').update(raw).digest('hex');
    target.previousManifests[name] = manifest(imageId);
    nextIds[name] = 'sha256:' + String(i + 5).repeat(64);
    target.nextManifests[name] = manifest(nextIds[name]);
    rollback[name] = { image: repo + id, runtimeDigest: runtime(target.previousManifests[name]) };
    candidate[name] = {
      runtimeDigest: runtime(target.nextManifests[name]),
      image: repo + String(i + 5).repeat(64),
    };
    const config = {
      Image: rollback[name].image,
      Labels: {
        'org.opencontainers.image.revision':
          name === 'api' || name === 'web'
            ? '23e4d545302c6c70f2ccca12579c2e60516957d7'
            : '7976243a38c21951af6ae465aae58b14298063b2',
      },
      Env: name === 'api' ? ['GAMES_READ_ENABLED=true'] : [],
    };
    const hostConfig = {
        AutoRemove: false,
        Privileged: false,
        NetworkMode: 'phub-timeweb-beta',
        RestartPolicy: { Name: 'unless-stopped' },
      },
      networks = { 'phub-timeweb-beta': {} };
    target.inspect[name] = {
      Id: id,
      Name: '/' + name,
      Image: imageId,
      RestartCount: 0,
      Config: config,
      HostConfig: hostConfig,
      Mounts: [],
      NetworkSettings: { Networks: networks, Ports: {} },
      State: { Status: 'running', ...(name === 'web' ? {} : { Health: { Status: 'healthy' } }) },
    };
    target.protectedHashes[name] = createHash('sha256')
      .update(
        JSON.stringify({
          id,
          name: '/' + name,
          imageId,
          config,
          hostConfig,
          mounts: [],
          networks,
          ports: {},
        }),
      )
      .digest('hex');
    target.preimagesRestorable[name] = true;
  }
  return {
    target,
    rollback,
    candidate,
    obs: {
      before: continuity,
      pulled: { ...nextIds },
      smoked: { ...nextIds },
      active: { ...nextIds },
      api: continuity,
      web: continuity,
      after: continuity,
      restored: continuity,
      retainedIds: target.expectedIds,
      ready: { api: true, web: true },
      discovery: 'DISABLED',
      workerUnchanged: true,
      realtimeUnchanged: true,
      monitoringPassed: true,
      originalConfigVerified: true,
    },
  };
}
describe('content 125 manual topology, offline only', () => {
  it('never promotes an unverified archive', () => {
    expect(() => contentRollback(Buffer.from('invalid'), Buffer.alloc(0))).toThrow('ARCHIVE');
    expect(() => contentCandidate(Buffer.from('invalid'), {})).toThrow('SOURCE');
  });
  it.each([
    { restore: null },
    { observedAt: 0 },
    { restoredBackupSha256: 'changed' },
    { ledgerCount: 126 },
    { callbackDurable: false },
    { unreconciled: 1 },
    { migratorRunning: true },
    { preimagesRestorable: {} },
    { protectedHashes: {} },
    { queueConsumers: 0 },
    { exclusiveLock: false },
    { server: 1 },
  ])('rejects admission drift %j', (delta) => {
    const { target, rollback, candidate } = fixture();
    expect(() =>
      contentPlan(
        { ...target, ...delta },
        rollback,
        candidate,
        seal({ ...target, ...delta }, rollback, candidate),
        publicKey,
      ),
    ).toThrow();
  });
  it.each(['api', 'web', 'worker', 'realtime'])(
    'rejects a wrong installed revision for %s',
    (name) => {
      const { target, rollback, candidate } = fixture();
      Object.assign(target.inspect[name]!.Config, {
        Labels: {
          'org.opencontainers.image.revision':
            name === 'api' || name === 'web'
              ? '7976243a38c21951af6ae465aae58b14298063b2'
              : '23e4d545302c6c70f2ccca12579c2e60516957d7',
        },
      });
      expect(() =>
        contentPlan(target, rollback, candidate, seal(target, rollback, candidate), publicKey),
      ).toThrow('RUNTIME');
    },
  );
  it('refuses substituted signed snapshots', () => {
    const { target, rollback, candidate } = fixture();
    const signature = seal(target, rollback, candidate);
    target.maxPendingMs++;
    expect(() => contentPlan(target, rollback, candidate, signature, publicKey)).toThrow(
      'SIGNATURE',
    );
  });
  it('keeps configuration private and rejects changes after capture', () => {
    const { target, rollback, candidate } = fixture();
    const plan = contentPlan(
      target,
      rollback,
      candidate,
      seal(target, rollback, candidate),
      publicKey,
    );
    const replacement = renderContentReplacement(plan, 'api', target.inspect.api);
    replacement.withPrivateRequest((body) => {
      expect(body.Env).toEqual(['GAMES_READ_ENABLED=true']);
      expect(body.Image).toBe(candidate.api!.image);
    });
    expect(replacement.restoreId).toBe(target.expectedIds.api);
    expect(() => JSON.stringify(replacement)).toThrow('PRIVATE_CONFIG');
    target.inspect.api!.Config.Env.push('CHANGED=1');
    expect(() => renderContentReplacement(plan, 'api', target.inspect.api)).toThrow('DRIFT');
  });
  it('refuses substituted platform manifests and image identities', async () => {
    const { target, rollback, candidate, obs } = fixture();
    const plan = contentPlan(
      target,
      rollback,
      candidate,
      seal(target, rollback, candidate),
      publicKey,
    );
    obs.smoked.api = 'wrong';
    await expect(rehearseContent(plan, obs)).rejects.toThrow('SMOKE');
    target.previousManifests.api = Buffer.from('other');
    expect(() =>
      contentPlan(target, rollback, candidate, seal(target, rollback, candidate), publicKey),
    ).toThrow('RUNTIME_DIGEST');
  });
  it('does not expose env or adopt unexpected services', () => {
    const { target, rollback, candidate } = fixture();
    expect(
      JSON.stringify(
        contentPlan(target, rollback, candidate, seal(target, rollback, candidate), publicKey),
      ),
    ).not.toContain('GAMES_READ');
    target.inspect.api!.Config.Env.push('LK1_DISCOVERY_ENABLED=true');
    expect(() =>
      contentPlan(target, rollback, candidate, seal(target, rollback, candidate), publicKey),
    ).toThrow('DISCOVERY');
  });
  it('rehearses forward and reverse order, partial failure and lost preimage', async () => {
    const { target, rollback, candidate, obs } = fixture();
    const plan = contentPlan(
      target,
      rollback,
      candidate,
      seal(target, rollback, candidate),
      publicKey,
    );
    const ok = await rehearseContent(plan, obs);
    expect(ok.trace).toEqual(['activate:api', 'activate:web']);
    expect(ok.authorizesDeploy).toBe(false);
    expect(ok.journal.at(-1)).toBe('SUCCESS');
    obs.ready.api = false;
    expect((await rehearseContent(plan, obs)).trace).toEqual(['activate:api', 'restore:api']);
    obs.ready.api = true;
    obs.monitoringPassed = false;
    const bad = await rehearseContent(plan, obs);
    expect(bad.trace).toEqual(['activate:api', 'activate:web', 'restore:web', 'restore:api']);
    expect(bad.journal.at(-1)).toBe('ROLLED_BACK');
    obs.retainedIds = {};
    await expect(rehearseContent(plan, obs)).rejects.toThrow();
  });
});
