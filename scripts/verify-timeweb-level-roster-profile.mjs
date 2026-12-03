import { isDeepStrictEqual } from 'node:util';
import { readFileSync } from 'node:fs';

const [baselinePath, candidatePath] = process.argv.slice(2);
if (!baselinePath || !candidatePath)
  throw Error('Expected rendered baseline and LEVEL Compose JSON');
const base = JSON.parse(readFileSync(baselinePath, 'utf8'));
const candidate = JSON.parse(readFileSync(candidatePath, 'utf8'));
const bridge = '/run/phub/level-roster/bridge';
const identity = '/run/phub/level-roster/identity';
const scopeKey = 'LEGACY_GAME_WRITER_SCOPE';
const transport = 'LEGACY_GAME_COMMAND_BRIDGE_ENABLED';
const admission = 'LEGACY_GAME_ADMISSION_ENABLED';
const continuation = 'LEGACY_GAME_CONTINUATION_ENABLED';
const native = 'GAMES_COMMANDS_ENABLED';

const api = candidate.services.api;
const worker = candidate.services.worker;
function requireMatch(condition, error) {
  if (!condition) throw Error(error);
}

const scope = JSON.parse(api.environment[scopeKey]);
requireMatch(
  scope.tenantKey === 'local-padel' && api.environment[scopeKey] === worker.environment[scopeKey],
  'API and Worker must use the same local-padel scope',
);
const verifier = new URL(api.environment.LEGACY_GAME_IDENTITY_VERIFY_URL);
requireMatch(
  verifier.protocol === 'https:' &&
    !verifier.username &&
    !verifier.password &&
    !verifier.search &&
    !verifier.hash &&
    verifier.pathname === '/api/internal/lk/identity/verify',
  'A specific HTTPS identity verifier is required',
);
requireMatch(
  base.services.api.environment?.[native] === 'false',
  'API native-writer preimage requires a separately reviewed transition',
);
const flags = api.environment;
requireMatch(
  ['true', 'false'].includes(flags[transport]) &&
    ['true', 'false'].includes(flags[continuation]) &&
    !(flags[transport] === 'false' && flags[continuation] === 'true'),
  'Continuation requires bridge transport',
);
const expected = structuredClone(base);
Object.assign((expected.services.api.environment ??= {}), {
  [scopeKey]: api.environment[scopeKey],
  [transport]: flags[transport],
  [admission]: 'false',
  [continuation]: flags[continuation],
  [native]: 'false',
  LEGACY_GAMES_ROSTER_SYNC_ENABLED: 'false',
  LEGACY_GAME_COMMAND_BRIDGE_TOKEN_FILE: bridge,
  LEGACY_GAME_IDENTITY_VERIFY_TOKEN_FILE: identity,
  LEGACY_GAME_IDENTITY_VERIFY_URL: verifier.href,
});
Object.assign((expected.services.worker.environment ??= {}), {
  [scopeKey]: api.environment[scopeKey],
  [transport]: 'false',
  [admission]: 'false',
  [continuation]: 'false',
  [native]: 'false',
});
const levelMounts = [bridge, identity].map((target) => {
  const mount = api.volumes?.find((item) => item.target === target);
  requireMatch(
    mount?.source === target &&
      mount.type === 'bind' &&
      mount.read_only === true &&
      mount.bind?.create_host_path === false,
    'Invalid protected API credential mount',
  );
  return mount;
});
expected.services.api.volumes = [...(expected.services.api.volumes ?? []), ...levelMounts];
requireMatch(
  isDeepStrictEqual(expected, candidate),
  'Unexpected LEVEL profile change outside the approved API and Worker delta',
);
// Compare the merged environment as well when the caller provides a resolved private Compose.
for (const env of [api.environment, worker.environment]) {
  requireMatch(
    !env.LEGACY_GAME_COMMAND_BRIDGE_TOKEN &&
      !env.LEGACY_GAME_IDENTITY_VERIFY_TOKEN &&
      !env.LEGACY_SPLIT_WAITLIST_OWNER_TOKEN &&
      !env.LEGACY_GAME_INVITATION_ISSUER_DATABASE_URL,
    'Unexpected inline service credential in LEVEL profile',
  );
}

process.stdout.write('LEVEL profile delta validated\n');
