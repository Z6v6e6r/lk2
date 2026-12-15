import type { GamePlayerLevel } from '@phub/games';

export function numericPlayerGrade(rating: number): GamePlayerLevel {
  if (rating < 2) return 'D';
  if (rating < 3) return 'D+';
  if (rating < 3.5) return 'C';
  if (rating < 4) return 'C+';
  if (rating < 4.7) return 'B';
  if (rating < 5.5) return 'B+';
  return 'A';
}

type SourceRecord = Readonly<Record<string, unknown>>;

export type DiscoveryPrice = {
  readonly amountMinor: number;
  readonly currency: 'RUB';
  readonly unit: 'PER_PARTICIPANT';
};

export interface DiscoveryRoster {
  readonly names: readonly string[];
  readonly freePlaces: number | null;
  readonly occupied: number;
}

const inactive =
  /CANCEL|DECLIN|FAIL|ERROR|EXPIRE|REFUND|REJECT|VOID|CLOSE|ARCHIVE|LEFT|REMOV|RELEASE|WAITLIST|^RESERVE$/u;
const participantDeadlineMs = 10 * 60_000;

function number(value: unknown): number | undefined {
  const parsed =
    typeof value === 'string' && /^\d+(?:[.,]\d+)?$/u.test(value.trim())
      ? Number(value.trim().replace(',', '.'))
      : value;
  return typeof parsed === 'number' && Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
}

function identifier(value: unknown): string | undefined {
  if (typeof value === 'number' && Number.isSafeInteger(value)) return String(value);
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function status(row: SourceRecord): string {
  return typeof row.status === 'string' ? row.status.trim().toUpperCase() : '';
}

function identityKeys(row: SourceRecord): string[] {
  const id = identifier(row.id ?? row.clientId ?? row.playerId ?? row.userId);
  let phone = identifier(
    row.phoneNorm ?? row.clientPhoneNorm ?? row.phone ?? row.clientPhone,
  )?.replace(/\D/gu, '');
  if (phone?.length === 10) phone = `7${phone}`;
  if (phone?.length === 11 && phone.startsWith('8')) phone = `7${phone.slice(1)}`;
  return [...(id ? [`id:${id}`] : []), ...(phone ? [`phone:${phone}`] : [])];
}

function bookingKeys(row: SourceRecord): string[] {
  const bookings: readonly unknown[] = Array.isArray(row.bookingIds) ? row.bookingIds : [];
  return [row.bookingId, ...bookings].flatMap((value: unknown) => {
    const id = identifier(value);
    return id ? [`booking:${id}`] : [];
  });
}

const offsetInstant =
  /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/u;

export function discoveryTimestamp(value: unknown): number | undefined {
  if (typeof value !== 'string' || !offsetInstant.test(value)) return undefined;
  const day = value.slice(0, 10);
  const calendarDate = Date.parse(day);
  if (!Number.isFinite(calendarDate) || new Date(calendarDate).toISOString().slice(0, 10) !== day)
    return undefined;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function reservationState(
  row: SourceRecord,
  split: SourceRecord,
  now: number,
): 'ACTIVE' | 'INACTIVE' | 'UNKNOWN' {
  const state = status(row);
  if (inactive.test(state)) return 'INACTIVE';
  if (state === 'CONFIRMED' || state === 'PAID') return 'ACTIVE';
  if (state !== 'PAYMENT_PENDING') return 'UNKNOWN';
  const explicit =
    discoveryTimestamp(row.deadlineAt) ??
    discoveryTimestamp(row.expiresAt) ??
    discoveryTimestamp(split.participantDeadlineAt) ??
    discoveryTimestamp(split.participantPaymentDeadlineAt);
  const created = discoveryTimestamp(row.createdAt) ?? discoveryTimestamp(row.updatedAt);
  if (explicit === undefined && created === undefined) return 'UNKNOWN';
  const deadline = Math.min(
    explicit ?? Infinity,
    created === undefined ? Infinity : created + participantDeadlineMs,
  );
  return deadline > now ? 'ACTIVE' : 'INACTIVE';
}

interface Occupant {
  readonly keys: ReadonlySet<string>;
  readonly name: string | null;
}

function addOccupant(occupants: Occupant[], keys: string[], name: string | null): void {
  const combined = new Set(keys);
  for (let index = occupants.length - 1; index >= 0; index -= 1) {
    const existing = occupants[index];
    if (!existing || ![...existing.keys].some((key) => combined.has(key))) continue;
    for (const key of existing.keys) combined.add(key);
    name ??= existing.name;
    occupants.splice(index, 1);
  }
  occupants.push({ keys: combined, name });
}

export function discoveryCapacity(
  booking: SourceRecord | undefined,
  invite: SourceRecord | undefined,
  metadata: SourceRecord | undefined,
  split: SourceRecord | undefined,
): number | undefined {
  const format = metadata?.gameFormat ?? metadata?.format;
  const court = [booking?.roomName, metadata?.roomName, metadata?.courtName, metadata?.courtTitle];
  if (
    (typeof format === 'string' && /singles|1\s*[xх]\s*1|1\s*на\s*1/iu.test(format)) ||
    number(split?.shareCount) === 2 ||
    court.some(
      (name) => typeof name === 'string' && /сингл|single|1\s*[xх]\s*1|1\s*на\s*1/iu.test(name),
    )
  )
    return 2;
  for (const value of [invite?.maxPlayers, metadata?.maxPlayers ?? metadata?.playersLimit]) {
    const supplied = number(value);
    if (supplied !== undefined && supplied > 0) {
      const capacity = Math.floor(supplied);
      return capacity > 0 && capacity <= 32 ? capacity : undefined;
    }
  }
  return 4;
}

/** Mirror LK1's split roster/hold rules before redacting names and removing identities. */
export function discoveryRoster(input: {
  organizer?: SourceRecord;
  players: readonly SourceRecord[];
  organizerInMatch: unknown;
  split?: SourceRecord;
  capacity: number;
  now: number;
  displayName: (value: unknown) => string | null;
}): DiscoveryRoster {
  const { organizer, players, organizerInMatch, split, capacity, now, displayName } = input;
  const organizers = organizer ? identityKeys(organizer) : [];
  const organizerIncluded =
    organizerInMatch === true || (organizerInMatch !== false && players.length === 0);
  const occupants: Occupant[] = [];
  const pendingPlayers: string[][] = [];
  let incomplete = false;
  if (organizerIncluded && organizer) {
    incomplete ||= organizers.length === 0;
    addOccupant(occupants, organizers, displayName(organizer.name));
  }
  for (const player of players) {
    const state = status(player);
    if (inactive.test(state)) continue;
    if (state === 'PAYMENT_PENDING') {
      pendingPlayers.push(identityKeys(player));
      continue;
    }
    if (state && state !== 'CONFIRMED' && state !== 'PAID') incomplete = true;
    const keys = identityKeys(player);
    if (organizerInMatch === false && keys.some((key) => organizers.includes(key))) continue;
    incomplete ||= keys.length === 0;
    addOccupant(
      occupants,
      keys,
      state === 'PAID' || state === 'CONFIRMED' ? displayName(player.name) : null,
    );
  }
  const occupied = occupants.length;
  const names = occupants.flatMap(({ name }) => (name ? [name] : []));
  const paymentIdentityKeys = new Set<string>();
  if (split) {
    if (!Array.isArray(split.payments)) incomplete = true;
    for (const payment of Array.isArray(split.payments) ? split.payments : []) {
      if (!payment || typeof payment !== 'object' || Array.isArray(payment)) {
        incomplete = true;
        continue;
      }
      const row = payment as SourceRecord;
      const identities = identityKeys(row);
      for (const key of identities) paymentIdentityKeys.add(key);
      const reservation = reservationState(row, split, now);
      if (reservation === 'UNKNOWN') incomplete = true;
      if (reservation !== 'ACTIVE') continue;
      const paymentRef = identifier(row.paymentRef);
      const keys = [
        ...identities,
        ...bookingKeys(row),
        ...(paymentRef ? [`payment:${paymentRef}`] : []),
      ];
      incomplete ||= identities.length === 0;
      addOccupant(occupants, keys, null);
    }
  }
  return {
    names: [...new Set(names)].slice(0, capacity),
    freePlaces:
      incomplete || pendingPlayers.some((keys) => !keys.some((key) => paymentIdentityKeys.has(key)))
        ? null
        : Math.max(0, capacity - occupants.length),
    occupied,
  };
}

/** LK1 participant cash price, independent of the organizer's chosen settlement. */
export function discoveryPrice(
  split: SourceRecord | undefined,
  capacity: number,
  durationMs: number,
): DiscoveryPrice | null {
  if (!split) return null;
  const shareCount = number(split.shareCount);
  if ((shareCount !== 2 && shareCount !== 4) || shareCount !== capacity) return null;
  const policy = split.pricingPolicy;
  if (!policy || typeof policy !== 'object' || Array.isArray(policy)) return null;
  const value = policy as SourceRecord;
  const two = number(value.twoTeamsHourlyAmount);
  const four = number(value.fourPlayersHourlyAmount);
  if (
    !identifier(value.id ?? value.pricingPolicyId) ||
    (value.pricingMode ?? value.model) !== 'PER_PARTICIPANT_HOUR' ||
    value.currency !== 'RUB' ||
    two === undefined ||
    four === undefined
  )
    return null;
  // The LK1 display policy snapshot supplies its own rate for the exact game duration.
  // Browser-derived ordinary totals and settlement amounts lack equivalent provenance.
  const minutes = Math.max(1, Math.round(durationMs / 60_000));
  const amountMinor = Math.round((((shareCount === 2 ? two : four) * minutes) / 60) * 100);
  return Number.isSafeInteger(amountMinor)
    ? { amountMinor, currency: 'RUB', unit: 'PER_PARTICIPANT' }
    : null;
}
