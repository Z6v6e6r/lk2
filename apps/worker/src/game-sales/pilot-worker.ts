import { setTimeout as pause } from 'node:timers/promises';
import { runPostgresGameSalePilotCycle } from './pilot-queue.js';

type Dependencies = Parameters<typeof runPostgresGameSalePilotCycle>;
type Report = Awaited<ReturnType<typeof runPostgresGameSalePilotCycle>>;

// Test stand only. A supervisor owns the pool and the bound, expiring grant.
// Never take a URL or select a seller from command line or queue payloads.
export async function runPilotWorker(
  [options, pool, owners]: Dependencies,
  signal: AbortSignal,
  report: (result: Report) => void,
  intervalMs = 1000,
) {
  if (!Number.isSafeInteger(intervalMs) || intervalMs < 250 || intervalMs > 30000)
    throw new Error('INVALID_PILOT_INTERVAL');
  const scope = Object.freeze({ ...options.scope });
  const bound: Dependencies[0] = {
    ...options,
    scope,
    allows: (grant, role) =>
      !signal.aborted &&
      options.config.VIVA_MODE === 'mock' &&
      (options.config.APP_ENV === 'local' || options.config.APP_ENV === 'ci') &&
      Date.parse(scope.expiresAt) > Date.now() &&
      options.allows(grant, role) === true,
  };
  while (!signal.aborted) {
    const result = await runPostgresGameSalePilotCycle(bound, pool, owners);
    report(result);
    if (result.state === 'denied' || signal.aborted) return;
    // Serial, fixed delay. There is no catch-up burst on slow scans.
    try {
      await pause(intervalMs, undefined, { signal });
    } catch (error) {
      if (!signal.aborted) throw error;
    }
  }
}
