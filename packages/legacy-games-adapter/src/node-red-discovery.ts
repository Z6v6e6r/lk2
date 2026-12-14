import {
  discoveryCapacity,
  discoveryTimestamp,
  discoveryPrice,
  discoveryRoster,
  numericPlayerGrade,
} from './discovery-fields.js';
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

interface StationAdmission {
  readonly mode: 'MAPPED_PUBLIC';
  readonly studios: readonly {
    readonly studioId: string;
    readonly studioName: string;
    readonly slug: string;
  }[];
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
function grade(value: unknown): string | null {
  return typeof value === 'string' && /^[A-D][+-]?$/u.test(value) ? value : null;
}

function levelRange(settings: Record<string, unknown>): string {
  const min = grade(settings.minRating);
  const max = grade(settings.maxRating);
  if (min && max) return min === max ? min : min + '–' + max;
  if (min) return 'от ' + min;
  if (max) return 'до ' + max;
  return 'не указан';
}

function participantLabel(row: Record<string, unknown>): string {
  const first = typeof row.name === 'string' ? row.name.trim().split(/\s+/u)[0] : null;
  const label = first && /^[а-яёa-z]{2,24}(?:-[а-яёa-z]{2,24})?$/iu.test(first) ? first : 'Игрок';
  const raw = row.ratingNumeric ?? row.rating;
  const rating =
    typeof raw === 'string' && /^\d+(?:[.,]\d+)?$/u.test(raw) ? Number(raw.replace(',', '.')) : raw;
  const level =
    typeof rating === 'number' && rating >= 0 && rating <= 10
      ? numericPlayerGrade(rating)
      : grade(row.rating);
  return level ? label + ' (' + level + ')' : label;
}

const cancellationMarkers = [
  'deletedInViva',
  'vivaDeleted',
  'removedFromViva',
  'vivaRemoved',
  'bookingDeleted',
  'bookingRemoved',
  'bookingMissing',
  'exerciseMissing',
  'cancelledInViva',
  'canceledInViva',
];

function withdrawn(metadata: Record<string, unknown>): boolean {
  const result = metadata.matchResult;
  return (
    (result != null &&
      (!record(result) ||
        result.status !== 'NO_RESULT' ||
        result.confirmedAt != null ||
        result.score != null)) ||
    cancellationMarkers.some(
      (key) =>
        metadata[key] != null &&
        metadata[key] !== false &&
        metadata[key] !== 0 &&
        metadata[key] !== 'false',
    )
  );
}

// Split payment IDs and booking aliases are not player identities.
function reservations(split: Record<string, unknown>, confirmed: Set<unknown>) {
  if (!Array.isArray(split.payments)) return {};
  return {
    participantDeadlineAt: split.participantDeadlineAt,
    participantPaymentDeadlineAt: split.participantPaymentDeadlineAt,
    payments: split.payments.flatMap<unknown>((item) => {
      if (!record(item)) return [null];
      const clientId = item.clientId ?? item.playerId ?? item.userId;
      if (confirmed.has(clientId)) return [];
      return [
        {
          clientId,
          status: item.status,
          deadlineAt: item.deadlineAt,
          expiresAt: item.expiresAt,
          createdAt: item.createdAt,
          updatedAt: item.updatedAt,
        },
      ];
    }),
  };
}

function mappedRow(
  row: Record<string, unknown> & { id: string },
  approvedStudios: ReadonlyMap<string, StationAdmission['studios'][number]>,
  stations: LegacyDiscoveryStations,
  now: Date,
): LegacyDiscoveryCandidate[] {
  const { booking, metadata, settings, payment, invite, participants } = row;
  if (
    row.source !== 'padlhub_lk' ||
    row.createdByFlow !== true ||
    row.tenantKey !== null ||
    row.status !== 'PAID' ||
    row.archived !== false ||
    row.resultLifecycleState != null ||
    row.resultId != null ||
    row.result != null ||
    row.resultStatus != null ||
    !/^[a-z0-9][a-z0-9._:-]{0,199}$/iu.test(row.id) ||
    !record(booking) ||
    !record(metadata) ||
    withdrawn(metadata) ||
    !record(settings) ||
    settings.isPrivate !== false ||
    typeof settings.ratingGame !== 'boolean' ||
    !record(payment) ||
    payment.paid !== true ||
    (discoveryTimestamp(payment.paidAt) ?? Infinity) > now.getTime() ||
    !record(invite) ||
    !Array.isArray(row.waitlist) ||
    !Array.isArray(participants) ||
    !participants.every(record) ||
    typeof booking.studioId !== 'string' ||
    typeof booking.studioName !== 'string' ||
    approvedStudios.get(booking.studioId)?.studioName !== booking.studioName ||
    !Object.hasOwn(stations, booking.studioId)
  )
    return [];
  const station = stations[booking.studioId];
  const studio = approvedStudios.get(booking.studioId);
  const exercise = booking.vivaExerciseId;
  const start = discoveryTimestamp(booking.timeFromIso);
  const end = discoveryTimestamp(booking.timeToIso);
  if (
    !studio ||
    !station ||
    typeof exercise !== 'string' ||
    !uuid.test(exercise) ||
    [booking.exerciseId, metadata.exerciseId, metadata.vivaExerciseId].some(
      (id) => id !== exercise,
    ) ||
    !Array.isArray(booking.bookingIds) ||
    !booking.bookingIds.length ||
    !booking.bookingIds.every((id) => typeof id === 'string' && uuid.test(id)) ||
    typeof booking.roomName !== 'string' ||
    !/^[а-яёa-z0-9№ ()#.,–-]{1,100}$/iu.test(booking.roomName) ||
    !booking.roomName.trim() ||
    booking.roomName.replace(/\D/gu, '').length >= 7 ||
    start === undefined ||
    end === undefined ||
    start <= now.getTime() ||
    end <= start ||
    booking.startTs !== start ||
    booking.endTs !== end
  )
    return [];

  const split = record(metadata.splitPayment) ? metadata.splitPayment : undefined;
  const capacity = discoveryCapacity(booking, invite, metadata, split);
  if (
    !capacity ||
    invite.maxPlayers !== capacity ||
    (settings.payMode === 'split'
      ? !split ||
        split.enabled !== true ||
        split.status !== 'ACTIVE' ||
        split.cancelledAt != null ||
        split.canceledAt != null ||
        (split.vivaCancellation != null &&
          (!record(split.vivaCancellation) ||
            split.vivaCancellation.exerciseCancelled !== false)) ||
        split.vivaExerciseId !== exercise ||
        split.shareCount !== capacity
      : settings.payMode !== 'self' || metadata.splitPayment != null)
  )
    return [];

  const players = participants.filter(
    (player) => player.status === 'CONFIRMED' || player.status === 'PAID',
  );
  const ids = new Set(players.map((player) => player.id));
  if (
    !players.length ||
    players.length > capacity ||
    ids.size !== players.length ||
    players.some((player) => typeof player.id !== 'string' || !player.id.trim()) ||
    !record(row.organizer) ||
    (metadata.organizerInMatch === false ? ids.has(row.organizer.id) : !ids.has(row.organizer.id))
  )
    return [];

  if (players.length === capacity && invite.waitlistEnabled === false) return [];
  const roster = discoveryRoster({
    players: participants.map(({ id, status }) => ({ id, status })),
    organizerInMatch: false,
    capacity,
    now: now.getTime(),
    ...(split ? { split: reservations(split, ids) } : {}),
    displayName: () => null,
  });
  const price = discoveryPrice(split, capacity, end - start);
  const estimate =
    split && typeof split.totalAmount === 'number' && split.totalAmount > 0
      ? Math.round(split.totalAmount / capacity)
      : 0;
  const estimated =
    !price &&
    split?.pricingPolicy == null &&
    estimate > 0 &&
    Number.isSafeInteger(estimate) &&
    String(estimate) === metadata.joinPrice;
  const rating = settings.ratingGame;
  return [
    {
      expectedStationSlug: studio.slug,
      ...discoveryAliases(row.id, [exercise]),
      card: {
        id: discoveryCardId('local-padel', row.id),
        title: rating ? 'Рейтинговая игра' : 'Открытая игра',
        startsAt: new Date(start).toISOString(),
        endsAt: new Date(end).toISOString(),
        station: booking.studioName,
        stationId: station.stationId,
        timeZone: station.timeZone,
        court: booking.roomName,
        capacity,
        kind: rating ? 'RATING' : 'FRIENDLY',
        status: 'SCHEDULED',
        levelRange: levelRange(settings),
        price,
        ...(estimated ? { estimatedJoinRub: estimate } : {}),
        freePlaces:
          players.length === capacity
            ? 0
            : roster.occupied === players.length
              ? roster.freePlaces
              : null,
        participants: players.map(participantLabel),
        result: null,
      },
    },
  ];
}

function approvedRows(
  rows: readonly unknown[],
  approvals: ReadonlyMap<string, Approval>,
  studios: ReadonlyMap<string, StationAdmission['studios'][number]> | null,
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
      if (studios) return mappedRow({ ...row, id: row.id }, studios, stations, now);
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
  approvals: readonly Approval[] | StationAdmission,
  stations: LegacyDiscoveryStations,
  request: typeof fetch = fetch,
) {
  const studios =
    'mode' in approvals ? new Map(approvals.studios.map((item) => [item.studioId, item])) : null;
  const allowed = new Map(('mode' in approvals ? [] : approvals).map((item) => [item.id, item]));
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
        const items = approvedRows(await readPage(response), allowed, studios, stations, now);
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
