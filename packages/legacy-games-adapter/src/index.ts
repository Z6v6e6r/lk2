import { createHash } from 'node:crypto';

import type { GameKind, GamePaymentState, GamePlayerLevel, GameVisibility } from '@phub/games';
import { MongoClient, type Document, type Filter } from 'mongodb';

export interface LegacyGameSourceParticipant {
  readonly externalId: string;
  /** Integration-only aliases observed before canonical pseudonymization. */
  readonly externalAliases?: readonly string[];
  readonly displayName: string;
  readonly level: GamePlayerLevel | null;
  readonly levelValue: number | null;
  readonly role: 'ORGANIZER' | 'PLAYER';
  readonly paymentState: Extract<GamePaymentState, 'NOT_REQUIRED' | 'PAID'>;
  /** Integration-only source. The worker must copy it to a PadlHub-owned WebP before projection. */
  readonly avatarSourceUrl: string | null;
}

export interface LegacyParticipantPhotoSource {
  readonly externalId: string;
  /** Integration-only aliases observed before canonical pseudonymization. */
  readonly externalAliases: readonly string[];
  /** Integration-only source. The worker must copy it to PadlHub-owned storage. */
  readonly avatarSourceUrl: string;
}

export interface LegacyGameSourceSnapshot {
  readonly externalId: string;
  /** Integration-only aliases observed before canonical pseudonymization. */
  readonly externalAliases?: readonly string[];
  readonly externalVersion: string;
  /** Explicit source ordering marker. Reminder admission rejects snapshots where it is absent. */
  readonly sourceUpdatedAt?: string | null;
  /** Server-side integration key only; never serialized into a game DTO. */
  readonly vivaExerciseExternalId: string | null;
  readonly title: string;
  readonly kind: GameKind;
  readonly visibility: GameVisibility;
  readonly cancelled: boolean;
  readonly startsAt: string;
  readonly endsAt: string;
  readonly timezone: 'Europe/Moscow';
  readonly station: {
    readonly externalId: string;
    readonly externalAliases?: readonly string[];
    readonly name: string;
    readonly courtExternalId: string | null;
    readonly courtExternalAliases?: readonly string[];
    readonly courtName: string | null;
  };
  readonly capacity: 2 | 4;
  readonly waitlistEnabled: boolean;
  readonly paymentMode: 'ORGANIZER_PAYS' | 'SPLIT';
  readonly levelFrom: GamePlayerLevel | null;
  readonly levelTo: GamePlayerLevel | null;
  readonly organizerExternalId: string;
  readonly participants: readonly LegacyGameSourceParticipant[];
  /** One-way player key proven by the server-side viewer-phone lookup, when present. */
  readonly viewerParticipantExternalId?: string | null;
}

/** Exact recovery observation only: membership is deliberately not payment authority. */
export interface LegacyGameRosterMembershipSnapshot extends Omit<
  LegacyGameSourceSnapshot,
  'participants'
> {
  readonly sourceObservationSha256: string;
  readonly providerExerciseId: string;
  readonly providerStationId: string;
  readonly providerCourtId: string | null;
  readonly participants: readonly (Omit<LegacyGameSourceParticipant, 'paymentState'> & {
    readonly sourceStatus: 'CONFIRMED' | 'PAID';
  })[];
}

export interface LegacyGameOrganizerObservation {
  readonly externalId: string;
  readonly externalVersion: string;
  readonly providerTenantKey: string;
  readonly organizerClientId: string;
}

export interface LegacyGameCreateAnchorObservation {
  readonly externalId: string;
  readonly externalVersion: string;
  readonly sourceUpdatedAt: string;
  readonly providerTenantKey: string;
  readonly organizerClientId: string;
  readonly ratingNumeric: number;
  readonly capturedAt: string;
  readonly individualRule: { readonly minLevel: number; readonly maxLevel: number } | null;
}

export interface LegacyGamesMongoAdapterOptions {
  readonly uri: string;
  readonly dbName?: string;
  readonly collectionName?: string;
  readonly timeoutMs?: number;
  readonly maxAttempts?: number;
  readonly consistency?: 'eventual' | 'reminder-primary';
  readonly sleep?: (milliseconds: number) => Promise<void>;
  readonly onMetric?: (metric: {
    readonly outcome: 'success' | 'failure' | 'retry';
    readonly attempt: number;
    readonly durationMs: number;
  }) => void;
}

/** Private Mongo evidence; deliberately separate from public LegacyGameSourceSnapshot. */
export interface LegacyCreateLocationEvidence {
  readonly gameAliases: readonly string[];
  readonly stationAliases: readonly string[];
  readonly courtAliases: readonly string[];
  readonly studioId: string;
  readonly roomId: string;
  readonly sourceUpdatedAt: string;
}

export function parseLegacyCreateLocationEvidence(row: unknown): LegacyCreateLocationEvidence {
  if (!row || typeof row !== 'object' || Array.isArray(row))
    throw new Error('CREATE_LOCATION_SOURCE_INVALID');
  const value = row as RawLegacyGame;
  const id = value.id;
  const studioId = value.booking?.studioId;
  const roomId = value.booking?.roomId;
  const validId = (input: unknown): input is string =>
    typeof input === 'string' &&
    /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/.test(input) &&
    !/[\r\n]/.test(input);
  const sourceUpdatedAt = isoInstant(value.updatedAt);
  if (!validId(id) || !validId(studioId) || !validId(roomId) || !sourceUpdatedAt)
    throw new Error('CREATE_LOCATION_SOURCE_INVALID');
  return {
    gameAliases: [id, pseudonymousId('game', id)],
    stationAliases: [studioId, pseudonymousId('station', studioId)],
    courtAliases: [roomId, pseudonymousId('court', roomId)],
    studioId,
    roomId,
    sourceUpdatedAt,
  };
}

export interface VivaExerciseOccurrence {
  readonly exerciseExternalId: string;
  readonly startsAt: string;
}

interface RawParticipant {
  readonly [key: string]: unknown;
  readonly id?: unknown;
  readonly name?: unknown;
  readonly rating?: unknown;
  readonly ratingNumeric?: unknown;
  readonly status?: unknown;
  readonly photo?: unknown;
  readonly phone?: unknown;
  readonly phoneNorm?: unknown;
}

interface RawLegacyGame extends Document {
  readonly tenantKey?: unknown;
  readonly payment?: {
    readonly [key: string]: unknown;
    readonly paid?: unknown;
    readonly paymentRef?: unknown;
  };
  readonly id?: unknown;
  readonly status?: unknown;
  readonly archived?: unknown;
  readonly updatedAt?: unknown;
  readonly organizerBookingEvidence?: { readonly source?: unknown; readonly sha256?: unknown };
  readonly invitedPhones?: unknown;
  readonly organizer?: RawParticipant;
  readonly participants?: readonly RawParticipant[];
  readonly settings?: {
    readonly [key: string]: unknown;
    readonly isPrivate?: unknown;
    readonly minRating?: unknown;
    readonly maxRating?: unknown;
    readonly payMode?: unknown;
    readonly ratingGame?: unknown;
  };
  readonly metadata?: {
    readonly [key: string]: unknown;
    readonly gameFormat?: unknown;
    readonly gameTitle?: unknown;
    readonly vivaExerciseId?: unknown;
  };
  readonly booking?: {
    readonly [key: string]: unknown;
    readonly studioId?: unknown;
    readonly studioName?: unknown;
    readonly roomId?: unknown;
    readonly roomName?: unknown;
    readonly bookingIds?: unknown;
    readonly timeFromIso?: unknown;
    readonly timeToIso?: unknown;
    readonly vivaExerciseId?: unknown;
  };
}

const LEGACY_GAME_PROJECTION = {
  id: 1,
  status: 1,
  updatedAt: 1,
  'organizer.id': 1,
  'organizer.name': 1,
  'organizer.rating': 1,
  'organizer.ratingNumeric': 1,
  'organizer.status': 1,
  'organizer.photo': 1,
  // The viewer-phone lookup matches these in memory and never copies them into a snapshot, so a
  // projection without them silently disables the VIEWER_PHONE association proof on this source.
  'organizer.phone': 1,
  'organizer.phoneNorm': 1,
  'participants.id': 1,
  'participants.name': 1,
  'participants.rating': 1,
  'participants.ratingNumeric': 1,
  'participants.status': 1,
  'participants.photo': 1,
  'participants.phone': 1,
  'participants.phoneNorm': 1,
  'settings.isPrivate': 1,
  'settings.minRating': 1,
  'settings.maxRating': 1,
  'settings.payMode': 1,
  'settings.ratingGame': 1,
  'metadata.gameFormat': 1,
  'metadata.gameTitle': 1,
  'metadata.vivaExerciseId': 1,
  'booking.studioId': 1,
  'booking.studioName': 1,
  'booking.roomId': 1,
  'booking.roomName': 1,
  'booking.timeFromIso': 1,
  'booking.timeToIso': 1,
  'booking.vivaExerciseId': 1,
} satisfies Document;

const LEGACY_CREATE_ANCHOR_PROJECTION = {
  ...LEGACY_GAME_PROJECTION,
  createdByFlow: 1,
  revision: 1,
  tenantKey: 1,
  'settings.levelAnchorOrigin': 1,
  'settings.levelAnchor': 1,
  'settings.levelAnchorBinding': 1,
  'settings.levelRestriction': 1,
  'payment.paid': 1,
  'payment.paymentRef': 1,
  'booking.bookingIds': 1,
  'booking.exerciseId': 1,
  organizerBookingEvidence: 1,
  'metadata.splitPayment.organizerPaymentConfirmationSource': 1,
  'metadata.splitPayment.organizerPaymentConfirmedAt': 1,
  'metadata.splitPayment.payments.role': 1,
  'metadata.splitPayment.payments.paymentRef': 1,
  'metadata.splitPayment.payments.clientId': 1,
  'metadata.splitPayment.payments.status': 1,
  'metadata.splitPayment.payments.transactionStatus': 1,
  'metadata.splitPayment.payments.transactionStatusSource': 1,
  'metadata.splitPayment.payments.transactionId': 1,
  'metadata.splitPayment.payments.bookingId': 1,
} satisfies Document;

function stringValue(value: unknown): string | undefined {
  if (typeof value === 'string' && value.trim()) return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return undefined;
}

/**
 * Canonical comparison form for a legacy phone. Mirrors the viewer-scoped legacy community reader so
 * both legacy contours accept the same stored values: `79990000001`, `+7 (999) 000-00-01`,
 * `89990000001` and a bare 10-digit national number all resolve to `79990000001`.
 */
function normalizedPhoneKey(value: unknown): string | undefined {
  const digits = stringValue(value)?.replace(/\D/g, '');
  if (!digits) return undefined;
  if (digits.length === 10) return `7${digits}`;
  if (digits.length === 11 && digits.startsWith('8')) return `7${digits.slice(1)}`;
  return digits.length >= 11 ? digits : undefined;
}

/**
 * The candidate values the Mongo filter can select for one viewer phone. The mirror is documented to
 * hold bare digits (`7XXXXXXXXXX`); these cover the canonical, plus-prefixed, `8`-prefixed, bare
 * national and numeric BSON values, and each of them is resolved back by `normalizedPhoneKey`. A
 * separator-formatted value is not selectable by an exact-match filter, so the beta runbook keeps the
 * stored-shape check that would extend this list instead of silently disabling the proof.
 */
function phoneCandidateForms(phone: string): unknown[] {
  const national = phone.slice(1);
  return [...new Set([phone, `+${phone}`, `8${national}`, national, Number(phone)])];
}

function uuidValue(value: unknown): string | undefined {
  const candidate = stringValue(value);
  return candidate &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(candidate)
    ? candidate
    : undefined;
}

function httpsUrl(value: unknown): string | undefined {
  const candidate = stringValue(value);
  if (!candidate) return undefined;
  try {
    const url = new URL(candidate);
    return url.protocol === 'https:' && !url.username && !url.password ? url.toString() : undefined;
  } catch {
    return undefined;
  }
}

function numericValue(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value.replace(',', '.'));
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

function playerLevel(value: unknown): GamePlayerLevel | null {
  const label = stringValue(value)?.toUpperCase();
  if (label && ['D', 'D+', 'C', 'C+', 'B', 'B+', 'A'].includes(label)) {
    return label as GamePlayerLevel;
  }
  const rating = numericValue(value);
  if (rating === undefined) return null;
  if (rating < 2) return 'D';
  if (rating < 3) return 'D+';
  if (rating < 3.5) return 'C';
  if (rating < 4) return 'C+';
  if (rating < 4.7) return 'B';
  if (rating < 5.5) return 'B+';
  return 'A';
}

function playerLevelValue(value: unknown): number | null {
  const rating = numericValue(value);
  return rating !== undefined && rating >= 0 && rating <= 10 ? rating : null;
}

function pseudonymousId(entityType: string, externalId: string): string {
  return createHash('sha256')
    .update(`phub-local-public-clone-v1:${entityType}:${externalId}`)
    .digest('hex');
}

/**
 * Produces the same one-way local association key used by the public legacy clone. The raw Viva
 * exercise UUID is used only in memory while matching the two server-side sources and is never
 * persisted by the local bridge.
 */
export function localVivaExerciseAssociationId(externalId: string): string {
  const normalized = uuidValue(externalId);
  if (!normalized) throw new Error('VIVA_EXERCISE_ID_INVALID');
  return pseudonymousId('viva-exercise', normalized);
}

/** Matches a Viva profile to the anonymized local player key without persisting the raw UUID. */
export function localVivaProfileAssociationId(externalId: string): string {
  const normalized = stringValue(externalId);
  if (!normalized) throw new Error('VIVA_PROFILE_ID_INVALID');
  return pseudonymousId('player', normalized);
}

function sanitizeSnapshot(
  snapshot: LegacyGameSourceSnapshot,
  includeSourceAliases = false,
): LegacyGameSourceSnapshot {
  const aliases = (canonicalId: string, values: readonly (string | null | undefined)[]) =>
    [
      ...new Set(
        values
          .map((value) => stringValue(value))
          .filter((value): value is string => Boolean(value)),
      ),
    ].filter((value) => value !== canonicalId);
  const participants = snapshot.participants.map((item) => {
    const externalId = localVivaProfileAssociationId(item.externalId);
    return {
      ...item,
      externalId,
      ...(includeSourceAliases
        ? {
            externalAliases: aliases(externalId, [
              item.externalId,
              ...(item.externalAliases ?? []),
            ]),
          }
        : {}),
    };
  });
  const externalId = pseudonymousId('game', snapshot.externalId);
  const stationExternalId = pseudonymousId('station', snapshot.station.externalId);
  const courtExternalId = snapshot.station.courtExternalId
    ? pseudonymousId('court', snapshot.station.courtExternalId)
    : null;
  return {
    ...snapshot,
    externalId,
    ...(includeSourceAliases
      ? {
          externalAliases: aliases(externalId, [
            snapshot.externalId,
            ...(snapshot.externalAliases ?? []),
          ]),
        }
      : {}),
    vivaExerciseExternalId: snapshot.vivaExerciseExternalId
      ? localVivaExerciseAssociationId(snapshot.vivaExerciseExternalId)
      : null,
    // A public game's title is presentation data, not an integration identifier. Preserve it so
    // Home renders the name the organizer gave the game while IDs remain pseudonymous.
    title: snapshot.title,
    station: {
      ...snapshot.station,
      externalId: stationExternalId,
      ...(includeSourceAliases
        ? {
            externalAliases: aliases(stationExternalId, [
              snapshot.station.externalId,
              ...(snapshot.station.externalAliases ?? []),
            ]),
          }
        : {}),
      courtExternalId,
      ...(includeSourceAliases
        ? {
            courtExternalAliases: courtExternalId
              ? aliases(courtExternalId, [
                  snapshot.station.courtExternalId,
                  ...(snapshot.station.courtExternalAliases ?? []),
                ])
              : [],
          }
        : {}),
    },
    organizerExternalId: localVivaProfileAssociationId(snapshot.organizerExternalId),
    viewerParticipantExternalId: snapshot.viewerParticipantExternalId
      ? localVivaProfileAssociationId(snapshot.viewerParticipantExternalId)
      : null,
    participants,
  };
}

function normalizeMongoSnapshot(snapshot: LegacyGameSourceSnapshot): LegacyGameSourceSnapshot {
  return sanitizeSnapshot(snapshot, true);
}

function observedOrganizer(
  raw: RawLegacyGame,
  snapshot: LegacyGameSourceSnapshot,
): LegacyGameOrganizerObservation | undefined {
  const proof = raw.organizerBookingEvidence;
  const booking = raw.booking;
  const validId = (v: unknown): v is string =>
    typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/u.test(v);
  const providerTenantKey = raw.tenantKey;
  const organizerClientId = raw.organizer?.id;
  if (
    !proof ||
    proof.source !== 'LK1_AUTHENTICATED_BOOKING_V1' ||
    typeof proof.sha256 !== 'string' ||
    !/^[0-9a-f]{64}$/.test(proof.sha256) ||
    raw.createdByFlow !== true ||
    raw.status !== 'PAID' ||
    raw.payment?.paid !== true ||
    raw.settings?.isPrivate !== true ||
    snapshot.cancelled ||
    !validId(providerTenantKey) ||
    !validId(raw.id) ||
    !validId(organizerClientId) ||
    !validId(booking?.vivaExerciseId) ||
    !validId(booking.studioId) ||
    !validId(booking.roomId) ||
    !Array.isArray(booking.bookingIds) ||
    booking.bookingIds.length > 16 ||
    !booking.bookingIds.every(validId)
  )
    return undefined;
  const matchingBookings = [...new Set(booking.bookingIds)].filter(
    (bookingId) =>
      createHash('sha256')
        .update(
          JSON.stringify([
            proof.source,
            providerTenantKey,
            raw.id,
            organizerClientId,
            booking.vivaExerciseId,
            bookingId,
            booking.studioId,
            booking.roomId,
            snapshot.startsAt,
            snapshot.endsAt,
          ]),
        )
        .digest('hex') === proof.sha256,
  );
  if (matchingBookings.length !== 1) return undefined;
  return {
    externalId: snapshot.externalId,
    externalVersion: snapshot.externalVersion,
    providerTenantKey,
    organizerClientId,
  };
}

function observedCreateAnchor(
  raw: RawLegacyGame,
  snapshot: LegacyGameSourceSnapshot,
): LegacyGameCreateAnchorObservation | undefined {
  const record = (value: unknown) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : undefined;
  const exactId = (value: unknown): value is string =>
    typeof value === 'string' && /^[A-Za-z0-9._:-]{1,200}$/.test(value);
  const numeric = (value: unknown): value is number =>
    typeof value === 'number' && value >= 1 && value <= 7 && Number(value.toFixed(5)) === value;
  const anchor = record(raw.settings?.levelAnchor);
  const payment = record(raw.payment);
  const split = record(raw.metadata?.splitPayment);
  const paymentRef = payment?.paymentRef;
  const tenantKey: unknown = raw.tenantKey;
  const organizerClientId = raw.organizer?.id;
  const capturedAt = anchor?.capturedAt;
  const confirmedAt = isoInstant(split?.organizerPaymentConfirmedAt);
  const observedAt = snapshot.sourceUpdatedAt;
  const binding = raw.settings?.levelAnchorBinding;
  const exerciseId = raw.booking?.vivaExerciseId ?? raw.booking?.exerciseId;
  const stationId = raw.booking?.studioId;
  const roomId = raw.booking?.roomId;
  if (
    raw.createdByFlow !== true ||
    !Number.isSafeInteger(raw.revision) ||
    raw.revision < 2 ||
    raw.status !== 'PAID' ||
    snapshot.paymentMode !== 'SPLIT' ||
    raw.settings?.levelAnchorOrigin !== 'LK1_HUB_VERIFIED_PAYMENT_V1' ||
    typeof binding !== 'string' ||
    !/^[a-f0-9]{64}$/.test(binding) ||
    !anchor ||
    anchor.schemaVersion !== 1 ||
    anchor.source !== 'CUP_CANONICAL' ||
    anchor.scale !== 'padel-rating-grade-v1' ||
    !numeric(anchor.ratingNumeric) ||
    !exactId(tenantKey) ||
    !exactId(organizerClientId) ||
    !exactId(exerciseId) ||
    !uuidValue(exerciseId) ||
    snapshot.vivaExerciseExternalId !== localVivaExerciseAssociationId(exerciseId) ||
    !exactId(stationId) ||
    !exactId(roomId) ||
    anchor.organizerClientId !== organizerClientId ||
    typeof capturedAt !== 'string' ||
    capturedAt !== isoInstant(capturedAt) ||
    !confirmedAt ||
    !observedAt ||
    capturedAt > confirmedAt ||
    capturedAt > snapshot.startsAt ||
    confirmedAt > observedAt ||
    payment?.paid !== true ||
    !exactId(paymentRef) ||
    split?.organizerPaymentConfirmationSource !== 'viva_transaction_readback' ||
    !Array.isArray(split.payments)
  )
    return undefined;

  const organizerPayments = split.payments.map(record).filter((row) => row?.role === 'ORGANIZER');
  const original = organizerPayments[0];
  const bookingIds = raw.booking?.bookingIds;
  if (
    organizerPayments.length !== 1 ||
    original?.paymentRef !== paymentRef ||
    original.clientId !== organizerClientId ||
    original.status !== 'PAID' ||
    original.transactionStatus !== 'PAID' ||
    original.transactionStatusSource !== 'viva_transaction_readback' ||
    !exactId(original.transactionId) ||
    !exactId(original.bookingId) ||
    !Array.isArray(bookingIds) ||
    !bookingIds.includes(original.bookingId)
  )
    return undefined;

  const restriction = raw.settings?.levelRestriction;
  let individualRule: LegacyGameCreateAnchorObservation['individualRule'] = null;
  if (restriction !== null) {
    const bounds = record(restriction);
    if (
      !bounds ||
      Object.keys(bounds).sort().join() !== 'maxLevel,minLevel,schemaVersion' ||
      bounds.schemaVersion !== 1 ||
      !numeric(bounds.minLevel) ||
      !numeric(bounds.maxLevel) ||
      bounds.minLevel > bounds.maxLevel
    )
      return undefined;
    individualRule = { minLevel: bounds.minLevel, maxLevel: bounds.maxLevel };
  }
  // The LK1 payment owner publishes this fingerprint with the immutable anchor. Recompute it
  // from the exact game and receipt fields so later edits cannot transfer the anchor.
  const observedBinding = createHash('sha256')
    .update(
      JSON.stringify([
        tenantKey,
        organizerClientId,
        paymentRef,
        exerciseId,
        original.bookingId,
        original.transactionId,
        stationId,
        roomId,
        snapshot.startsAt,
        snapshot.endsAt,
        individualRule?.minLevel ?? null,
        individualRule?.maxLevel ?? null,
      ]),
    )
    .digest('hex');
  if (binding !== observedBinding) return undefined;

  return {
    externalId: snapshot.externalId,
    externalVersion: snapshot.externalVersion,
    sourceUpdatedAt: observedAt,
    providerTenantKey: tenantKey,
    organizerClientId,
    ratingNumeric: anchor.ratingNumeric,
    capturedAt,
    individualRule,
  };
}

function normalizeMongoParticipantPhoto(
  raw: RawParticipant,
): LegacyParticipantPhotoSource | undefined {
  const sourceExternalId = stringValue(raw.id);
  const avatarSourceUrl = httpsUrl(raw.photo);
  if (!sourceExternalId || !avatarSourceUrl) return undefined;
  const externalId = localVivaProfileAssociationId(sourceExternalId);
  return {
    externalId,
    externalAliases: sourceExternalId === externalId ? [] : [sourceExternalId],
    avatarSourceUrl,
  };
}

function participantPhotoPipeline(externalIds: readonly string[]): Document[] {
  return [
    {
      $match: {
        archived: { $ne: true },
        status: { $in: ['PAID', 'CANCELLED'] },
        $or: [
          { 'organizer.id': { $in: externalIds } },
          { 'participants.id': { $in: externalIds } },
        ],
      },
    },
    {
      $project: {
        updatedAt: 1,
        players: {
          $concatArrays: [[{ $ifNull: ['$organizer', null] }], { $ifNull: ['$participants', []] }],
        },
      },
    },
    { $unwind: '$players' },
    {
      $match: {
        'players.id': { $in: externalIds },
        'players.photo': { $type: 'string' },
      },
    },
    { $sort: { updatedAt: -1, _id: -1 } },
    { $group: { _id: '$players.id', player: { $first: '$players' } } },
    { $project: { _id: 0, player: 1 } },
    { $limit: externalIds.length },
  ];
}

function isoInstant(value: unknown): string | undefined {
  const raw = stringValue(value);
  if (!raw || Number.isNaN(Date.parse(raw))) return undefined;
  return new Date(raw).toISOString();
}

const VIVA_EXERCISE_TIME_TOLERANCE_MS = 5 * 60 * 1_000;

function vivaExerciseOccurrences(
  input: readonly VivaExerciseOccurrence[] | undefined,
): readonly VivaExerciseOccurrence[] {
  const occurrences = new Map<string, VivaExerciseOccurrence>();
  for (const item of input ?? []) {
    const exerciseExternalId = uuidValue(item.exerciseExternalId);
    const startsAt = isoInstant(item.startsAt);
    if (!exerciseExternalId || !startsAt) continue;
    occurrences.set(`${exerciseExternalId}:${startsAt}`, { exerciseExternalId, startsAt });
  }
  return [...occurrences.values()].slice(0, 100);
}

function matchesVivaExerciseOccurrence(
  snapshot: LegacyGameSourceSnapshot,
  occurrences: readonly VivaExerciseOccurrence[],
): boolean {
  if (occurrences.length === 0) return true;
  if (!snapshot.vivaExerciseExternalId) return false;
  const startsAt = Date.parse(snapshot.startsAt);
  return occurrences.some(
    (occurrence) =>
      occurrence.exerciseExternalId === snapshot.vivaExerciseExternalId &&
      Math.abs(Date.parse(occurrence.startsAt) - startsAt) <= VIVA_EXERCISE_TIME_TOLERANCE_MS,
  );
}

function participant(
  raw: RawParticipant,
  organizerExternalId: string,
): LegacyGameSourceParticipant | undefined {
  const externalId = stringValue(raw.id);
  const displayName = stringValue(raw.name);
  if (!externalId || !displayName) return undefined;
  const rating = raw.ratingNumeric ?? raw.rating;
  return {
    externalId,
    displayName,
    level: playerLevel(rating),
    levelValue: playerLevelValue(rating),
    role: externalId === organizerExternalId ? 'ORGANIZER' : 'PLAYER',
    paymentState: 'PAID',
    avatarSourceUrl: httpsUrl(raw.photo) ?? null,
  };
}

function mapLegacyGame(
  raw: RawLegacyGame,
  viewerPhoneE164?: string,
): LegacyGameSourceSnapshot | undefined {
  const externalId = stringValue(raw.id);
  const organizerExternalId = stringValue(raw.organizer?.id);
  const organizerName = stringValue(raw.organizer?.name);
  const startsAt = isoInstant(raw.booking?.timeFromIso);
  const endsAt = isoInstant(raw.booking?.timeToIso);
  const stationExternalId = stringValue(raw.booking?.studioId);
  const stationName = stringValue(raw.booking?.studioName);
  const legacyStatus = stringValue(raw.status);
  if (
    !externalId ||
    !organizerExternalId ||
    !organizerName ||
    !startsAt ||
    !endsAt ||
    Date.parse(endsAt) <= Date.parse(startsAt) ||
    !stationExternalId ||
    !stationName ||
    (legacyStatus !== 'PAID' && legacyStatus !== 'CANCELLED')
  ) {
    return undefined;
  }

  const organizer = participant(raw.organizer ?? {}, organizerExternalId) ?? {
    externalId: organizerExternalId,
    displayName: organizerName,
    level: playerLevel(raw.organizer?.ratingNumeric ?? raw.organizer?.rating),
    levelValue: playerLevelValue(raw.organizer?.ratingNumeric ?? raw.organizer?.rating),
    role: 'ORGANIZER' as const,
    paymentState: 'PAID' as const,
    avatarSourceUrl: httpsUrl(raw.organizer?.photo) ?? null,
  };
  const participantMap = new Map<string, LegacyGameSourceParticipant>([
    [organizerExternalId, organizer],
  ]);
  for (const item of raw.participants ?? []) {
    const normalized = participant(item, organizerExternalId);
    if (normalized) {
      const existing = participantMap.get(normalized.externalId);
      participantMap.set(normalized.externalId, {
        ...existing,
        ...normalized,
        avatarSourceUrl: normalized.avatarSourceUrl ?? existing?.avatarSourceUrl ?? null,
      });
    }
  }
  const format = stringValue(raw.metadata?.gameFormat);
  const capacity: 2 | 4 = format === 'singles' ? 2 : 4;
  const participants = [...participantMap.values()].slice(0, capacity);
  const viewerPhone = normalizedPhoneKey(viewerPhoneE164);
  const viewerParticipantExternalId = viewerPhone
    ? [raw.organizer, ...(raw.participants ?? [])].find(
        (item) =>
          // An empty or unusable stored `phoneNorm` must fall through to the plain phone.
          (normalizedPhoneKey(item?.phoneNorm) ?? normalizedPhoneKey(item?.phone)) ===
            viewerPhone && stringValue(item?.id) !== undefined,
      )?.id
    : undefined;
  const minRating = playerLevel(raw.settings?.minRating);
  const maxRating = playerLevel(raw.settings?.maxRating);
  const sourceUpdatedAt = isoInstant(raw.updatedAt) ?? null;
  const updatedAt = sourceUpdatedAt ?? startsAt;
  const ratingGame = raw.settings?.ratingGame === true;
  const title =
    stringValue(raw.metadata?.gameTitle) ??
    `${ratingGame ? 'Рейтинговая' : 'Открытая'} игра ${capacity === 2 ? '1×1' : '2×2'}`;
  const visibility = raw.settings?.isPrivate === true ? 'PRIVATE' : 'PUBLIC';
  const station = {
    externalId: stationExternalId,
    name: stationName,
    courtExternalId: stringValue(raw.booking?.roomId) ?? null,
    courtName: stringValue(raw.booking?.roomName) ?? null,
  };
  const paymentMode = stringValue(raw.settings?.payMode) === 'split' ? 'SPLIT' : 'ORGANIZER_PAYS';
  const vivaExerciseExternalId =
    uuidValue(raw.metadata?.vivaExerciseId) ?? uuidValue(raw.booking?.vivaExerciseId) ?? null;
  const externalVersion = createHash('sha256')
    .update(
      JSON.stringify({
        snapshotContractVersion: 2,
        updatedAt,
        legacyStatus,
        title,
        ratingGame,
        visibility,
        startsAt,
        endsAt,
        station,
        vivaExerciseExternalId,
        capacity,
        paymentMode,
        minRating,
        maxRating,
        participants: participants.map((item) => ({
          externalId: item.externalId,
          displayName: item.displayName,
          level: item.level,
          levelValue: item.levelValue,
          role: item.role,
          paymentState: item.paymentState,
        })),
      }),
    )
    .digest('hex');

  return {
    externalId,
    externalVersion,
    sourceUpdatedAt,
    vivaExerciseExternalId,
    title,
    kind: ratingGame ? 'RATING' : 'FRIENDLY',
    visibility,
    cancelled: legacyStatus === 'CANCELLED',
    startsAt,
    endsAt,
    timezone: 'Europe/Moscow',
    station,
    capacity,
    waitlistEnabled: true,
    paymentMode,
    levelFrom: minRating,
    levelTo: maxRating,
    organizerExternalId,
    participants,
    viewerParticipantExternalId: stringValue(viewerParticipantExternalId) ?? null,
  };
}

/** Reminder audience is stricter than the generic legacy projection: only source-authenticated
 * PAID roster entries may become recipients. This deliberately leaves generic adapter semantics
 * unchanged for existing consumers. */
function mapLegacyGameReminder(raw: RawLegacyGame): LegacyGameSourceSnapshot | undefined {
  const snapshot = mapLegacyGame(raw);
  if (!snapshot) return undefined;
  const organizerExternalId = stringValue(raw.organizer?.id);
  if (!organizerExternalId) return undefined;
  const paid = new Map<string, LegacyGameSourceParticipant>();
  for (const player of [raw.organizer, ...(raw.participants ?? [])]) {
    if (stringValue(player?.status) !== 'PAID') continue;
    const mapped = participant(player ?? {}, organizerExternalId);
    if (!mapped) return undefined;
    paid.set(mapped.externalId, mapped);
  }
  if (paid.size > snapshot.capacity) return undefined;
  return {
    ...snapshot,
    participants: [...paid.values()],
  };
}

/** Destructive exact recovery must prove every source seat, rather than inheriting the generic
 * mapper's synthetic PAID default or its capacity truncation. Unknown statuses are not payment proof.
 * Reject the entire source; filtering would incorrectly retire a current participant. */
function mapExactPaidRoster(raw: RawLegacyGame): LegacyGameSourceSnapshot | undefined {
  if (raw.status !== 'PAID' || raw.organizer?.status !== 'PAID' || !Array.isArray(raw.participants))
    return undefined;
  const organizerId = stringValue(raw.organizer.id);
  if (!organizerId) return undefined;
  const organizer = participant(raw.organizer, organizerId);
  if (!organizer) return undefined;
  const players = new Map([[organizerId, organizer]]);
  let organizerRepeated = false;
  for (const player of raw.participants as readonly RawParticipant[]) {
    if (!player || typeof player !== 'object' || player.status !== 'PAID') return undefined;
    const mapped = participant(player, organizerId);
    if (!mapped) return undefined;
    const previous = players.get(mapped.externalId);
    if (previous) {
      if (
        mapped.externalId !== organizerId ||
        organizerRepeated ||
        JSON.stringify(previous) !== JSON.stringify(mapped)
      )
        return undefined;
      organizerRepeated = true;
    } else players.set(mapped.externalId, mapped);
  }
  const capacity = stringValue(raw.metadata?.gameFormat) === 'singles' ? 2 : 4;
  if (players.size > capacity) return undefined;
  const snapshot = mapLegacyGame(raw);
  if (!snapshot || snapshot.participants.length !== players.size) return undefined;
  return snapshot;
}

function mapExactRosterMembership(
  raw: RawLegacyGame,
): LegacyGameRosterMembershipSnapshot | undefined {
  const allowed = (status: unknown): status is 'CONFIRMED' | 'PAID' =>
    status === 'CONFIRMED' || status === 'PAID';
  if (
    raw.status !== 'PAID' ||
    !raw.organizer ||
    !allowed(raw.organizer.status) ||
    !Array.isArray(raw.participants)
  )
    return undefined;
  const organizerId = stringValue(raw.organizer.id);
  const exerciseId =
    uuidValue(raw.metadata?.vivaExerciseId) ?? uuidValue(raw.booking?.vivaExerciseId);
  const stationId = stringValue(raw.booking?.studioId);
  if (!organizerId || !exerciseId || !stationId) return undefined;
  const organizer = participant(raw.organizer, organizerId);
  if (!organizer) return undefined;
  const players = new Map([
    [organizerId, { participant: organizer, status: raw.organizer.status }],
  ]);
  let organizerRepeated = false;
  for (const player of raw.participants as readonly RawParticipant[]) {
    if (!player || typeof player !== 'object' || !allowed(player.status)) return undefined;
    const mapped = participant(player, organizerId);
    if (!mapped) return undefined;
    const previous = players.get(mapped.externalId);
    if (previous) {
      if (
        mapped.externalId !== organizerId ||
        organizerRepeated ||
        previous.status !== player.status ||
        JSON.stringify(previous.participant) !== JSON.stringify(mapped)
      )
        return undefined;
      organizerRepeated = true;
    } else players.set(mapped.externalId, { participant: mapped, status: player.status });
  }
  const capacity = stringValue(raw.metadata?.gameFormat) === 'singles' ? 2 : 4;
  if (players.size !== capacity || capacity !== 4) return undefined;
  const legacy = mapLegacyGame(raw);
  if (!legacy || legacy.participants.length !== players.size) return undefined;
  const { participants, ...base } = normalizeMongoSnapshot(legacy);
  const statuses = new Map(
    [...players].map(([id, p]) => [localVivaProfileAssociationId(id), p.status]),
  );
  const members = participants.map((p) => ({
    externalId: p.externalId,
    ...(p.externalAliases ? { externalAliases: p.externalAliases } : {}),
    displayName: p.displayName,
    level: p.level,
    levelValue: p.levelValue,
    role: p.role,
    avatarSourceUrl: p.avatarSourceUrl,
    sourceStatus: statuses.get(p.externalId)!,
  }));
  const providerCourtId = stringValue(raw.booking?.roomId) ?? null;
  return {
    ...base,
    providerExerciseId: exerciseId,
    providerStationId: stationId,
    providerCourtId,
    sourceObservationSha256: createHash('sha256')
      .update(
        JSON.stringify({
          schema: 'PHUB_EXACT_ROSTER_MEMBERSHIP_OBSERVATION_V1',
          sourceVersion: base.externalVersion,
          providerExerciseId: exerciseId,
          providerStationId: stationId,
          providerCourtId,
          members: [...players]
            .map(([id, p]) => [id, p.status])
            .sort(([a], [b]) => a!.localeCompare(b!)),
        }),
      )
      .digest('hex'),
    participants: members,
  };
}

function defaultSleep(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

export class LegacyGamesMongoAdapter {
  public constructor(private readonly options: LegacyGamesMongoAdapterOptions) {
    if (!options.uri.trim()) throw new Error('LEGACY_GAMES_MONGODB_URI_REQUIRED');
    const attempts = options.maxAttempts ?? 2;
    if (!Number.isInteger(attempts) || attempts < 1 || attempts > 2) {
      throw new Error('LEGACY_GAMES_MAX_ATTEMPTS_INVALID');
    }
  }

  /** Exact historical source rows, including archived/cancelled games. No participants or cache. */
  public async readCreateLocationEvidence(
    externalIds: readonly string[],
  ): Promise<readonly LegacyCreateLocationEvidence[]> {
    if (externalIds.length === 0) return [];
    if (
      externalIds.length > 10_000 ||
      externalIds.some(
        (id) =>
          typeof id !== 'string' ||
          !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/.test(id) ||
          /[\r\n]/.test(id),
      )
    )
      throw new Error('CREATE_LOCATION_SOURCE_INPUT_INVALID');
    const client = new MongoClient(this.options.uri, {
      serverSelectionTimeoutMS: 5_000,
      connectTimeoutMS: 5_000,
      socketTimeoutMS: 5_000,
      maxPoolSize: 1,
      retryReads: false,
      readPreference: 'primary',
      readConcern: { level: 'majority' },
    });
    try {
      await client.connect();
      const rows = await client
        .db(this.options.dbName ?? 'games')
        .collection(this.options.collectionName ?? 'lk_games')
        .find(
          { id: { $in: [...new Set(externalIds)] } },
          {
            projection: { _id: 0, id: 1, updatedAt: 1, 'booking.studioId': 1, 'booking.roomId': 1 },
            maxTimeMS: 5_000,
          },
        )
        .limit(10_001)
        .toArray();
      if (rows.length > 10_000) throw new Error('CREATE_LOCATION_SOURCE_LIMIT');
      const evidence = rows.map(parseLegacyCreateLocationEvidence);
      if (new Set(evidence.map((row) => row.gameAliases[0])).size !== evidence.length)
        throw new Error('CREATE_LOCATION_SOURCE_AMBIGUOUS');
      return evidence;
    } catch {
      throw new Error('CREATE_LOCATION_SOURCE_UNAVAILABLE');
    } finally {
      await client.close();
    }
  }

  public async read(input: {
    readonly from: string;
    readonly to: string;
    readonly limit: number;
  }): Promise<readonly LegacyGameSourceSnapshot[]> {
    const from = isoInstant(input.from);
    const to = isoInstant(input.to);
    if (!from || !to || Date.parse(to) <= Date.parse(from)) {
      throw new Error('LEGACY_GAMES_DATE_RANGE_INVALID');
    }
    if (!Number.isInteger(input.limit) || input.limit < 1 || input.limit > 500) {
      throw new Error('LEGACY_GAMES_LIMIT_INVALID');
    }

    return (
      await this.readMatching({
        filter: {
          archived: { $ne: true },
          status: { $in: ['PAID', 'CANCELLED'] },
          'booking.timeFromIso': { $gte: from, $lt: to },
        },
        limit: input.limit,
        sort: { 'booking.timeFromIso': 1, _id: 1 },
      })
    ).map(normalizeMongoSnapshot);
  }

  /** Private paid CREATE observation, used only by the roster importer. */
  public async readTrustedRosterWindow(input: {
    readonly from: string;
    readonly to: string;
    readonly limit: number;
  }): Promise<{
    readonly snapshots: readonly LegacyGameSourceSnapshot[];
    readonly createAnchors: readonly LegacyGameCreateAnchorObservation[];
    readonly organizers: readonly LegacyGameOrganizerObservation[];
  }> {
    const from = isoInstant(input.from);
    const to = isoInstant(input.to);
    if (!from || !to || Date.parse(to) <= Date.parse(from))
      throw new Error('LEGACY_GAMES_DATE_RANGE_INVALID');
    if (!Number.isInteger(input.limit) || input.limit < 1 || input.limit > 500)
      throw new Error('LEGACY_GAMES_LIMIT_INVALID');
    const rows = await this.readMatching({
      filter: {
        archived: { $ne: true },
        status: { $in: ['PAID', 'CANCELLED'] },
        'booking.timeFromIso': { $gte: from, $lt: to },
      },
      limit: input.limit,
      sort: { 'booking.timeFromIso': 1, _id: 1 },
      observeCreateAnchor: true,
      mapper(raw) {
        const mapped = mapLegacyGame(raw);
        if (!mapped) return undefined;
        const snapshot = normalizeMongoSnapshot(mapped);
        return {
          snapshot,
          anchor: observedCreateAnchor(raw, snapshot),
          organizer: observedOrganizer(raw, snapshot),
        };
      },
    });
    return {
      snapshots: rows.map((row) => row.snapshot),
      createAnchors: rows.flatMap((row) => (row.anchor ? [row.anchor] : [])),
      organizers: rows.flatMap((row) => (row.organizer ? [row.organizer] : [])),
    };
  }

  /** Complete, primary/majority reminder window. A full page is rejected because the caller cannot
   * prove that a later source row was not truncated. */
  public async readReminderWindow(input: {
    readonly from: string;
    readonly to: string;
    readonly limit: number;
  }): Promise<readonly LegacyGameSourceSnapshot[]> {
    const from = isoInstant(input.from);
    const to = isoInstant(input.to);
    if (!from || !to || Date.parse(to) <= Date.parse(from))
      throw new Error('LEGACY_GAMES_DATE_RANGE_INVALID');
    if (!Number.isInteger(input.limit) || input.limit < 1 || input.limit > 500)
      throw new Error('LEGACY_GAMES_LIMIT_INVALID');
    const snapshots = await this.readMatching({
      filter: {
        archived: { $ne: true },
        status: { $in: ['PAID', 'CANCELLED'] },
        'booking.timeFromIso': { $gte: from, $lt: to },
      },
      limit: input.limit + 1,
      sort: { 'booking.timeFromIso': 1, _id: 1 },
      strict: true,
      reminderOnly: true,
    });
    if (snapshots.length > input.limit) throw new Error('LEGACY_GAMES_SOURCE_LIMIT_EXCEEDED');
    return snapshots.map(normalizeMongoSnapshot);
  }

  /** Server-side evidence for an invitation freshly confirmed by the authenticated organizer. */
  public async readConfirmedInviteCandidate(input: {
    readonly externalGameId: string;
    readonly organizerClientId: string;
    readonly recipientPhoneE164: string;
  }): Promise<string | null> {
    const phone = normalizedPhoneKey(input.recipientPhoneE164);
    if (!phone || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/u.test(input.externalGameId)) return null;
    const primary = new LegacyGamesMongoAdapter({
      ...this.options,
      consistency: 'reminder-primary',
      maxAttempts: 1,
    });
    const exact = await primary.readMatching({
      filter: { id: input.externalGameId },
      projection: { ...LEGACY_CREATE_ANCHOR_PROJECTION, archived: 1, invitedPhones: 1 },
      limit: 2,
      sort: { _id: 1 },
      mapper: (raw) => ({ raw }),
    });
    const evidence = exact.length === 1 ? exact[0]?.raw : undefined;
    if (
      !evidence ||
      evidence.archived === true ||
      evidence.status !== 'PAID' ||
      evidence.settings?.isPrivate !== true ||
      stringValue(evidence.organizer?.id) !== input.organizerClientId ||
      !Array.isArray(evidence.invitedPhones) ||
      !evidence.invitedPhones.some((candidate) => normalizedPhoneKey(candidate) === phone)
    )
      return null;
    const mapped = mapLegacyGame(evidence);
    if (!mapped) return null;
    const verified = observedOrganizer(evidence, normalizeMongoSnapshot(mapped));
    return verified?.externalVersion ?? null;
  }

  /** Exact current reads for already tracked games. These bypass the future window so cancellation,
   * deletion and a move beyond the horizon can invalidate a pending reminder. */
  public async readByExternalIds(input: {
    readonly externalIds: readonly string[];
    readonly limit: number;
  }): Promise<readonly LegacyGameSourceSnapshot[]> {
    const externalIds = [
      ...new Set(input.externalIds.map((value) => stringValue(value)).filter(Boolean)),
    ] as string[];
    if (externalIds.length === 0) return [];
    if (!Number.isInteger(input.limit) || input.limit < 1 || input.limit > 500)
      throw new Error('LEGACY_GAMES_LIMIT_INVALID');
    const snapshots = await this.readMatching({
      filter: {
        id: { $in: externalIds },
        archived: { $ne: true },
        status: { $in: ['PAID', 'CANCELLED'] },
      },
      limit: input.limit + 1,
      sort: { _id: 1 },
      strict: true,
      reminderOnly: true,
    });
    if (snapshots.length > input.limit) throw new Error('LEGACY_GAMES_SOURCE_LIMIT_EXCEEDED');
    return snapshots.map(normalizeMongoSnapshot);
  }

  /** Full current roster for an exact operator repair. Reminder reads intentionally omit
   * participants and must never be used to restore a roster. Source aliases stay server-side.
   */
  public async readRosterByExternalIds(input: {
    readonly externalIds: readonly string[];
    readonly limit: number;
    readonly requirePaidRosterProof?: boolean;
  }): Promise<readonly LegacyGameSourceSnapshot[]> {
    const ids = input.externalIds;
    if (
      !Number.isInteger(input.limit) ||
      input.limit < 1 ||
      input.limit > 10 ||
      ids.length === 0 ||
      ids.length > 30 ||
      new Set(ids).size !== ids.length ||
      ids.some((id) => !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/u.test(id))
    )
      throw new Error('LEGACY_GAMES_EXACT_ROSTER_INPUT_INVALID');
    const primary = new LegacyGamesMongoAdapter({
      ...this.options,
      consistency: 'reminder-primary',
      maxAttempts: 1,
    });
    const snapshots = await primary.readMatching({
      filter: {
        id: { $in: [...ids] },
        archived: { $ne: true },
        status: { $in: ['PAID', 'CANCELLED'] },
      },
      limit: input.limit + 1,
      sort: { _id: 1 },
      strict: true,
      ...(input.requirePaidRosterProof ? { exactPaidRoster: true } : {}),
    });
    if (snapshots.length > input.limit) throw new Error('LEGACY_GAMES_SOURCE_LIMIT_EXCEEDED');
    return snapshots.map(normalizeMongoSnapshot);
  }

  /** Complete membership observation for an operator-reviewed settlement proof. It never returns
   * paymentState; only a separate four-seat proof may materialize a paid repository snapshot. */
  public async readRosterMembershipByExternalIds(input: {
    readonly externalIds: readonly string[];
    readonly limit: number;
  }): Promise<readonly LegacyGameRosterMembershipSnapshot[]> {
    const ids = input.externalIds;
    if (
      input.limit !== 1 ||
      ids.length === 0 ||
      ids.length > 30 ||
      new Set(ids).size !== ids.length ||
      ids.some((id) => !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/u.test(id))
    )
      throw new Error('LEGACY_GAMES_EXACT_ROSTER_INPUT_INVALID');
    const primary = new LegacyGamesMongoAdapter({
      ...this.options,
      consistency: 'reminder-primary',
      maxAttempts: 1,
    });
    const snapshots = await primary.readMatching({
      filter: { id: { $in: [...ids] }, archived: { $ne: true }, status: 'PAID' },
      limit: 2,
      sort: { _id: 1 },
      strict: true,
      mapper: mapExactRosterMembership,
    });
    if (snapshots.length > 1) throw new Error('LEGACY_GAMES_SOURCE_LIMIT_EXCEEDED');
    return snapshots;
  }

  /**
   * Finds the newest valid source photo for each explicitly requested legacy participant.
   * Raw participant aliases remain server-side and the returned primary key is pseudonymous.
   */
  public async readParticipantPhotos(input: {
    readonly participantExternalIds: readonly string[];
  }): Promise<readonly LegacyParticipantPhotoSource[]> {
    const participantExternalIds = [
      ...new Set(input.participantExternalIds.map((id) => stringValue(id)).filter(Boolean)),
    ] as string[];
    if (participantExternalIds.length === 0) return [];
    if (participantExternalIds.length > 100) {
      throw new Error('LEGACY_GAMES_PARTICIPANT_LIMIT_INVALID');
    }

    const attempts = this.options.maxAttempts ?? 2;
    const sleep = this.options.sleep ?? defaultSleep;
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      const startedAt = Date.now();
      const client = new MongoClient(this.options.uri, {
        serverSelectionTimeoutMS: this.options.timeoutMs ?? 5_000,
        connectTimeoutMS: this.options.timeoutMs ?? 5_000,
        socketTimeoutMS: this.options.timeoutMs ?? 5_000,
        maxPoolSize: 2,
        retryReads: this.options.consistency !== 'reminder-primary',
        readPreference:
          this.options.consistency === 'reminder-primary' ? 'primary' : 'secondaryPreferred',
        ...(this.options.consistency === 'reminder-primary'
          ? { readConcern: { level: 'majority' as const } }
          : {}),
      });
      try {
        await client.connect();
        const rows = await client
          .db(this.options.dbName ?? 'games')
          .collection<RawLegacyGame>(this.options.collectionName ?? 'lk_games')
          .aggregate<{ player?: RawParticipant }>(
            participantPhotoPipeline(participantExternalIds),
            { maxTimeMS: this.options.timeoutMs ?? 5_000 },
          )
          .toArray();
        const photos = rows.flatMap((row) => {
          const photo = normalizeMongoParticipantPhoto(row.player ?? {});
          return photo ? [photo] : [];
        });
        this.options.onMetric?.({
          outcome: 'success',
          attempt,
          durationMs: Date.now() - startedAt,
        });
        return photos;
      } catch (error) {
        this.options.onMetric?.({
          outcome: attempt < attempts ? 'retry' : 'failure',
          attempt,
          durationMs: Date.now() - startedAt,
        });
        if (attempt === attempts) {
          throw new Error('LEGACY_GAMES_SOURCE_UNAVAILABLE', { cause: error });
        }
        await sleep(100 * attempt);
      } finally {
        await client.close().catch(() => undefined);
      }
    }
    throw new Error('LEGACY_GAMES_SOURCE_UNAVAILABLE');
  }

  /**
   * Resolves only the current LK games that are explicitly associated with Viva exercises from
   * the server-side Home snapshot. This is intentionally not available to browser callers.
   */
  public async readByVivaExerciseIds(input: {
    readonly exerciseExternalIds: readonly string[];
    readonly exerciseOccurrences?: readonly VivaExerciseOccurrence[];
    readonly limit: number;
    readonly viewerPhoneE164?: string;
  }): Promise<readonly LegacyGameSourceSnapshot[]> {
    const exerciseExternalIds = [...new Set(input.exerciseExternalIds.map((id) => id.trim()))]
      .filter((id) => uuidValue(id))
      .slice(0, 100);
    if (exerciseExternalIds.length === 0) return [];
    if (!Number.isInteger(input.limit) || input.limit < 1 || input.limit > 100) {
      throw new Error('LEGACY_GAMES_LIMIT_INVALID');
    }
    const occurrences = vivaExerciseOccurrences(input.exerciseOccurrences);
    const occurrenceFilter: Filter<RawLegacyGame>[] =
      occurrences.length > 0
        ? occurrences.map((occurrence) => {
            const startsAt = Date.parse(occurrence.startsAt);
            const parsedStartsAt = {
              $convert: {
                input: '$booking.timeFromIso',
                to: 'date',
                onError: null,
                onNull: null,
              },
            };
            return {
              $and: [
                {
                  $or: [
                    { 'metadata.vivaExerciseId': occurrence.exerciseExternalId },
                    { 'booking.vivaExerciseId': occurrence.exerciseExternalId },
                  ],
                },
                {
                  $expr: {
                    $and: [
                      {
                        $gte: [
                          parsedStartsAt,
                          new Date(startsAt - VIVA_EXERCISE_TIME_TOLERANCE_MS),
                        ],
                      },
                      {
                        $lte: [
                          parsedStartsAt,
                          new Date(startsAt + VIVA_EXERCISE_TIME_TOLERANCE_MS),
                        ],
                      },
                    ],
                  },
                },
              ],
            };
          })
        : [
            { 'metadata.vivaExerciseId': { $in: exerciseExternalIds } },
            { 'booking.vivaExerciseId': { $in: exerciseExternalIds } },
          ];

    const snapshots = await this.readMatching({
      filter: {
        archived: { $ne: true },
        status: { $in: ['PAID', 'CANCELLED'] },
        $or: occurrenceFilter,
      },
      limit: input.limit,
      sort: { updatedAt: -1, _id: 1 },
      ...(input.viewerPhoneE164 ? { viewerPhoneE164: input.viewerPhoneE164 } : {}),
    });
    const requested = new Set(exerciseExternalIds);
    return snapshots
      .filter(
        (snapshot) =>
          snapshot.vivaExerciseExternalId !== null &&
          requested.has(snapshot.vivaExerciseExternalId) &&
          matchesVivaExerciseOccurrence(snapshot, occurrences),
      )
      .map(normalizeMongoSnapshot);
  }

  /**
   * Reads the legacy Games that carry the authenticated viewer's own provider phone so the caller
   * can prove that viewer's one-way player key. The phone is matched in memory and never enters the
   * returned snapshot: only `viewerParticipantExternalId` leaves this method.
   */
  public async readByViewerPhone(input: {
    readonly phoneE164: string;
    readonly limit: number;
  }): Promise<readonly LegacyGameSourceSnapshot[]> {
    const phone = normalizedPhoneKey(input.phoneE164);
    if (!phone) return [];
    if (!Number.isInteger(input.limit) || input.limit < 1 || input.limit > 100) {
      throw new Error('LEGACY_GAMES_LIMIT_INVALID');
    }
    // The mirror stores the same number in more than one shape, so the candidate filter accepts every
    // form the in-memory matcher resolves instead of only the canonical digits.
    const phoneForms = phoneCandidateForms(phone);
    const snapshots = await this.readMatching({
      filter: {
        archived: { $ne: true },
        status: { $in: ['PAID', 'CANCELLED'] },
        $or: [
          { 'organizer.phoneNorm': { $in: phoneForms } },
          { 'organizer.phone': { $in: phoneForms } },
          { 'participants.phoneNorm': { $in: phoneForms } },
          { 'participants.phone': { $in: phoneForms } },
        ],
      },
      limit: input.limit,
      sort: { updatedAt: -1, _id: 1 },
      viewerPhoneE164: input.phoneE164,
    });
    return snapshots
      .filter((snapshot) => Boolean(snapshot.viewerParticipantExternalId))
      .map(normalizeMongoSnapshot);
  }

  private async readMatching<T = LegacyGameSourceSnapshot>(input: {
    readonly filter: Filter<RawLegacyGame>;
    readonly limit: number;
    readonly sort: Document;
    readonly viewerPhoneE164?: string;
    readonly strict?: boolean;
    readonly reminderOnly?: boolean;
    readonly exactPaidRoster?: boolean;
    readonly observeCreateAnchor?: boolean;
    readonly projection?: Document;
    readonly mapper?: (raw: RawLegacyGame) => T | undefined;
  }): Promise<readonly T[]> {
    const attempts = this.options.maxAttempts ?? 2;
    const sleep = this.options.sleep ?? defaultSleep;
    const primary =
      input.observeCreateAnchor === true || this.options.consistency === 'reminder-primary';
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      const startedAt = Date.now();
      const client = new MongoClient(this.options.uri, {
        serverSelectionTimeoutMS: this.options.timeoutMs ?? 5_000,
        connectTimeoutMS: this.options.timeoutMs ?? 5_000,
        socketTimeoutMS: this.options.timeoutMs ?? 5_000,
        maxPoolSize: 2,
        retryReads: !primary,
        readPreference: primary ? 'primary' : 'secondaryPreferred',
        ...(primary ? { readConcern: { level: 'majority' as const } } : {}),
      });
      try {
        await client.connect();
        const rows = await client
          .db(this.options.dbName ?? 'games')
          .collection<RawLegacyGame>(this.options.collectionName ?? 'lk_games')
          .find(input.filter, {
            projection:
              input.projection ??
              (input.observeCreateAnchor
                ? LEGACY_CREATE_ANCHOR_PROJECTION
                : LEGACY_GAME_PROJECTION),
            maxTimeMS: this.options.timeoutMs ?? 5_000,
          })
          .sort(input.sort)
          .limit(input.limit)
          .toArray();
        const snapshots = rows.flatMap((row) => {
          const mapped = input.mapper
            ? input.mapper(row)
            : ((input.exactPaidRoster
                ? mapExactPaidRoster(row)
                : input.reminderOnly
                  ? mapLegacyGameReminder(row)
                  : mapLegacyGame(row, input.viewerPhoneE164)) as T | undefined);
          if (!mapped && input.strict) throw new Error('LEGACY_GAMES_SOURCE_ROW_INVALID');
          return mapped ? [mapped] : [];
        });
        this.options.onMetric?.({
          outcome: 'success',
          attempt,
          durationMs: Date.now() - startedAt,
        });
        return snapshots;
      } catch (error) {
        this.options.onMetric?.({
          outcome: attempt < attempts ? 'retry' : 'failure',
          attempt,
          durationMs: Date.now() - startedAt,
        });
        if (attempt === attempts)
          throw new Error('LEGACY_GAMES_SOURCE_UNAVAILABLE', { cause: error });
        await sleep(100 * attempt);
      } finally {
        await client.close().catch(() => undefined);
      }
    }
    throw new Error('LEGACY_GAMES_SOURCE_UNAVAILABLE');
  }
}

export interface LegacyGamesPublicAdapterOptions {
  readonly baseUrl?: string;
  readonly timeoutMs?: number;
  readonly maxResponseBytes?: number;
  readonly freshTtlMs?: number;
  readonly staleTtlMs?: number;
  readonly circuitFailureThreshold?: number;
  readonly circuitResetMs?: number;
  readonly fetchImplementation?: typeof fetch;
  readonly now?: () => number;
  readonly onMetric?: (metric: {
    readonly operation: 'available_games';
    readonly outcome: 'success' | 'failure' | 'cache_fresh' | 'cache_stale' | 'circuit_open';
    readonly durationMs: number;
  }) => void;
}

interface PublicAvailableGamesCacheEntry {
  readonly fetchedAt: number;
  readonly items: readonly LegacyGameSourceSnapshot[];
}

export interface PublicTournamentSummary {
  readonly id: string;
  readonly title: string;
  readonly format: string;
  readonly startsAt: string;
  readonly endsAt: string;
  readonly venue: string;
  readonly trainerName: string | null;
  readonly levelRange: {
    readonly from: GamePlayerLevel;
    readonly to: GamePlayerLevel;
  } | null;
  readonly organizer: {
    readonly displayName: string;
    readonly avatarUrl: string | null;
  } | null;
  readonly capacity: {
    readonly total: number;
    readonly registered: number;
    readonly open: number;
    readonly waitlist: number;
  };
  readonly status: 'REGISTRATION' | 'FULL';
  readonly route: string;
}

export interface TournamentParticipant {
  readonly id: string;
  readonly displayName: string;
  readonly level: GamePlayerLevel | null;
  readonly avatarUrl: null;
}

export interface TournamentParticipantRoster {
  readonly items: readonly TournamentParticipant[];
  readonly refreshedAt: string;
}

export interface LegacyTournamentTrainerAvatarSource {
  readonly provider: 'VIVA';
  readonly providerTrainerId: string;
  readonly displayName: string;
  readonly sourceUrl?: string;
}

export interface LegacyTournamentSummaryAdapterOptions {
  readonly baseUrl?: string;
  readonly timeoutMs?: number;
  readonly maxResponseBytes?: number;
  readonly freshTtlMs?: number;
  readonly staleTtlMs?: number;
  readonly circuitFailureThreshold?: number;
  readonly circuitResetMs?: number;
  readonly fetchImplementation?: typeof fetch;
  readonly now?: () => number;
  readonly onMetric?: (metric: {
    readonly outcome: 'success' | 'failure' | 'cache_fresh' | 'cache_stale' | 'circuit_open';
    readonly durationMs: number;
  }) => void;
}

interface TournamentCacheEntry {
  readonly fetchedAt: number;
  readonly items: readonly PublicTournamentSummary[];
}

interface TournamentParticipantCacheEntry {
  readonly fetchedAt: number;
  readonly roster: TournamentParticipantRoster;
}

function publicTournamentId(externalId: string): string {
  const bytes = Buffer.from(
    createHash('sha256')
      .update(`phub-public-tournament-v1:${externalId}`)
      .digest('hex')
      .slice(0, 32),
    'hex',
  );
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function publicTournamentParticipantId(externalId: string): string {
  const bytes = Buffer.from(
    createHash('sha256')
      .update(`phub-public-tournament-participant-v1:${externalId}`)
      .digest('hex')
      .slice(0, 32),
    'hex',
  );
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export interface LegacyTournamentResultStanding {
  /** Private provider identity. It is consumed only by the API mapping boundary. */
  readonly externalParticipantId: string;
  readonly displayName: string;
  readonly place: number;
}

export interface LegacyTournamentResult {
  /** Stable PadlHub tournament UUID derived from the private legacy identity. */
  readonly id: string;
  readonly status: 'CONFIRMED';
  readonly podium: readonly [
    LegacyTournamentResultStanding,
    LegacyTournamentResultStanding,
    LegacyTournamentResultStanding,
  ];
  readonly standings: readonly LegacyTournamentResultStanding[];
  readonly sourceUpdatedAt: string | null;
}

export interface LegacyTournamentResultSource {
  readonly read: (exerciseExternalId: string) => Promise<LegacyTournamentResult | null>;
}

export interface LegacyTournamentResultAdapterOptions {
  readonly baseUrl?: string;
  readonly timeoutMs?: number;
  readonly maxAttempts?: number;
  readonly maxResponseBytes?: number;
  readonly freshTtlMs?: number;
  readonly staleTtlMs?: number;
  readonly maxCacheEntries?: number;
  readonly circuitFailureThreshold?: number;
  readonly circuitResetMs?: number;
  readonly fetchImplementation?: typeof fetch;
  readonly now?: () => number;
  readonly onMetric?: (metric: {
    readonly operation: 'tournament_result';
    readonly outcome: 'success' | 'failure' | 'cache_fresh' | 'cache_stale' | 'circuit_open';
    readonly durationMs: number;
  }) => void;
}

interface LegacyTournamentResultCacheEntry {
  readonly fetchedAt: number;
  readonly result: LegacyTournamentResult | null;
}

async function readTournamentResultBytes(
  response: Response,
  maxBytes: number,
): Promise<Uint8Array> {
  const contentLength = Number(response.headers.get('content-length'));
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    throw new Error('TOURNAMENT_RESULT_RESPONSE_TOO_LARGE');
  }
  if (!response.body) {
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.byteLength > maxBytes) throw new Error('TOURNAMENT_RESULT_RESPONSE_TOO_LARGE');
    return bytes;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new Error('TOURNAMENT_RESULT_RESPONSE_TOO_LARGE');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

function completedTournamentResult(
  value: unknown,
  exerciseExternalId: string,
): LegacyTournamentResult | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const tournament = value as Record<string, unknown>;
  if (stringValue(tournament.tournamentId) !== exerciseExternalId) return null;
  const params =
    typeof tournament.params === 'object' &&
    tournament.params !== null &&
    !Array.isArray(tournament.params)
      ? (tournament.params as Record<string, unknown>)
      : {};
  const summary =
    typeof tournament.summary === 'object' &&
    tournament.summary !== null &&
    !Array.isArray(tournament.summary)
      ? (tournament.summary as Record<string, unknown>)
      : {};
  const paramsCompleted = stringValue(params.status)?.toLowerCase() === 'completed';
  const summaryCompleted =
    stringValue(summary.status)?.toLowerCase() === 'completed' &&
    (summary.finished === true ||
      Boolean(stringValue(summary.finishedAt)) ||
      Boolean(stringValue(summary.completedAt)));
  if (
    !paramsCompleted ||
    !summaryCompleted ||
    !Array.isArray(tournament.standings) ||
    tournament.standings.length > 200
  ) {
    return null;
  }

  const seenPlaces = new Set<number>();
  const standings: LegacyTournamentResultStanding[] = [];
  for (const value of tournament.standings) {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
    const row = value as Record<string, unknown>;
    const externalParticipantId = stringValue(row.id);
    const displayName = stringValue(row.name)?.slice(0, 120);
    const place = numericValue(row.rank);
    if (
      !externalParticipantId ||
      externalParticipantId.length > 200 ||
      !displayName ||
      place === undefined ||
      !Number.isInteger(place) ||
      place < 1 ||
      place > 10_000 ||
      seenPlaces.has(place)
    ) {
      return null;
    }
    seenPlaces.add(place);
    standings.push({ externalParticipantId, displayName, place });
  }
  standings.sort((left, right) => left.place - right.place);
  const podium = standings.slice(0, 3);
  if (podium.length !== 3 || podium.some((standing, index) => standing.place !== index + 1)) {
    return null;
  }
  const sourceUpdatedAt = stringValue(tournament.updatedAt);
  return {
    id: publicTournamentId(exerciseExternalId),
    status: 'CONFIRMED',
    podium: [podium[0]!, podium[1]!, podium[2]!],
    standings,
    sourceUpdatedAt:
      sourceUpdatedAt && !Number.isNaN(Date.parse(sourceUpdatedAt))
        ? new Date(sourceUpdatedAt).toISOString()
        : null,
  };
}

export class LegacyTournamentResultAdapter implements LegacyTournamentResultSource {
  private readonly cache = new Map<string, LegacyTournamentResultCacheEntry>();
  private readonly pending = new Map<string, Promise<LegacyTournamentResult | null>>();
  private consecutiveFailures = 0;
  private circuitOpenedAt: number | undefined;

  public constructor(private readonly options: LegacyTournamentResultAdapterOptions = {}) {}

  private cacheResult(key: string, result: LegacyTournamentResult | null): void {
    const maxEntries = Math.max(1, Math.min(this.options.maxCacheEntries ?? 256, 2_000));
    this.cache.set(key, { fetchedAt: this.options.now?.() ?? Date.now(), result });
    while (this.cache.size > maxEntries) {
      const oldestKey = [...this.cache.entries()].reduce((oldest, entry) =>
        entry[1].fetchedAt < oldest[1].fetchedAt ? entry : oldest,
      )[0];
      this.cache.delete(oldestKey);
    }
  }

  private emit(
    outcome: Parameters<
      NonNullable<LegacyTournamentResultAdapterOptions['onMetric']>
    >[0]['outcome'],
    durationMs: number,
  ): void {
    try {
      this.options.onMetric?.({ operation: 'tournament_result', outcome, durationMs });
    } catch {
      // Telemetry must never change history projection behavior.
    }
  }

  private async fetch(exerciseExternalId: string): Promise<LegacyTournamentResult | null> {
    const startedAt = Date.now();
    const now = this.options.now?.() ?? Date.now();
    if (
      this.circuitOpenedAt !== undefined &&
      now - this.circuitOpenedAt < (this.options.circuitResetMs ?? 30_000)
    ) {
      this.emit('circuit_open', 0);
      throw new Error('TOURNAMENT_RESULT_CIRCUIT_OPEN');
    }
    const baseUrl = new URL(this.options.baseUrl ?? 'https://padlhub.su');
    if (baseUrl.protocol !== 'https:' && baseUrl.hostname !== 'localhost') {
      throw new Error('TOURNAMENT_RESULT_BASE_URL_INVALID');
    }
    const url = new URL('/lk/tournaments/americano/history', baseUrl);
    url.searchParams.set('tournamentId', exerciseExternalId);
    const maxAttempts = Math.max(1, Math.min(this.options.maxAttempts ?? 2, 3));
    let lastError: unknown;
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      try {
        const response = await (this.options.fetchImplementation ?? fetch)(url, {
          headers: { Accept: 'application/json' },
          signal: AbortSignal.timeout(this.options.timeoutMs ?? 5_000),
        });
        if (!response.ok) {
          const error = new Error('TOURNAMENT_RESULT_SOURCE_UNAVAILABLE');
          if (response.status < 500) {
            lastError = error;
            break;
          }
          if (attempt === maxAttempts) throw error;
          lastError = error;
          continue;
        }
        const maxBytes = Math.min(
          this.options.maxResponseBytes ?? 1_024 * 1_024,
          2 * 1_024 * 1_024,
        );
        const bytes = await readTournamentResultBytes(response, maxBytes);
        let body: unknown;
        try {
          body = JSON.parse(new TextDecoder().decode(bytes));
        } catch {
          throw new Error('TOURNAMENT_RESULT_RESPONSE_INVALID');
        }
        if (!Array.isArray(body) || body.length > 1) {
          throw new Error('TOURNAMENT_RESULT_RESPONSE_INVALID');
        }
        const result =
          body.length === 0 ? null : completedTournamentResult(body[0], exerciseExternalId);
        this.consecutiveFailures = 0;
        this.circuitOpenedAt = undefined;
        this.emit('success', Date.now() - startedAt);
        return result;
      } catch (error) {
        lastError = error;
        if (attempt === maxAttempts) break;
      }
    }
    this.consecutiveFailures += 1;
    if (this.consecutiveFailures >= (this.options.circuitFailureThreshold ?? 3)) {
      this.circuitOpenedAt = now;
    }
    this.emit('failure', Date.now() - startedAt);
    throw lastError instanceof Error
      ? lastError
      : new Error('TOURNAMENT_RESULT_SOURCE_UNAVAILABLE');
  }

  public read(exerciseExternalId: string): Promise<LegacyTournamentResult | null> {
    const normalized = exerciseExternalId.trim();
    if (!normalized || normalized.length > 200) {
      return Promise.reject(new Error('TOURNAMENT_RESULT_ID_INVALID'));
    }
    const now = this.options.now?.() ?? Date.now();
    const cached = this.cache.get(normalized);
    if (cached && now - cached.fetchedAt <= (this.options.freshTtlMs ?? 60_000)) {
      this.emit('cache_fresh', 0);
      return Promise.resolve(cached.result);
    }
    const existing = this.pending.get(normalized);
    if (existing) return existing;
    const request = this.fetch(normalized)
      .then((result) => {
        this.cacheResult(normalized, result);
        return result;
      })
      .catch((error) => {
        if (cached && now - cached.fetchedAt <= (this.options.staleTtlMs ?? 600_000)) {
          this.emit('cache_stale', 0);
          return cached.result;
        }
        throw error;
      })
      .finally(() => {
        if (this.pending.get(normalized) === request) this.pending.delete(normalized);
      });
    this.pending.set(normalized, request);
    return request;
  }
}

function tournamentLevelRange(value: unknown): PublicTournamentSummary['levelRange'] {
  if (!Array.isArray(value)) return null;
  const ratings = value
    .slice(0, 100)
    .map((item) => numericValue(item))
    .filter((item): item is number => item !== undefined && item >= 0 && item <= 10);
  if (ratings.length === 0) return null;
  const from = playerLevel(Math.min(...ratings));
  const to = playerLevel(Math.max(...ratings));
  return from && to ? { from, to } : null;
}

/** Registration constraint: a selection that skips a level is invalid, never widened. */
export interface TournamentRegistrationLevelRange {
  readonly from: GamePlayerLevel;
  readonly to: GamePlayerLevel;
  readonly dataQuality?: 'INVALID';
}

const REGISTRATION_LEVEL_ORDER: readonly GamePlayerLevel[] = ['D', 'D+', 'C', 'C+', 'B', 'B+', 'A'];

function tournamentRegistrationLevelRange(value: unknown): TournamentRegistrationLevelRange | null {
  const range = tournamentLevelRange(value);
  if (!range || !Array.isArray(value)) return range;
  const selected = new Set(
    value
      .slice(0, 100)
      .map((item) => numericValue(item))
      .filter((item): item is number => item !== undefined && item >= 0 && item <= 10)
      .map((item) => playerLevel(item)),
  );
  const from = REGISTRATION_LEVEL_ORDER.indexOf(range.from),
    to = REGISTRATION_LEVEL_ORDER.indexOf(range.to);
  const contiguous = REGISTRATION_LEVEL_ORDER.slice(from, to + 1).every((level) =>
    selected.has(level),
  );
  return contiguous ? range : { ...range, dataQuality: 'INVALID' };
}

function publicTournamentSummary(value: unknown): PublicTournamentSummary | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  const item = value as Record<string, unknown>;
  const externalId = stringValue(item.id) ?? stringValue(item.exerciseId);
  const title = stringValue(item.name);
  const startsAt = stringValue(item.startsAt);
  const endsAt = stringValue(item.endsAt);
  const rawStatus = stringValue(item.rawStatus) ?? stringValue(item.status);
  const publicEvent = item.isPublic !== false;
  const registrationOpen = rawStatus === 'REGISTRATION';
  const total = numericValue(item.maxPlayers);
  const registered = numericValue(item.participantsCount);
  const waitlist = numericValue(item.waitlistCount) ?? 0;
  if (
    !externalId ||
    !title ||
    !startsAt ||
    !endsAt ||
    Number.isNaN(Date.parse(startsAt)) ||
    Number.isNaN(Date.parse(endsAt)) ||
    Date.parse(endsAt) <= Date.parse(startsAt) ||
    !publicEvent ||
    !registrationOpen ||
    total === undefined ||
    registered === undefined ||
    total <= 0
  ) {
    return undefined;
  }
  const safeTotal = Math.max(0, Math.min(10_000, Math.trunc(total)));
  const safeRegistered = Math.max(0, Math.min(safeTotal, Math.trunc(registered)));
  const safeWaitlist = Math.max(0, Math.min(10_000, Math.trunc(waitlist)));
  const id = publicTournamentId(externalId);
  const trainerName = stringValue(item.trainerName)?.slice(0, 120) ?? null;
  const venue = (
    stringValue(item.studioName) ??
    stringValue(item.locationName)?.split(/\s+·\s+/u)[0] ??
    'ПадлхАБ'
  ).slice(0, 160);
  return {
    id,
    title: title.slice(0, 160),
    format: (stringValue(item.tournamentType) ?? stringValue(item.format) ?? 'Турнир').slice(0, 80),
    startsAt: new Date(startsAt).toISOString(),
    endsAt: new Date(endsAt).toISOString(),
    venue,
    trainerName,
    levelRange: tournamentLevelRange(item.accessLevels),
    organizer: trainerName ? { displayName: trainerName, avatarUrl: null } : null,
    capacity: {
      total: safeTotal,
      registered: safeRegistered,
      open: Math.max(0, safeTotal - safeRegistered),
      waitlist: safeWaitlist,
    },
    status: safeRegistered >= safeTotal ? 'FULL' : 'REGISTRATION',
    route: `/tournaments?event=${encodeURIComponent(id)}`,
  };
}

/**
 * Reads one legacy tournament schedule response per date and immediately reduces it to anonymous
 * summaries. Fresh/stale caching and per-date single-flight ensure that a thousand page viewers do
 * not become a thousand upstream roster requests.
 */
export class LegacyTournamentSummaryAdapter {
  private readonly registrationDates = new Map<string, Set<string>>();
  private readonly registrationLevelRanges = new Map<
    string,
    TournamentRegistrationLevelRange | null
  >();
  private readonly cache = new Map<string, TournamentCacheEntry>();
  private readonly pending = new Map<string, Promise<readonly PublicTournamentSummary[]>>();
  private readonly avatarSources = new Map<
    string,
    { readonly source: LegacyTournamentTrainerAvatarSource; readonly fetchedAt: number }
  >();
  private readonly participantSources = new Map<
    string,
    { readonly externalId: string; readonly fetchedAt: number }
  >();
  private readonly stationSources = new Map<
    string,
    { readonly externalId: string; readonly fetchedAt: number }
  >();
  private readonly participantCache = new Map<string, TournamentParticipantCacheEntry>();
  private readonly participantPending = new Map<string, Promise<TournamentParticipantRoster>>();
  private consecutiveFailures = 0;
  private circuitOpenedAt: number | undefined;

  public constructor(private readonly options: LegacyTournamentSummaryAdapterOptions = {}) {}

  private emit(
    metric: Parameters<NonNullable<LegacyTournamentSummaryAdapterOptions['onMetric']>>[0],
  ) {
    try {
      this.options.onMetric?.(metric);
    } catch {
      // Metrics must never change discovery behavior.
    }
  }

  private async fetchDate(date: string): Promise<readonly PublicTournamentSummary[]> {
    const startedAt = Date.now();
    const now = this.options.now?.() ?? Date.now();
    const resetMs = this.options.circuitResetMs ?? 30_000;
    if (this.circuitOpenedAt !== undefined && now - this.circuitOpenedAt < resetMs) {
      this.emit({ outcome: 'circuit_open', durationMs: 0 });
      throw new Error('TOURNAMENT_SUMMARY_CIRCUIT_OPEN');
    }
    const baseUrl = new URL(this.options.baseUrl ?? 'https://padlhub.su');
    if (baseUrl.protocol !== 'https:' && baseUrl.hostname !== 'localhost') {
      throw new Error('TOURNAMENT_SUMMARY_BASE_URL_INVALID');
    }
    const url = new URL('/api/tournaments', baseUrl);
    url.searchParams.set('date', date);
    try {
      const response = await (this.options.fetchImplementation ?? fetch)(url, {
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(this.options.timeoutMs ?? 8_000),
      });
      if (!response.ok) throw new Error('TOURNAMENT_SUMMARY_SOURCE_UNAVAILABLE');
      const maxBytes = this.options.maxResponseBytes ?? 5 * 1_024 * 1_024;
      const length = Number(response.headers.get('content-length'));
      if (Number.isFinite(length) && length > maxBytes) {
        throw new Error('TOURNAMENT_SUMMARY_RESPONSE_TOO_LARGE');
      }
      const bytes = await response.arrayBuffer();
      if (bytes.byteLength > maxBytes) throw new Error('TOURNAMENT_SUMMARY_RESPONSE_TOO_LARGE');
      const body = JSON.parse(new TextDecoder().decode(bytes)) as unknown;
      if (!Array.isArray(body)) throw new Error('TOURNAMENT_SUMMARY_RESPONSE_INVALID');
      if (body.length > 500) throw new Error('TOURNAMENT_SUMMARY_RESPONSE_TOO_LARGE');
      const items = body
        .flatMap((item) => {
          const summary = publicTournamentSummary(item);
          if (summary) {
            if (this.registrationDates.size >= 10000 && !this.registrationDates.has(summary.id))
              this.registrationDates.clear();
            const dates = this.registrationDates.get(summary.id) ?? new Set<string>();
            dates.add(date);
            this.registrationDates.set(summary.id, dates);
            if (this.registrationLevelRanges.size >= 10000) this.registrationLevelRanges.clear();
            this.registrationLevelRanges.set(
              summary.id,
              tournamentRegistrationLevelRange(
                typeof item === 'object' && item !== null && !Array.isArray(item)
                  ? (item as Record<string, unknown>).accessLevels
                  : undefined,
              ),
            );
          }
          const avatarSourceUrl =
            typeof item === 'object' && item !== null && !Array.isArray(item)
              ? httpsUrl((item as Record<string, unknown>).trainerAvatarUrl)
              : undefined;
          const providerTrainerId =
            typeof item === 'object' && item !== null && !Array.isArray(item)
              ? stringValue((item as Record<string, unknown>).trainerId)
              : undefined;
          if (summary?.organizer && (providerTrainerId || avatarSourceUrl)) {
            this.avatarSources.set(summary.id, {
              source: {
                provider: 'VIVA',
                providerTrainerId: providerTrainerId ?? `tournament:${summary.id}`,
                displayName: summary.organizer.displayName,
                ...(avatarSourceUrl ? { sourceUrl: avatarSourceUrl } : {}),
              },
              fetchedAt: now,
            });
          }
          if (summary && typeof item === 'object' && item !== null && !Array.isArray(item)) {
            const sourceItem = item as Record<string, unknown>;
            const externalId = stringValue(sourceItem.id) ?? stringValue(sourceItem.exerciseId);
            if (externalId) {
              this.participantSources.set(summary.id, { externalId, fetchedAt: now });
            }
            const stationExternalId =
              stringValue(sourceItem.studioId) ??
              (typeof sourceItem.studio === 'object' &&
              sourceItem.studio !== null &&
              !Array.isArray(sourceItem.studio)
                ? stringValue((sourceItem.studio as Record<string, unknown>).id)
                : undefined);
            if (stationExternalId) {
              this.stationSources.set(summary.id, {
                externalId: pseudonymousId('station', stationExternalId),
                fetchedAt: now,
              });
            }
          }
          return summary ? [summary] : [];
        })
        .sort(
          (left, right) =>
            left.startsAt.localeCompare(right.startsAt) || left.id.localeCompare(right.id),
        );
      this.consecutiveFailures = 0;
      this.circuitOpenedAt = undefined;
      this.emit({ outcome: 'success', durationMs: Date.now() - startedAt });
      return items;
    } catch (error) {
      this.consecutiveFailures += 1;
      if (this.consecutiveFailures >= (this.options.circuitFailureThreshold ?? 3)) {
        this.circuitOpenedAt = now;
      }
      this.emit({ outcome: 'failure', durationMs: Date.now() - startedAt });
      throw error;
    }
  }

  /** Original feed query date, never derived from normalized UTC startsAt. CUP revalidates it. */
  public async resolveRegistrationDate(id: string): Promise<string> {
    const dates = this.registrationDates.get(id);
    if (!dates || dates.size !== 1) throw new Error('TOURNAMENT_DATE_ASSOCIATION_UNAVAILABLE');
    const date = [...dates][0]!;
    const fresh = await this.fetchDate(date);
    if (
      fresh.filter((item) => item.id === id).length !== 1 ||
      this.registrationDates.get(id)?.size !== 1
    )
      throw new Error('TOURNAMENT_DATE_ASSOCIATION_UNAVAILABLE');
    return date;
  }

  /**
   * Level range captured by the fresh registration read above (`resolveRegistrationDate`).
   * `undefined` means the range is not known and a level gate must fail closed.
   */
  public registrationLevelRange(id: string): TournamentRegistrationLevelRange | null | undefined {
    return this.registrationLevelRanges.has(id) ? this.registrationLevelRanges.get(id) : undefined;
  }

  public readDate(date: string): Promise<readonly PublicTournamentSummary[]> {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      return Promise.reject(new Error('TOURNAMENT_SUMMARY_DATE_INVALID'));
    }
    const now = this.options.now?.() ?? Date.now();
    const cached = this.cache.get(date);
    if (cached && now - cached.fetchedAt <= (this.options.freshTtlMs ?? 60_000)) {
      this.emit({ outcome: 'cache_fresh', durationMs: 0 });
      return Promise.resolve(cached.items);
    }
    const existing = this.pending.get(date);
    if (existing) return existing;
    const request = this.fetchDate(date)
      .then((items) => {
        this.cache.set(date, { fetchedAt: now, items });
        return items;
      })
      .catch((error) => {
        if (cached && now - cached.fetchedAt <= (this.options.staleTtlMs ?? 600_000)) {
          this.emit({ outcome: 'cache_stale', durationMs: 0 });
          return cached.items;
        }
        throw error;
      })
      .finally(() => {
        if (this.pending.get(date) === request) this.pending.delete(date);
      });
    this.pending.set(date, request);
    return request;
  }

  /** Returns the one-way station association key used by the integration mapping boundary. */
  public readStationExternalId(summaryId: string): string | undefined {
    const source = this.stationSources.get(summaryId);
    if (!source) return undefined;
    const now = this.options.now?.() ?? Date.now();
    if (now - source.fetchedAt > (this.options.staleTtlMs ?? 600_000)) {
      this.stationSources.delete(summaryId);
      return undefined;
    }
    return source.externalId;
  }

  /** Returns private integration metadata only to the API mapping boundary. */
  public readExerciseExternalId(summaryId: string): string | undefined {
    const source = this.participantSources.get(summaryId);
    if (!source) return undefined;
    const now = this.options.now?.() ?? Date.now();
    if (now - source.fetchedAt > (this.options.staleTtlMs ?? 600_000)) {
      this.participantSources.delete(summaryId);
      return undefined;
    }
    return source.externalId;
  }

  /**
   * Returns an integration-only media source for a summary already loaded through readDate().
   * Public routes proxy this URL and never serialize it into a browser DTO.
   */
  public readAvatarSource(summaryId: string): string | undefined {
    const value = this.avatarSources.get(summaryId);
    if (!value) return undefined;
    const now = this.options.now?.() ?? Date.now();
    if (now - value.fetchedAt > (this.options.staleTtlMs ?? 600_000)) {
      this.avatarSources.delete(summaryId);
      return undefined;
    }
    return value.source.sourceUrl;
  }

  public readTrainerAvatarSource(
    summaryId: string,
  ): LegacyTournamentTrainerAvatarSource | undefined {
    const value = this.avatarSources.get(summaryId);
    if (!value) return undefined;
    const now = this.options.now?.() ?? Date.now();
    if (now - value.fetchedAt > (this.options.staleTtlMs ?? 600_000)) {
      this.avatarSources.delete(summaryId);
      return undefined;
    }
    return value.source;
  }

  public readParticipants(summaryId: string): Promise<TournamentParticipantRoster> {
    const now = this.options.now?.() ?? Date.now();
    const source = this.participantSources.get(summaryId);
    if (!source || now - source.fetchedAt > (this.options.staleTtlMs ?? 600_000)) {
      return Promise.reject(new Error('TOURNAMENT_PARTICIPANT_SOURCE_NOT_FOUND'));
    }
    const cached = this.participantCache.get(summaryId);
    if (cached && now - cached.fetchedAt <= (this.options.freshTtlMs ?? 30_000)) {
      return Promise.resolve(cached.roster);
    }
    const pending = this.participantPending.get(summaryId);
    if (pending) return pending;
    const request = this.fetchParticipants(source.externalId)
      .then((roster) => {
        this.participantCache.set(summaryId, {
          fetchedAt: this.options.now?.() ?? Date.now(),
          roster,
        });
        return roster;
      })
      .catch((error) => {
        if (cached && now - cached.fetchedAt <= (this.options.staleTtlMs ?? 600_000)) {
          return cached.roster;
        }
        throw error;
      })
      .finally(() => {
        if (this.participantPending.get(summaryId) === request) {
          this.participantPending.delete(summaryId);
        }
      });
    this.participantPending.set(summaryId, request);
    return request;
  }

  private async fetchParticipants(externalId: string): Promise<TournamentParticipantRoster> {
    const baseUrl = new URL(this.options.baseUrl ?? 'https://padlhub.su');
    if (baseUrl.protocol !== 'https:' && baseUrl.hostname !== 'localhost') {
      throw new Error('TOURNAMENT_SUMMARY_BASE_URL_INVALID');
    }
    const url = new URL('/lk/tournaments/participants', baseUrl);
    url.searchParams.set('exerciseId', externalId);
    url.searchParams.set('size', '50');
    const response = await (this.options.fetchImplementation ?? fetch)(url, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(this.options.timeoutMs ?? 8_000),
    });
    if (!response.ok) throw new Error('TOURNAMENT_PARTICIPANTS_SOURCE_UNAVAILABLE');
    const maxBytes = Math.min(this.options.maxResponseBytes ?? 1_024 * 1_024, 1_024 * 1_024);
    const bytes = await response.arrayBuffer();
    if (bytes.byteLength > maxBytes) throw new Error('TOURNAMENT_PARTICIPANTS_RESPONSE_TOO_LARGE');
    const body = JSON.parse(new TextDecoder().decode(bytes)) as unknown;
    const list = Array.isArray(body)
      ? body
      : typeof body === 'object' &&
          body !== null &&
          Array.isArray((body as { content?: unknown }).content)
        ? (body as { content: unknown[] }).content
        : undefined;
    if (!list) throw new Error('TOURNAMENT_PARTICIPANTS_RESPONSE_INVALID');
    const seen = new Set<string>();
    const items = list.slice(0, 200).flatMap((value) => {
      if (typeof value !== 'object' || value === null || Array.isArray(value)) return [];
      const booking = value as Record<string, unknown>;
      const status = stringValue(booking.status)?.toLowerCase();
      if (
        booking.isCancelled === true ||
        booking.cancelled === true ||
        booking.canceled === true ||
        status === 'cancelled' ||
        status === 'canceled' ||
        status === 'cancel'
      )
        return [];
      const client = booking.client;
      if (typeof client !== 'object' || client === null || Array.isArray(client)) return [];
      const record = client as Record<string, unknown>;
      const externalClientId = stringValue(record.id);
      if (!externalClientId || seen.has(externalClientId)) return [];
      const displayName = [stringValue(record.firstName), stringValue(record.lastName)]
        .filter((part): part is string => Boolean(part))
        .join(' ')
        .slice(0, 160);
      if (!displayName) return [];
      seen.add(externalClientId);
      return [
        {
          id: publicTournamentParticipantId(externalClientId),
          displayName,
          level: playerLevel(booking.rating),
          avatarUrl: null,
        } satisfies TournamentParticipant,
      ];
    });
    return {
      items: items.slice(0, 50),
      refreshedAt: new Date(this.options.now?.() ?? Date.now()).toISOString(),
    };
  }
}

export class LegacyGamesPublicAdapter {
  private readonly availableCache = new Map<number, PublicAvailableGamesCacheEntry>();
  private readonly availablePending = new Map<
    number,
    Promise<readonly LegacyGameSourceSnapshot[]>
  >();
  private consecutiveFailures = 0;
  private circuitOpenedAt: number | undefined;

  public constructor(private readonly options: LegacyGamesPublicAdapterOptions = {}) {}

  private emit(
    metric: Parameters<NonNullable<LegacyGamesPublicAdapterOptions['onMetric']>>[0],
  ): void {
    try {
      this.options.onMetric?.(metric);
    } catch {
      // Telemetry must never change migration behavior.
    }
  }

  private async readMappedPage(
    url: URL,
    viewerPhoneE164?: string,
  ): Promise<{
    readonly snapshots: readonly LegacyGameSourceSnapshot[];
    readonly rawCount: number;
    readonly total?: number;
    readonly hasMore?: boolean;
  }> {
    const baseUrl = new URL(this.options.baseUrl ?? 'https://padlhub.su');
    if (baseUrl.protocol !== 'https:' && baseUrl.hostname !== 'localhost') {
      throw new Error('LEGACY_GAMES_PUBLIC_BASE_URL_INVALID');
    }
    const fetchImplementation = this.options.fetchImplementation ?? fetch;
    let response: Response;
    try {
      response = await fetchImplementation(url, {
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(this.options.timeoutMs ?? 10_000),
      });
    } catch (error) {
      throw new Error('LEGACY_GAMES_PUBLIC_SOURCE_UNAVAILABLE', { cause: error });
    }
    if (!response.ok) throw new Error('LEGACY_GAMES_PUBLIC_SOURCE_UNAVAILABLE');
    const maxResponseBytes = this.options.maxResponseBytes ?? 15 * 1_024 * 1_024;
    const contentLength = Number(response.headers.get('content-length'));
    if (Number.isFinite(contentLength) && contentLength > maxResponseBytes) {
      throw new Error('LEGACY_GAMES_PUBLIC_RESPONSE_TOO_LARGE');
    }
    const bytes = await response.arrayBuffer();
    if (bytes.byteLength > maxResponseBytes) {
      throw new Error('LEGACY_GAMES_PUBLIC_RESPONSE_TOO_LARGE');
    }
    let body: unknown;
    try {
      body = JSON.parse(new TextDecoder().decode(bytes));
    } catch {
      throw new Error('LEGACY_GAMES_PUBLIC_RESPONSE_INVALID');
    }
    const games =
      typeof body === 'object' && body !== null && !Array.isArray(body)
        ? (body as { readonly games?: unknown }).games
        : undefined;
    if (!Array.isArray(games)) throw new Error('LEGACY_GAMES_PUBLIC_RESPONSE_INVALID');
    const record = body as { readonly total?: unknown; readonly hasMore?: unknown };
    const total =
      typeof record.total === 'number' && Number.isInteger(record.total) && record.total >= 0
        ? record.total
        : undefined;
    const hasMore = typeof record.hasMore === 'boolean' ? record.hasMore : undefined;
    return {
      snapshots: games.flatMap((raw) => {
        if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return [];
        const mapped = mapLegacyGame(raw as RawLegacyGame, viewerPhoneE164);
        return mapped ? [mapped] : [];
      }),
      rawCount: games.length,
      ...(total === undefined ? {} : { total }),
      ...(hasMore === undefined ? {} : { hasMore }),
    };
  }

  private async readMapped(url: URL): Promise<readonly LegacyGameSourceSnapshot[]> {
    return (await this.readMappedPage(url)).snapshots;
  }

  private async fetchMappedAvailable(limit: number): Promise<readonly LegacyGameSourceSnapshot[]> {
    const startedAt = Date.now();
    const now = this.options.now?.() ?? Date.now();
    const resetMs = this.options.circuitResetMs ?? 30_000;
    if (this.circuitOpenedAt !== undefined && now - this.circuitOpenedAt < resetMs) {
      this.emit({
        operation: 'available_games',
        outcome: 'circuit_open',
        durationMs: 0,
      });
      throw new Error('LEGACY_GAMES_PUBLIC_CIRCUIT_OPEN');
    }
    const baseUrl = new URL(this.options.baseUrl ?? 'https://padlhub.su');
    if (baseUrl.protocol !== 'https:' && baseUrl.hostname !== 'localhost') {
      throw new Error('LEGACY_GAMES_PUBLIC_BASE_URL_INVALID');
    }
    const url = new URL('/lk/games', baseUrl);
    url.searchParams.set('public', 'true');
    url.searchParams.set('available', 'true');
    url.searchParams.set('limit', String(limit));
    url.searchParams.set('offset', '0');
    try {
      const items = (await this.readMapped(url)).filter(
        (snapshot) => snapshot.visibility === 'PUBLIC' && !snapshot.cancelled,
      );
      this.consecutiveFailures = 0;
      this.circuitOpenedAt = undefined;
      this.emit({
        operation: 'available_games',
        outcome: 'success',
        durationMs: Date.now() - startedAt,
      });
      return items;
    } catch (error) {
      this.consecutiveFailures += 1;
      if (this.consecutiveFailures >= (this.options.circuitFailureThreshold ?? 3)) {
        this.circuitOpenedAt = now;
      }
      this.emit({
        operation: 'available_games',
        outcome: 'failure',
        durationMs: Date.now() - startedAt,
      });
      throw error;
    }
  }

  private readMappedAvailable(limit: number): Promise<readonly LegacyGameSourceSnapshot[]> {
    if (!Number.isInteger(limit) || limit < 1 || limit > 500) {
      return Promise.reject(new Error('LEGACY_GAMES_LIMIT_INVALID'));
    }
    const now = this.options.now?.() ?? Date.now();
    const cached = this.availableCache.get(limit);
    if (cached && now - cached.fetchedAt <= (this.options.freshTtlMs ?? 60_000)) {
      this.emit({
        operation: 'available_games',
        outcome: 'cache_fresh',
        durationMs: 0,
      });
      return Promise.resolve(cached.items);
    }
    const existing = this.availablePending.get(limit);
    if (existing) return existing;
    const request = this.fetchMappedAvailable(limit)
      .then((items) => {
        this.availableCache.set(limit, {
          fetchedAt: this.options.now?.() ?? Date.now(),
          items,
        });
        return items;
      })
      .catch((error) => {
        if (cached && now - cached.fetchedAt <= (this.options.staleTtlMs ?? 600_000)) {
          this.emit({
            operation: 'available_games',
            outcome: 'cache_stale',
            durationMs: 0,
          });
          return cached.items;
        }
        throw error;
      })
      .finally(() => {
        if (this.availablePending.get(limit) === request) {
          this.availablePending.delete(limit);
        }
      });
    this.availablePending.set(limit, request);
    return request;
  }

  public async readAvailable(input: {
    readonly limit: number;
  }): Promise<readonly LegacyGameSourceSnapshot[]> {
    return (await this.readMappedAvailable(input.limit)).map((snapshot) =>
      sanitizeSnapshot(snapshot),
    );
  }

  public async read(input: {
    readonly from: string;
    readonly to: string;
    readonly limit: number;
  }): Promise<readonly LegacyGameSourceSnapshot[]> {
    const from = isoInstant(input.from);
    const to = isoInstant(input.to);
    if (!from || !to || Date.parse(to) <= Date.parse(from)) {
      throw new Error('LEGACY_GAMES_DATE_RANGE_INVALID');
    }
    return (await this.readMappedAvailable(input.limit))
      .filter(
        (snapshot) =>
          Date.parse(snapshot.startsAt) >= Date.parse(from) &&
          Date.parse(snapshot.startsAt) < Date.parse(to),
      )
      .map((snapshot) => sanitizeSnapshot(snapshot));
  }

  /**
   * Local-only counterpart of the Mongo bridge. Viva first proves the exercise UUID for the
   * authenticated viewer; the server reads that viewer's CUP history and keeps only the matching
   * historical/private games. Raw identifiers and the lookup phone never cross the API boundary or
   * enter local business tables.
   */
  public async readByVivaExerciseIds(input: {
    readonly exerciseExternalIds: readonly string[];
    readonly exerciseOccurrences?: readonly VivaExerciseOccurrence[];
    readonly limit: number;
    readonly viewerPhoneE164?: string;
  }): Promise<readonly LegacyGameSourceSnapshot[]> {
    const exerciseExternalIds = [...new Set(input.exerciseExternalIds.map((id) => id.trim()))]
      .filter((id) => uuidValue(id))
      .slice(0, 100);
    if (exerciseExternalIds.length === 0) return [];
    if (!Number.isInteger(input.limit) || input.limit < 1 || input.limit > 100) {
      throw new Error('LEGACY_GAMES_LIMIT_INVALID');
    }
    const requested = new Set(exerciseExternalIds);
    const occurrences = vivaExerciseOccurrences(input.exerciseOccurrences);
    const phone = input.viewerPhoneE164?.replace(/\D/g, '');
    if (phone && /^\d{10,15}$/.test(phone)) {
      const baseUrl = new URL(this.options.baseUrl ?? 'https://padlhub.su');
      if (baseUrl.protocol !== 'https:' && baseUrl.hostname !== 'localhost') {
        throw new Error('LEGACY_GAMES_PUBLIC_BASE_URL_INVALID');
      }
      const matches: LegacyGameSourceSnapshot[] = [];
      const pageSize = 500;
      for (let pageIndex = 0; pageIndex < 20 && matches.length < input.limit; pageIndex += 1) {
        const offset = pageIndex * pageSize;
        const url = new URL('/lk/games/by-phone', baseUrl);
        url.searchParams.set('phone', phone);
        url.searchParams.set('includePast', 'true');
        url.searchParams.set('limit', String(pageSize));
        url.searchParams.set('offset', String(offset));
        const page = await this.readMappedPage(url, input.viewerPhoneE164);
        matches.push(
          ...page.snapshots.filter(
            (snapshot) =>
              snapshot.vivaExerciseExternalId !== null &&
              requested.has(snapshot.vivaExerciseExternalId) &&
              matchesVivaExerciseOccurrence(snapshot, occurrences),
          ),
        );
        const hasMore =
          page.hasMore ??
          (page.total === undefined
            ? page.rawCount === pageSize
            : offset + page.rawCount < page.total);
        if (!hasMore) break;
      }
      return matches.slice(0, input.limit).map((snapshot) => sanitizeSnapshot(snapshot));
    } else {
      // Home has no reason to pass the viewer phone. Its upcoming bridge stays on the bounded
      // public-available projection and still filters by the Viva-proven exercise IDs in memory.
      const candidates = await this.readMappedAvailable(500);
      const matches = candidates.filter(
        (snapshot) =>
          snapshot.vivaExerciseExternalId !== null &&
          requested.has(snapshot.vivaExerciseExternalId) &&
          matchesVivaExerciseOccurrence(snapshot, occurrences),
      );
      return matches.slice(0, input.limit).map((snapshot) => sanitizeSnapshot(snapshot));
    }
  }

  /**
   * Counterpart of the Mongo viewer-phone read for the public legacy bridge: asks the clone for the
   * authenticated viewer's own games by provider phone and keeps the snapshots whose one-way player
   * key that lookup proved. The phone never enters a returned snapshot.
   */
  public async readByViewerPhone(input: {
    readonly phoneE164: string;
    readonly limit: number;
  }): Promise<readonly LegacyGameSourceSnapshot[]> {
    const phone = normalizedPhoneKey(input.phoneE164);
    if (!phone) return [];
    if (!Number.isInteger(input.limit) || input.limit < 1 || input.limit > 100) {
      throw new Error('LEGACY_GAMES_LIMIT_INVALID');
    }
    const baseUrl = new URL(this.options.baseUrl ?? 'https://padlhub.su');
    if (baseUrl.protocol !== 'https:' && baseUrl.hostname !== 'localhost') {
      throw new Error('LEGACY_GAMES_PUBLIC_BASE_URL_INVALID');
    }
    const matches: LegacyGameSourceSnapshot[] = [];
    const pageSize = 500;
    // The endpoint answers with the games of that phone only, so the first page already carries the
    // proven player key; two pages bound the read while tolerating provider-side paging drift.
    for (let pageIndex = 0; pageIndex < 2 && matches.length < input.limit; pageIndex += 1) {
      const offset = pageIndex * pageSize;
      const url = new URL('/lk/games/by-phone', baseUrl);
      url.searchParams.set('phone', phone);
      url.searchParams.set('includePast', 'true');
      url.searchParams.set('limit', String(pageSize));
      url.searchParams.set('offset', String(offset));
      const page = await this.readMappedPage(url, input.phoneE164);
      matches.push(
        ...page.snapshots.filter((snapshot) => Boolean(snapshot.viewerParticipantExternalId)),
      );
      const hasMore =
        page.hasMore ??
        (page.total === undefined
          ? page.rawCount === pageSize
          : offset + page.rawCount < page.total);
      if (!hasMore) break;
    }
    return matches.slice(0, input.limit).map((snapshot) => sanitizeSnapshot(snapshot));
  }
}

export const testing = {
  legacyGameProjection: LEGACY_GAME_PROJECTION,
  mapLegacyGame,
  observedCreateAnchor,
  mapLegacyGameReminder,
  sanitizeSnapshot,
  normalizeMongoSnapshot,
  normalizeMongoParticipantPhoto,
  participantPhotoPipeline,
  matchesVivaExerciseOccurrence,
  normalizedPhoneKey,
  phoneCandidateForms,
};

export { TournamentLocalOwnerClient } from './tournament-local-owner.js';
