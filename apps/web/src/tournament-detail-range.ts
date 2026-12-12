import type { PublicTournamentSummary } from '@phub/api-sdk';
import type { AuthGateway } from './auth-gateway.js';

export function tournamentDetailRange(now = new Date()): {
  readonly dateFrom: string;
  readonly dateTo: string;
} {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Moscow',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const value = (type: 'year' | 'month' | 'day'): number =>
    Number(parts.find((part) => part.type === type)?.value);
  const from = new Date(Date.UTC(value('year'), value('month') - 1, value('day')));
  const to = new Date(from);
  to.setUTCDate(to.getUTCDate() + 16);
  return {
    dateFrom: from.toISOString().slice(0, 10),
    dateTo: to.toISOString().slice(0, 10),
  };
}

type List = NonNullable<AuthGateway['listPublicTournamentSummaries']>;
export async function readTournamentDirectory(
  list: List,
  range: ReturnType<typeof tournamentDetailRange>,
  signal: AbortSignal,
) {
  const events = new Map<string, PublicTournamentSummary>();
  const seen = new Set<string>();
  let cursor: string | undefined;
  do {
    signal.throwIfAborted();
    const request = () =>
      list({
        ...range,
        availability: 'INCLUDE_FULL',
        limit: 50,
        ...(cursor ? { cursor } : {}),
        signal: AbortSignal.any([signal, AbortSignal.timeout(30000)]),
      });
    let page: Awaited<ReturnType<List>>;
    try {
      page = await request();
    } catch (error) {
      signal.throwIfAborted();
      const status = Number((error as { status?: number })?.status);
      if (status >= 400 && status < 500 && status !== 408) throw error;
      await new Promise((resolve) => setTimeout(resolve, 250));
      signal.throwIfAborted();
      page = await request();
    }
    for (const item of page.items) events.set(item.id, item);
    cursor = page.nextCursor;
    if (cursor) {
      if (seen.has(cursor) || !page.items.length) throw new Error('Invalid tournament page');
      seen.add(cursor);
    }
  } while (cursor);
  return [...events.values()].sort(
    (a, b) => a.startsAt.localeCompare(b.startsAt) || a.id.localeCompare(b.id),
  );
}
