import { randomUUID } from 'node:crypto';
import type { RecoveryRosterCheck, RecoveryRosterInput } from '@phub/legacy-games-adapter';
import type { SubscriptionRuntimeActorDelegationIssuer } from '../subscriptions/subscription-runtime-actor-delegation-issuer.js';

export class RecoveryCheckError extends Error {
  constructor(
    readonly status = 0,
    readonly backoffSeconds = 300,
  ) {
    super('LK1_RECOVERY_UNAVAILABLE');
  }
}

// Only accept the compact v1 envelope. Never forward a diagnostic body to logs or callers.
async function readVerdict(response: Response, operationId: string): Promise<RecoveryRosterCheck> {
  const reader = response.body?.getReader();
  if (!reader) throw new RecoveryCheckError();
  const data = Buffer.alloc(512);
  let length = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if (length + value.length > data.length) throw new RecoveryCheckError();
      data.set(value, length);
      length += value.length;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  const text = data.toString('utf8', 0, length);
  for (const verdict of ['CLEAR', 'CONFLICT', 'INCOMPLETE'] as const) {
    if (text === JSON.stringify({ contractVersion: 1, operationId, verdict })) return verdict;
  }
  throw new RecoveryCheckError();
}

export function createRecoveryCheck(
  issuer: Pick<SubscriptionRuntimeActorDelegationIssuer, 'issueProfileRecovery'>,
  send: typeof fetch = fetch,
) {
  return async (input: RecoveryRosterInput & { correlationId: string }) => {
    try {
      const operationId = randomUUID();
      const { token, body, path } = await issuer.issueProfileRecovery({ ...input, operationId });
      const response = await send('https://padlhub.su' + path, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(3500),
        headers: {
          authorization: 'Bearer ' + token,
          'content-type': 'application/json',
          'x-correlation-id': input.correlationId,
        },
        body,
      });
      if (
        response.status !== 200 ||
        !/^application\/json(?:;|$)/i.test(response.headers.get('content-type') ?? '')
      ) {
        await response.body?.cancel().catch(() => undefined);
        const retry = response.headers.get('retry-after') ?? '';
        const seconds = /^\d{1,8}$/.test(retry)
          ? Number(retry)
          : Math.ceil((Date.parse(retry) - Date.now()) / 1000);
        throw new RecoveryCheckError(response.status, Math.max(300, Math.min(seconds || 0, 86400)));
      }
      return await readVerdict(response, operationId);
    } catch (error) {
      throw error instanceof RecoveryCheckError ? error : new RecoveryCheckError();
    }
  };
}
