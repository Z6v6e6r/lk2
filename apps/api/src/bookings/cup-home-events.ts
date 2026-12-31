import {
  localStationAssociationId,
  publicTournamentSummary,
  type PublicTournamentSummary,
} from '@phub/legacy-games-adapter';
import {
  normalizeVivaExerciseRecommendationPayload,
  type VivaExerciseRecommendation,
} from '@phub/viva-adapter';

export interface HomeSchedule {
  readonly activities: readonly VivaExerciseRecommendation[];
  readonly tournaments: readonly PublicTournamentSummary[];
  readonly stations: ReadonlyMap<string, string>;
  readonly incomplete: boolean;
}

export const missingHomeSchedule: HomeSchedule = {
  activities: [],
  tournaments: [],
  stations: new Map(),
  incomplete: true,
};

export interface CupHomeRead {
  tenantId: string;
  tenantKey: string;
  dates: readonly string[];
  preview: boolean;
  correlationId: string;
}

const maxSize = 5 * 1024 * 1024;
const localDate = (ms: number) => new Date(ms + 3 * 3600000).toISOString().slice(0, 10);

function invalid(): never {
  throw new Error('CUP_HOME_EVENTS_INVALID');
}
function record(x: unknown): Record<string, unknown> {
  if (!x || typeof x !== 'object' || Array.isArray(x)) invalid();
  return x as Record<string, unknown>;
}

async function parseResponse(response: Response): Promise<unknown> {
  if (
    response.status !== 200 ||
    response.headers.has('content-range') ||
    !response.body ||
    Number(response.headers.get('content-length')) > maxSize
  ) {
    await response.body?.cancel();
    invalid();
  }
  const reader = response.body.getReader();
  const bytes: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) return JSON.parse(Buffer.concat(bytes).toString('utf8')) as unknown;
      length += part.value.length;
      if (length > maxSize) invalid();
      bytes.push(part.value);
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

function normalize(payload: unknown, dates: readonly string[], now: number) {
  const data = record(payload);
  if (
    data.version !== 1 ||
    data.tenant !== 'local-padel' ||
    data.from !== dates[0] ||
    data.to !== dates.at(-1) ||
    typeof data.generatedAt !== 'number' ||
    Math.abs(data.generatedAt - now) > 30_000 ||
    !Array.isArray(data.days) ||
    data.days.length > dates.length ||
    !Array.isArray(data.tournaments) ||
    data.tournaments.length > 3500 ||
    typeof data.tournamentsAvailable !== 'boolean'
  )
    invalid();
  const seen = new Set<string>();
  const stations = new Map<string, string>();
  const activities = new Map<string, VivaExerciseRecommendation>();
  const tournaments = new Map<string, PublicTournamentSummary>();
  let dropped = false;
  let expiresAt = now + 15_000;
  for (const raw of data.days) {
    const day = record(raw);
    if (
      typeof day.date !== 'string' ||
      !dates.includes(day.date) ||
      seen.has(day.date) ||
      typeof day.refreshedAt !== 'number' ||
      day.refreshedAt > now + 5000 ||
      !Array.isArray(day.exercises) ||
      day.exercises.length > 500
    )
      invalid();
    if (day.refreshedAt + 600_000 <= now) continue;
    expiresAt = Math.min(expiresAt, day.refreshedAt + 600_000);
    seen.add(day.date);
    const items = normalizeVivaExerciseRecommendationPayload(day.exercises, {
      publicSplit: true,
      onStationExternalId: (id, station) => stations.set(id, station),
    });
    if (items.length !== day.exercises.length) dropped = true;
    for (const item of items) {
      if (item.kind !== 'TRAINING') {
        dropped = true;
        continue;
      }
      if (localDate(Date.parse(item.startsAt)) !== day.date || activities.has(item.id)) invalid();
      activities.set(item.id, item);
    }
  }
  for (const raw of data.tournaments) {
    const row = record(raw);
    const tournament = publicTournamentSummary(row);
    if (
      !tournament ||
      !dates.includes(localDate(Date.parse(tournament.startsAt))) ||
      tournaments.has(tournament.id)
    ) {
      dropped = true;
      continue;
    }
    tournaments.set(tournament.id, tournament);
    if (typeof row.studioId === 'string' && row.studioId)
      stations.set(tournament.id, localStationAssociationId(row.studioId));
  }
  const incomplete = dropped || seen.size !== dates.length || !data.tournamentsAvailable;
  const schedule: HomeSchedule = {
    activities: [...activities.values()],
    tournaments: [...tournaments.values()],
    stations,
    incomplete,
  };
  return { schedule, expiresAt: incomplete ? Math.min(expiresAt, now + 5000) : expiresAt };
}

// One authenticated CUP range read across concurrent viewers. No viewer data or provider
// transport is held here. A missing credential, cold store or open circuit never starts a Viva job.
export class CupHomeEvents {
  private readonly cache = new Map<string, { schedule: HomeSchedule; expiresAt: number }>();
  private readonly pending = new Map<string, Promise<HomeSchedule>>();
  private failures = 0;
  private retryAt = 0;

  constructor(
    private readonly token: string | undefined,
    private readonly report: (outcome: string, durationMs: number) => void,
    private readonly transport: typeof fetch = fetch,
  ) {}

  async read(input: CupHomeRead): Promise<HomeSchedule> {
    const { tenantId, tenantKey, dates, preview, correlationId } = input;
    if (
      tenantKey !== 'local-padel' ||
      !this.token ||
      this.token.length < 32 ||
      !dates.length ||
      dates.length > 7
    )
      return missingHomeSchedule;
    const key = JSON.stringify([tenantId, dates]);
    const now = Date.now();
    const cached = this.cache.get(key);
    if (cached && cached.expiresAt > now) return cached.schedule;
    if (preview || now < this.retryAt) return missingHomeSchedule;
    const flight = this.pending.get(key);
    if (flight) return flight;
    if (this.pending.size >= 24) return missingHomeSchedule;
    const url = new URL('https://padlhub.su/api/internal/home-events');
    url.search = new URLSearchParams({
      tenant: tenantKey,
      from: dates[0]!,
      to: dates.at(-1)!,
    }).toString();
    const token = this.token;
    const read = Promise.resolve().then(async () => {
      try {
        const response = await this.transport(url, {
          redirect: 'error',
          signal: AbortSignal.timeout(2500),
          headers: {
            Accept: 'application/json',
            'X-Correlation-ID': correlationId,
            'X-Cup-Home-Events-Token': token,
          },
        });
        const result = normalize(await parseResponse(response), dates, Date.now());
        if (this.cache.size >= 24) this.cache.delete(this.cache.keys().next().value!);
        this.cache.set(key, result);
        this.failures = 0;
        this.report(result.schedule.incomplete ? 'partial' : 'success', Date.now() - now);
        return result.schedule;
      } catch {
        if (++this.failures >= 3) this.retryAt = Date.now() + 30_000;
        this.report('unavailable', Date.now() - now);
        return missingHomeSchedule;
      } finally {
        this.pending.delete(key);
      }
    });
    this.pending.set(key, read);
    return read;
  }
}
