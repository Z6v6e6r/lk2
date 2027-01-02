import { randomUUID } from 'node:crypto';
import type { ActivityHistoryRepository, HistoryAdminTarget } from '@phub/database';
import {
  VivaClientAdminReadError,
  VivaClientPhoneLookupError,
  type VivaClientAdminReadSource,
} from '@phub/viva-adapter';
import type { Redis } from 'ioredis';
import type { ActivityHistoryProjectionCoordinator } from './activity-history-refresh.js';
import { historyScan, restartCode } from './history-scan.js';

interface Options {
  redis: Pick<Redis, 'set' | 'eval'>;
  next: (recoveredUserId?: string) => Promise<HistoryAdminTarget | undefined>;
  recover?: (correlationId: string, renew: () => Promise<boolean>) => Promise<string | undefined>;
  repository: Pick<ActivityHistoryRepository, 'getSyncState' | 'recordSyncFailure'>;
  projector: Pick<ActivityHistoryProjectionCoordinator, 'project'>;
  source: Pick<VivaClientAdminReadSource, 'listPastActivities'>;
  report: (outcome: string) => void;
}

// Serialize this low-priority reader across replicas. A process crash releases the
// lease through TTL. A rejected Admin credential requires operator intervention.
const lease = 'viva:history:admin1';
export async function syncHistoryWindow(options: Options) {
  const token = randomUUID();
  if (!(await options.redis.set(lease, token, 'PX', 60000, 'NX'))) return;
  let delay = 1500;
  try {
    const renew = async () =>
      1 ===
      (await options.redis.eval(
        "if redis.call('get',KEYS[1])~=ARGV[1] then return 0 end return redis.call('pexpire',KEYS[1],60000)",
        1,
        lease,
        token,
      ));
    let recovered: string | undefined;
    try {
      recovered = await options.recover?.(token, renew);
    } catch (error) {
      if (error instanceof VivaClientPhoneLookupError && error.status === 429) {
        delay = Math.max(30000, error.retryAfterMs ?? 0) + Math.floor(Math.random() * 5000);
        options.report('HISTORY_RECOVERY_RATE_LIMITED');
        return;
      }
      options.report('HISTORY_RECOVERY_UNAVAILABLE');
    }
    if (options.recover && !(await renew())) return;
    const target = await options.next(recovered);
    if (!target) {
      delay = 15000;
      return;
    }
    const { tenantId, userId } = target;
    const state = await options.repository.getSyncState({ tenantId, userId });
    try {
      const scan = historyScan(
        target,
        target.userId === recovered ? { ...state, lastErrorCode: restartCode } : state,
      );
      const page = await options.source.listPastActivities({
        ...scan.request,
        providerClientId: target.providerClientId,
        correlationId: token,
      });
      const admin = scan.advance(page);
      await options.projector.project({
        tenantId,
        userId,
        page,
        correlationId: token,
        admin,
        reason: page.page === 0 ? 'UNCOVERED' : 'NEXT_PAGE',
      });
      options.report(admin.next ? 'PARTIAL' : 'COMPLETE');
    } catch (error) {
      const provider = error instanceof VivaClientAdminReadError ? error : undefined;
      const status = provider?.status;
      if (status === 401 || status === 403) {
        delay = -1;
        options.report('HISTORY_ADMIN_AUTH_STOPPED');
        return;
      }
      if (status === 429)
        delay = Math.max(30000, provider?.retryAfterMs ?? 0) + Math.floor(Math.random() * 5000);
      if (error instanceof Error && error.message === 'ACTIVITY_HISTORY_SUPERSEDED') return;
      const errorCode =
        error instanceof Error && error.message === restartCode
          ? restartCode
          : (provider?.code ?? 'HISTORY_ADMIN_SYNC_FAILED');
      options.report(errorCode);
      await options.repository.recordSyncFailure({
        tenantId,
        userId,
        errorCode,
        expectedRevision: state.sourceRevision,
      });
    }
  } finally {
    await options.redis.eval(
      `if redis.call('get',KEYS[1])~=ARGV[1] then return 0 end
    if tonumber(ARGV[2])<0 then return redis.call('set',KEYS[1],'stopped') end
    return redis.call('pexpire',KEYS[1],ARGV[2])`,
      1,
      lease,
      token,
      delay,
    );
  }
}

export function startHistorySync(options: Options) {
  let pending: Promise<void> | undefined;
  const timer = setInterval(() => {
    if (pending) return;
    pending = syncHistoryWindow(options)
      .catch(() => options.report('HISTORY_ADMIN_UNAVAILABLE'))
      .finally(() => {
        pending = undefined;
      });
  }, 2000);
  timer.unref();
  return {
    async close() {
      clearInterval(timer);
      await pending;
    },
  };
}
