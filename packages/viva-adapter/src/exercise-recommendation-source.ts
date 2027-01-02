import { createHash } from 'node:crypto';

export type VivaExerciseRecommendationKind = 'TRAINING' | 'TOURNAMENT';

export interface VivaExerciseRecommendation {
  readonly id: string;
  readonly kind: VivaExerciseRecommendationKind;
  readonly title: string;
  readonly startsAt: string;
  readonly endsAt: string;
  readonly timezone: 'Europe/Moscow';
  readonly station: {
    readonly id: string;
    readonly name: string;
    readonly shortAddress: string | null;
  };
  readonly court?: {
    readonly id: string;
    readonly name: string;
  } | null;
  readonly category?: {
    readonly id: string;
    readonly name: string;
  } | null;
  readonly levelRange: {
    readonly from: string;
    readonly to: string;
  } | null;
  readonly capacity: {
    readonly total: number | null;
    readonly open: number | null;
  };
  readonly host: {
    readonly displayName: string;
    readonly avatarUrl: string | null;
    readonly role: 'TRAINER' | 'ORGANIZER';
  } | null;
  readonly route: string;
}

export interface VivaTrainerAvatarSource {
  readonly provider: 'VIVA';
  readonly providerTrainerId: string;
  readonly displayName: string;
  readonly sourceUrl?: string;
}

export const GROUP_TRAINING_CATALOG_TYPE_NAMES = [
  'Групповая тренировка уровень С/С+',
  'Групповая тренировка уровень D',
  'Групповая тренировка уровень D+',
  'Игра+Тренер. Уровень C',
  'Игра+Тренер. Уровень D',
  'Игра+Тренер. Уровень D+',
  'Сплит D',
  'Сплит D+',
] as const;

const GROUP_TRAINING_CATALOG_TYPE_KEYS = new Set(
  GROUP_TRAINING_CATALOG_TYPE_NAMES.map((name) =>
    name.normalize('NFKC').toLocaleLowerCase('ru-RU'),
  ),
);

export function isGroupTrainingCatalogActivity(activity: VivaExerciseRecommendation): boolean {
  const name = activity.category?.name;
  return (
    activity.kind === 'TRAINING' &&
    Boolean(
      name &&
      GROUP_TRAINING_CATALOG_TYPE_KEYS.has(
        name.trim().replace(/\s+/g, ' ').normalize('NFKC').toLocaleLowerCase('ru-RU'),
      ),
    )
  );
}

export interface VivaExerciseRecommendationSourceOptions {
  readonly mode: 'mock' | 'sandbox' | 'production' | 'disabled';
  readonly apiBaseUrl: string;
  readonly providerTenantKey: string;
  readonly timeoutMs: number;
  readonly maxAttempts?: number;
  /**
   * Server-side Viva Admin schedule transport. When present, readDate uses
   * /api/v1/exercises with this token provider and ignores the user token.
   */
  readonly adminAccessTokenProvider?: () => Promise<string>;
  readonly retryBaseDelayMs?: number;
  readonly circuitFailureThreshold?: number;
  readonly circuitResetMs?: number;
  readonly avatarSourceTtlMs?: number;
  readonly maxAvatarSources?: number;
  readonly fetchImplementation?: typeof fetch;
  readonly sleep?: (milliseconds: number) => Promise<void>;
  readonly now?: () => number;
  readonly onMetric?: (metric: {
    readonly outcome: 'success' | 'failure' | 'retry' | 'circuit_open';
    readonly attempt: number;
    readonly durationMs: number;
    readonly status?: number;
  }) => void;
}

function stringValue(value: unknown): string | undefined {
  if (typeof value === 'string' && value.trim()) return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return undefined;
}

function numericValue(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value.replace(',', '.'));
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

function recordValue(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function namedElement(value: unknown): { readonly id?: string; readonly name?: string } {
  const record = recordValue(value);
  const id = stringValue(record?.id);
  const name = stringValue(record?.name);
  return {
    ...(id ? { id } : {}),
    ...(name ? { name } : {}),
  };
}

function firstRecord(value: unknown): Record<string, unknown> | undefined {
  return Array.isArray(value) ? recordValue(value[0]) : recordValue(value);
}

function personName(value: unknown): string | undefined {
  const person = recordValue(value);
  if (!person) return undefined;
  const explicitName =
    stringValue(person.displayName) ?? stringValue(person.fullName) ?? stringValue(person.name);
  if (explicitName) return explicitName.slice(0, 160);
  const composedName = [stringValue(person.firstName), stringValue(person.lastName)]
    .filter(Boolean)
    .join(' ');
  return composedName ? composedName.slice(0, 160) : undefined;
}

function hostCandidates(
  item: Record<string, unknown>,
  kind: VivaExerciseRecommendationKind,
): readonly (Record<string, unknown> | undefined)[] {
  return kind === 'TRAINING'
    ? [
        firstRecord(item.trainers),
        recordValue(item.trainer),
        recordValue(item.coach),
        recordValue(item.master),
      ]
    : [
        recordValue(item.organizer),
        firstRecord(item.organizers),
        firstRecord(item.trainers),
        recordValue(item.trainer),
      ];
}

function exerciseHostRecord(
  item: Record<string, unknown>,
  kind: VivaExerciseRecommendationKind,
): Record<string, unknown> | undefined {
  return hostCandidates(item, kind).find((candidate) => personName(candidate) !== undefined);
}

function httpsUrl(value: unknown): string | undefined {
  const candidate = stringValue(value);
  if (!candidate || candidate.length > 2_048) return undefined;
  try {
    const url = new URL(candidate);
    return url.protocol === 'https:' && !url.username && !url.password && !url.port
      ? url.toString()
      : undefined;
  } catch {
    return undefined;
  }
}

function exerciseHost(
  item: Record<string, unknown>,
  kind: VivaExerciseRecommendationKind,
): VivaExerciseRecommendation['host'] {
  const displayName = personName(exerciseHostRecord(item, kind));
  return displayName
    ? {
        displayName,
        avatarUrl: null,
        role: kind === 'TRAINING' ? 'TRAINER' : 'ORGANIZER',
      }
    : null;
}

function exerciseHostAvatarSource(
  item: Record<string, unknown>,
  kind: VivaExerciseRecommendationKind,
): string | undefined {
  const host = exerciseHostRecord(item, kind);
  return (
    httpsUrl(host?.photo) ??
    httpsUrl(host?.photoUrl) ??
    httpsUrl(host?.avatarUrl) ??
    httpsUrl(recordValue(host?.photo)?.url)
  );
}

function exerciseTrainerAvatarSource(
  item: Record<string, unknown>,
  kind: VivaExerciseRecommendationKind,
): VivaTrainerAvatarSource | undefined {
  const host = exerciseHostRecord(item, kind);
  const providerTrainerId = stringValue(host?.id) ?? stringValue(host?.uuid);
  const displayName = personName(host);
  if (!providerTrainerId || !displayName) return undefined;
  const sourceUrl = exerciseHostAvatarSource(item, kind);
  return {
    provider: 'VIVA',
    providerTrainerId,
    displayName,
    ...(sourceUrl ? { sourceUrl } : {}),
  };
}

function normalizeMarker(value: string | undefined): string {
  return (value ?? '')
    .toLowerCase()
    .replaceAll('ё', 'е')
    .replace(/[^a-z0-9а-я]+/g, '');
}

const TRAINING_TYPE_IDS = new Set(['605', '847', '963', '1208']);
const TOURNAMENT_TYPE_IDS = new Set(['839', '1013']);
const TOURNAMENT_DIRECTION_IDS = new Set(['2617', '3284', '4769', '5278']);

function classifyExercise(
  item: Record<string, unknown>,
  publicSplit = false,
): VivaExerciseRecommendationKind | null {
  const type = namedElement(item.type);
  const direction = namedElement(item.direction);
  if (
    (type.id && TOURNAMENT_TYPE_IDS.has(type.id)) ||
    (direction.id && TOURNAMENT_DIRECTION_IDS.has(direction.id))
  ) {
    return 'TOURNAMENT';
  }
  if (type.id && TRAINING_TYPE_IDS.has(type.id)) return 'TRAINING';
  const markers = [normalizeMarker(type.name), normalizeMarker(direction.name)];
  if (
    markers.some((marker) =>
      ['турнир', 'tournament', 'американо', 'americano', 'мексикано', 'mexicano'].some((word) =>
        marker.includes(word),
      ),
    )
  ) {
    return 'TOURNAMENT';
  }
  if (
    markers.some(
      (marker) =>
        (publicSplit && /сплит|split/u.test(marker)) ||
        ['трен', 'training', 'coach', 'групп', 'group'].some((word) => marker.includes(word)),
    )
  ) {
    return 'TRAINING';
  }
  return null;
}

function publicUuid(namespace: string, externalId: string): string {
  const bytes = Buffer.from(
    createHash('sha256').update(`phub-viva-exercise-v1:${namespace}:${externalId}`).digest('hex'),
    'hex',
  ).subarray(0, 16);
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function exerciseCategory(
  type: ReturnType<typeof namedElement>,
  direction: ReturnType<typeof namedElement>,
): { readonly id: string; readonly name: string } | null {
  const genericDirectionMarkers = new Set(['тренировка', 'тренировки', 'training', 'trainings']);
  const preferred =
    direction.name && !genericDirectionMarkers.has(normalizeMarker(direction.name))
      ? direction
      : type.name
        ? type
        : direction;
  if (!preferred.name) return null;
  return {
    id: publicUuid('category', preferred.id ?? preferred.name),
    name: preferred.name.slice(0, 120),
  };
}

function levelLabel(value: number): string {
  if (value < 2) return 'D';
  if (value < 3) return 'D+';
  if (value < 3.5) return 'C';
  if (value < 4) return 'C+';
  if (value < 4.7) return 'B';
  if (value < 5.5) return 'B+';
  return 'A';
}

function levelRange(value: unknown): VivaExerciseRecommendation['levelRange'] {
  const values = Array.isArray(value)
    ? value
        .slice(0, 100)
        .map(numericValue)
        .filter((item): item is number => item !== undefined && item >= 0 && item <= 10)
    : [];
  if (values.length === 0) return null;
  return {
    from: levelLabel(Math.min(...values)),
    to: levelLabel(Math.max(...values)),
  };
}

const LEVEL_LABELS = ['D', 'D+', 'C', 'C+', 'B', 'B+', 'A'] as const;

function trainingLevelRangeFromNames(
  values: readonly unknown[],
): VivaExerciseRecommendation['levelRange'] {
  const levels = values.flatMap((value) => {
    const name = stringValue(value)?.toUpperCase();
    if (!name) return [];
    return [...name.matchAll(/(?:^|[^A-ZА-Я0-9+])([DCBA](?:\+)?)(?=$|[^A-ZА-Я0-9+])/gu)]
      .map((match) => match[1])
      .filter((level): level is (typeof LEVEL_LABELS)[number] =>
        LEVEL_LABELS.includes(level as (typeof LEVEL_LABELS)[number]),
      );
  });
  if (levels.length === 0) return null;
  const indexes = levels.map((level) => LEVEL_LABELS.indexOf(level));
  return {
    from: LEVEL_LABELS[Math.min(...indexes)]!,
    to: LEVEL_LABELS[Math.max(...indexes)]!,
  };
}

function exerciseArray(payload: unknown): readonly unknown[] {
  if (Array.isArray(payload)) return payload;
  const record = recordValue(payload);
  if (Array.isArray(record?.content)) return record.content;
  if (Array.isArray(record?.items)) return record.items;
  return [];
}

function normalizeExercise(
  value: unknown,
  publicSplit = false,
): VivaExerciseRecommendation | undefined {
  const item = recordValue(value);
  if (!item) return undefined;
  const kind = classifyExercise(item, publicSplit);
  const externalId = stringValue(item.id);
  const type = namedElement(item.type);
  const direction = namedElement(item.direction);
  const studio = recordValue(item.studio);
  const room = namedElement(item.room);
  const startsAtValue = stringValue(item.timeFrom) ?? stringValue(item.startsAt);
  if (!kind || !externalId || !startsAtValue || Number.isNaN(Date.parse(startsAtValue))) {
    return undefined;
  }
  const startsAt = new Date(startsAtValue).toISOString();
  const endsAtValue = stringValue(item.timeTo) ?? stringValue(item.endsAt);
  const endsAt =
    endsAtValue && !Number.isNaN(Date.parse(endsAtValue))
      ? new Date(endsAtValue).toISOString()
      : new Date(Date.parse(startsAt) + 90 * 60 * 1_000).toISOString();
  if (Date.parse(endsAt) <= Date.parse(startsAt)) return undefined;
  const stationExternalId =
    stringValue(studio?.id) ?? stringValue(studio?.uuid) ?? stringValue(studio?.name);
  const stationName = stringValue(studio?.name);
  const courtExternalId = room.id ?? room.name;
  const category = kind === 'TRAINING' ? exerciseCategory(type, direction) : null;
  const title = kind === 'TRAINING' ? (category?.name ?? type.name ?? direction.name) : type.name;
  if (!stationExternalId || !stationName || !title) return undefined;
  const total =
    numericValue(item.maxClientsCount) ??
    numericValue(item.maxClients) ??
    numericValue(item.capacity);
  const explicitOpen =
    numericValue(item.freePlaces) ??
    numericValue(item.availablePlaces) ??
    numericValue(item.openPlaces);
  const registered =
    numericValue(item.clientsCount) ??
    numericValue(item.bookedClientsCount) ??
    numericValue(item.participantsCount);
  const safeTotal = total === undefined ? null : Math.max(0, Math.min(10_000, Math.trunc(total)));
  const safeOpen =
    explicitOpen !== undefined
      ? Math.max(0, Math.min(10_000, Math.trunc(explicitOpen)))
      : safeTotal !== null && registered !== undefined
        ? Math.max(0, safeTotal - Math.max(0, Math.trunc(registered)))
        : null;
  const id = publicUuid('exercise', externalId);
  return {
    id,
    kind,
    title: title.slice(0, 160),
    startsAt,
    endsAt,
    timezone: 'Europe/Moscow',
    station: {
      id: publicUuid('station', stationExternalId),
      name: stationName.slice(0, 160),
      shortAddress: stringValue(studio?.address)?.slice(0, 240) ?? null,
    },
    court:
      courtExternalId && room.name
        ? {
            id: publicUuid('court', `${stationExternalId}:${courtExternalId}`),
            name: room.name.slice(0, 120),
          }
        : null,
    category,
    levelRange:
      kind === 'TRAINING'
        ? trainingLevelRangeFromNames([item.name, item.title, type.name, direction.name])
        : levelRange(item.accessLevels ?? item.ratings),
    capacity: { total: safeTotal, open: safeOpen },
    host: exerciseHost(item, kind),
    route:
      kind === 'TOURNAMENT'
        ? `/tournaments?event=${encodeURIComponent(id)}`
        : `/trainings?event=${encodeURIComponent(id)}`,
  };
}

/** Strict server catalogue input: no implicit empty page, pagination or duration fallback. */
export function completeTrainingDay(
  payload: unknown,
  date: string,
  padelDirectory: boolean,
): readonly unknown[] {
  if (!Array.isArray(payload) || payload.length > 500) throw new VivaExerciseSourceError(false);
  const seen = new Set<string>();
  return payload.filter((value: unknown) => {
    const item = recordValue(value);
    const id = stringValue(item?.id);
    if (!item || !id || seen.has(id)) throw new VivaExerciseSourceError(false);
    seen.add(id);
    const type = namedElement(item.type);
    const direction = namedElement(item.direction);
    if (!type.id && !type.name && !direction.id && !direction.name)
      throw new VivaExerciseSourceError(false);
    if (classifyExercise(item) !== 'TRAINING') return false;
    for (const name of ['isPublic', 'isPublished']) {
      if (item[name] === false) return false;
      if (item[name] !== undefined && item[name] !== true) throw new VivaExerciseSourceError(false);
    }
    for (const name of ['isCancelled', 'cancelled', 'canceled', 'archived', 'isArchived']) {
      if (item[name] !== undefined && typeof item[name] !== 'boolean')
        throw new VivaExerciseSourceError(false);
      if (item[name] === true) return false;
    }
    if (item.cancelledAt || item.canceledAt || item.archivedAt) return false;
    for (const name of ['status', 'state']) {
      if (item[name] === undefined || item[name] === null) continue;
      if (typeof item[name] !== 'string') throw new VivaExerciseSourceError(false);
      const status = item[name].toUpperCase();
      if (['CANCELLED', 'CANCELED', 'ARCHIVED', 'DELETED'].includes(status)) return false;
      if (!['ACTIVE', 'SCHEDULED', 'CONFIRMED'].includes(status))
        throw new VivaExerciseSourceError(false);
    }
    const starts = stringValue(item.timeFrom) ?? stringValue(item.startsAt);
    const ends = stringValue(item.timeTo) ?? stringValue(item.endsAt);
    const instant = (v: string | undefined): v is string =>
      Boolean(
        v &&
        /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(v) &&
        Number.isFinite(Date.parse(v)) &&
        new Date(v.slice(0, 10)).toISOString().slice(0, 10) === v.slice(0, 10),
      );
    if (
      !instant(starts) ||
      !instant(ends) ||
      Date.parse(ends) <= Date.parse(starts) ||
      new Date(Date.parse(starts) + 3 * 60 * 60 * 1000).toISOString().slice(0, 10) !== date
    )
      throw new VivaExerciseSourceError(false);
    const activity = normalizeExercise(item);
    if (!activity) throw new VivaExerciseSourceError(false);
    // The viewer's published timetable includes directions beyond the recommendation shortlist.
    return (
      type.id === '605' ||
      type.id === '847' ||
      (padelDirectory && type.id === '1755' && direction.id === '4971') ||
      isGroupTrainingCatalogActivity(activity)
    );
  });
}

/**
 * Converts an end-user Viva schedule response into the provider-free shape
 * consumed by PadlHub recommendation code. The function is intentionally
 * transport-agnostic so a browser-assisted read can be normalized immediately
 * at the API boundary without persisting the provider payload.
 */
export function normalizeVivaExerciseRecommendationPayload(
  payload: unknown,
  options: {
    readonly onAvatarSource?: (activityId: string, sourceUrl: string) => void;
    readonly onTrainerAvatarSource?: (activityId: string, source: VivaTrainerAvatarSource) => void;
    /**
     * Internal integration hook used to resolve an already-established canonical Game mapping.
     * Provider identifiers must never be copied into the returned public recommendation DTO.
     */
    readonly onExerciseExternalId?: (activityId: string, externalId: string) => void;
    /** CUP publishes public split sessions without a numeric category. */
    readonly publicSplit?: boolean;
    /** Integration-only station identity; never infer identity from a display name. */
    readonly onStationExternalId?: (activityId: string, externalId: string) => void;
  } = {},
): readonly VivaExerciseRecommendation[] {
  return exerciseArray(payload)
    .slice(0, 500)
    .flatMap((item) => {
      const normalized = normalizeExercise(item, options.publicSplit);
      const sourceItem = recordValue(item);
      const avatarSourceUrl =
        normalized && sourceItem
          ? exerciseHostAvatarSource(sourceItem, normalized.kind)
          : undefined;
      const trainerAvatarSource =
        normalized && sourceItem
          ? exerciseTrainerAvatarSource(sourceItem, normalized.kind)
          : undefined;
      if (normalized && avatarSourceUrl) {
        options.onAvatarSource?.(normalized.id, avatarSourceUrl);
      }
      if (normalized && trainerAvatarSource) {
        options.onTrainerAvatarSource?.(normalized.id, trainerAvatarSource);
      }
      const externalId = sourceItem
        ? (stringValue(sourceItem.id) ?? stringValue(sourceItem.exerciseId))
        : undefined;
      if (normalized && externalId) {
        options.onExerciseExternalId?.(normalized.id, externalId);
      }
      const studio = recordValue(sourceItem?.studio);
      const stationExternalId = stringValue(studio?.id) ?? stringValue(studio?.uuid);
      if (normalized && stationExternalId) {
        options.onStationExternalId?.(normalized.id, stationExternalId);
      }
      return normalized ? [normalized] : [];
    })
    .sort(
      (left, right) =>
        left.startsAt.localeCompare(right.startsAt) || left.id.localeCompare(right.id),
    );
}

class VivaExerciseSourceError extends Error {
  public constructor(
    public readonly retryable: boolean,
    public readonly status?: number,
  ) {
    super('VIVA_EXERCISE_RECOMMENDATION_SOURCE_UNAVAILABLE');
  }
}

export class VivaExerciseRecommendationSourceAdapter {
  private readonly stationSources = new Map<string, { externalId: string; fetchedAt: number }>();
  private readonly exerciseSources = new Map<string, { externalId: string; fetchedAt: number }>();
  private readonly fetchImplementation: typeof fetch;
  private readonly sleep: (milliseconds: number) => Promise<void>;
  private readonly now: () => number;
  private readonly avatarSources = new Map<
    string,
    { readonly source: VivaTrainerAvatarSource; readonly fetchedAt: number }
  >();
  private readonly circuits = {
    legacy: { failures: 0, openedAt: undefined as number | undefined },
    default: { failures: 0, openedAt: undefined as number | undefined },
    spb: { failures: 0, openedAt: undefined as number | undefined },
  };

  public constructor(private readonly options: VivaExerciseRecommendationSourceOptions) {
    this.fetchImplementation = options.fetchImplementation ?? fetch;
    this.sleep =
      options.sleep ??
      ((milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)));
    this.now = options.now ?? Date.now;
  }

  private emit(
    metric: Parameters<NonNullable<VivaExerciseRecommendationSourceOptions['onMetric']>>[0],
  ): void {
    try {
      this.options.onMetric?.(metric);
    } catch {
      // Metrics must never change recommendation behavior.
    }
  }

  private rememberAvatarSource(activityId: string, sourceUrl: string, fetchedAt: number): void {
    this.avatarSources.delete(activityId);
    this.avatarSources.set(activityId, {
      source: {
        provider: 'VIVA',
        providerTrainerId: `activity:${activityId}`,
        displayName: 'Тренер',
        sourceUrl,
      },
      fetchedAt,
    });
    while (this.avatarSources.size > (this.options.maxAvatarSources ?? 2_000)) {
      const oldestId = this.avatarSources.keys().next().value;
      if (!oldestId) break;
      this.avatarSources.delete(oldestId);
    }
  }

  public registerAvatarSource(activityId: string, sourceUrl: string): void {
    const normalizedSourceUrl = httpsUrl(sourceUrl);
    if (
      !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(activityId) ||
      !normalizedSourceUrl
    ) {
      return;
    }
    this.rememberAvatarSource(activityId, normalizedSourceUrl, this.now());
  }

  public registerTrainerAvatarSource(activityId: string, source: VivaTrainerAvatarSource): void {
    if (
      !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(activityId) ||
      !source.providerTrainerId.trim() ||
      !source.displayName.trim()
    ) {
      return;
    }
    this.avatarSources.delete(activityId);
    this.avatarSources.set(activityId, { source, fetchedAt: this.now() });
  }

  public readDate(input: {
    readonly date: string;
    readonly accessToken: string;
    readonly correlationId: string;
  }): Promise<readonly VivaExerciseRecommendation[]> {
    return this.readDateInternal(input, false);
  }

  /** True when no per-user Viva delegation is needed for this schedule source. */
  public get serverManaged(): boolean {
    return this.options.adminAccessTokenProvider !== undefined;
  }

  /** Server-only complete TRAININGS read; legacy recommendation normalization stays unchanged. */
  public readCompleteTrainingDate(input: {
    readonly date: string;
    readonly directoryRegion?: 'default' | 'spb';
    readonly accessToken: string;
    readonly correlationId: string;
    readonly signal: AbortSignal;
  }): Promise<readonly VivaExerciseRecommendation[]> {
    return this.readDateInternal(input, true);
  }

  private async readDateInternal(
    input: {
      readonly date: string;
      readonly directoryRegion?: 'default' | 'spb';
      readonly accessToken: string;
      readonly correlationId: string;
      readonly signal?: AbortSignal;
    },
    complete: boolean,
  ): Promise<readonly VivaExerciseRecommendation[]> {
    if (
      this.options.mode === 'disabled' ||
      this.options.mode === 'mock' ||
      !/^\d{4}-\d{2}-\d{2}$/.test(input.date) ||
      (!this.options.adminAccessTokenProvider && !input.accessToken)
    ) {
      if (complete) throw new VivaExerciseSourceError(false);
      return [];
    }
    const now = this.now();
    const circuit = this.circuits[input.directoryRegion ?? 'legacy'];
    if (
      circuit.openedAt !== undefined &&
      now - circuit.openedAt < (this.options.circuitResetMs ?? 30_000)
    ) {
      this.emit({ outcome: 'circuit_open', attempt: 0, durationMs: 0 });
      throw new Error('VIVA_EXERCISE_RECOMMENDATION_CIRCUIT_OPEN');
    }
    const baseUrl = new URL(this.options.apiBaseUrl);
    const adminAccessTokenProvider = this.options.adminAccessTokenProvider;
    const serverManaged = adminAccessTokenProvider !== undefined;
    const url = serverManaged
      ? new URL('/api/v1/exercises', baseUrl)
      : new URL(
          `v1/${encodeURIComponent(this.options.providerTenantKey)}/exercises`,
          baseUrl.toString().endsWith('/') ? baseUrl : new URL(`${baseUrl.toString()}/`),
        );
    url.searchParams.set('date', input.date);
    if (!serverManaged && complete && input.directoryRegion === 'spb')
      url.searchParams.set('city', 'Санкт-Петербург');
    const attempts = Math.max(1, Math.min(3, this.options.maxAttempts ?? 2));
    const startedAt = this.now();
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      try {
        const accessToken = adminAccessTokenProvider
          ? await adminAccessTokenProvider()
          : input.accessToken;
        const response = await this.fetchImplementation(url, {
          method: 'GET',
          credentials: 'omit',
          headers: {
            Accept: 'application/json',
            Authorization: `Bearer ${accessToken}`,
            'X-Correlation-ID': input.correlationId,
          },
          ...(complete ? { redirect: 'error' as const } : {}),
          signal: input.signal
            ? AbortSignal.any([input.signal, AbortSignal.timeout(this.options.timeoutMs)])
            : AbortSignal.timeout(this.options.timeoutMs),
        });
        if (
          complete &&
          (response.status !== 200 || response.redirected || response.url !== url.toString())
        )
          throw new VivaExerciseSourceError(false, response.status);
        if (!response.ok) {
          throw new VivaExerciseSourceError(
            response.status === 408 || response.status === 429 || response.status >= 500,
            response.status,
          );
        }
        const bytes = await response.arrayBuffer();
        if (bytes.byteLength > 5 * 1_024 * 1_024) throw new VivaExerciseSourceError(false);
        const payload = JSON.parse(new TextDecoder().decode(bytes)) as unknown;
        const items = normalizeVivaExerciseRecommendationPayload(
          complete
            ? completeTrainingDay(payload, input.date, input.directoryRegion !== undefined)
            : payload,
          {
            onStationExternalId: (activityId, externalId) => {
              this.stationSources.delete(activityId);
              this.stationSources.set(activityId, { externalId, fetchedAt: now });
              while (this.stationSources.size > 5_000) {
                const oldest = this.stationSources.keys().next().value;
                if (oldest) this.stationSources.delete(oldest);
              }
            },
            onExerciseExternalId: (activityId, externalId) => {
              this.exerciseSources.delete(activityId);
              this.exerciseSources.set(activityId, { externalId, fetchedAt: now });
              while (this.exerciseSources.size > 5_000) {
                const oldest = this.exerciseSources.keys().next().value;
                if (oldest) this.exerciseSources.delete(oldest);
              }
            },
            onAvatarSource: (activityId, sourceUrl) =>
              this.rememberAvatarSource(activityId, sourceUrl, now),
            onTrainerAvatarSource: (activityId, source) =>
              this.registerTrainerAvatarSource(activityId, source),
          },
        );
        circuit.failures = 0;
        circuit.openedAt = undefined;
        this.emit({ outcome: 'success', attempt, durationMs: this.now() - startedAt });
        return items;
      } catch (error) {
        const sourceError =
          error instanceof VivaExerciseSourceError ? error : new VivaExerciseSourceError(true);
        if (!sourceError.retryable || attempt === attempts) {
          circuit.failures += 1;
          if (circuit.failures >= (this.options.circuitFailureThreshold ?? 3)) {
            circuit.openedAt = now;
          }
          this.emit({
            outcome: 'failure',
            attempt,
            durationMs: this.now() - startedAt,
            ...(sourceError.status ? { status: sourceError.status } : {}),
          });
          throw sourceError;
        }
        this.emit({
          outcome: 'retry',
          attempt,
          durationMs: this.now() - startedAt,
          ...(sourceError.status ? { status: sourceError.status } : {}),
        });
        await this.sleep((this.options.retryBaseDelayMs ?? 100) * attempt);
      }
    }
    throw new Error('VIVA_EXERCISE_RECOMMENDATION_SOURCE_UNAVAILABLE');
  }

  /**
   * Returns an integration-only host-photo source for an activity already loaded through readDate().
   * Public routes proxy this URL and never serialize it into a browser DTO.
   */
  public readAvatarSource(activityId: string): string | undefined {
    const value = this.avatarSources.get(activityId);
    if (!value) return undefined;
    if (this.now() - value.fetchedAt > (this.options.avatarSourceTtlMs ?? 15 * 60 * 1_000)) {
      this.avatarSources.delete(activityId);
      return undefined;
    }
    return value.source.sourceUrl;
  }

  public readStationExternalId(activityId: string): string | undefined {
    const value = this.stationSources.get(activityId);
    if (!value) return undefined;
    if (this.now() - value.fetchedAt > 15 * 60 * 1_000) {
      this.stationSources.delete(activityId);
      return undefined;
    }
    return value.externalId;
  }

  public readExerciseExternalId(activityId: string): string | undefined {
    const value = this.exerciseSources.get(activityId);
    if (!value) return undefined;
    if (this.now() - value.fetchedAt > 15 * 60 * 1_000) {
      this.exerciseSources.delete(activityId);
      return undefined;
    }
    return value.externalId;
  }

  public readTrainerAvatarSource(activityId: string): VivaTrainerAvatarSource | undefined {
    const value = this.avatarSources.get(activityId);
    if (!value) return undefined;
    if (this.now() - value.fetchedAt > (this.options.avatarSourceTtlMs ?? 15 * 60 * 1_000)) {
      this.avatarSources.delete(activityId);
      return undefined;
    }
    return value.source;
  }
}
