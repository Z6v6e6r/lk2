import type {
  RecoveryCandidate,
  RecoveryRefusal,
  VivaProfilePhoneLinkOutcome,
} from '@phub/database/viva-profile-phone-link';
import type { RecoveryRosterCheck, RecoveryRosterInput } from '@phub/legacy-games-adapter';
import { VivaClientPhoneLookupError, type VivaClientPhoneLookupAdapter } from '@phub/viva-adapter';
import type { Redis } from 'ioredis';
import { RecoveryCheckError } from './lk1-recovery-check.js';

interface RecoveryOptions {
  redis: Pick<Redis, 'get' | 'set'>;
  next: (after: string | null) => Promise<RecoveryCandidate | undefined>;
  lookup: VivaClientPhoneLookupAdapter['lookupUniqueActive'];
  renew: () => Promise<boolean>;
  roster: (input: RecoveryRosterInput & { correlationId: string }) => Promise<RecoveryRosterCheck>;
  link: (
    input: RecoveryCandidate & { providerClientId: string; correlationId: string },
  ) => Promise<VivaProfilePhoneLinkOutcome>;
  decline: (input: {
    tenantId: string;
    userId: string;
    correlationId: string;
    reason: RecoveryRefusal;
  }) => Promise<void>;
  report: (outcome: string) => void;
}

const gate = 'viva:profile-recovery:local-padel';
const cursor = gate + ':after';

// Called only under the Admin history lease. Advance even on a failed lookup so
// a bad first record never starves the rest. The cursor is a disposable LK2 UUID.
export async function recoverProfileWindow(
  options: RecoveryOptions,
  correlationId: string,
): Promise<string | undefined> {
  const { redis, report } = options;
  if (!(await redis.set(gate, 'busy', 'PX', 60000, 'NX'))) return;
  const after = await redis.get(cursor);
  const candidate = await options.next(after || null);
  if (!candidate) {
    if (after) {
      await redis.set(cursor, '', 'EX', 3600);
      await redis.set(gate, 'rest', 'EX', 3600);
    }
    return;
  }
  await redis.set(cursor, candidate.userId, 'EX', 86400);
  const { phoneE164 } = candidate;
  if (!/^\+7\d{10}$/.test(phoneE164)) {
    report('PROOF_MISSING');
    return;
  }
  const decline = async (reason: RecoveryRefusal) => {
    report(reason);
    await options.decline({
      tenantId: candidate.tenantId,
      userId: candidate.userId,
      correlationId,
      reason,
    });
  };
  try {
    const match = await options.lookup({ phoneE164, correlationId });
    if (match.kind !== 'MATCHED') {
      await decline(match.kind);
      return;
    }
    // LK1 is a veto, never an identity grant. No roster is normal for new players.
    const check = await options.roster({
      phoneE164,
      providerClientId: match.providerClientId,
      correlationId,
    });
    if (check !== 'CLEAR') {
      await decline(check === 'CONFLICT' ? 'LK1_CONFLICT' : 'LK1_INCOMPLETE');
      return;
    }
    if (!(await options.renew())) return;
    const result = await options.link({
      ...candidate,
      providerClientId: match.providerClientId,
      correlationId,
    });
    report(result);
    if (result === 'linked') return candidate.userId;
  } catch (error) {
    if (error instanceof RecoveryCheckError) {
      if (error.status === 401 || error.status === 403) {
        await redis.set(gate, 'stopped');
        report('RECOVERY_AUTH_STOPPED');
      } else {
        // Back off across replicas before another Viva lookup. Independent history continues.
        await redis.set(gate, 'rest', 'EX', error.backoffSeconds);
        report(error.status === 429 ? 'LK1_RECOVERY_RATE_LIMITED' : 'LK1_RECOVERY_UNAVAILABLE');
      }
      return;
    }
    if (error instanceof VivaClientPhoneLookupError) {
      if (error.status === 429) throw error;
      if (error.status === 401 || error.status === 403) {
        await redis.set(gate, 'stopped');
        report('RECOVERY_AUTH_STOPPED');
        return;
      }
    }
    report('RECOVERY_UNAVAILABLE');
  }
}
