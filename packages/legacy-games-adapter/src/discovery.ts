import { createHash } from 'node:crypto';

import { MongoClient, type Document } from 'mongodb';

export interface LegacyDiscoveryResult {
  readonly teamA: number;
  readonly teamB: number;
  readonly sets: readonly { readonly left: number; readonly right: number }[];
}

export interface LegacyDiscoveryCard {
  readonly id: string;
  readonly title: string;
  readonly startsAt: string;
  readonly endsAt: string;
  readonly station: string;
  readonly court: string | null;
  readonly kind: 'FRIENDLY' | 'RATING';
  readonly status: 'SCHEDULED' | 'FINISHED';
  readonly capacity: 2 | 4;
  readonly participants: readonly string[];
  readonly result: LegacyDiscoveryResult | null;
}

export interface LegacyDiscoveryCandidate {
  readonly card: LegacyDiscoveryCard;
  readonly gameKeys: readonly string[];
  readonly exerciseKeys: readonly string[];
}

interface GameRow extends Document {
  readonly id?: unknown;
  readonly tenantKey?: unknown;
  readonly status?: unknown;
  readonly archived?: unknown;
  readonly organizer?: { readonly id?: unknown; readonly name?: unknown };
  readonly participants?: readonly {
    readonly id?: unknown;
    readonly name?: unknown;
    readonly status?: unknown;
  }[];
  readonly settings?: { readonly ratingGame?: unknown; readonly isPrivate?: unknown };
  readonly metadata?: {
    readonly gameFormat?: unknown;
    readonly gameTitle?: unknown;
    readonly vivaExerciseId?: unknown;
    readonly exerciseId?: unknown;
  };
  readonly booking?: {
    readonly studioName?: unknown;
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
  'organizer.id': 1,
  'organizer.name': 1,
  'participants.id': 1,
  'participants.name': 1,
  'participants.status': 1,
  'settings.isPrivate': 1,
  'settings.ratingGame': 1,
  'metadata.gameFormat': 1,
  'metadata.gameTitle': 1,
  'metadata.vivaExerciseId': 1,
  'metadata.exerciseId': 1,
  'booking.studioName': 1,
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
const dayMs = 86_400_000;
const providerId = /^[a-z0-9][a-z0-9._:-]{0,199}$/iu;
const exerciseId = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const rosterStates = new Set(['PAID', 'CONFIRMED']);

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
  return typeof value === 'string' && Number.isFinite(Date.parse(value))
    ? new Date(value).toISOString()
    : undefined;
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

export function projectLegacyDiscovery(
  games: readonly GameRow[],
  results: readonly ResultRow[],
  tenantKey: string,
  now: Date,
): readonly LegacyDiscoveryCandidate[] {
  const window = discoveryWindow(now);
  if (games.length > maxGames || results.length > maxResults)
    throw new Error('LK1_DISCOVERY_LIMIT');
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
  const exercises = new Set<string>();
  for (const game of games) {
    const id = key(game.id);
    if (game.tenantKey !== tenantKey || !id) throw new Error('LK1_DISCOVERY_IDENTITY');
    if (seen.has(id)) throw new Error('LK1_DISCOVERY_DUPLICATE');
    seen.add(id);
    if (game.status !== 'PAID' || game.archived === true || game.settings?.isPrivate === true)
      continue;
    const startsAt = date(game.booking?.timeFromIso);
    const endsAt = date(game.booking?.timeToIso);
    const station = displayText(game.booking?.studioName);
    if (
      !startsAt ||
      !endsAt ||
      startsAt >= endsAt ||
      Date.parse(startsAt) < window.from.getTime() ||
      Date.parse(startsAt) >= window.to.getTime() ||
      !station
    )
      throw new Error('LK1_DISCOVERY_GAME_INVALID');
    const finished = Date.parse(endsAt) <= now.getTime();
    const capacity = game.metadata?.gameFormat === 'singles' ? 2 : 4;
    const participants = new Map<string, string>();
    const organizer = key(game.organizer?.id);
    const organizerName = displayText(game.organizer?.name);
    if (organizer && organizerName) participants.set(organizer, organizerName);
    for (const player of isSourceArray(game.participants) ? game.participants : []) {
      const playerKey = key(player?.id);
      const name = displayText(player?.name);
      if (playerKey && name && typeof player.status === 'string' && rosterStates.has(player.status))
        participants.set(playerKey, name);
    }
    const exerciseKeys = [
      game.booking?.vivaExerciseId,
      game.metadata?.vivaExerciseId,
      game.metadata?.exerciseId,
    ].filter((value): value is string => typeof value === 'string' && exerciseId.test(value));
    const knownExercises = new Set(exerciseKeys.map((value) => value.toLowerCase()));
    const exercise = exerciseKeys[0];
    if (knownExercises.size > 1 || (exercise && exercises.has(exercise.toLowerCase())))
      throw new Error('LK1_DISCOVERY_DUPLICATE_EXERCISE');
    if (exercise) exercises.add(exercise.toLowerCase());
    const rating = game.settings?.ratingGame === true;
    cards.push({
      card: {
        id: hash(`lk2:legacy-discovery:${tenantKey}:${id}`),
        title:
          displayText(game.metadata?.gameTitle) ?? (rating ? 'Рейтинговая игра' : 'Открытая игра'),
        startsAt,
        endsAt,
        station,
        court: displayText(game.booking?.roomName),
        kind: rating ? 'RATING' : 'FRIENDLY',
        status: finished ? 'FINISHED' : 'SCHEDULED',
        capacity,
        participants: [...participants.values()].slice(0, capacity),
        result: finished ? confirmedResult(game, resultsByGame.get(id) ?? []) : null,
      },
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
    });
  }
  return cards.sort(
    (left, right) =>
      left.card.startsAt.localeCompare(right.card.startsAt) ||
      left.card.id.localeCompare(right.card.id),
  );
}

function discoveryWindow(now: Date) {
  return {
    from: new Date(now.getTime() - 3 * dayMs),
    to: new Date(now.getTime() + 14 * dayMs),
  };
}

/** Uses a dedicated find-only principal. Snapshot sessions fence the game/result join. */
export function createLegacyDiscoverySource(
  uri: string,
  tenantKey: string,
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
      const window = discoveryWindow(now);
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
              $and: [
                { $or: [{ status: 'PAID', archived: { $ne: true } }, { status: 'CANCELLED' }] },
                {
                  $or: [
                    {
                      'booking.startTs': { $gte: window.from.getTime(), $lt: window.to.getTime() },
                    },
                    {
                      'booking.startTs': { $not: { $type: 'number' } },
                      $expr: {
                        $let: {
                          vars: {
                            start: {
                              $convert: {
                                input: '$booking.timeFromIso',
                                to: 'date',
                                onError: null,
                                onNull: null,
                              },
                            },
                          },
                          in: {
                            $and: [
                              { $gte: ['$$start', window.from] },
                              { $lt: ['$$start', window.to] },
                            ],
                          },
                        },
                      },
                    },
                  ],
                },
              ],
            },
            { session, projection: gameProjection, maxTimeMS: 5_000 },
          )
          .limit(maxGames + 1)
          .toArray();
        if (games.length > maxGames) throw new Error('LK1_DISCOVERY_LIMIT');
        const resultGameIds = games.flatMap((game) =>
          game.status === 'PAID' && game.resultStatus === 'CONFIRMED' && key(game.id)
            ? [game.id as string]
            : [],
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
                  { session, projection: resultProjection, maxTimeMS: 5_000 },
                )
                .limit(maxResults + 1)
                .toArray()
            : [];
        return projectLegacyDiscovery(games, results, tenantKey, now);
      } finally {
        await session.endSession();
      }
    },
    close: () => client.close(),
  };
}
