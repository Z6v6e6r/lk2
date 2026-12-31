import { createHash, randomUUID } from 'node:crypto';

import { missingHomeSchedule, type CupHomeEvents } from './cup-home-events.js';

import type { AppConfig } from '@phub/config';
import type {
  BookingPreferencesRepository,
  BookingScreenMappingRepository,
  GameRepository,
  LocationRepository,
  ProfileFriendshipRepository,
  ProfileSummaryRepository,
  UpcomingBookingsRepository,
} from '@phub/database';
import {
  localVivaExerciseAssociationId,
  localStationAssociationId,
  type PublicTournamentSummary,
} from '@phub/legacy-games-adapter';
import {
  isGroupTrainingCatalogActivity,
  completeTrainingDay,
  normalizeVivaExerciseRecommendationPayload,
  normalizeVivaUpcomingBookingPayload,
  vivaReadSnapshotUuid,
  type VivaExerciseRecommendation,
  type VivaExerciseRecommendationSourceAdapter,
} from '@phub/viva-adapter';
import type { FastifyInstance, FastifyReply, FastifyRequest, preHandlerHookHandler } from 'fastify';

import type { EventAvatarMedia } from '../event-avatar-media.js';
import { listPublicGameCards } from '../games/game-card-queries.js';
import { sendApiError } from '../http-errors.js';
import type { TournamentSummarySource } from '../tournaments/tournament-summary-routes.js';
import type {
  BookingScreenReadJob,
  BookingScreenReadJobStore,
} from './booking-screen-read-job-store.js';
import { listBookingRecommendations } from './booking-recommendations.js';
import type { EventCatalogSnapshotStore } from './event-catalog-snapshot-store.js';
import {
  buildGamesEventCatalog,
  gamesEventCatalogQueryHash,
  normalizeGamesEventCatalogQuery,
  type CanonicalTournamentCatalogSummary,
  type GamesEventCatalogItem,
  type GamesEventCatalogIntegrationMapping,
  type GamesEventCatalogMetadata,
} from './games-event-catalog.js';
import {
  buildTrainingEventCatalog,
  normalizeTrainingEventCatalogQuery,
  trainingCatalogKind,
  trainingEventCatalogQueryHash,
  type TrainingEventCatalogMetadata,
  type TrainingEventCatalogItem,
} from './training-event-catalog.js';

type CardReadRepository = Pick<GameRepository, 'listRecommendationCardProjections'> &
  Partial<Pick<GameRepository, 'listPublicCardProjections'>>;
export type EventCatalogItem = TrainingEventCatalogItem | GamesEventCatalogItem;
type EventCatalogMetadata = TrainingEventCatalogMetadata | GamesEventCatalogMetadata;
type ExerciseRecommendationSource = Pick<VivaExerciseRecommendationSourceAdapter, 'readDate'> &
  Partial<
    Pick<
      VivaExerciseRecommendationSourceAdapter,
      | 'readAvatarSource'
      | 'registerAvatarSource'
      | 'readTrainerAvatarSource'
      | 'registerTrainerAvatarSource'
      | 'readStationExternalId'
      | 'readExerciseExternalId'
      | 'serverManaged'
    >
  >;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const CLIENT_ASSISTED_JOB_TTL_SECONDS = 120;
const CLIENT_ASSISTED_DAYS = 7;
const CLIENT_ASSISTED_RESULT_BODY_LIMIT_BYTES = 6 * 1_024 * 1_024;
const EVENT_CATALOG_SNAPSHOT_TTL_SECONDS = 600;
const EVENT_CATALOG_TIMEZONE = 'Europe/Moscow';

function principal(
  request: FastifyRequest,
): { tenantId: string; userId: string; sessionId: string } | undefined {
  const tenantId = request.tenantId;
  const userId = request.padlHubClaims?.sub;
  const sessionId = request.padlHubClaims?.sid;
  return tenantId && userId && sessionId ? { tenantId, userId, sessionId } : undefined;
}

function limitValue(value: unknown): number | undefined {
  if (value === undefined) return 6;
  if (typeof value !== 'string' || !/^\d{1,2}$/.test(value)) return undefined;
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= 1 && parsed <= 20 ? parsed : undefined;
}

function unavailable(request: FastifyRequest, reply: FastifyReply) {
  return sendApiError(
    request,
    reply,
    503,
    'BOOKING_RECOMMENDATIONS_UNAVAILABLE',
    'Персональные рекомендации временно недоступны.',
  );
}

function moscowDate(value: Date): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Moscow',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(value);
}

function recommendationDates(now: Date): readonly string[] {
  return Array.from({ length: CLIENT_ASSISTED_DAYS }, (_, index) =>
    moscowDate(new Date(now.getTime() + index * 24 * 60 * 60 * 1_000)),
  );
}

function recommendationCalendarDates(now: Date): readonly string[] {
  // Same 15-day home calendar as the previous FOR_ME client-assisted job.
  return Array.from({ length: 15 }, (_, index) =>
    moscowDate(new Date(now.getTime() + index * 24 * 60 * 60 * 1_000)),
  );
}

function validProviderSchedulePayload(value: unknown): boolean {
  if (Array.isArray(value)) return value.length <= 500;
  if (!value || typeof value !== 'object') return false;
  const record = value as Record<string, unknown>;
  const items = Array.isArray(record.content)
    ? record.content
    : Array.isArray(record.items)
      ? record.items
      : undefined;
  return Boolean(items && items.length <= 500);
}

function exerciseAssociationIds(externalId: string): readonly string[] {
  try {
    return [externalId, localVivaExerciseAssociationId(externalId)];
  } catch {
    return [externalId];
  }
}

function snapshotVersion(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function samePrincipal(
  job: BookingScreenReadJob,
  current: { readonly tenantId: string; readonly userId: string },
): boolean {
  return (
    job.tenantId === current.tenantId &&
    job.userId === current.userId &&
    Date.parse(job.expiresAt) > Date.now()
  );
}

// Per API instance, for normalized server-managed recommendations only. Neither viewer
// delegations nor client-supplied job results may enter this cache.
class RecommendationScheduleCache {
  private readonly days = new Map<
    string,
    {
      expiresAt: number;
      items?: readonly VivaExerciseRecommendation[];
      read: Promise<readonly VivaExerciseRecommendation[]>;
    }
  >();

  read(key: string, preview: boolean, load: () => Promise<readonly VivaExerciseRecommendation[]>) {
    const cached = this.days.get(key);
    if (cached && cached.expiresAt > Date.now()) {
      return preview ? Promise.resolve(cached.items ?? []) : cached.read;
    }
    if (preview) return Promise.resolve([]);
    this.days.delete(key);
    if (this.days.size >= 32) this.days.delete(this.days.keys().next().value!);
    const read = load().then(
      (activities) => {
        const items = activities.filter((activity) => activity.kind === 'TRAINING');
        const entry = this.days.get(key);
        if (entry?.read === read) entry.items = items;
        return items;
      },
      (error: unknown) => {
        if (this.days.get(key)?.read === read) this.days.delete(key);
        throw error;
      },
    );
    this.days.set(key, { expiresAt: Date.now() + 30_000, read });
    return read;
  }
}

async function readActivities(input: {
  readonly cache: RecommendationScheduleCache;
  readonly preview: boolean;
  readonly source?: ExerciseRecommendationSource;
  readonly getAccessToken?: (input: {
    readonly tenantKey: string;
    readonly tenantId: string;
    readonly userId: string;
    readonly sessionId: string;
    readonly correlationId: string;
  }) => Promise<string>;
  readonly tenantKey: string;
  readonly tenantId: string;
  readonly userId: string;
  readonly sessionId: string;
  readonly correlationId: string;
  readonly now: Date;
  readonly dates?: readonly string[];
}): Promise<readonly VivaExerciseRecommendation[]> {
  if (!input.source) return [];
  try {
    const source = input.source;
    const serverManaged = source.serverManaged === true;
    if (serverManaged && input.tenantKey !== 'local-padel') return [];
    if (!serverManaged && (input.preview || !input.getAccessToken)) return [];
    const accessToken = serverManaged
      ? 'server-admin-schedule'
      : await input.getAccessToken!({
          tenantKey: input.tenantKey,
          tenantId: input.tenantId,
          userId: input.userId,
          sessionId: input.sessionId,
          correlationId: input.correlationId,
        });
    const pages = await Promise.allSettled(
      (input.dates ?? recommendationDates(input.now)).map((date) => {
        const load = () =>
          source.readDate({ date, accessToken, correlationId: input.correlationId });
        return serverManaged
          ? input.cache.read(`${input.tenantId}:${date}`, input.preview, load)
          : load();
      }),
    );
    return pages.flatMap((page) =>
      page.status === 'fulfilled'
        ? page.value.filter((activity) => activity.kind === 'TRAINING')
        : [],
    );
  } catch {
    return [];
  }
}

async function readTournaments(input: {
  readonly preview?: boolean;
  readonly source?: TournamentSummarySource;
  readonly dates: readonly string[];
}): Promise<{ readonly items: readonly PublicTournamentSummary[]; readonly complete: boolean }> {
  if (!input.source) return { items: [], complete: false };
  const source = input.source;
  const pages = await Promise.allSettled(
    input.dates.map((date) =>
      input.preview ? Promise.resolve(source.peekFreshDate?.(date) ?? []) : source.readDate(date),
    ),
  );
  const byId = new Map<string, PublicTournamentSummary>();
  for (const tournament of pages.flatMap((page) =>
    page.status === 'fulfilled' ? page.value : [],
  )) {
    byId.set(tournament.id, tournament);
  }
  return {
    items: [...byId.values()],
    complete: pages.every((page) => page.status === 'fulfilled'),
  };
}

async function readAllPublicGames(input: {
  readonly repository?: CardReadRepository;
  readonly photoRepository?: Pick<ProfileSummaryRepository, 'getPhotoDeliveryIds'>;
  readonly tenantId: string;
  readonly now: string;
  readonly localDates: readonly string[];
}): Promise<{
  readonly items: Awaited<ReturnType<typeof listPublicGameCards>>['items'];
  readonly complete: boolean;
}> {
  if (!input.repository?.listPublicCardProjections) return { items: [], complete: false };
  const byId = new Map<string, Awaited<ReturnType<typeof listPublicGameCards>>['items'][number]>();
  let complete = true;
  for (const localDate of input.localDates) {
    const next = new Date(`${localDate}T00:00:00.000Z`);
    next.setUTCDate(next.getUTCDate() + 1);
    let cursor: string | undefined;
    for (let page = 0; page < 20; page += 1) {
      const result = await listPublicGameCards({
        repository: input.repository as Pick<GameRepository, 'listPublicCardProjections'>,
        ...(input.photoRepository ? { photoRepository: input.photoRepository } : {}),
        tenantId: input.tenantId,
        now: input.now,
        limit: 50,
        filters: {
          availability: 'INCLUDE_FULL',
          startsFrom: `${localDate}T00:00:00+03:00`,
          startsTo: `${next.toISOString().slice(0, 10)}T00:00:00+03:00`,
        },
        ...(cursor ? { cursor } : {}),
      });
      for (const item of result.items) byId.set(item.id, item);
      if (!result.nextCursor) break;
      cursor = result.nextCursor;
      if (page === 19) complete = false;
    }
  }
  return { items: [...byId.values()], complete };
}

type TournamentStations = ReadonlyMap<
  string,
  { stationId: string; slug: string; studioName: string; timeZone: string }
>;

// Reuse the approved LK1 studio identity only for the public tournament directory.
// Never match by label alone, import mappings, or infer permission to join.
export function tournamentStationBindings(
  config: Pick<
    AppConfig,
    | 'LK1_DISCOVERY_ENABLED'
    | 'LK1_DISCOVERY_TARGET_TENANT'
    | 'LK1_DISCOVERY_NODE_RED_APPROVALS'
    | 'LK1_DISCOVERY_STATIONS'
  >,
): TournamentStations {
  const approvals = config.LK1_DISCOVERY_NODE_RED_APPROVALS;
  const map = config.LK1_DISCOVERY_STATIONS;
  if (
    !config.LK1_DISCOVERY_ENABLED ||
    config.LK1_DISCOVERY_TARGET_TENANT !== 'local-padel' ||
    !map ||
    !approvals ||
    Array.isArray(approvals) ||
    approvals.mode !== 'MAPPED_PUBLIC'
  )
    return new Map();
  return new Map(
    approvals.studios.flatMap(({ studioId, studioName, slug }) => {
      const station = Object.hasOwn(map, studioId) ? map[studioId] : undefined;
      return station && station.stationId !== studioId.toLowerCase()
        ? [[localStationAssociationId(studioId), { ...station, studioName, slug }] as const]
        : [];
    }),
  );
}

async function canonicalTournaments(input: {
  readonly approved?: TournamentStations;
  readonly tenantId: string;
  readonly tournaments: readonly PublicTournamentSummary[];
  readonly source?: TournamentSummarySource;
  readonly mappingRepository?: BookingScreenMappingRepository;
  readonly locationRepository?: Pick<LocationRepository, 'getPublished'>;
}): Promise<{
  readonly items: readonly CanonicalTournamentCatalogSummary[];
  readonly complete: boolean;
  readonly gameAssociations: readonly { readonly tournamentId: string; readonly gameId: string }[];
}> {
  if (
    !input.source?.readStationExternalId ||
    !input.mappingRepository ||
    !input.locationRepository
  ) {
    return { items: [], complete: input.tournaments.length === 0, gameAssociations: [] };
  }
  const sourceRows = input.tournaments.flatMap((tournament) => {
    const externalId = input.source?.readStationExternalId?.(tournament.id);
    const exerciseExternalId = input.source?.readExerciseExternalId?.(tournament.id);
    return externalId ? [{ tournament, externalId, exerciseExternalId }] : [];
  });
  const mappings = await input.mappingRepository.resolve({
    tenantId: input.tenantId,
    bookingExternalIds: [],
    exerciseAssociationIds: sourceRows.flatMap((row) =>
      row.exerciseExternalId ? exerciseAssociationIds(row.exerciseExternalId) : [],
    ),
    stationExternalIds: sourceRows.map((row) => row.externalId),
  });
  const stationIds = new Map(mappings.stations.map((row) => [row.externalId, row.stationId]));
  const gameIds = new Map(mappings.games.map((row) => [row.associationId, row.gameId]));
  for (const { externalId } of sourceRows) {
    const binding = input.approved?.get(externalId);
    if (binding && !stationIds.has(externalId)) stationIds.set(externalId, binding.stationId);
  }
  const canonicalStationIds = [...new Set(stationIds.values())];
  const locations = new Map(
    (
      await Promise.all(
        canonicalStationIds.map((stationId) =>
          input.locationRepository!.getPublished(input.tenantId, stationId),
        ),
      )
    ).flatMap((location) => (location ? [[location.id, location] as const] : [])),
  );
  const items = sourceRows.flatMap(({ tournament, externalId }) => {
    const location = locations.get(stationIds.get(externalId) ?? '');
    const binding = input.approved?.get(externalId);
    if (
      binding &&
      (location?.id !== binding.stationId ||
        location.publicationStatus !== 'PUBLISHED' ||
        location.slug !== binding.slug ||
        location.timezone !== binding.timeZone ||
        tournament.venue !== binding.studioName ||
        input.source?.readStationExternalId?.(tournament.id, binding.studioName) !== externalId)
    )
      return [];
    return location
      ? [
          {
            ...tournament,
            station: {
              id: location.id,
              name: location.shortTitle ?? location.title,
              shortAddress: location.address,
            },
          },
        ]
      : [];
  });
  const gameAssociations = sourceRows.flatMap(({ tournament, exerciseExternalId }) => {
    const gameId = exerciseExternalId
      ? exerciseAssociationIds(exerciseExternalId)
          .map((associationId) => gameIds.get(associationId))
          .find((value): value is string => Boolean(value))
      : undefined;
    return gameId ? [{ tournamentId: tournament.id, gameId }] : [];
  });
  return { items, complete: items.length === input.tournaments.length, gameAssociations };
}

function completedScheduleDates(
  job: BookingScreenReadJob,
  results: readonly { readonly commandId: string; readonly kind: string }[],
): readonly string[] {
  const completedCommandIds = new Set(
    results.filter((result) => result.kind === 'schedule').map((result) => result.commandId),
  );
  const days = new Map<string, boolean>();
  for (const command of job.commands) {
    if (command.operation === 'schedule.read')
      days.set(
        command.date,
        days.get(command.date) !== false && completedCommandIds.has(command.commandId),
      );
  }
  return [...days].flatMap(([date, complete]) => (complete ? [date] : []));
}

async function recommendationStationIds(input: {
  readonly tenantId: string;
  readonly activities: readonly VivaExerciseRecommendation[];
  readonly tournaments: readonly PublicTournamentSummary[];
  readonly homeStations?: ReadonlyMap<string, string>;
  readonly exerciseSource?: ExerciseRecommendationSource;
  readonly tournamentSource?: TournamentSummarySource;
  readonly mappingRepository?: BookingScreenMappingRepository;
  readonly onError?: () => void;
}): Promise<ReadonlyMap<string, string>> {
  if (!input.mappingRepository) return new Map();
  const rows = [
    ...input.activities.flatMap((activity) => {
      const externalId = input.homeStations
        ? input.homeStations.get(activity.id)
        : input.exerciseSource?.readStationExternalId?.(activity.id);
      return externalId ? [{ eventId: activity.id, externalId }] : [];
    }),
    ...input.tournaments.flatMap((tournament) => {
      const externalId = input.homeStations
        ? input.homeStations.get(tournament.id)
        : input.tournamentSource?.readStationExternalId?.(tournament.id);
      return externalId ? [{ eventId: tournament.id, externalId }] : [];
    }),
  ];
  if (!rows.length) return new Map();
  const mappings = await input.mappingRepository
    .resolve({
      tenantId: input.tenantId,
      bookingExternalIds: [],
      exerciseAssociationIds: [],
      stationExternalIds: [...new Set(rows.map((row) => row.externalId))],
    })
    .catch(() => {
      input.onError?.();
      return { bookings: [], games: [], stations: [] };
    });
  const stations = new Map(mappings.stations.map((row) => [row.externalId, row.stationId]));
  return new Map(
    rows.flatMap((row) => {
      const stationId = stations.get(row.externalId);
      return stationId ? [[row.eventId, stationId] as const] : [];
    }),
  );
}

function activityHostAvatarUrl(tenantKey: string, activityId: string): string {
  return `/public/api/v1/${encodeURIComponent(tenantKey)}/booking-activities/${encodeURIComponent(activityId)}/host-avatar`;
}

function withHostAvatarUrls(
  activities: readonly VivaExerciseRecommendation[],
  source: ExerciseRecommendationSource | undefined,
  tenantKey: string,
): readonly VivaExerciseRecommendation[] {
  if (!source?.readAvatarSource && !source?.readTrainerAvatarSource) return activities;
  return activities.map((activity) =>
    activity.host &&
    (source.readTrainerAvatarSource?.(activity.id) || source.readAvatarSource?.(activity.id))
      ? {
          ...activity,
          host: {
            ...activity.host,
            avatarUrl: activityHostAvatarUrl(tenantKey, activity.id),
          },
        }
      : activity,
  );
}

function withTournamentOrganizerAvatarUrls(
  tournaments: readonly PublicTournamentSummary[],
  source: TournamentSummarySource | undefined,
  tenantKey: string,
): readonly PublicTournamentSummary[] {
  if (!source?.readAvatarSource && !source?.readTrainerAvatarSource) return tournaments;
  return tournaments.map((tournament) =>
    tournament.organizer &&
    (source.readTrainerAvatarSource?.(tournament.id) || source.readAvatarSource?.(tournament.id))
      ? {
          ...tournament,
          organizer: {
            ...tournament.organizer,
            avatarUrl: `/public/api/v1/${encodeURIComponent(tenantKey)}/tournaments/${encodeURIComponent(tournament.id)}/organizer-avatar`,
          },
        }
      : tournament,
  );
}

export function registerBookingRecommendationRoutes(
  app: FastifyInstance,
  options: {
    readonly homeEvents?: Pick<CupHomeEvents, 'read'>;
    readonly tournamentStations?: TournamentStations;
    readonly getTrainingRoutingRevision?: (
      tenantId: string,
      userId: string,
      tenantKey: string,
    ) => Promise<string | undefined>;
    readonly gameRepository?: CardReadRepository;
    readonly photoRepository?: Pick<ProfileSummaryRepository, 'getPhotoDeliveryIds'>;
    readonly preferencesRepository?: BookingPreferencesRepository;
    readonly friendshipRepository?: Pick<ProfileFriendshipRepository, 'list'>;
    readonly exerciseSource?: ExerciseRecommendationSource;
    readonly tournamentSource?: TournamentSummarySource;
    readonly clientAssistedJobStore?: BookingScreenReadJobStore;
    readonly eventCatalogSnapshotStore?: EventCatalogSnapshotStore<EventCatalogItem>;
    readonly bookingScreenMappingRepository?: BookingScreenMappingRepository;
    readonly upcomingBookingsRepository?: UpcomingBookingsRepository;
    readonly locationRepository?: Pick<
      LocationRepository,
      'getPublished' | 'readRecommendationPhotos'
    >;
    readonly getExerciseAccessToken?: (input: {
      readonly tenantKey: string;
      readonly tenantId: string;
      readonly userId: string;
      readonly sessionId: string;
      readonly correlationId: string;
    }) => Promise<string>;
    readonly avatarMedia?: EventAvatarMedia;
    readonly publicTenantHandlers: readonly preHandlerHookHandler[];
    readonly authenticatedTenantHandlers: readonly preHandlerHookHandler[];
  },
): void {
  const scheduleCache = new RecommendationScheduleCache();
  async function directoryBinding(
    request: FastifyRequest,
    current: NonNullable<ReturnType<typeof principal>>,
  ) {
    const { tenantKey } = request.params as { tenantKey: string };
    if (tenantKey !== 'local-padel' || request.headers['x-app-platform'] !== 'web')
      return undefined;
    const revision = await options.getTrainingRoutingRevision?.(
      current.tenantId,
      current.userId,
      tenantKey,
    );
    return revision
      ? snapshotVersion([
          'TRAININGS',
          current.tenantId,
          current.userId,
          current.sessionId,
          revision,
        ])
      : undefined;
  }
  async function canReadJob(
    request: FastifyRequest,
    job: BookingScreenReadJob,
    current: NonNullable<ReturnType<typeof principal>>,
  ) {
    if (!samePrincipal(job, current)) return false;
    if (!job.commands.some((c) => c.operation === 'schedule.read' && c.directoryRegion))
      return true;
    return Boolean(
      job.directoryBinding && job.directoryBinding === (await directoryBinding(request, current)),
    );
  }
  app.post(
    '/user/api/v1/:tenantKey/booking-screen-read-jobs',
    { preHandler: [...options.authenticatedTenantHandlers] },
    async (request, reply) => {
      reply.header('Cache-Control', 'private, no-store');
      const current = principal(request);
      if (!current) {
        return sendApiError(request, reply, 401, 'AUTH_REQUIRED', 'Требуется авторизация.');
      }
      const body = request.body as Record<string, unknown> | undefined;
      const now = new Date();
      const localDate = body?.localDate;
      const validLocalDate =
        typeof localDate === 'string' && recommendationCalendarDates(now).includes(localDate);
      const catalogQuery =
        body?.screen === 'EVENT_CATALOG'
          ? (normalizeTrainingEventCatalogQuery(body.query) ??
            normalizeGamesEventCatalogQuery(body.query))
          : undefined;
      const today = moscowDate(now);
      const last = moscowDate(new Date(now.getTime() + 363 * 86_400_000));
      const regional =
        body?.trainingDirectoryVersion === 2 &&
        catalogQuery?.surface === 'TRAININGS' &&
        catalogQuery.localDates.length <= 7 &&
        catalogQuery.localDates.every(
          (date) =>
            date >= today &&
            date <= last &&
            Number.isFinite(Date.parse(date)) &&
            new Date(date).toISOString().slice(0, 10) === date,
        ) &&
        (request.params as { tenantKey: string }).tenantKey === 'local-padel';
      const legacyScreen =
        body?.screen === 'FOR_ME' ||
        body?.screen === 'GROUP_TRAININGS' ||
        body?.screen === 'MY_BOOKINGS';
      if (
        !body ||
        (legacyScreen &&
          (Object.keys(body).some((key) => key !== 'screen' && key !== 'localDate') ||
            (localDate !== undefined && (body.screen !== 'FOR_ME' || !validLocalDate)))) ||
        (!legacyScreen &&
          (body.screen !== 'EVENT_CATALOG' ||
            Object.keys(body).length !== (regional ? 3 : 2) ||
            !catalogQuery))
      ) {
        return sendApiError(
          request,
          reply,
          400,
          'BOOKING_SCREEN_READ_JOB_INVALID',
          'Некорректный запрос экрана записей.',
        );
      }
      if (!options.clientAssistedJobStore) return unavailable(request, reply);

      const binding = regional ? await directoryBinding(request, current) : undefined;
      if (regional && !binding) return unavailable(request, reply);
      const jobId = randomUUID();
      const screen = body.screen as BookingScreenReadJob['screen'];
      const job: BookingScreenReadJob = {
        jobId,
        screen,
        tenantId: current.tenantId,
        userId: current.userId,
        createdAt: now.toISOString(),
        expiresAt: new Date(now.getTime() + CLIENT_ASSISTED_JOB_TTL_SECONDS * 1_000).toISOString(),
        ...(binding ? { directoryBinding: binding } : {}),
        ...(catalogQuery ? { catalogQuery } : {}),
        ...(validLocalDate ? { localDate: localDate } : {}),
        commands:
          screen !== 'MY_BOOKINGS'
            ? (catalogQuery &&
              catalogQuery.surface === 'GAMES' &&
              !catalogQuery.kinds.includes('COACH_GAME')
                ? []
                : (catalogQuery?.localDates ??
                  (validLocalDate ? [localDate] : recommendationDates(now)))
              ).flatMap((date) => {
                const command = {
                  commandId: randomUUID(),
                  operation: 'schedule.read' as const,
                  date,
                };
                return regional
                  ? [
                      { ...command, directoryRegion: 'default' as const },
                      { ...command, commandId: randomUUID(), directoryRegion: 'spb' as const },
                    ]
                  : [command];
              })
            : [
                {
                  commandId: randomUUID(),
                  operation: 'bookings.read',
                  detailsOperation: 'bookings.details.read',
                  page: 0,
                  size: 50,
                },
              ],
      };
      if (!(await options.clientAssistedJobStore.create(job, CLIENT_ASSISTED_JOB_TTL_SECONDS))) {
        return unavailable(request, reply);
      }
      return {
        jobId: job.jobId,
        screen: job.screen,
        expiresAt: job.expiresAt,
        commands: job.commands,
        concurrency: job.screen === 'MY_BOOKINGS' ? 1 : 3,
      };
    },
  );

  app.post(
    '/user/api/v1/:tenantKey/booking-screen-read-jobs/:jobId/results/:commandId',
    {
      preHandler: [...options.authenticatedTenantHandlers],
      bodyLimit: CLIENT_ASSISTED_RESULT_BODY_LIMIT_BYTES,
    },
    async (request, reply) => {
      reply.header('Cache-Control', 'private, no-store');
      const current = principal(request);
      if (!current) {
        return sendApiError(request, reply, 401, 'AUTH_REQUIRED', 'Требуется авторизация.');
      }
      const { jobId, commandId } = request.params as {
        readonly jobId?: string;
        readonly commandId?: string;
      };
      if (
        !jobId ||
        !commandId ||
        !UUID_PATTERN.test(jobId) ||
        !UUID_PATTERN.test(commandId) ||
        !options.clientAssistedJobStore
      ) {
        return sendApiError(
          request,
          reply,
          404,
          'BOOKING_SCREEN_READ_JOB_NOT_FOUND',
          'Задание чтения не найдено.',
        );
      }
      const job = await options.clientAssistedJobStore.get(jobId);
      const command = job?.commands.find((item) => item.commandId === commandId);
      if (!job || !command || !(await canReadJob(request, job, current))) {
        return sendApiError(
          request,
          reply,
          404,
          'BOOKING_SCREEN_READ_JOB_NOT_FOUND',
          'Задание чтения не найдено.',
        );
      }
      const body = request.body as Record<string, unknown> | undefined;
      if (
        !body ||
        Object.keys(body).length !== 1 ||
        (command.operation === 'schedule.read'
          ? !validProviderSchedulePayload(body.payload)
          : typeof body.payload !== 'object' ||
            body.payload === null ||
            Array.isArray(body.payload))
      ) {
        return sendApiError(
          request,
          reply,
          400,
          'BOOKING_SCREEN_READ_RESULT_INVALID',
          'Некорректный результат чтения.',
        );
      }
      let result:
        | {
            readonly kind: 'schedule';
            readonly activities: readonly VivaExerciseRecommendation[];
            readonly stationAssociations?: readonly {
              readonly activityId: string;
              readonly stationId: string;
            }[];
            readonly gameAssociations?: readonly {
              readonly activityId: string;
              readonly gameId: string;
            }[];
          }
        | {
            readonly kind: 'upcoming';
            readonly bookings: readonly {
              readonly id: string;
              readonly kind: 'game' | 'training' | 'tournament';
              readonly title: string;
              readonly startsAt: string;
              readonly endsAt?: string;
              readonly venue: string;
              readonly status: 'confirmed' | 'waitlist' | 'payment_required';
              readonly route: string;
            }[];
          };
      try {
        if (
          command.operation === 'schedule.read' &&
          command.directoryRegion &&
          job.catalogQuery?.surface === 'TRAININGS'
        ) {
          // Browser observations are display-only. Never populate shared avatar or association caches.
          const payload = completeTrainingDay(body.payload, command.date, true);
          result = {
            kind: 'schedule',
            activities: normalizeVivaExerciseRecommendationPayload(payload),
          };
        } else if (command.operation === 'schedule.read') {
          const exerciseExternalIds = new Map<string, string>();
          const stationExternalIds = new Map<string, string>();
          const activities = normalizeVivaExerciseRecommendationPayload(body.payload, {
            onAvatarSource: (activityId, sourceUrl) =>
              options.exerciseSource?.registerAvatarSource?.(activityId, sourceUrl),
            onTrainerAvatarSource: (activityId, source) =>
              options.exerciseSource?.registerTrainerAvatarSource?.(activityId, source),
            onExerciseExternalId: (activityId, externalId) =>
              exerciseExternalIds.set(activityId, externalId),
            onStationExternalId: (activityId, externalId) =>
              stationExternalIds.set(activityId, externalId),
          }).filter(
            (activity) =>
              activity.kind === 'TRAINING' &&
              moscowDate(new Date(activity.startsAt)) === command.date,
          );
          const mappings = options.bookingScreenMappingRepository
            ? await options.bookingScreenMappingRepository.resolve({
                tenantId: current.tenantId,
                bookingExternalIds: [],
                exerciseAssociationIds: [...exerciseExternalIds.values()].flatMap(
                  exerciseAssociationIds,
                ),
                stationExternalIds: [...new Set(stationExternalIds.values())],
              })
            : { bookings: [], games: [], stations: [] };
          const gamesByAssociation = new Map(
            mappings.games.map((mapping) => [mapping.associationId, mapping.gameId]),
          );
          const stationsByExternalId = new Map(
            mappings.stations.map((mapping) => [mapping.externalId, mapping.stationId]),
          );
          result = {
            kind: 'schedule',
            activities,
            stationAssociations: activities.flatMap((activity) => {
              const externalId = stationExternalIds.get(activity.id);
              const stationId = externalId ? stationsByExternalId.get(externalId) : undefined;
              return stationId ? [{ activityId: activity.id, stationId }] : [];
            }),
            gameAssociations: activities.flatMap((activity) => {
              const externalId = exerciseExternalIds.get(activity.id);
              const gameId = externalId
                ? exerciseAssociationIds(externalId)
                    .map((associationId) => gamesByAssociation.get(associationId))
                    .find((value): value is string => Boolean(value))
                : undefined;
              return gameId ? [{ activityId: activity.id, gameId }] : [];
            }),
          };
        } else {
          const sources = normalizeVivaUpcomingBookingPayload(body.payload);
          const mappings = options.bookingScreenMappingRepository
            ? await options.bookingScreenMappingRepository.resolve({
                tenantId: current.tenantId,
                bookingExternalIds: sources.map((item) => item.bookingRef),
                exerciseAssociationIds: sources.flatMap((item) =>
                  item.exerciseRef ? exerciseAssociationIds(item.exerciseRef) : [],
                ),
              })
            : { bookings: [], games: [], stations: [] };
          const bookingIds = new Map(
            mappings.bookings.map((item) => [item.externalId, item.bookingId]),
          );
          const gameIds = new Map(mappings.games.map((item) => [item.associationId, item.gameId]));
          result = {
            kind: 'upcoming',
            bookings: sources.map((item) => {
              const gameId = item.exerciseRef
                ? exerciseAssociationIds(item.exerciseRef)
                    .map((associationId) => gameIds.get(associationId))
                    .find((value): value is string => Boolean(value))
                : undefined;
              const bookingId =
                bookingIds.get(item.bookingRef) ?? vivaReadSnapshotUuid('booking', item.bookingRef);
              const activityId = item.exerciseRef
                ? vivaReadSnapshotUuid('exercise', item.exerciseRef)
                : bookingId;
              const kind = gameId
                ? ('game' as const)
                : item.kind === 'TOURNAMENT'
                  ? ('tournament' as const)
                  : item.kind === 'GAME'
                    ? ('game' as const)
                    : ('training' as const);
              return {
                id: bookingId,
                ...(gameId ? { gameId } : {}),
                kind,
                title: item.title,
                startsAt: item.startsAt,
                ...(item.endsAt ? { endsAt: item.endsAt } : {}),
                venue: item.venue,
                status: item.status,
                route: gameId
                  ? `/games/${gameId}`
                  : kind === 'tournament'
                    ? `/tournaments?event=${activityId}`
                    : kind === 'game'
                      ? `/games?event=${activityId}`
                      : `/trainings?event=${activityId}`,
              };
            }),
          };
        }
      } catch {
        return sendApiError(
          request,
          reply,
          400,
          'BOOKING_SCREEN_READ_RESULT_INVALID',
          'Некорректный результат чтения.',
        );
      }
      const ttlSeconds = Math.max(1, Math.ceil((Date.parse(job.expiresAt) - Date.now()) / 1_000));
      const status = await options.clientAssistedJobStore.putResult(
        jobId,
        {
          commandId,
          ...result,
          acceptedAt: new Date().toISOString(),
        },
        ttlSeconds,
      );
      return reply.status(status === 'accepted' ? 202 : 200).send({
        accepted: true,
        replayed: status === 'replayed',
        itemCount: result.kind === 'schedule' ? result.activities.length : result.bookings.length,
      });
    },
  );

  app.post(
    '/user/api/v1/:tenantKey/booking-screen-read-jobs/:jobId/complete',
    { preHandler: [...options.authenticatedTenantHandlers] },
    async (request, reply) => {
      reply.header('Cache-Control', 'private, no-store');
      const current = principal(request);
      if (!current) {
        return sendApiError(request, reply, 401, 'AUTH_REQUIRED', 'Требуется авторизация.');
      }
      const { jobId } = request.params as { readonly jobId?: string };
      const body = request.body as Record<string, unknown> | undefined;
      const limit = body?.limit;
      const phase = body?.phase;
      if (
        !jobId ||
        !UUID_PATTERN.test(jobId) ||
        !body ||
        Object.keys(body).some((key) => key !== 'limit' && key !== 'phase') ||
        (phase !== undefined &&
          phase !== 'HOME_INITIAL' &&
          phase !== 'HOME_TOURNAMENTS' &&
          phase !== 'FULL') ||
        typeof limit !== 'number' ||
        !Number.isInteger(limit) ||
        limit < 1 ||
        limit > 500 ||
        !options.clientAssistedJobStore
      ) {
        return sendApiError(
          request,
          reply,
          400,
          'BOOKING_SCREEN_READ_JOB_INVALID',
          'Некорректное завершение чтения.',
        );
      }
      const job = await options.clientAssistedJobStore.get(jobId);
      if (!job || !(await canReadJob(request, job, current))) {
        return sendApiError(
          request,
          reply,
          404,
          'BOOKING_SCREEN_READ_JOB_NOT_FOUND',
          'Задание чтения не найдено.',
        );
      }
      if (
        job.screen === 'EVENT_CATALOG' &&
        (phase !== undefined || !job.catalogQuery || limit !== job.catalogQuery.limit)
      ) {
        return sendApiError(
          request,
          reply,
          400,
          'BOOKING_SCREEN_READ_JOB_INVALID',
          'Размер страницы каталога не совпадает с исходным запросом.',
        );
      }
      if (job.screen !== 'FOR_ME' && phase !== undefined) {
        return sendApiError(
          request,
          reply,
          400,
          'BOOKING_SCREEN_READ_JOB_INVALID',
          'Некорректное завершение чтения.',
        );
      }
      if (job.screen === 'FOR_ME' && limit > 20) {
        return sendApiError(
          request,
          reply,
          400,
          'BOOKING_SCREEN_READ_JOB_INVALID',
          'Некорректное завершение чтения.',
        );
      }
      if (job.screen === 'MY_BOOKINGS' && limit > 50) {
        return sendApiError(
          request,
          reply,
          400,
          'BOOKING_SCREEN_READ_JOB_INVALID',
          'Некорректное завершение чтения.',
        );
      }
      let results = await options.clientAssistedJobStore.getResults(
        job.jobId,
        job.commands.map((command) => command.commandId),
      );
      if (job.screen === 'EVENT_CATALOG') {
        if (!job.catalogQuery || !options.eventCatalogSnapshotStore || limit > 50) {
          return unavailable(request, reply);
        }
        const generatedAt = new Date();
        const tenantKey = (request.params as { tenantKey: string }).tenantKey;
        const serverScheduleSource = options.exerciseSource;
        if (
          job.catalogQuery.surface === 'GAMES' &&
          results.length === 0 &&
          serverScheduleSource?.serverManaged === true &&
          tenantKey === 'local-padel'
        ) {
          const serverScheduleResults = await Promise.all(
            job.commands.flatMap((command) => {
              if (command.operation !== 'schedule.read') return [];
              return [
                (async () => {
                  try {
                    const activities = await serverScheduleSource.readDate({
                      date: command.date,
                      accessToken: 'server-admin-schedule',
                      correlationId: request.id,
                    });
                    return {
                      commandId: command.commandId,
                      kind: 'schedule' as const,
                      activities: activities.filter(
                        (activity) =>
                          activity.kind === 'TRAINING' &&
                          moscowDate(new Date(activity.startsAt)) === command.date,
                      ),
                      acceptedAt: new Date().toISOString(),
                    };
                  } catch {
                    return undefined;
                  }
                })(),
              ];
            }),
          );
          const completedServerScheduleResults = serverScheduleResults.filter(
            (result): result is NonNullable<typeof result> => result !== undefined,
          );
          const exerciseAssociationIdsFromSource = completedServerScheduleResults.flatMap(
            (result) =>
              result.activities.flatMap((activity) => {
                const externalId = serverScheduleSource.readExerciseExternalId?.(activity.id);
                return externalId ? exerciseAssociationIds(externalId) : [];
              }),
          );
          const serverMappings =
            options.bookingScreenMappingRepository && exerciseAssociationIdsFromSource.length > 0
              ? await options.bookingScreenMappingRepository.resolve({
                  tenantId: current.tenantId,
                  bookingExternalIds: [],
                  exerciseAssociationIds: exerciseAssociationIdsFromSource,
                  stationExternalIds: [],
                })
              : { games: [] };
          const serverGamesByAssociation = new Map(
            serverMappings.games.map((mapping) => [mapping.associationId, mapping.gameId]),
          );
          const enrichedServerScheduleResults = completedServerScheduleResults.map((result) => ({
            ...result,
            gameAssociations: result.activities.flatMap((activity) => {
              const externalId = serverScheduleSource.readExerciseExternalId?.(activity.id);
              const gameId = externalId
                ? exerciseAssociationIds(externalId)
                    .map((associationId) => serverGamesByAssociation.get(associationId))
                    .find((value): value is string => Boolean(value))
                : undefined;
              return gameId ? [{ activityId: activity.id, gameId }] : [];
            }),
          }));
          results = [...results, ...enrichedServerScheduleResults];
        }
        let catalog: {
          readonly state: 'READY' | 'PARTIAL';
          readonly items: readonly EventCatalogItem[];
          readonly metadata: EventCatalogMetadata;
        };
        let queryHash: string;
        const directory =
          job.catalogQuery.surface === 'TRAININGS' &&
          job.commands.length > 0 &&
          job.commands.every(
            (command) => command.operation === 'schedule.read' && command.directoryRegion,
          );
        if (job.catalogQuery.surface === 'TRAININGS') {
          const activities = results.flatMap((result) =>
            result.kind === 'schedule' ? result.activities : [],
          );
          const trainingCatalog = buildTrainingEventCatalog({
            fromCompleteTrainingDates: directory,
            activities: directory
              ? activities
              : withHostAvatarUrls(activities, options.exerciseSource, tenantKey),
            query: job.catalogQuery,
            completedDates: completedScheduleDates(job, results),
            timezone: EVENT_CATALOG_TIMEZONE,
          });
          catalog = {
            ...trainingCatalog,
            items: trainingCatalog.items.map((activity) => ({
              kind: trainingCatalogKind(activity),
              activity,
            })),
          };
          queryHash = trainingEventCatalogQueryHash(job.catalogQuery);
        } else {
          const selectedKinds = new Set(job.catalogQuery.kinds);
          const gameRead = selectedKinds.has('GAME')
            ? await readAllPublicGames({
                ...(options.gameRepository ? { repository: options.gameRepository } : {}),
                ...(options.photoRepository ? { photoRepository: options.photoRepository } : {}),
                tenantId: current.tenantId,
                now: generatedAt.toISOString(),
                localDates: job.catalogQuery.localDates,
              }).catch(() => ({ items: [], complete: false }) as const)
            : { items: [], complete: true };
          const tournamentRead = selectedKinds.has('TOURNAMENT')
            ? await readTournaments({
                ...(options.tournamentSource ? { source: options.tournamentSource } : {}),
                dates: job.catalogQuery.localDates,
              })
            : { items: [], complete: true };
          const mappedDirectory =
            tenantKey === 'local-padel' && options.tournamentStations?.size
              ? options.tournamentStations
              : undefined;
          const canonicalTournamentRead = selectedKinds.has('TOURNAMENT')
            ? await canonicalTournaments({
                ...(mappedDirectory ? { approved: mappedDirectory } : {}),
                tenantId: current.tenantId,
                tournaments: withTournamentOrganizerAvatarUrls(
                  mappedDirectory
                    ? tournamentRead.items.filter((item) => Date.parse(item.startsAt) > Date.now())
                    : tournamentRead.items,
                  options.tournamentSource,
                  tenantKey,
                ),
                ...(options.tournamentSource ? { source: options.tournamentSource } : {}),
                ...(options.bookingScreenMappingRepository
                  ? { mappingRepository: options.bookingScreenMappingRepository }
                  : {}),
                ...(options.locationRepository
                  ? { locationRepository: options.locationRepository }
                  : {}),
              }).catch(() => ({ items: [], complete: false, gameAssociations: [] }) as const)
            : { items: [], complete: true, gameAssociations: [] };
          const coachItems = withHostAvatarUrls(
            results.flatMap((result) => (result.kind === 'schedule' ? result.activities : [])),
            options.exerciseSource,
            tenantKey,
          ).flatMap((activity) =>
            trainingCatalogKind(activity) === 'COACH_GAME'
              ? [{ kind: 'COACH_GAME' as const, activity }]
              : [],
          );
          const integrationMappings: GamesEventCatalogIntegrationMapping[] = [
            ...results.flatMap((result) =>
              result.kind === 'schedule'
                ? (result.gameAssociations ?? []).map((association) => ({
                    sourceKind: 'COACH_GAME' as const,
                    sourceId: association.activityId,
                    gameId: association.gameId,
                  }))
                : [],
            ),
            ...canonicalTournamentRead.gameAssociations.map((association) => ({
              sourceKind: 'TOURNAMENT' as const,
              sourceId: association.tournamentId,
              gameId: association.gameId,
            })),
          ];
          catalog = buildGamesEventCatalog({
            games: gameRead.items,
            coachGames: coachItems,
            tournaments: canonicalTournamentRead.items,
            integrationMappings,
            query: job.catalogQuery,
            localGamesComplete: gameRead.complete,
            completedScheduleDates: completedScheduleDates(job, results),
            tournamentsComplete: tournamentRead.complete && canonicalTournamentRead.complete,
            timezone: EVENT_CATALOG_TIMEZONE,
          });
          queryHash = gamesEventCatalogQueryHash(job.catalogQuery);
        }
        const catalogItems = catalog.items;
        const version = snapshotVersion({
          query: job.catalogQuery,
          items: catalogItems,
          metadata: catalog.metadata,
        });
        const snapshotId = randomUUID();
        const staleAt = new Date(
          generatedAt.getTime() + EVENT_CATALOG_SNAPSHOT_TTL_SECONDS * 1_000,
        ).toISOString();
        const created = await options.eventCatalogSnapshotStore.create(
          {
            snapshotId,
            tenantId: current.tenantId,
            userId: current.userId,
            queryHash,
            version,
            generatedAt: generatedAt.toISOString(),
            staleAt,
            state: catalog.state,
            items: catalogItems,
            // Internal marker only. Existing catalogs retain their sliding cursor lifetime.
            metadata: directory
              ? {
                  ...catalog.metadata,
                  trainingDirectoryVersion: 2,
                  directoryBinding: job.directoryBinding,
                }
              : catalog.metadata,
          },
          EVENT_CATALOG_SNAPSHOT_TTL_SECONDS,
        );
        if (!created) return unavailable(request, reply);
        const firstPage = await options.eventCatalogSnapshotStore.firstPage({
          snapshotId,
          tenantId: current.tenantId,
          userId: current.userId,
          queryHash,
          limit,
          ttlSeconds: EVENT_CATALOG_SNAPSHOT_TTL_SECONDS,
        });
        if (firstPage.outcome !== 'PAGE') return unavailable(request, reply);
        const metadata = firstPage.page.metadata as EventCatalogMetadata;
        return {
          screen: job.screen,
          state: catalog.state,
          completedCommands: results.length,
          totalCommands: job.commands.length,
          catalog: {
            state: firstPage.page.state,
            snapshotVersion: firstPage.page.snapshotVersion,
            generatedAt: firstPage.page.generatedAt,
            staleAt: firstPage.page.staleAt,
            items: firstPage.page.items,
            nextCursor: firstPage.page.nextCursor,
            totalMatched: metadata.totalMatched,
            facets: metadata.facets,
            sourceStatus: metadata.sourceStatus,
          },
        };
      }
      if (job.screen === 'MY_BOOKINGS') {
        const generatedAt = new Date();
        const items = results
          .flatMap((result) => (result.kind === 'upcoming' ? result.bookings : []))
          .sort(
            (left, right) =>
              left.startsAt.localeCompare(right.startsAt) || left.id.localeCompare(right.id),
          )
          .slice(0, limit);
        const ready = results.length === job.commands.length;
        const generatedProjection = {
          version: snapshotVersion(items),
          generatedAt: generatedAt.toISOString(),
          staleAt: new Date(generatedAt.getTime() + 60_000).toISOString(),
          items,
        };
        const storedProjection =
          ready && options.upcomingBookingsRepository
            ? await options.upcomingBookingsRepository.replace({
                tenantId: current.tenantId,
                userId: current.userId,
                ...generatedProjection,
              })
            : !ready && options.upcomingBookingsRepository
              ? await options.upcomingBookingsRepository.get(current.tenantId, current.userId)
              : undefined;
        return {
          screen: job.screen,
          state: ready ? 'READY' : 'PARTIAL',
          completedCommands: results.length,
          totalCommands: job.commands.length,
          bookings: storedProjection
            ? {
                version: storedProjection.version,
                generatedAt: storedProjection.generatedAt,
                staleAt: storedProjection.staleAt,
                items: storedProjection.items,
              }
            : {
                ...generatedProjection,
                staleAt: ready ? generatedProjection.staleAt : generatedProjection.generatedAt,
              },
        };
      }
      if (job.screen === 'GROUP_TRAININGS') {
        const generatedAt = new Date();
        const tenantKey = (request.params as { tenantKey: string }).tenantKey;
        const activitiesById = new Map(
          results
            .flatMap((result) => (result.kind === 'schedule' ? result.activities : []))
            .filter(isGroupTrainingCatalogActivity)
            .map((activity) => [activity.id, activity]),
        );
        const items = withHostAvatarUrls(
          [...activitiesById.values()].sort(
            (left, right) =>
              left.startsAt.localeCompare(right.startsAt) || left.id.localeCompare(right.id),
          ),
          options.exerciseSource,
          tenantKey,
        ).slice(0, limit);
        const ready = results.length === job.commands.length;
        return {
          screen: job.screen,
          state: ready ? 'READY' : 'PARTIAL',
          completedCommands: results.length,
          totalCommands: job.commands.length,
          trainings: {
            version: snapshotVersion(items),
            generatedAt: generatedAt.toISOString(),
            staleAt: new Date(generatedAt.getTime() + (ready ? 60_000 : 0)).toISOString(),
            items,
          },
        };
      }
      if (!options.gameRepository || !options.preferencesRepository) {
        return unavailable(request, reply);
      }
      try {
        const tenantKey = (request.params as { tenantKey: string }).tenantKey;
        const requestedDates = job.commands.flatMap((command) =>
          command.operation === 'schedule.read' ? [command.date] : [],
        );
        const tournamentDates = job.localDate
          ? [job.localDate]
          : phase === 'HOME_INITIAL'
            ? []
            : phase === 'HOME_TOURNAMENTS' ||
                (phase === undefined && results.length < job.commands.length)
              ? requestedDates.slice(0, 2)
              : requestedDates;
        const [profile, tournaments] = await Promise.all([
          options.preferencesRepository.getRecommendationProfile(current.tenantId, current.userId),
          readTournaments({
            ...(options.tournamentSource ? { source: options.tournamentSource } : {}),
            dates: tournamentDates,
          }),
        ]);
        const activitiesById = new Map(
          results
            .flatMap((result) => (result.kind === 'schedule' ? result.activities : []))
            .map((activity) => [activity.id, activity]),
        );
        const canonicalStationIds = new Map(
          results.flatMap((result) =>
            result.kind === 'schedule'
              ? (result.stationAssociations ?? []).map(
                  (row) => [row.activityId, row.stationId] as const,
                )
              : [],
          ),
        );
        const tournamentStationIds = await recommendationStationIds({
          tenantId: current.tenantId,
          onError: () =>
            request.log.warn(
              { event: 'recommendation_photo_station_mapping_failed' },
              'Recommendation photo station mapping unavailable',
            ),
          activities: [],
          tournaments: tournaments.items,
          ...(options.tournamentSource ? { tournamentSource: options.tournamentSource } : {}),
          ...(options.bookingScreenMappingRepository
            ? { mappingRepository: options.bookingScreenMappingRepository }
            : {}),
        });
        for (const [eventId, stationId] of tournamentStationIds)
          canonicalStationIds.set(eventId, stationId);
        const page = await listBookingRecommendations({
          repository: options.gameRepository,
          tenantKey,
          canonicalStationIds,
          onPhotoReadError: () =>
            request.log.warn(
              { event: 'recommendation_photo_read_failed' },
              'Recommendation photo settings unavailable',
            ),
          ...(options.locationRepository ? { locationRepository: options.locationRepository } : {}),
          ...(options.photoRepository ? { photoRepository: options.photoRepository } : {}),
          tenantId: current.tenantId,
          userId: current.userId,
          preferences: profile.preferences,
          playerLevel: profile.playerLevel,
          activities: withHostAvatarUrls(
            [...activitiesById.values()],
            options.exerciseSource,
            tenantKey,
          ),
          tournaments: withTournamentOrganizerAvatarUrls(
            tournaments.items,
            options.tournamentSource,
            tenantKey,
          ),
          now: new Date().toISOString(),
          limit,
          ...(job.localDate ? { localDate: job.localDate } : {}),
        });
        return {
          screen: job.screen,
          state:
            results.length === job.commands.length &&
            (tournamentDates.length === 0 || tournaments.complete)
              ? 'READY'
              : 'PARTIAL',
          completedCommands: results.length,
          totalCommands: job.commands.length,
          page,
        };
      } catch {
        return unavailable(request, reply);
      }
    },
  );

  app.get(
    '/user/api/v2/:tenantKey/event-catalog',
    { preHandler: [...options.authenticatedTenantHandlers] },
    async (request, reply) => {
      reply.header('Cache-Control', 'private, no-store');
      const current = principal(request);
      if (!current) {
        return sendApiError(request, reply, 401, 'AUTH_REQUIRED', 'Требуется авторизация.');
      }
      const query = request.query as Record<string, unknown>;
      const cursor = typeof query.cursor === 'string' ? query.cursor : undefined;
      const limit = query.limit === undefined ? 20 : Number(query.limit);
      if (
        Object.keys(query).some((key) => key !== 'cursor' && key !== 'limit') ||
        !cursor ||
        !UUID_PATTERN.test(cursor) ||
        !Number.isInteger(limit) ||
        limit < 1 ||
        limit > 50 ||
        !options.eventCatalogSnapshotStore
      ) {
        return sendApiError(
          request,
          reply,
          400,
          'CATALOG_CURSOR_INVALID',
          'Курсор каталога недействителен.',
        );
      }
      const result = await options.eventCatalogSnapshotStore.continuePage({
        cursor,
        tenantId: current.tenantId,
        userId: current.userId,
        limit,
        ttlSeconds: EVENT_CATALOG_SNAPSHOT_TTL_SECONDS,
      });
      if (
        result.outcome === 'EXPIRED' ||
        (result.outcome === 'PAGE' &&
          (result.page.metadata as { trainingDirectoryVersion?: number } | undefined)
            ?.trainingDirectoryVersion === 2 &&
          !(Date.parse(result.page.staleAt) > Date.now()))
      ) {
        return sendApiError(
          request,
          reply,
          410,
          'CATALOG_CURSOR_EXPIRED',
          'Снимок каталога устарел. Обновите список.',
        );
      }
      if (result.outcome === 'INVALID') {
        return sendApiError(
          request,
          reply,
          400,
          'CATALOG_CURSOR_INVALID',
          'Курсор каталога недействителен.',
        );
      }
      const metadata = result.page.metadata as EventCatalogMetadata & {
        trainingDirectoryVersion?: number;
        directoryBinding?: string;
      };
      if (
        metadata.trainingDirectoryVersion === 2 &&
        (!metadata.directoryBinding ||
          metadata.directoryBinding !== (await directoryBinding(request, current)))
      ) {
        return sendApiError(
          request,
          reply,
          400,
          'CATALOG_CURSOR_INVALID',
          'Курсор каталога недействителен.',
        );
      }
      return {
        state: result.page.state,
        snapshotVersion: result.page.snapshotVersion,
        generatedAt: result.page.generatedAt,
        staleAt: result.page.staleAt,
        items: result.page.items,
        nextCursor: result.page.nextCursor,
        totalMatched: metadata.totalMatched,
        facets: metadata.facets,
        sourceStatus: metadata.sourceStatus,
      };
    },
  );

  app.get(
    '/user/api/v1/:tenantKey/recommendations/bookings',
    { preHandler: [...options.authenticatedTenantHandlers] },
    async (request, reply) => {
      reply.header('Cache-Control', 'private, no-store');
      const current = principal(request);
      if (!current) {
        return sendApiError(request, reply, 401, 'AUTH_REQUIRED', 'Требуется авторизация.');
      }
      const query = request.query as Record<string, unknown>;
      const limit = limitValue(query.limit);
      const cursor =
        query.cursor === undefined
          ? undefined
          : typeof query.cursor === 'string' &&
              query.cursor.length >= 16 &&
              query.cursor.length <= 512
            ? query.cursor
            : null;
      const localDate =
        query.localDate === undefined
          ? undefined
          : typeof query.localDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(query.localDate)
            ? query.localDate
            : null;
      // Native Cabinet versions only support limit/cursor. The server owns the
      // read policy even when that client cannot send a surface parameter.
      const native =
        request.headers['x-app-platform'] === 'ios' ||
        request.headers['x-app-platform'] === 'android';
      const home = query.surface === 'HOME' || native;
      const preview = query.preview === 'true';
      if (
        Object.keys(query).some(
          (key) =>
            key !== 'limit' &&
            key !== 'cursor' &&
            key !== 'localDate' &&
            key !== 'preview' &&
            key !== 'surface',
        ) ||
        (query.surface !== undefined && query.surface !== 'HOME') ||
        (query.preview !== undefined && !preview && query.preview !== 'false') ||
        (preview && (cursor !== undefined || localDate !== undefined)) ||
        limit === undefined ||
        cursor === null ||
        localDate === null
      ) {
        return sendApiError(
          request,
          reply,
          400,
          'BOOKING_RECOMMENDATIONS_QUERY_INVALID',
          'Некорректные параметры рекомендаций.',
        );
      }
      if (!options.gameRepository || !options.preferencesRepository) {
        return unavailable(request, reply);
      }
      try {
        const now = new Date();
        if (localDate && !recommendationCalendarDates(now).includes(localDate)) {
          return sendApiError(
            request,
            reply,
            400,
            'BOOKING_RECOMMENDATIONS_QUERY_INVALID',
            'Некорректные параметры рекомендаций.',
          );
        }
        const dates = localDate ? [localDate] : recommendationDates(now);
        const tenantKey = (request.params as { tenantKey: string }).tenantKey;
        const profilePromise = options.preferencesRepository.getRecommendationProfile(
          current.tenantId,
          current.userId,
        );
        // Home never enters the provider or the client-assisted job path. A cold or
        // failed CUP projection still allows independent local Game recommendations.
        const schedule = home
          ? !cursor && tenantKey === 'local-padel' && options.homeEvents
            ? options.homeEvents
                .read({
                  tenantId: current.tenantId,
                  tenantKey,
                  dates,
                  preview,
                  correlationId: request.id,
                })
                .catch(() => missingHomeSchedule)
            : Promise.resolve(missingHomeSchedule)
          : undefined;
        const [profile, activities, tournaments, friends, projection] = await Promise.all([
          profilePromise,
          home || cursor
            ? Promise.resolve([])
            : readActivities({
                cache: scheduleCache,
                preview,
                ...(options.exerciseSource ? { source: options.exerciseSource } : {}),
                ...(options.getExerciseAccessToken
                  ? { getAccessToken: options.getExerciseAccessToken }
                  : {}),
                tenantId: current.tenantId,
                userId: current.userId,
                tenantKey,
                sessionId: current.sessionId,
                correlationId: request.id,
                now,
                dates,
              }),
          home || cursor
            ? Promise.resolve({ items: [], complete: true })
            : readTournaments({
                preview,
                ...(options.tournamentSource ? { source: options.tournamentSource } : {}),
                dates,
              }),
          profilePromise.then((recommendationProfile) =>
            !cursor &&
            recommendationProfile.preferences.recommendFriends &&
            options.friendshipRepository
              ? options.friendshipRepository
                  .list(current.tenantId, current.userId, 500)
                  .catch(() => ({ items: [] }))
              : { items: [] },
          ),
          schedule,
        ]);
        const trainingRows = projection?.activities ?? activities;
        const tournamentRows = projection?.tournaments ?? tournaments.items;
        const canonicalStationIds = await recommendationStationIds({
          tenantId: current.tenantId,
          onError: () =>
            request.log.warn(
              { event: 'recommendation_photo_station_mapping_failed' },
              'Recommendation photo station mapping unavailable',
            ),
          activities: trainingRows,
          tournaments: tournamentRows,
          ...(projection ? { homeStations: projection.stations } : {}),
          ...(options.exerciseSource ? { exerciseSource: options.exerciseSource } : {}),
          ...(options.tournamentSource ? { tournamentSource: options.tournamentSource } : {}),
          ...(options.bookingScreenMappingRepository
            ? { mappingRepository: options.bookingScreenMappingRepository }
            : {}),
        });
        const page = await listBookingRecommendations({
          preview,
          repository: options.gameRepository,
          tenantKey,
          canonicalStationIds,
          onPhotoReadError: () =>
            request.log.warn(
              { event: 'recommendation_photo_read_failed' },
              'Recommendation photo settings unavailable',
            ),
          ...(options.locationRepository ? { locationRepository: options.locationRepository } : {}),
          ...(options.photoRepository ? { photoRepository: options.photoRepository } : {}),
          tenantId: current.tenantId,
          userId: current.userId,
          preferences: profile.preferences,
          playerLevel: profile.playerLevel,
          friendUserIds: friends.items.map((friend) => friend.userId),
          activities: home
            ? trainingRows
            : withHostAvatarUrls(trainingRows, options.exerciseSource, tenantKey),
          tournaments: home
            ? tournamentRows
            : withTournamentOrganizerAvatarUrls(
                tournamentRows,
                options.tournamentSource,
                tenantKey,
              ),
          now: now.toISOString(),
          limit,
          ...(cursor ? { cursor } : {}),
          ...(localDate ? { localDate } : {}),
        });
        return !cursor && !preview && projection?.incomplete ? { ...page, incomplete: true } : page;
      } catch (error) {
        if (error instanceof Error && error.message === 'BOOKING_RECOMMENDATION_CURSOR_INVALID') {
          return sendApiError(
            request,
            reply,
            400,
            'BOOKING_RECOMMENDATION_CURSOR_INVALID',
            'Курсор рекомендаций недействителен.',
          );
        }
        return unavailable(request, reply);
      }
    },
  );

  app.get(
    '/public/api/v1/:tenantKey/booking-activities/:activityId/host-avatar',
    {
      preHandler: [...options.publicTenantHandlers],
      config: { rateLimit: { max: 300, timeWindow: 60_000 } },
    },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const { activityId } = request.params as { activityId?: string };
      if (!activityId || !UUID_PATTERN.test(activityId)) {
        return sendApiError(request, reply, 404, 'EVENT_AVATAR_NOT_FOUND', 'Аватар не найден.');
      }
      const trainer = options.exerciseSource?.readTrainerAvatarSource?.(activityId);
      const sourceUrl =
        trainer?.sourceUrl ?? options.exerciseSource?.readAvatarSource?.(activityId);
      if ((!sourceUrl && !trainer) || !options.avatarMedia) {
        return sendApiError(request, reply, 404, 'EVENT_AVATAR_NOT_FOUND', 'Аватар не найден.');
      }
      try {
        const media = await options.avatarMedia.read({
          cacheKey: `booking-activity:${activityId}`,
          ...(sourceUrl ? { sourceUrl } : {}),
          ...(request.tenantId ? { tenantId: request.tenantId } : {}),
          ...(trainer ? { trainer } : {}),
        });
        reply.header('Cache-Control', 'public, max-age=300, stale-while-revalidate=600');
        reply.header('Cross-Origin-Resource-Policy', 'cross-origin');
        reply.header('ETag', media.etag);
        reply.type('image/webp');
        return reply.send(media.body);
      } catch (error) {
        request.log.error(
          { err: error, activityId },
          'booking activity host avatar delivery failed',
        );
        return sendApiError(
          request,
          reply,
          503,
          'EVENT_AVATAR_UNAVAILABLE',
          'Аватар временно недоступен.',
        );
      }
    },
  );
}
