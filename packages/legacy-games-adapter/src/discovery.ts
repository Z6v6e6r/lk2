import { createHash } from 'node:crypto';

import { MongoClient, type Document } from 'mongodb';

import {
  discoveryCapacity,
  discoveryPrice,
  discoveryRoster,
  discoveryTimestamp,
  type DiscoveryPrice,
} from './discovery-fields.js';

export interface LegacyDiscoveryResult {
  readonly teamA: number;
  readonly teamB: number;
  readonly sets: readonly { readonly left: number; readonly right: number }[];
}

export interface LegacyDiscoveryStation {
  readonly stationId: string;
  readonly timeZone: string;
}

export type LegacyDiscoveryStations = Readonly<Record<string, LegacyDiscoveryStation>>;

export const legacyDiscoveryErrors = [
  'SOURCE_UNAVAILABLE',
  'SOURCE_LIMIT',
  'SOURCE_INVALID',
  'STATION_UNMAPPED',
  'CANONICAL_LOOKUP',
  'STALE',
] as const;

export type LegacyDiscoveryErrorCode = (typeof legacyDiscoveryErrors)[number];

export class LegacyDiscoveryReadError extends Error {
  constructor(readonly code: LegacyDiscoveryErrorCode) {
    super(code);
  }
}

export interface LegacyDiscoveryCard {
  readonly id: string;
  readonly title: string;
  readonly startsAt: string;
  readonly endsAt: string;
  readonly station: string;
  readonly stationId: string;
  readonly timeZone: string;
  readonly price: DiscoveryPrice | null;
  readonly estimatedJoinRub?: number;
  readonly levelRange?: string;
  readonly freePlaces: number | null;
  readonly court: string | null;
  readonly kind: 'FRIENDLY' | 'RATING';
  readonly status: 'SCHEDULED' | 'FINISHED';
  readonly capacity: number;
  readonly participants: readonly string[];
  readonly result: LegacyDiscoveryResult | null;
}

export interface LegacyDiscoveryCandidate {
  readonly expectedStationSlug?: string;
  readonly card: LegacyDiscoveryCard;
  readonly gameKeys: readonly string[];
  readonly exerciseKeys: readonly string[];
}

interface GameRow extends Document {
  readonly id?: unknown;
  readonly tenantKey?: unknown;
  readonly status?: unknown;
  readonly dedupeKey?: unknown;
  readonly archived?: unknown;
  readonly organizer?: Readonly<Record<string, unknown>>;
  readonly participants?: readonly Readonly<Record<string, unknown>>[];
  readonly payment?: { readonly paid?: unknown; readonly paymentRef?: unknown };
  readonly settings?: {
    readonly ratingGame?: unknown;
    readonly isPrivate?: unknown;
    readonly payMode?: unknown;
  };
  readonly invite?: Readonly<Record<string, unknown>>;
  readonly metadata?: Readonly<Record<string, unknown>> & {
    readonly splitPayment?: Readonly<Record<string, unknown>>;
  };
  readonly booking?: {
    readonly studioId?: unknown;
    readonly studioName?: unknown;
    readonly startTs?: unknown;
    readonly endTs?: unknown;
    readonly roomName?: unknown;
    readonly timeFromIso?: unknown;
    readonly timeToIso?: unknown;
    readonly vivaExerciseId?: unknown;
  };
  readonly resultId?: unknown;
  readonly resultStatus?: unknown;
  readonly resultLifecycleState?: unknown;
}

interface ResultRow extends Document {
  readonly tenantKey?: unknown;
  readonly gameId?: unknown;
  readonly id?: unknown;
  readonly deleted?: unknown;
  readonly source?: unknown;
  readonly status?: unknown;
  readonly lifecycleState?: unknown;
  readonly submittedAtTs?: unknown;
  readonly createdTs?: unknown;
  readonly score?: { readonly teamA?: unknown; readonly teamB?: unknown };
  readonly sets?: readonly { readonly left?: unknown; readonly right?: unknown }[];
}

const gameProjection = {
  _id: 0,
  id: 1,
  tenantKey: 1,
  status: 1,
  archived: 1,
  dedupeKey: 1,
  'organizer.id': 1,
  'organizer.name': 1,
  'organizer.phone': 1,
  'organizer.phoneNorm': 1,
  'payment.paid': 1,
  'payment.paymentRef': 1,
  'participants.id': 1,
  'participants.name': 1,
  'participants.status': 1,
  'participants.phone': 1,
  'participants.phoneNorm': 1,
  'settings.isPrivate': 1,
  'settings.ratingGame': 1,
  'settings.payMode': 1,
  'invite.maxPlayers': 1,
  'invite.waitlistEnabled': 1,
  'metadata.gameFormat': 1,
  'metadata.paymentRef': 1,
  'metadata.format': 1,
  'metadata.roomName': 1,
  'metadata.courtName': 1,
  'metadata.courtTitle': 1,
  'metadata.maxPlayers': 1,
  'metadata.playersLimit': 1,
  'metadata.waitlistEnabled': 1,
  'metadata.organizerInMatch': 1,
  'metadata.splitPayment.shareCount': 1,
  'metadata.splitPayment.paymentRef': 1,
  'metadata.splitPayment.pricingPolicy.id': 1,
  'metadata.splitPayment.pricingPolicy.pricingPolicyId': 1,
  'metadata.splitPayment.pricingPolicy.pricingMode': 1,
  'metadata.splitPayment.pricingPolicy.model': 1,
  'metadata.splitPayment.pricingPolicy.currency': 1,
  'metadata.splitPayment.pricingPolicy.twoTeamsHourlyAmount': 1,
  'metadata.splitPayment.pricingPolicy.fourPlayersHourlyAmount': 1,
  'metadata.splitPayment.participantDeadlineAt': 1,
  'metadata.splitPayment.participantPaymentDeadlineAt': 1,
  'metadata.splitPayment.payments.id': 1,
  'metadata.splitPayment.payments.clientId': 1,
  'metadata.splitPayment.payments.playerId': 1,
  'metadata.splitPayment.payments.userId': 1,
  'metadata.splitPayment.payments.phone': 1,
  'metadata.splitPayment.payments.phoneNorm': 1,
  'metadata.splitPayment.payments.clientPhone': 1,
  'metadata.splitPayment.payments.clientPhoneNorm': 1,
  'metadata.splitPayment.payments.paymentRef': 1,
  'metadata.splitPayment.payments.bookingId': 1,
  'metadata.splitPayment.payments.bookingIds': 1,
  'metadata.splitPayment.payments.status': 1,
  'metadata.splitPayment.payments.deadlineAt': 1,
  'metadata.splitPayment.payments.expiresAt': 1,
  'metadata.splitPayment.payments.createdAt': 1,
  'metadata.splitPayment.payments.updatedAt': 1,
  'metadata.gameTitle': 1,
  'metadata.vivaExerciseId': 1,
  'metadata.exerciseId': 1,
  'booking.studioId': 1,
  'booking.studioName': 1,
  'booking.startTs': 1,
  'booking.endTs': 1,
  'booking.roomName': 1,
  'booking.timeFromIso': 1,
  'booking.timeToIso': 1,
  'booking.vivaExerciseId': 1,
  resultId: 1,
  resultStatus: 1,
  resultLifecycleState: 1,
} satisfies Document;

const resultProjection = {
  _id: 0,
  tenantKey: 1,
  gameId: 1,
  id: 1,
  deleted: 1,
  source: 1,
  status: 1,
  lifecycleState: 1,
  submittedAtTs: 1,
  createdTs: 1,
  'score.teamA': 1,
  'score.teamB': 1,
  'sets.left': 1,
  'sets.right': 1,
} satisfies Document;

const maxGames = 500;
const maxResults = 2_500;
const batchSize = 100;
const dayMs = 86_400_000;
const providerId = /^[a-z0-9][a-z0-9._:-]{0,199}$/iu;
const exerciseId = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const unpublishedStatus = /CANCEL|PAYMENT_PENDING|DRAFT/u;
const publishedStatus = new Set([
  'PAID',
  'ACTIVE',
  'OPEN',
  'CONFIRMED',
  'SCHEDULED',
  'FINISHED',
  'COMPLETED',
]);

function key(value: unknown): string | undefined {
  return typeof value === 'string' && providerId.test(value) ? value : undefined;
}

function displayText(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const text = value.trim().replace(/\p{Cc}/gu, ' ');
  if (!text || /^(?:phone|mobile|telephone|msisdn|tel|mailto):/iu.test(text)) return null;
  return text
    .replace(/([?&][^=&#]*(?:phone|mobile|telephone|msisdn)[^=&#]*=)[^&#]*/giu, '$1…')
    .replace(/(^|[^\d])(?:\+?7|8)(?:[\s().-]*\d){10}(?!\d)/gu, '$1…')
    .slice(0, 160);
}

function date(value: unknown): string | undefined {
  const instant = discoveryTimestamp(value);
  return instant === undefined ? undefined : new Date(instant).toISOString();
}

function hash(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function integer(value: unknown, limit: number): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= limit;
}

function isSourceArray<Item>(value: readonly Item[] | undefined): value is readonly Item[] {
  return Array.isArray(value);
}

function resultOrder(row: ResultRow): number | undefined {
  const order = row.submittedAtTs || row.createdTs;
  return integer(order, Number.MAX_SAFE_INTEGER) && order > 0 ? order : undefined;
}

function confirmedResult(
  game: GameRow,
  revisions: readonly ResultRow[],
): LegacyDiscoveryResult | null {
  if (
    !key(game.resultId) ||
    game.resultStatus !== 'CONFIRMED' ||
    game.resultLifecycleState !== 'CONFIRMED'
  )
    return null;
  let latest: ResultRow | undefined;
  let latestOrder = 0;
  let ambiguous = false;
  for (const row of revisions) {
    const order = resultOrder(row);
    if (!order) return null;
    if (order === latestOrder) {
      ambiguous = true;
    } else if (order > latestOrder) {
      latest = row;
      latestOrder = order;
      ambiguous = false;
    }
  }
  if (
    ambiguous ||
    !latest ||
    latest.id !== game.resultId ||
    latest.source === 'LK2' ||
    latest.status !== 'CONFIRMED' ||
    latest.lifecycleState !== 'CONFIRMED'
  )
    return null;
  const teamA = latest.score?.teamA;
  const teamB = latest.score?.teamB;
  if (
    !integer(teamA, 999) ||
    !integer(teamB, 999) ||
    !isSourceArray(latest.sets) ||
    latest.sets.length < 1 ||
    latest.sets.length > 10
  )
    return null;
  const sets: { left: number; right: number }[] = [];
  for (const set of latest.sets) {
    if (!integer(set?.left, 99) || !integer(set?.right, 99) || set.left === set.right) return null;
    sets.push({ left: set.left, right: set.right });
  }
  return { teamA, teamB, sets };
}

export function discoveryAliases(id: string, exerciseKeys: readonly string[]) {
  const exercise = exerciseKeys[0];
  return {
    gameKeys: [id, hash(`phub-local-public-clone-v1:game:${id}`)],
    exerciseKeys: exercise
      ? [
          ...new Set(
            [exercise, exercise.toLowerCase(), ...exerciseKeys].flatMap((value) => [
              value,
              hash(`phub-local-public-clone-v1:viva-exercise:${value}`),
            ]),
          ),
        ]
      : [],
  };
}

export function discoveryCardId(tenantKey: string, id: string) {
  return hash(`lk2:legacy-discovery:${tenantKey}:${id}`);
}

export function projectLegacyDiscovery(
  games: readonly GameRow[],
  results: readonly ResultRow[],
  tenantKey: string,
  now: Date,
  stations: LegacyDiscoveryStations,
): readonly LegacyDiscoveryCandidate[] {
  const from = discoveryHistoryStart(now);
  if (games.length > maxGames || results.length > maxResults)
    throw new LegacyDiscoveryReadError('SOURCE_LIMIT');
  const resultsByGame = new Map<string, ResultRow[]>();
  for (const row of results) {
    const gameId = key(row.gameId);
    if (row.tenantKey !== tenantKey || !gameId || row.deleted === true) continue;
    const revisions = resultsByGame.get(gameId) ?? [];
    revisions.push(row);
    resultsByGame.set(gameId, revisions);
  }
  const cards: LegacyDiscoveryCandidate[] = [];
  const seen = new Set<string>();
  const sourceAliases = new Set<string>();
  for (const game of games) {
    const id = key(game.id);
    if (game.tenantKey !== tenantKey || !id) throw new LegacyDiscoveryReadError('SOURCE_INVALID');
    if (seen.has(id)) throw new LegacyDiscoveryReadError('SOURCE_INVALID');
    seen.add(id);
    const status = typeof game.status === 'string' ? game.status.trim().toUpperCase() : '';
    if (
      unpublishedStatus.test(status) ||
      game.archived === true ||
      game.settings?.isPrivate === true ||
      game.payment?.paid === false
    )
      continue;
    if (
      !publishedStatus.has(status) ||
      [game.archived, game.settings?.isPrivate, game.payment?.paid].some(
        (flag) => flag !== undefined && flag !== null && typeof flag !== 'boolean',
      )
    )
      throw new LegacyDiscoveryReadError('SOURCE_INVALID');
    const startsAt = date(game.booking?.timeFromIso);
    const endsAt = date(game.booking?.timeToIso);
    const station = displayText(game.booking?.studioName);
    const studioKey = key(game.booking?.studioId);
    const mapping =
      studioKey && Object.hasOwn(stations, studioKey) ? stations[studioKey] : undefined;
    if (!mapping) throw new LegacyDiscoveryReadError('STATION_UNMAPPED');
    if (
      !startsAt ||
      !endsAt ||
      startsAt >= endsAt ||
      Date.parse(endsAt) < from.getTime() ||
      (typeof game.booking?.startTs === 'number' &&
        game.booking.startTs !== Date.parse(startsAt)) ||
      (typeof game.booking?.endTs === 'number' && game.booking.endTs !== Date.parse(endsAt)) ||
      !station
    )
      throw new LegacyDiscoveryReadError('SOURCE_INVALID');
    const finished = Date.parse(endsAt) <= now.getTime();
    const split = game.metadata?.splitPayment;
    if (
      split !== undefined &&
      split !== null &&
      (typeof split !== 'object' || Array.isArray(split))
    )
      throw new LegacyDiscoveryReadError('SOURCE_INVALID');
    const capacity = discoveryCapacity(game.booking, game.invite, game.metadata, split);
    const players = game.participants ?? [];
    if (
      !capacity ||
      !isSourceArray(players) ||
      players.some((player) => !player || typeof player !== 'object' || Array.isArray(player))
    )
      throw new LegacyDiscoveryReadError('SOURCE_INVALID');
    const roster = discoveryRoster({
      ...(game.organizer ? { organizer: game.organizer } : {}),
      players,
      organizerInMatch: game.metadata?.organizerInMatch,
      ...(split ? { split } : game.settings?.payMode === 'split' ? { split: {} } : {}),
      capacity,
      now: now.getTime(),
      displayName: displayText,
    });
    const organizerIdentity =
      game.organizer?.id ??
      game.organizer?.phoneNorm ??
      game.organizer?.phone ??
      game.organizer?.name;
    if (roster.occupied === 0 && !organizerIdentity) continue;
    const waitlistEnabled = game.invite?.waitlistEnabled ?? game.metadata?.waitlistEnabled ?? true;
    if (roster.freePlaces === 0 && roster.occupied >= capacity && waitlistEnabled === false)
      continue;
    const exerciseKeys = [
      game.booking?.vivaExerciseId,
      game.metadata?.vivaExerciseId,
      game.metadata?.exerciseId,
    ].filter((value): value is string => typeof value === 'string' && exerciseId.test(value));
    const knownExercises = new Set(exerciseKeys.map((value) => value.toLowerCase()));
    const exercise = exerciseKeys[0];
    if (knownExercises.size > 1) throw new LegacyDiscoveryReadError('SOURCE_INVALID');
    const paymentRef = game.metadata?.paymentRef ?? split?.paymentRef ?? game.payment?.paymentRef;
    const aliases = (
      [
        ['exercise', exercise?.toLowerCase()],
        ['payment', paymentRef],
        ['dedupe', game.dedupeKey],
      ] as const
    ).flatMap(([kind, value]) =>
      typeof value === 'string' && value.trim() ? [`${kind}:${value.trim()}`] : [],
    );
    if (aliases.some((alias) => sourceAliases.has(alias)))
      throw new LegacyDiscoveryReadError('SOURCE_INVALID');
    for (const alias of aliases) sourceAliases.add(alias);
    const rating = game.settings?.ratingGame === true;
    cards.push({
      card: {
        id: discoveryCardId(tenantKey, id),
        title:
          displayText(game.metadata?.gameTitle) ?? (rating ? 'Рейтинговая игра' : 'Открытая игра'),
        startsAt,
        endsAt,
        station,
        stationId: mapping.stationId,
        timeZone: mapping.timeZone,
        price: discoveryPrice(split, capacity, Date.parse(endsAt) - Date.parse(startsAt)),
        freePlaces: finished ? null : roster.freePlaces,
        court: displayText(game.booking?.roomName),
        kind: rating ? 'RATING' : 'FRIENDLY',
        status: finished ? 'FINISHED' : 'SCHEDULED',
        capacity,
        participants: roster.names,
        result: finished ? confirmedResult(game, resultsByGame.get(id) ?? []) : null,
      },
      ...discoveryAliases(id, exerciseKeys),
    });
  }
  return cards.sort(
    (left, right) =>
      left.card.startsAt.localeCompare(right.card.startsAt) ||
      left.card.id.localeCompare(right.card.id),
  );
}

function discoveryHistoryStart(now: Date): Date {
  return new Date(now.getTime() - 3 * dayMs);
}

/** Uses a dedicated find-only principal. Snapshot sessions fence the game/result join. */
export function createLegacyDiscoverySource(
  uri: string,
  tenantKey: string,
  stations: LegacyDiscoveryStations,
  client: Pick<MongoClient, 'db' | 'startSession' | 'close'> = new MongoClient(uri, {
    readPreference: 'primary',
    serverSelectionTimeoutMS: 5_000,
    connectTimeoutMS: 5_000,
    socketTimeoutMS: 5_000,
    maxPoolSize: 1,
    retryReads: false,
  }),
) {
  return {
    async read(now: Date) {
      const from = discoveryHistoryStart(now);
      const signal = AbortSignal.timeout(10_000);
      const db = client.db('games');
      const session = client.startSession({ snapshot: true });
      try {
        const games = await db
          .collection<GameRow>('lk_games')
          .find(
            {
              tenantKey,
              'settings.isPrivate': { $ne: true },
              'payment.paid': { $ne: false },
              archived: { $ne: true },
              $or: [
                { 'booking.endTs': { $gte: from.getTime() } },
                {
                  $expr: {
                    $let: {
                      vars: {
                        end: {
                          $convert: {
                            input: '$booking.timeToIso',
                            to: 'date',
                            onError: null,
                            onNull: null,
                          },
                        },
                      },
                      in: {
                        $or: [
                          {
                            $and: [
                              { $eq: ['$$end', null] },
                              { $not: [{ $isNumber: '$booking.endTs' }] },
                            ],
                          },
                          { $gte: ['$$end', from] },
                        ],
                      },
                    },
                  },
                },
              ],
            },
            { session, projection: gameProjection, maxTimeMS: 5_000, batchSize, signal },
          )
          .limit(maxGames + 1)
          .toArray();
        if (games.length > maxGames) throw new LegacyDiscoveryReadError('SOURCE_LIMIT');
        const resultGameIds = games.flatMap((game) =>
          game.resultStatus === 'CONFIRMED' && key(game.id) ? [game.id as string] : [],
        );
        const results =
          resultGameIds.length > 0
            ? await db
                .collection<ResultRow>('lk_game_results')
                .find(
                  {
                    tenantKey,
                    gameId: { $in: resultGameIds },
                    deleted: { $ne: true },
                  },
                  { session, projection: resultProjection, maxTimeMS: 5_000, batchSize, signal },
                )
                .limit(maxResults + 1)
                .toArray()
            : [];
        return projectLegacyDiscovery(games, results, tenantKey, now, stations);
      } finally {
        await session.endSession();
      }
    },
    close: () => client.close(),
  };
}

/** One authenticated viewer's LK1 archive. Only presentation fields leave the snapshot. */
export interface ArchivedGame {
  readonly title: string;
  readonly venueName: string;
  readonly startsAt: string;
  readonly endsAt: string;
  readonly subtitle: string | null;
  readonly result: string;
}

export async function readArchivedGames(
  input: {
    readonly uri: string;
    readonly viewerId: string;
    readonly exerciseIds: readonly string[];
    readonly now: Date;
  },
  client: Pick<MongoClient, 'db' | 'startSession' | 'close'> = new MongoClient(input.uri, {
    readPreference: 'primary',
    maxPoolSize: 1,
    retryReads: false,
    serverSelectionTimeoutMS: 3000,
    connectTimeoutMS: 3000,
    socketTimeoutMS: 3000,
  }),
): Promise<ReadonlyMap<string, ArchivedGame>> {
  const ids = [...new Set(input.exerciseIds)];
  const output = new Map<string, ArchivedGame>();
  const signal = AbortSignal.timeout(6000);
  const session = client.startSession({ snapshot: true });
  try {
    if (!ids.length || ids.length > 100 || !key(input.viewerId)) return output;
    const db = client.db('games');
    // Match the dedicated, untagged padlhub_lk flow only. An exercise from the
    // relayed booking page is a lookup hint, never evidence of participation.
    const games = await db
      .collection<GameRow>('lk_games')
      .find(
        {
          source: 'padlhub_lk',
          createdByFlow: true,
          tenantKey: { $type: 'null' },
          archived: false,
          status: 'PAID',
          'booking.vivaExerciseId': { $in: ids },
        },
        {
          session,
          signal,
          maxTimeMS: 3000,
          projection: {
            _id: 0,
            id: 1,
            source: 1,
            createdByFlow: 1,
            tenantKey: 1,
            archived: 1,
            status: 1,
            'booking.vivaExerciseId': 1,
            'metadata.vivaExerciseId': 1,
            'booking.timeFromIso': 1,
            'booking.timeToIso': 1,
            'booking.studioName': 1,
            'booking.roomName': 1,
            'metadata.gameTitle': 1,
            'participants.id': 1,
            'participants.status': 1,
            'organizer.id': 1,
            'metadata.organizerInMatch': 1,
            resultStatus: 1,
            resultLifecycleState: 1,
            resultId: 1,
          },
        },
      )
      .limit(101)
      .toArray();
    if (games.length > 100) throw new LegacyDiscoveryReadError('SOURCE_LIMIT');
    const eligible = games.filter((game) => {
      const exercise = key(game.booking?.vivaExerciseId);
      return (
        exercise &&
        ids.includes(exercise) &&
        game.metadata?.vivaExerciseId === exercise &&
        games.filter((other) => other.booking?.vivaExerciseId === exercise).length === 1 &&
        game.source === 'padlhub_lk' &&
        game.createdByFlow === true &&
        game.tenantKey === null &&
        game.status === 'PAID' &&
        game.archived === false &&
        key(game.id) &&
        game.resultStatus === 'CONFIRMED' &&
        game.resultLifecycleState === 'CONFIRMED' &&
        ((game.metadata?.organizerInMatch === true && game.organizer?.id === input.viewerId) ||
          (isSourceArray(game.participants) &&
            game.participants.some(
              (p) => p?.id === input.viewerId && (p.status === 'CONFIRMED' || p.status === 'PAID'),
            )))
      );
    });
    if (!eligible.length) return output;
    const results = await db
      .collection<ResultRow>('lk_game_results')
      .find(
        {
          tenantKey: { $type: 'null' },
          gameId: { $in: eligible.map((game) => game.id) },
          deleted: { $ne: true },
        },
        { session, projection: resultProjection, signal, maxTimeMS: 3000 },
      )
      .limit(maxResults + 1)
      .toArray();
    if (results.length > maxResults) throw new LegacyDiscoveryReadError('SOURCE_LIMIT');
    for (const game of eligible) {
      const confirmed = confirmedResult(
        game,
        results.filter(
          (row) => row.gameId === game.id && row.tenantKey === null && row.deleted !== true,
        ),
      );
      const startsAt = date(game.booking?.timeFromIso);
      const endsAt = date(game.booking?.timeToIso);
      const venueName = displayText(game.booking?.studioName);
      if (
        !confirmed ||
        !startsAt ||
        !endsAt ||
        startsAt >= endsAt ||
        Date.parse(endsAt) > input.now.getTime() ||
        !venueName
      )
        continue;
      output.set(String(game.booking?.vivaExerciseId), {
        startsAt,
        endsAt,
        venueName,
        title: displayText(game.metadata?.gameTitle) ?? 'Открытая игра',
        subtitle: displayText(game.booking?.roomName),
        result: confirmed.sets.map((set) => set.left + ':' + set.right).join(', '),
      });
    }
    return output;
  } finally {
    await session.endSession().finally(() => client.close());
  }
}
