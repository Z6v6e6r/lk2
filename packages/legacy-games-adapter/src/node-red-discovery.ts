import { discoveryCapacity, discoveryTimestamp } from './discovery-fields.js';
import {
  LegacyDiscoveryReadError,
  discoveryCardId,
  discoveryAliases,
  type LegacyDiscoveryCandidate,
  type LegacyDiscoveryStations,
} from './discovery.js';

interface Approval {
  readonly id: string;
  readonly exerciseId: string;
  readonly studioId: string;
  readonly studioName: string;
  readonly roomName: string;
  readonly startsAt: string;
  readonly endsAt: string;
  readonly participants: number;
  readonly waitlist: number;
  readonly ratingGame: boolean;
  readonly capacity: number;
  readonly joinPrice: string;
}

const endpoint = 'https://padlhub.su/lk/games?public=true&available=true&limit=501&offset=0';
const maxBytes = 12 * 1024 * 1024;

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

async function readPage(response: Response): Promise<unknown[]> {
  if (
    response.status !== 200 ||
    !response.body ||
    !/^application\/json(?:;|$)/iu.test(response.headers.get('content-type') ?? '')
  ) {
    throw new LegacyDiscoveryReadError('SOURCE_UNAVAILABLE');
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let size = 0;
  let text = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) throw new LegacyDiscoveryReadError('SOURCE_LIMIT');
    text += decoder.decode(value, { stream: true });
  }
  const page: unknown = JSON.parse(text + decoder.decode());
  if (
    !record(page) ||
    !Array.isArray(page.games) ||
    page.public !== true ||
    page.identityFiltered !== false ||
    page.clientId !== null ||
    page.paymentRef !== null ||
    page.date !== null ||
    page.phone != null ||
    !Array.isArray(page.bookingIds) ||
    page.bookingIds.length !== 0 ||
    page.offset !== 0 ||
    page.limit !== 501 ||
    page.total !== page.games.length ||
    page.hasMore !== false
  )
    throw new LegacyDiscoveryReadError('SOURCE_INVALID');
  if (page.games.length > 500) throw new LegacyDiscoveryReadError('SOURCE_LIMIT');
  return page.games as unknown[];
}

function approvedRows(
  rows: readonly unknown[],
  approvals: ReadonlyMap<string, Approval>,
  stations: LegacyDiscoveryStations,
  now: Date,
): LegacyDiscoveryCandidate[] {
  const ids = new Set<string>();
  const exercises = new Set<string>();
  return rows
    .flatMap<LegacyDiscoveryCandidate>((row) => {
      if (!record(row) || typeof row.id !== 'string' || ids.has(row.id))
        throw new LegacyDiscoveryReadError('SOURCE_INVALID');
      ids.add(row.id);
      const { booking, metadata, settings, payment } = row;
      if (!record(booking) || !record(metadata))
        throw new LegacyDiscoveryReadError('SOURCE_INVALID');
      const aliases = [
        booking.vivaExerciseId,
        booking.exerciseId,
        metadata.vivaExerciseId,
        metadata.exerciseId,
      ];
      for (const key of new Set(
        aliases
          .filter((id): id is string => typeof id === 'string' && id !== '')
          .map((id) => id.toLowerCase()),
      )) {
        if (exercises.has(key)) throw new LegacyDiscoveryReadError('SOURCE_INVALID');
        exercises.add(key);
      }
      const match = approvals.get(row.id);
      if (
        !match ||
        row.tenantKey !== null ||
        row.status !== 'PAID' ||
        row.archived !== false ||
        !record(settings) ||
        settings.isPrivate !== false ||
        settings.ratingGame !== match.ratingGame ||
        discoveryCapacity(
          booking,
          record(row.invite) ? row.invite : undefined,
          metadata,
          record(metadata.splitPayment) ? metadata.splitPayment : undefined,
        ) !== match.capacity ||
        !record(payment) ||
        payment.paid !== true ||
        aliases.some((id) => id !== match.exerciseId) ||
        booking.studioId !== match.studioId ||
        booking.studioName !== match.studioName ||
        booking.roomName !== match.roomName ||
        booking.startTs !== Date.parse(match.startsAt) ||
        booking.startTs <= now.getTime() ||
        booking.endTs !== Date.parse(match.endsAt) ||
        discoveryTimestamp(booking.timeFromIso) !== booking.startTs ||
        discoveryTimestamp(booking.timeToIso) !== booking.endTs ||
        !Array.isArray(row.participants) ||
        row.participants.length !== match.participants ||
        !Array.isArray(row.waitlist) ||
        row.waitlist.length !== match.waitlist ||
        metadata.joinPrice !== match.joinPrice
      )
        return [];
      const station = Object.hasOwn(stations, match.studioId)
        ? stations[match.studioId]
        : undefined;
      if (!station) throw new LegacyDiscoveryReadError('STATION_UNMAPPED');
      // No source title, roster, settlement, or split payment data enters the snapshot.
      return [
        {
          ...discoveryAliases(match.id, [match.exerciseId]),
          card: {
            id: discoveryCardId('local-padel', match.id),
            title: match.ratingGame ? 'Рейтинговая игра' : 'Открытая игра',
            startsAt: new Date(booking.startTs).toISOString(),
            endsAt: new Date(booking.endTs).toISOString(),
            station: match.studioName,
            stationId: station.stationId,
            timeZone: station.timeZone,
            court: match.roomName,
            capacity: match.capacity,
            kind: match.ratingGame ? 'RATING' : 'FRIENDLY',
            status: 'SCHEDULED',
            price: null,
            freePlaces: null,
            participants: [],
            result: null,
          },
        },
      ];
    })
    .sort(
      (a, b) =>
        a.card.startsAt.localeCompare(b.card.startsAt) || a.card.id.localeCompare(b.card.id),
    );
}

export function createNodeRedDiscoverySource(
  approvals: readonly Approval[],
  stations: LegacyDiscoveryStations,
  request: typeof fetch = fetch,
) {
  const allowed = new Map(approvals.map((item) => [item.id, item]));
  const closed = new AbortController();
  let failures = 0;
  let retryAfter = 0;
  return {
    async read(now: Date) {
      if (now.getTime() < retryAfter) throw new LegacyDiscoveryReadError('SOURCE_UNAVAILABLE');
      const attempt = new AbortController();
      try {
        const response = await request(endpoint, {
          method: 'GET',
          redirect: 'error',
          credentials: 'omit',
          cache: 'no-store',
          headers: { accept: 'application/json' },
          signal: AbortSignal.any([closed.signal, attempt.signal, AbortSignal.timeout(10_000)]),
        });
        const items = approvedRows(await readPage(response), allowed, stations, now);
        failures = 0;
        return items;
      } catch (error) {
        if (++failures >= 3) retryAfter = now.getTime() + 120_000;
        if (error instanceof LegacyDiscoveryReadError) throw error;
        throw new LegacyDiscoveryReadError(
          error instanceof SyntaxError ? 'SOURCE_INVALID' : 'SOURCE_UNAVAILABLE',
        );
      } finally {
        attempt.abort();
      }
    },
    close() {
      closed.abort();
      return Promise.resolve();
    },
  };
}
