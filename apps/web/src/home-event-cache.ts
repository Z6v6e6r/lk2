import type { BookingPreferences, BookingRecommendationPage } from './auth-gateway.js';

type Item = BookingRecommendationPage['items'][number];
type Game = Extract<Item, { kind: 'GAME' }>['game'];
type Activity = Exclude<Item, { kind: 'GAME' }>['activity'];

// The device holds a public display projection, never a response, roster, command or cursor.
export type GridItem =
  | Item
  | {
      readonly kind: 'GAME';
      readonly cardImageUrl?: string | null;
      readonly game: Pick<
        Game,
        | 'id'
        | 'kind'
        | 'title'
        | 'station'
        | 'startsAt'
        | 'endsAt'
        | 'timezone'
        | 'court'
        | 'levelRange'
        | 'participants'
      > & {
        capacity: { total: number | null; open: number | null; occupied: number | null };
      };
    };

export interface HomeEventCache {
  readonly snapshot: {
    readonly cards: GridItem[];
    readonly display: BookingPreferences['recommendationDisplay'];
    readonly preferencesVersion: number;
    readonly expires: number;
  } | null;
  readonly current: () => boolean;
  readonly save: (page: BookingRecommendationPage, preferences: BookingPreferences) => void;
}

const key = 'phub.home.events.v1';
const maxAge = 5 * 60_000;
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
let epoch = 0;

export function clearHomeEvents(): void {
  epoch++;
  try {
    // Change the slot even when empty, so pre-logout writes in other tabs lose ownership.
    window.localStorage.setItem(key, JSON.stringify({ cleared: Date.now() }));
  } catch {
    try {
      window.localStorage.removeItem(key);
    } catch {
      /* Storage is optional. */
    }
  }
}

function project(item: Item) {
  const event = item.kind === 'GAME' ? item.game : item.activity;
  if (
    item.kind === 'GAME' &&
    (item.game.surface !== 'DISCOVER' ||
      item.game.visibility !== 'PUBLIC' ||
      item.game.kind === 'PRIVATE')
  )
    return null;
  if (
    typeof event.id !== 'string' ||
    typeof event.station?.name !== 'string' ||
    typeof event.station.id !== 'string' ||
    typeof event.timezone !== 'string' ||
    typeof event.startsAt !== 'string' ||
    typeof event.endsAt !== 'string' ||
    (item.kind !== 'GAME' && (item.activity.kind !== item.kind || !text(item.activity.title)))
  )
    return null;
  return {
    id: event.id,
    kind: event.kind,
    startsAt: event.startsAt,
    endsAt: event.endsAt,
    timezone: event.timezone,
    station: event.station.name,
    stationId: event.station.id,
    title: item.kind === 'GAME' ? null : item.activity.title,
  };
}

function text(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 160;
}

function readCard(input: unknown, now: number): GridItem | null {
  if (!input || typeof input !== 'object') return null;
  const { id, kind, startsAt, endsAt, timezone, station, stationId, title } = input as Record<
    string,
    unknown
  >;
  if (
    !text(id) ||
    !uuid.test(id) ||
    !text(stationId) ||
    !uuid.test(stationId) ||
    !text(station) ||
    !text(startsAt) ||
    !text(endsAt) ||
    !text(timezone) ||
    !(Date.parse(startsAt) > now && Date.parse(endsAt) > Date.parse(startsAt))
  )
    return null;
  // Validate persisted input before any render-time formatter or link sees it.
  new Intl.DateTimeFormat('ru-RU', { timeZone: timezone });
  const base = {
    id,
    startsAt,
    endsAt,
    timezone,
    station: { id: stationId, name: station },
    levelRange: null,
    capacity: { total: null, open: null },
  };
  if (kind === 'RATING' || kind === 'COACH_GAME' || kind === 'FRIENDLY') {
    return {
      kind: 'GAME',
      game: {
        ...base,
        kind,
        title:
          kind === 'RATING'
            ? 'Рейтинговая игра'
            : kind === 'COACH_GAME'
              ? 'Игра с тренером'
              : 'Товарищеская игра',
        participants: [],
        court: null,
        capacity: { ...base.capacity, occupied: null },
      },
    };
  }
  if ((kind !== 'TRAINING' && kind !== 'TOURNAMENT') || !text(title)) return null;
  const route = (kind === 'TRAINING' ? '/trainings' : '/tournaments') + '?event=' + id;
  const activity: Activity = { ...base, title, kind, host: null, route };
  return { kind, activity, reasons: [] };
}

function readSnapshot(
  raw: string | null,
  owner: string,
  limit: number,
): HomeEventCache['snapshot'] {
  if (!raw || raw.length > 32_768) return null;
  try {
    const { scope, generated, expires, display, preferencesVersion, items } = JSON.parse(
      raw,
    ) as Record<string, unknown>;
    const now = Date.now();
    if (
      scope !== owner ||
      typeof generated !== 'number' ||
      typeof expires !== 'number' ||
      generated > now ||
      expires <= now ||
      expires > generated + maxAge ||
      (display !== 'CARDS' && display !== 'ROWS') ||
      typeof preferencesVersion !== 'number' ||
      !Number.isSafeInteger(preferencesVersion) ||
      !Array.isArray(items) ||
      items.length > limit
    )
      return null;
    const cards = items.map((item: unknown) => readCard(item, now)).filter((card) => card !== null);
    return cards.length ? { cards, display, preferencesVersion, expires } : null;
  } catch {
    return null;
  }
}

// A background tab can sleep past the TTL. Reads independently check the deadline.
function retireWhenDue(storage: Storage, raw: string, expires: number): void {
  const remove = () => {
    try {
      if (storage.getItem(key) === raw) storage.removeItem(key);
    } catch {
      /* The browser may have revoked storage access. */
    }
  };
  if (expires <= Date.now()) remove();
  else window.setTimeout(remove, expires - Date.now());
}

export async function openHomeEvents(
  principal: readonly string[],
  limit: number,
  admitted: () => boolean,
): Promise<HomeEventCache | null> {
  const generation = epoch;
  try {
    if (!admitted() || ![6, 14].includes(limit)) return null;
    const storage = window.localStorage;
    let original = storage.getItem(key);
    const current = () => {
      try {
        return generation === epoch && admitted() && original === storage.getItem(key);
      } catch {
        return false;
      }
    };
    const ownerDigest = crypto.subtle.digest(
      'SHA-256',
      new TextEncoder().encode(JSON.stringify([...principal, limit])),
    );
    // A delayed browser storage/crypto subsystem must not hold up the normal Web path.
    let timeout: number | undefined;
    const digest = await Promise.race([
      ownerDigest,
      new Promise<null>((resolve) => {
        timeout = window.setTimeout(() => resolve(null), 40);
      }),
    ]).finally(() => window.clearTimeout(timeout));
    if (!digest || !current()) return null;
    const scope = btoa(String.fromCharCode(...new Uint8Array(digest)));
    if (original && original.length <= 32768) {
      try {
        const { expires } = JSON.parse(original) as { expires?: unknown };
        if (typeof expires === 'number' && expires <= Date.now() + maxAge) {
          retireWhenDue(storage, original, expires);
          if (expires <= Date.now() && storage.getItem(key) === null) original = null;
        }
      } catch {
        /* readSnapshot treats malformed entries as misses. */
      }
    }
    const snapshot = readSnapshot(original, scope, limit);
    return {
      snapshot,
      current,
      save(page, preferences) {
        if (!current() || page.incomplete) return;
        try {
          const generated = Date.parse(page.generatedAt);
          const expires = Math.min(Date.parse(page.staleAt), generated + maxAge);
          const now = Date.now();
          const items = page.items
            .slice(0, limit)
            .map(project)
            .filter((item) => item && readCard(item, now));
          const usable = items.length > 0 && generated <= now && expires > now;
          const next = usable
            ? JSON.stringify({
                scope,
                generated,
                expires,
                display: preferences.recommendationDisplay,
                preferencesVersion: preferences.version,
                items,
              })
            : JSON.stringify({ cleared: now });
          if (next.length > 32768) return;
          storage.setItem(key, next);
          original = next;
          if (usable) retireWhenDue(storage, next, expires);
        } catch {
          /* Denied or full storage cannot break the live feed. */
        }
      },
    };
  } catch {
    return null;
  }
}
