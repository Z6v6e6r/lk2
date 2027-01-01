import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { parse, stringify } from 'yaml';
import { describe, expect, it } from 'vitest';

import { parseStrictJson } from './strict-json.js';
import {
  type TimewebTargetContract,
  type TimewebHistoricalInputRole,
  parseEnvironment,
  validateApplicationCompose,
  validateCaddyfile,
  validateYandexPublicBetaCaddyfile,
  validateYandexPublicBetaIngressContract,
  validateDeploymentInputPaths,
  validateFutureReleaseDirectory,
  validateHistoricalEvidenceInput,
  validateIngressCompose,
  validateOperatorNodeBootstrapContract,
  validateRuntimeContract,
  validateRuntimeEnvironmentRoot,
  validateRuntimeEnvironments,
  validateTargetContract,
  verifyDeploymentContract,
} from './verify-timeweb-deployment-contract.js';

interface MutableComposeService {
  [key: string]: unknown;
  image: string;
  profiles?: string[];
  ports?: string[];
  volumes?: unknown[];
  build?: string;
  privileged?: boolean;
  network_mode?: string;
  depends_on?: string[];
  env_file?: { path: string; required: boolean }[];
  environment?: Record<string, string>;
  networks: { beta: { ipv4_address: string } };
}

interface MutableApplicationCompose {
  services: Record<string, MutableComposeService> & {
    web: MutableComposeService;
    api: MutableComposeService;
    realtime: MutableComposeService;
    worker: MutableComposeService;
    migrator: MutableComposeService;
  };
  networks: Record<string, { external: boolean; name: string }> & {
    beta: { external: boolean; name: string };
  };
}

interface PullRequestWorkflow {
  jobs: Record<
    string,
    {
      steps?: { uses?: string; with?: Record<string, string> }[];
    }
  >;
}

const targetSource = readFileSync('deploy/timeweb/target.json', 'utf8');
const runtimeSource = readFileSync('deploy/timeweb/runtime-environment.contract.json', 'utf8');
const nodeBootstrapSource = readFileSync('deploy/timeweb/operator-node-bootstrap.v1.json', 'utf8');
const caddyfile = readFileSync('deploy/timeweb/Caddyfile', 'utf8');
const publicBetaCaddyfile = readFileSync('deploy/timeweb/Caddyfile.yandex-public-beta', 'utf8');
const publicBetaIngress = parseStrictJson<unknown>(
  readFileSync('deploy/timeweb/yandex-public-beta-ingress.json', 'utf8'),
);
const ingressCompose = readFileSync('deploy/timeweb/compose.ingress.yaml', 'utf8');
const applicationCompose = readFileSync('deploy/timeweb/compose.beta.yaml', 'utf8');
const runbook = readFileSync('docs/runbooks/timeweb-lk2-beta.md', 'utf8');
const workflow = readFileSync('.github/workflows/pull-request.yaml', 'utf8');
const verifierSource = readFileSync('scripts/verify-timeweb-deployment-contract.js', 'utf8');
const target = validateTargetContract(parseStrictJson<unknown>(targetSource));
const nodeBootstrap = validateOperatorNodeBootstrapContract(
  parseStrictJson<unknown>(nodeBootstrapSource),
  target,
);
const runtime = validateRuntimeContract(parseStrictJson<unknown>(runtimeSource));

function mutatedApplication(mutator: (compose: MutableApplicationCompose) => void): string {
  const compose = parse(applicationCompose, {
    merge: true,
  }) as unknown as MutableApplicationCompose;
  mutator(compose);
  return stringify(compose);
}

function syntheticEnvironments(): Record<string, Record<string, string>> {
  const environments: Record<string, Record<string, string>> = {};
  for (const [serviceName, service] of Object.entries(runtime.services)) {
    const values: Record<string, string> = {};
    for (const key of service.required) values[key] = 'synthetic-non-secret';
    for (const key of service.requiredTrueFlags) values[key] = 'true';
    for (const key of service.requiredFalseFlags) values[key] = 'false';
    for (const key of service.requiredDisabledModes) values[key] = 'disabled';
    for (const key of service.requiredOffModes) values[key] = 'OFF';
    environments[serviceName] = values;
  }
  for (const [serviceName, username] of [
    ['api', 'api'],
    ['worker', 'worker'],
    ['realtime', 'realtime'],
  ] as const) {
    Object.assign(environments[serviceName]!, {
      APP_ENV: 'staging',
      DATABASE_URL: `postgresql://${username}:synthetic@db.invalid:5432/phub`,
      REDIS_URL: `rediss://${username}:synthetic@redis.invalid:6379/0`,
      RABBITMQ_URL: `amqps://${username}:synthetic@rabbit.invalid/phub`,
      JWT_ISSUER: 'phub-identity',
      JWT_AUDIENCE: 'phub-api',
      OTEL_SERVICE_INSTANCE_ID: `timeweb-${serviceName}`,
    });
  }
  Object.assign(environments.api!, {
    SUBSCRIPTION_RUNTIME_WARN_MODE: 'OFF',
    LK2_BETA_HOST: target.hostname,
    TENANT_KEY: 'padlhub',
    JWT_REALTIME_AUDIENCE: 'phub-realtime',
    JWT_ACCESS_SECRET: 'synthetic-access-key-material-00000001',
    JWT_REFRESH_SECRET: 'synthetic-refresh-key-material-0000002',
    JWT_REALTIME_SECRET: 'synthetic-realtime-key-material-0000003',
    VIVA_DELEGATION_ENCRYPTION_KEY: 'synthetic-viva-key-material-000000004',
    AUTH_COOKIE_SECURE: 'true',
    CORS_ORIGINS: `https://${target.hostname},https://${target.cupOrigins[0]}`,
    TRUSTED_PROXY_CIDRS: `${target.network.ingressAddress}/32`,
    VIVA_MODE: 'production',
    VIVA_OAUTH_ALLOWED_PROVIDERS: 'yandex',
    VIVA_OAUTH_SUBJECT_PROVISIONING_ENABLED: 'true',
    VIVA_OAUTH_REDIRECT_URI: `https://${target.hostname}/user/api/v1/padlhub/auth/viva/callback`,
    VIVA_OAUTH_SUCCESS_REDIRECT_URL: `https://${target.hostname}/`,
  });
  Object.assign(environments.worker!, {
    TENANT_KEY: 'padlhub',
    OUTBOX_PUBLISH_MODE: 'leased',
  });
  Object.assign(environments.realtime!, {
    JWT_REALTIME_AUDIENCE: 'phub-realtime',
    JWT_REALTIME_SECRET: 'synthetic-realtime-key-material-0000003',
  });
  Object.assign(environments.migrator!, {
    DATABASE_URL: 'postgresql://migrator:synthetic@db.invalid:5432/phub',
    MIGRATOR_ADVISORY_LOCK_TIMEOUT_MS: '30000',
  });
  return environments;
}

describe('Timeweb deployment contract', () => {
  it('1. accepts the exact Target V1 contract', () => {
    expect(() => verifyDeploymentContract()).not.toThrow();
  });

  it('2. rejects the wrong hostname', () => {
    expect(() => validateTargetContract({ ...target, hostname: 'other.invalid' })).toThrow(
      'target_hostname',
    );
  });

  it('3. rejects the wrong IPv4 address', () => {
    expect(() => validateTargetContract({ ...target, ipv4: '192.0.2.1' })).toThrow('target_ipv4');
    expect(() => validateTargetContract({ ...target, cupOrigins: ['https://padlhub.su'] })).toThrow(
      'cup_origins_host',
    );
    expect(() => validateTargetContract({ ...target, cupOrigins: ['*.padlhub.su'] })).toThrow(
      'cup_origins_host',
    );
    expect(() =>
      validateTargetContract({
        ...target,
        cupOrigins: [target.cupOrigins[0], target.cupOrigins[0]],
      }),
    ).toThrow('cup_origins_duplicate');
    expect(() => validateTargetContract({ ...target, cupOrigins: target.hostname })).toThrow(
      'cup_origins_shape',
    );
  });

  it('4. rejects a wrong SSH fingerprint or algorithm downgrade', () => {
    const input: TimewebTargetContract = structuredClone(target);
    input.management.ssh.pinnedFingerprint = 'SHA256:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
    expect(() => validateTargetContract(input)).toThrow('target_ssh_fingerprint');
    input.management.ssh.hostKeyAlgorithm = 'ssh-rsa';
    expect(() => validateTargetContract(input)).toThrow('target_ssh_fingerprint');
  });

  it('5. rejects management outside tailscale0', () => {
    const input: TimewebTargetContract = structuredClone(target);
    input.management.requiredInterface = 'eth0';
    expect(() => validateTargetContract(input)).toThrow('target_management_interface');
  });

  it('rejects an unapproved operator Node launcher or package source', () => {
    const input: TimewebTargetContract = structuredClone(target);
    input.operatorRuntime.node.path = '/usr/local/bin/node';
    expect(() => validateTargetContract(input)).toThrow('target_operator_node');

    input.operatorRuntime.node.path = '/usr/bin/node';
    input.operatorRuntime.node.launcherPath = '/usr/local/bin/python3';
    expect(() => validateTargetContract(input)).toThrow('target_operator_node');
  });

  it('rejects drift in the operator Node apt source, keyring or exact closure', () => {
    const input = structuredClone(nodeBootstrap);
    input.apt.sourceListSha256 = '0'.repeat(64);
    expect(() => validateOperatorNodeBootstrapContract(input, target)).toThrow(
      'node_bootstrap_apt_hashes',
    );
    input.apt.sourceListSha256 = nodeBootstrap.apt.sourceListSha256;
    input.apt.packages[0]!.version = 'unexpected';
    expect(() => validateOperatorNodeBootstrapContract(input, target)).toThrow(
      'node_bootstrap_packages',
    );
  });

  it('documents the bounded operator Node bootstrap contract', () => {
    expect(runbook).toContain('## Operator Node bootstrap');
    for (const value of [
      target.operatorRuntime.node.path,
      `major ${target.operatorRuntime.node.major}`,
      target.operatorRuntime.node.controllerPath,
      target.operatorRuntime.node.contractPath,
      target.operatorRuntime.node.receiptPath,
    ]) {
      expect(runbook).toContain(value);
    }
  });

  it('6. rejects a wrong network name', () => {
    const input: TimewebTargetContract = structuredClone(target);
    input.network.name = 'default';
    expect(() => validateTargetContract(input)).toThrow('target_network_name');
  });

  it('7. rejects a wrong subnet', () => {
    const input: TimewebTargetContract = structuredClone(target);
    input.network.subnet = '172.31.0.0/16';
    expect(() => validateTargetContract(input)).toThrow('target_network_subnet');
  });

  it('8. rejects a historical evidence directory as the release root', () => {
    const input: TimewebTargetContract = structuredClone(target);
    input.release.root = target.release.historicalEvidence[0]!.path;
    expect(() => validateTargetContract(input)).toThrow('target_release_root');
  });

  it('9. rejects a future release outside the releases namespace or with traversal', () => {
    expect(() =>
      validateFutureReleaseDirectory(target, '/opt/phub/timeweb-beta/staging/new'),
    ).toThrow('future_release_directory');
    expect(() =>
      validateFutureReleaseDirectory(target, `${target.release.root}/../rollback`),
    ).toThrow('future_release_directory');
  });

  it('10. rejects an enabled Caddy admin endpoint', () => {
    expect(() =>
      validateCaddyfile(caddyfile.replace('admin off', 'admin :2019'), target),
    ).toThrow();
  });

  it('11. rejects a missing API route', () => {
    expect(() => validateCaddyfile(caddyfile.replaceAll('/user/api/*', ''), target)).toThrow();
  });

  it.each([
    ['API path matcher', '/admin/api/*', '/admin/api-disabled/*'],
    ['client API path matcher', '/user/api/*', '/user/api-disabled/*'],
    ['API proxy target', 'reverse_proxy api:3000', 'reverse_proxy api:3001'],
  ])('rejects a Caddyfile with a drifted %s', (_label, current, replacement) => {
    expect(() =>
      validateYandexPublicBetaCaddyfile(publicBetaCaddyfile.replace(current, replacement), target),
    ).toThrow();
  });

  it.each([
    ['the service-only internal API', '/admin/api/*', ' /internal/api/*'],
    ['an embedded authorization header', '-Server', 'Authorization'],
    ['an embedded basic-auth gate', '-Server', 'basic_auth'],
  ])('rejects a public-beta Caddyfile that exposes %s', (_label, current, replacement) => {
    expect(() =>
      validateYandexPublicBetaCaddyfile(publicBetaCaddyfile.replace(current, replacement), target),
    ).toThrow(/public_caddy_exposure_or_secret/u);
  });

  it('accepts the source-controlled Yandex public-beta Caddy policy', () => {
    expect(() => validateYandexPublicBetaCaddyfile(publicBetaCaddyfile, target)).not.toThrow();
    expect(validateYandexPublicBetaIngressContract(publicBetaIngress, target)).toMatchObject({
      hostname: target.hostname,
      caddyfile: 'deploy/timeweb/Caddyfile.yandex-public-beta',
    });
  });

  it('rejects drift in the Yandex public-beta ingress identity', () => {
    expect(() =>
      validateYandexPublicBetaIngressContract(
        { ...(publicBetaIngress as Record<string, unknown>), hostname: 'lk.padlhub.su' },
        target,
      ),
    ).toThrow('public_ingress_contract_identity');
  });

  it('12. rejects a missing realtime route', () => {
    expect(() =>
      validateCaddyfile(caddyfile.replace('handle /realtime/*', 'handle /socket/*'), target),
    ).toThrow();
  });

  it('13. rejects an unexpected public route', () => {
    const input = caddyfile.replace(
      '\n\thandle {',
      '\n\thandle /unexpected/* {\n\t\treverse_proxy api:3000\n\t}\n\n\thandle {',
    );
    expect(() => validateCaddyfile(input, target)).toThrow('caddy_unexpected_route');
  });

  it('14. rejects a missing security header', () => {
    expect(() =>
      validateCaddyfile(caddyfile.replace('Strict-Transport-Security', 'X-Removed-HSTS'), target),
    ).toThrow('caddy_required_contract');
  });

  it('15. rejects a mutable Caddy image', () => {
    expect(() =>
      validateIngressCompose(
        ingressCompose.replace(/caddy@sha256:[a-f0-9]{64}/u, 'caddy:2'),
        target,
      ),
    ).toThrow('ingress_image');
  });

  it('16. rejects any ingress port other than 80 and 443', () => {
    expect(() =>
      validateIngressCompose(
        ingressCompose.replace(
          "      - '0.0.0.0:443:443/tcp'",
          "      - '0.0.0.0:443:443/tcp'\n      - '0.0.0.0:2019:2019/tcp'",
        ),
        target,
      ),
    ).toThrow('ingress_ports');
  });

  it('17. rejects an application host port', () => {
    expect(() =>
      validateApplicationCompose(
        mutatedApplication((value) => {
          value.services.web.ports = ['8080:8080'];
        }),
        target,
      ),
    ).toThrow('application_escape');
  });

  it('18. rejects a mutable application image', () => {
    expect(() =>
      validateApplicationCompose(
        mutatedApplication((value) => {
          value.services.web.image = 'ghcr.io/z6v6e6r/phub-web:latest';
        }),
        target,
      ),
    ).toThrow('application_image');
  });

  it('19. rejects a wrong GHCR repository', () => {
    expect(() =>
      validateApplicationCompose(applicationCompose.replace('phub-api@', 'other-api@'), target),
    ).toThrow('application_image');
  });

  it('20. rejects a missing application service', () => {
    expect(() =>
      validateApplicationCompose(
        mutatedApplication((value) => {
          delete (value.services as Partial<typeof value.services>).migrator;
        }),
        target,
      ),
    ).toThrow('application_services');
  });

  it('21. rejects a duplicate application image identity', () => {
    expect(() =>
      validateApplicationCompose(
        mutatedApplication((value) => {
          value.services.api.image = value.services.web.image;
        }),
        target,
      ),
    ).toThrow('application_image');
  });

  it('22. rejects a worker without the background profile', () => {
    expect(() =>
      validateApplicationCompose(
        mutatedApplication((value) => {
          delete value.services.worker.profiles;
        }),
        target,
      ),
    ).toThrow('application_worker_profile');
  });

  it('23. rejects a migrator without the migration profile', () => {
    expect(() =>
      validateApplicationCompose(
        mutatedApplication((value) => {
          delete value.services.migrator.profiles;
        }),
        target,
      ),
    ).toThrow('application_migrator_profile');
  });

  it('24. rejects a default service dependency on worker', () => {
    expect(() =>
      validateApplicationCompose(
        mutatedApplication((value) => {
          value.services.web.depends_on = ['worker'];
        }),
        target,
      ),
    ).toThrow('application_default_dependency');
  });

  it('25. rejects a default service dependency on migrator', () => {
    expect(() =>
      validateApplicationCompose(
        mutatedApplication((value) => {
          value.services.api.depends_on = ['migrator'];
        }),
        target,
      ),
    ).toThrow('application_default_dependency');
  });

  it('26. rejects an internal static IP outside the subnet', () => {
    expect(() =>
      validateApplicationCompose(
        mutatedApplication((value) => {
          value.services.api.networks.beta.ipv4_address = '10.0.0.12';
        }),
        target,
      ),
    ).toThrow('application_address');
  });

  it('27. rejects duplicate static IP addresses', () => {
    expect(() =>
      validateApplicationCompose(
        mutatedApplication((value) => {
          value.services.api.networks.beta.ipv4_address = target.network.applicationAddresses.web;
        }),
        target,
      ),
    ).toThrow('application_address');
  });

  it('28. rejects a non-external application network', () => {
    expect(() =>
      validateApplicationCompose(
        mutatedApplication((value) => {
          value.networks.beta.external = false;
        }),
        target,
      ),
    ).toThrow('application_network');
  });

  it('29. rejects a Docker socket mount', () => {
    expect(() =>
      validateApplicationCompose(
        mutatedApplication((value) => {
          value.services.api.volumes = ['/var/run/docker.sock:/var/run/docker.sock'];
        }),
        target,
      ),
    ).toThrow('application_escape');
  });

  it.each([
    ['read_only', false],
    ['source', '/etc/phub/timeweb-beta'],
    ['target', '/app'],
    ['type', 'volume'],
    ['bind', { create_host_path: true }],
  ])('rejects an unsafe worker FCM mount %s', (key, value) => {
    expect(() =>
      validateApplicationCompose(
        mutatedApplication((compose) => {
          const mount = compose.services.worker.volumes?.[0] as Record<string, unknown>;
          mount[key] = value;
        }),
        target,
      ),
    ).toThrow('application_fcm_mount');
  });

  it('rejects missing/additional worker mounts and a credential mount on the API', () => {
    for (const mode of ['missing', 'additional', 'api']) {
      expect(() =>
        validateApplicationCompose(
          mutatedApplication((compose) => {
            if (mode === 'missing') delete compose.services.worker.volumes;
            else if (mode === 'additional')
              compose.services.worker.volumes?.push('/var/run/docker.sock:/var/run/docker.sock');
            else compose.services.api.volumes = compose.services.worker.volumes ?? [];
          }),
          target,
        ),
      ).toThrow(mode === 'api' ? 'application_escape' : 'application_fcm_mount');
    }
  });

  it('30. rejects privileged or host-network application services', () => {
    expect(() =>
      validateApplicationCompose(
        mutatedApplication((value) => {
          value.services.api.privileged = true;
        }),
        target,
      ),
    ).toThrow('application_escape');
    expect(() =>
      validateApplicationCompose(
        mutatedApplication((value) => {
          value.services.api.network_mode = 'host';
        }),
        target,
      ),
    ).toThrow('application_escape');
  });

  it('31. rejects build sections and local source mounts', () => {
    expect(() =>
      validateApplicationCompose(
        mutatedApplication((value) => {
          value.services.web.build = '.';
        }),
        target,
      ),
    ).toThrow('application_escape');
    expect(() =>
      validateApplicationCompose(
        mutatedApplication((value) => {
          value.services.web.volumes = ['./apps/web:/app'];
        }),
        target,
      ),
    ).toThrow('application_escape');
  });

  it('32. rejects an ambient image override', () => {
    expect(() =>
      validateApplicationCompose(
        mutatedApplication((value) => {
          value.services.web.image = '${WEB_IMAGE:-ghcr.io/z6v6e6r/phub-web:latest}';
        }),
        target,
      ),
    ).toThrow('application_image');
  });

  it('33. rejects a missing root-only env-file declaration', () => {
    expect(() =>
      validateApplicationCompose(
        mutatedApplication((value) => {
          delete value.services.api.env_file;
        }),
        target,
      ),
    ).toThrow('application_env_file');
  });

  it('34. rejects a secret literal in Compose', () => {
    expect(() =>
      validateApplicationCompose(
        mutatedApplication((value) => {
          value.services.api.environment = { JWT_ACCESS_SECRET: 'literal' };
        }),
        target,
      ),
    ).toThrow('application_secret_literal');
  });

  it('35. requires exact-head CI to execute Caddy validate', () => {
    expect(workflow).toContain('caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile');
  });

  it('36. requires exact-head CI to execute Caddy adapt offline', () => {
    expect(workflow).toContain(
      'caddy adapt --pretty --config /etc/caddy/Caddyfile --adapter caddyfile',
    );
    expect(workflow).toContain('--network none');
  });

  it('37. records and checks the exact adapted JSON hash', () => {
    expect(target.ingress.caddy.adaptedJsonSha256).toBe(
      '03f17d67fbc3e4ca41b2e338815cb9909ee5085086505804d326f8b3f9178b05',
    );
    expect(workflow).toContain('sha256sum --check --strict');
  });

  it('38. rejects both historical evidence paths as activation inputs', () => {
    const roles: TimewebHistoricalInputRole[] = [
      'releaseDirectory',
      'composeWorkingDirectory',
      'caddyWorkingDirectory',
      'activationInput',
      'futureRollbackInput',
      'secretsSource',
      'mountSource',
    ];
    for (const entry of target.release.historicalEvidence) {
      expect(() => validateFutureReleaseDirectory(target, entry.path)).toThrow(
        'historical_evidence_input',
      );
      for (const role of roles) {
        expect(() => validateHistoricalEvidenceInput(target, entry.path, role)).toThrow(
          'historical_evidence_input',
        );
        expect(() =>
          validateHistoricalEvidenceInput(target, `${entry.path}/descendant`, role),
        ).toThrow('historical_evidence_input');
      }
      expect(runbook).toContain(entry.path);
    }
  });

  it('rejects historical deployment sources and binds synthetic environment roots', () => {
    const paths = {
      target: resolve('deploy/timeweb/target.json'),
      caddyfile: resolve('deploy/timeweb/Caddyfile'),
      publicBetaCaddyfile: resolve('deploy/timeweb/Caddyfile.yandex-public-beta'),
      publicBetaIngress: resolve('deploy/timeweb/yandex-public-beta-ingress.json'),
      ingress: resolve('deploy/timeweb/compose.ingress.yaml'),
      application: resolve('deploy/timeweb/compose.beta.yaml'),
      runtime: resolve('deploy/timeweb/runtime-environment.contract.json'),
      nodeBootstrap: resolve('deploy/timeweb/operator-node-bootstrap.v1.json'),
      observability: resolve('deploy/timeweb/api-web-observability.v1.json'),
      runbook: resolve('docs/runbooks/timeweb-lk2-beta.md'),
    };
    const historical = target.release.historicalEvidence[0]!.path;
    for (const key of [
      'target',
      'caddyfile',
      'publicBetaCaddyfile',
      'publicBetaIngress',
      'ingress',
      'application',
      'runtime',
      'observability',
      'runbook',
    ] as const) {
      expect(() =>
        validateDeploymentInputPaths(target, runtime, {
          ...paths,
          [key]: `${historical}/candidate`,
        }),
      ).toThrow('historical_evidence_input');
    }

    const runnerRoot = mkdtempSync(join(realpathSync(tmpdir()), 'timeweb-contract-'));
    const syntheticRoot = join(runnerRoot, 'synthetic-env');
    const symlinkRoot = join(runnerRoot, 'synthetic-env-link');
    mkdirSync(syntheticRoot);
    symlinkSync(syntheticRoot, symlinkRoot);
    const originalRunnerTemp = process.env.RUNNER_TEMP;
    process.env.RUNNER_TEMP = runnerRoot;
    try {
      expect(validateRuntimeEnvironmentRoot(target, runtime, syntheticRoot)).toBe(syntheticRoot);
      expect(() => validateRuntimeEnvironmentRoot(target, runtime, symlinkRoot)).toThrow(
        'env_root_symlink',
      );
      expect(() =>
        validateRuntimeEnvironmentRoot(target, runtime, join(tmpdir(), 'outside-contract-root')),
      ).toThrow('env_root_contract');
      expect(() => validateRuntimeEnvironmentRoot(target, runtime, historical)).toThrow(
        'historical_evidence_input',
      );
    } finally {
      if (originalRunnerTemp === undefined) delete process.env.RUNNER_TEMP;
      else process.env.RUNNER_TEMP = originalRunnerTemp;
      rmSync(runnerRoot, { recursive: true, force: true });
    }
  });

  it('rejects filesystem aliases for source, working-directory, mount, and release roles', () => {
    const fixtureRoot = mkdtempSync(join(realpathSync(tmpdir()), 'timeweb-alias-contract-'));
    const historicalRoot = join(fixtureRoot, 'historical');
    const aliasDirectory = join(fixtureRoot, 'historical-alias');
    const aliasFile = join(fixtureRoot, 'Caddyfile-alias');
    const releaseRoot = join(fixtureRoot, 'releases');
    const releaseTarget = join(fixtureRoot, 'release-target');
    const releaseAlias = join(releaseRoot, 'future-release-id');
    mkdirSync(historicalRoot);
    mkdirSync(releaseRoot);
    mkdirSync(releaseTarget);
    writeFileSync(join(historicalRoot, 'Caddyfile'), 'historical evidence\n');
    symlinkSync(historicalRoot, aliasDirectory);
    symlinkSync(join(historicalRoot, 'Caddyfile'), aliasFile);
    symlinkSync(releaseTarget, releaseAlias);
    const aliasTarget = structuredClone(target);
    aliasTarget.release.root = releaseRoot;
    aliasTarget.release.historicalEvidence[0]!.path = historicalRoot;
    const paths = {
      target: resolve('deploy/timeweb/target.json'),
      caddyfile: resolve('deploy/timeweb/Caddyfile'),
      publicBetaCaddyfile: resolve('deploy/timeweb/Caddyfile.yandex-public-beta'),
      publicBetaIngress: resolve('deploy/timeweb/yandex-public-beta-ingress.json'),
      ingress: resolve('deploy/timeweb/compose.ingress.yaml'),
      application: resolve('deploy/timeweb/compose.beta.yaml'),
      runtime: resolve('deploy/timeweb/runtime-environment.contract.json'),
      nodeBootstrap: resolve('deploy/timeweb/operator-node-bootstrap.v1.json'),
      observability: resolve('deploy/timeweb/api-web-observability.v1.json'),
      runbook: resolve('docs/runbooks/timeweb-lk2-beta.md'),
    };
    try {
      expect(() => validateHistoricalEvidenceInput(aliasTarget, aliasFile, 'mountSource')).toThrow(
        'filesystem_alias_input',
      );
      expect(() =>
        validateDeploymentInputPaths(aliasTarget, runtime, { ...paths, caddyfile: aliasFile }),
      ).toThrow('filesystem_alias_input');
      expect(() =>
        validateDeploymentInputPaths(aliasTarget, runtime, {
          ...paths,
          ingress: join(aliasDirectory, 'compose.ingress.yaml'),
        }),
      ).toThrow('filesystem_alias_input');
      expect(() => validateFutureReleaseDirectory(aliasTarget, releaseAlias)).toThrow(
        'filesystem_alias_input',
      );
    } finally {
      rmSync(fixtureRoot, { recursive: true, force: true });
    }
  });

  it('rejects execution, identity, and network overrides outside exact Compose keys', () => {
    for (const key of [
      'command',
      'entrypoint',
      'user',
      'extends',
      'extra_hosts',
      'dns',
      'configs',
      'secrets',
    ]) {
      expect(() =>
        validateApplicationCompose(
          mutatedApplication((value) => {
            value.services.api[key] = ['unexpected'];
          }),
          target,
        ),
      ).toThrow('application_escape');
    }
    const ingress = parse(ingressCompose) as {
      services: { caddy: Record<string, unknown> };
    };
    ingress.services.caddy.command = ['caddy', 'file-server'];
    expect(() => validateIngressCompose(stringify(ingress), target)).toThrow('ingress_escape');
  });

  it('pins the deployment-contract setup action to a full commit SHA', () => {
    const document = parse(workflow) as unknown as PullRequestWorkflow;
    const setup = document.jobs['deployment-contract']?.steps?.find(({ uses }) =>
      uses?.startsWith('actions/setup-node@'),
    );
    expect(setup?.uses).toMatch(/^actions\/setup-node@[0-9a-f]{40}$/u);
  });

  it('39. requires synthetic Compose config without resource creation', () => {
    expect(workflow).toContain(
      'docker compose -f deploy/timeweb/compose.ingress.yaml config --quiet',
    );
    expect(workflow).toMatch(
      /docker compose -f deploy\/timeweb\/compose\.beta\.yaml[\s\\]*--profile background --profile migration[\s\\]*config --quiet/u,
    );
    expect(workflow).toContain('SYNTHETIC_NON_SECRET');
    expect(workflow).toContain(
      'PHUB_RELEASE_ID: 1111111111111111111111111111111111111111-12345678901-1',
    );
  });

  it('40. contains no Timeweb Compose activation command', () => {
    for (const source of [runbook, workflow]) {
      expect(source).not.toMatch(
        /docker(?:\s+--context\s+\S+)?\s+compose\s+[^\n]*(?:up|create|run)\b/iu,
      );
    }
  });

  it('rejects duplicate JSON and YAML keys', () => {
    expect(() => parseStrictJson('{"schema":"a","schema":"b"}')).toThrow('duplicate_key');
    expect(() =>
      validateIngressCompose(`${ingressCompose}\nservices:\n  other: {}\n`, target),
    ).toThrow('ingress_yaml');
  });

  it('isolates the local-padel lookup key from other services and the shared Viva Admin configuration', () => {
    const values = syntheticEnvironments();
    const api = values.api!;
    const key = 'synthetic-dedicated-player-lookup-fixture';
    const validate = () => validateRuntimeEnvironments(values, runtime, target);
    api.PLAYER_IDENTITY_LINK_ENABLED = 'true';
    expect(validate).not.toThrow();
    api.VIVA_PLAYER_LOOKUP_API_KEY = key;
    expect(validate).toThrow('env_player_lookup_scope');
    api.VIVA_PLAYER_LINK_TENANT_KEY = 'local-padel';
    expect(validate).toThrow('env_player_lookup_scope');
    api.TENANT_KEY = 'local-padel';
    values.worker!.TENANT_KEY = 'local-padel';
    api.VIVA_OAUTH_REDIRECT_URI = `https://${target.hostname}/user/api/v1/local-padel/auth/viva/callback`;
    expect(validate).not.toThrow();
    for (const other of ['worker', 'realtime', 'migrator']) {
      values[other]!.VIVA_PLAYER_LOOKUP_API_KEY = key;
      expect(validate).toThrow('forbidden_key');
      delete values[other]!.VIVA_PLAYER_LOOKUP_API_KEY;
    }
    const adminKey = 'synthetic-viva-admin-fixture-key';
    api.VIVA_API_KEY = adminKey;
    expect(validate).not.toThrow();
    api.VIVA_API_URL = 'https://api.vivacrm.test';
    expect(validate).not.toThrow();
    api.VIVA_API_KEY = key;
    expect(validate).toThrow('env_player_lookup_reused');
    delete api.VIVA_API_KEY;
    delete api.VIVA_API_URL;
    api.VIVA_PROFILE_PHONE_LINK_ENABLED = 'true';
    expect(validate).not.toThrow();
    delete api.VIVA_PROFILE_PHONE_LINK_ENABLED;
    const serviceTokenFixture = {
      VIVA_SERVICE_TOKEN_URL: 'https://kc.vivacrm.test/token',
      VIVA_SERVICE_CLIENT_ID: 'synthetic-viva-service-client',
      VIVA_SERVICE_USERNAME: 'synthetic-viva-service-user',
      VIVA_SERVICE_PASSWORD: 'synthetic-viva-service-password',
    };
    Object.assign(api, serviceTokenFixture);
    expect(validate).not.toThrow();
    for (const name of Object.keys(serviceTokenFixture)) delete api[name];
    api.VIVA_PLAYER_CLIENT_ID_CLAIM = key;
    expect(validate).toThrow('unknown_key');
    delete api.VIVA_PLAYER_CLIENT_ID_CLAIM;
    api.CUP_PLAYER_LOOKUP_SECRET = Buffer.from(Array.from({ length: 32 }, (_, i) => i)).toString(
      'base64url',
    );
    expect(validate).toThrow('env_player_lookup_scope');
    delete api.VIVA_PLAYER_LOOKUP_API_KEY;
    expect(validate).not.toThrow();
    for (const other of ['worker', 'realtime', 'migrator']) {
      values[other]!.CUP_PLAYER_LOOKUP_SECRET = api.CUP_PLAYER_LOOKUP_SECRET;
      expect(validate).toThrow('forbidden_key');
      delete values[other]!.CUP_PLAYER_LOOKUP_SECRET;
    }
    api.CUP_PLAYER_LOOKUP_SECRET = 'invalid';
    expect(validate).toThrow('env_player_lookup_scope');
    delete api.CUP_PLAYER_LOOKUP_SECRET;
    api.VIVA_PLAYER_LOOKUP_API_KEY = 'a'.repeat(40);
    expect(validate).toThrow('env_player_lookup_scope');
    api.VIVA_PLAYER_LOOKUP_API_KEY = api.VIVA_DELEGATION_ENCRYPTION_KEY!;
    expect(validate).toThrow('env_player_lookup_reused');
    delete api.VIVA_PLAYER_LOOKUP_API_KEY;
    expect(validate).toThrow('env_player_lookup_scope');
  });
  it('keeps API/provider key sets out of worker and access/refresh keys out of realtime', () => {
    const workerInput = syntheticEnvironments();
    workerInput.worker!.VIVA_API_KEY = 'synthetic';
    expect(() => validateRuntimeEnvironments(workerInput, runtime, target)).toThrow(
      'env_worker_forbidden_key',
    );
    const realtimeInput = syntheticEnvironments();
    realtimeInput.realtime!.JWT_ACCESS_SECRET = 'synthetic';
    expect(() => validateRuntimeEnvironments(realtimeInput, runtime, target)).toThrow(
      'env_realtime_forbidden_key',
    );
  });

  it('isolates the Home schedule credential to the local-padel API and rejects a reused key', () => {
    const values = syntheticEnvironments();
    const api = values.api!;
    const validate = () => validateRuntimeEnvironments(values, runtime, target);
    const token = Buffer.from(Array.from({ length: 32 }, (_, i) => i + 5)).toString('base64url');
    api.CUP_HOME_EVENTS_TOKEN = token;
    expect(validate).toThrow('env_cup_home_events_configuration');
    api.TENANT_KEY = 'local-padel';
    values.worker!.TENANT_KEY = 'local-padel';
    api.VIVA_OAUTH_REDIRECT_URI = `https://${target.hostname}/user/api/v1/local-padel/auth/viva/callback`;
    expect(validate).not.toThrow();
    for (const other of ['worker', 'realtime', 'migrator']) {
      values[other]!.CUP_HOME_EVENTS_TOKEN = token;
      expect(validate).toThrow('unknown_key');
      delete values[other]!.CUP_HOME_EVENTS_TOKEN;
    }
    values.worker!.OTEL_SERVICE_INSTANCE_ID = token;
    expect(validate).toThrow('env_cup_home_events_key_reused');
    expect(validate).not.toThrow(token);
    values.worker!.OTEL_SERVICE_INSTANCE_ID = Buffer.from(token, 'base64url').toString('base64');
    expect(validate).toThrow('env_cup_home_events_key_reused');
  });

  const cupSupportHandoffKey = Buffer.alloc(32, 133).toString('base64url');

  it('allows the CUP Support handoff settings only in the API runtime', () => {
    const input = syntheticEnvironments();
    expect(() => validateRuntimeEnvironments(input, runtime, target)).not.toThrow();
    const settings = {
      CUP_SUPPORT_STAGING_HANDOFF_ENABLED: 'true',
      CUP_SUPPORT_STAGING_HANDOFF_SECRET: cupSupportHandoffKey,
    };
    Object.assign(input.api!, settings);
    expect(() => validateRuntimeEnvironments(input, runtime, target)).not.toThrow();
    for (const service of ['worker', 'realtime', 'migrator']) {
      for (const [key, value] of Object.entries(settings)) {
        expect(() =>
          validateRuntimeEnvironments(
            { ...input, [service]: { ...input[service], [key]: value } },
            runtime,
            target,
          ),
        ).toThrow(`env_${service}_unknown`);
      }
    }
  });

  it.each([
    { CUP_SUPPORT_STAGING_HANDOFF_ENABLED: 'true' },
    { CUP_SUPPORT_STAGING_HANDOFF_ENABLED: 'yes' },
    { CUP_SUPPORT_STAGING_HANDOFF_SECRET: cupSupportHandoffKey },
    {
      CUP_SUPPORT_STAGING_HANDOFF_ENABLED: 'false',
      CUP_SUPPORT_STAGING_HANDOFF_SECRET: cupSupportHandoffKey,
    },
    {
      CUP_SUPPORT_STAGING_HANDOFF_ENABLED: 'true',
      CUP_SUPPORT_STAGING_HANDOFF_SECRET: cupSupportHandoffKey + '=',
    },
    {
      CUP_SUPPORT_STAGING_HANDOFF_ENABLED: 'true',
      CUP_SUPPORT_STAGING_HANDOFF_SECRET: Buffer.alloc(31, 133).toString('base64url'),
    },
  ])('rejects invalid CUP Support handoff provisioning %#', (settings) => {
    const input = syntheticEnvironments();
    Object.assign(input.api!, settings);
    expect(() => validateRuntimeEnvironments(input, runtime, target)).toThrow(
      'env_cup_support_handoff_configuration',
    );
  });

  it('rejects reusing active key bytes for the CUP Support handoff', () => {
    const input = syntheticEnvironments();
    const access = 'x'.repeat(32);
    Object.assign(input.api!, {
      JWT_ACCESS_SECRET: access,
      CUP_SUPPORT_STAGING_HANDOFF_ENABLED: 'true',
      CUP_SUPPORT_STAGING_HANDOFF_SECRET: Buffer.from(access).toString('base64url'),
    });
    expect(() => validateRuntimeEnvironments(input, runtime, target)).toThrow(
      'env_cup_support_handoff_key_reused',
    );
  });

  function fcmEnvironments() {
    const input = syntheticEnvironments();
    for (const service of ['api', 'worker']) {
      Object.assign(input[service]!, {
        FCM_ENABLED: 'true',
        FCM_PROJECT_ID: 'padlhub',
        FCM_APP_ID: 'ru.padlhub.app',
        FCM_ENVIRONMENT: 'SANDBOX',
        FCM_CREDENTIAL_FILE: '/run/phub/fcm-service-account.json',
        NOTIFICATION_ENDPOINT_ENCRYPTION_KEYS: '{"v1":"synthetic-keyring"}',
        NOTIFICATION_ENDPOINT_ACTIVE_KEY_ID: 'v1',
      });
    }
    return input;
  }

  it('accepts opt-in FCM and preserves old environments with FCM absent', () => {
    expect(() => validateRuntimeEnvironments(fcmEnvironments(), runtime, target)).not.toThrow();
    expect(() =>
      validateRuntimeEnvironments(syntheticEnvironments(), runtime, target),
    ).not.toThrow();
  });

  it.each([
    ['FCM_ENABLED', 'false'],
    ['FCM_PROJECT_ID', 'other-project'],
    ['FCM_APP_ID', 'com.cabinet.app'],
    ['FCM_ENVIRONMENT', 'PRODUCTION'],
    ['FCM_CREDENTIAL_FILE', '/etc/phub/timeweb-beta/api.env'],
    ['NOTIFICATION_ENDPOINT_ENCRYPTION_KEYS', '{"v1":"different-synthetic-keyring"}'],
    ['NOTIFICATION_ENDPOINT_ACTIVE_KEY_ID', 'v2'],
  ])('rejects mismatched FCM binding %s', (key, value) => {
    const input = fcmEnvironments();
    input.worker![key] = value;
    expect(() => validateRuntimeEnvironments(input, runtime, target)).toThrow('env_fcm_identity');
  });

  it('rejects an enabled FCM configuration without its project or with an invalid flag', () => {
    const input = fcmEnvironments();
    delete input.api!.FCM_PROJECT_ID;
    expect(() => validateRuntimeEnvironments(input, runtime, target)).toThrow('env_fcm_identity');
    const badFlag = fcmEnvironments();
    badFlag.worker!.FCM_ENABLED = 'yes';
    expect(() => validateRuntimeEnvironments(badFlag, runtime, target)).toThrow('env_fcm_flag');
  });

  it.each(['realtime', 'migrator'])('does not pass FCM metadata into %s', (service) => {
    const input = syntheticEnvironments();
    input[service]!.FCM_CREDENTIAL_FILE = '/run/phub/fcm-service-account.json';
    expect(() => validateRuntimeEnvironments(input, runtime, target)).toThrow(
      `env_${service}_unknown_key`,
    );
  });

  it('keeps worker command flags disabled in the initial contour', () => {
    const input = syntheticEnvironments();
    input.worker!.GAMES_COMMANDS_ENABLED = 'true';
    expect(() => validateRuntimeEnvironments(input, runtime, target)).toThrow('env_worker_flag');
  });

  it.each([
    ['VIVA_OAUTH_ALLOWED_PROVIDERS', undefined],
    ['VIVA_OAUTH_ALLOWED_PROVIDERS', 'vkid,yandex'],
    ['VIVA_OAUTH_SUBJECT_PROVISIONING_ENABLED', undefined],
    ['VIVA_OAUTH_SUBJECT_PROVISIONING_ENABLED', 'false'],
  ])('rejects an API runtime with %s=%s', (key, value) => {
    const input = syntheticEnvironments();
    if (value === undefined) delete input.api![key];
    else input.api![key] = value;
    expect(() => validateRuntimeEnvironments(input, runtime, target)).toThrow();
  });

  it.each(['true', 'false'])('admits private history flags only on API (%s)', (value) => {
    for (const key of [
      'ACTIVITY_HISTORY_LK1_RESULTS_ENABLED',
      'ACTIVITY_HISTORY_ADMIN_SYNC_ENABLED',
      'VIVA_PROFILE_RECOVERY_ENABLED',
    ]) {
      const input = syntheticEnvironments();
      input.api![key] = value;
      expect(() => validateRuntimeEnvironments(input, runtime, target)).not.toThrow();
      input.worker![key] = value;
      expect(() => validateRuntimeEnvironments(input, runtime, target)).toThrow();
    }
  });

  it('rejects unknown enabled flags, duplicate env keys, and empty required values', () => {
    const unknown = syntheticEnvironments();
    unknown.worker!.UNDECLARED_ENABLED = 'true';
    expect(() => validateRuntimeEnvironments(unknown, runtime, target)).toThrow(
      'env_worker_unknown_enabled_flag',
    );
    expect(() => parseEnvironment('APP_ENV=staging\nAPP_ENV=production\n')).toThrow(
      'env_duplicate',
    );
    expect(() => parseEnvironment('APP_ENV=\n')).toThrow('env_empty_value');
  });

  it('accepts a complete synthetic non-secret environment contour', () => {
    expect(() =>
      validateRuntimeEnvironments(syntheticEnvironments(), runtime, target),
    ).not.toThrow();
  });

  it('does not construct arbitrary shell commands from target strings', () => {
    expect(verifierSource).not.toMatch(/node:child_process|execSync|spawnSync|\beval\s*\(/u);
  });

  it('checks out the exact event head in every source-consuming PR job', () => {
    const document = parse(workflow) as unknown as PullRequestWorkflow;
    const expectedRef =
      "${{ github.event_name == 'pull_request' && github.event.pull_request.head.sha || github.sha }}";
    for (const jobName of ['ci-plan', 'quality', 'pr-gate']) {
      const checkout = document.jobs[jobName]?.steps?.find(({ uses }) =>
        uses?.startsWith('actions/checkout@'),
      );
      expect(checkout?.with?.ref).toBe(
        "${{ github.event_name == 'pull_request' && github.event.pull_request.base.sha || github.sha }}",
      );
    }
    for (const jobName of [
      'dependency-security',
      'secret-scan',
      'deployment-contract',
      'docker-selection',
      'docker-image',
    ]) {
      const checkout = document.jobs[jobName]?.steps?.find(({ uses }) =>
        uses?.startsWith('actions/checkout@'),
      );
      expect(checkout?.with?.ref, jobName).toBe(expectedRef);
    }
  });
});
