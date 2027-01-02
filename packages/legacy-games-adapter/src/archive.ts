import { createHash } from 'node:crypto';
import { createConnection } from 'node:net';

interface ArchivePlayer {
  readonly displayName: string;
  readonly photoKey: string;
  readonly levelValue: number | null;
}
interface ArchiveScorecard {
  readonly viewerSlot?: number;
  readonly kind: 'RATING' | 'FRIENDLY';
  readonly players: readonly ArchivePlayer[];
  readonly sets: readonly { teamA: number; teamB: number; slots: readonly number[] }[];
}
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function decodeCard(
  value: unknown,
  result: string,
  viewerId: string,
): ArchiveScorecard | undefined {
  const sets = result.split(', ');
  if (
    !isRecord(value) ||
    Object.keys(value).length !== 3 ||
    (value.kind !== 'FRIENDLY' && value.kind !== 'RATING') ||
    !Array.isArray(value.players) ||
    value.players.length !== 4 ||
    !Array.isArray(value.slots) ||
    value.slots.length !== sets.length
  )
    return;
  const players: ArchivePlayer[] = [];
  for (const raw of value.players as unknown[]) {
    if (!isRecord(raw) || Object.keys(raw).length !== 3) return;
    const { displayName, levelValue, photoKey } = raw;
    if (
      typeof displayName !== 'string' ||
      displayName.length > 32 ||
      !/^[\p{L}]{1,32}(?:[-’'][\p{L}]{1,20})?$/u.test(displayName) ||
      typeof photoKey !== 'string' ||
      !/^[a-f0-9]{64}$/u.test(photoKey) ||
      !(
        levelValue === null ||
        (typeof levelValue === 'number' && levelValue >= 0 && levelValue <= 10)
      )
    )
      return;
    players.push({ displayName, levelValue, photoKey });
  }
  const keys = new Set(players.map((player) => player.photoKey));
  const ownKey = createHash('sha256')
    .update('phub-local-public-clone-v1:player:' + viewerId.toLowerCase())
    .digest('hex');
  if (keys.size !== 4 || !keys.has(ownKey)) return;
  const scores: ArchiveScorecard['sets'][number][] = [];
  for (const [index, score] of sets.entries()) {
    const slots: unknown = value.slots[index];
    if (
      !Array.isArray(slots) ||
      slots.length !== 4 ||
      new Set(slots).size !== 4 ||
      !slots.every((n: unknown) => typeof n === 'number' && Number.isInteger(n) && n >= 0 && n < 4)
    )
      return;
    const [a, b] = score.split(':');
    scores.push({ teamA: Number(a), teamB: Number(b), slots: slots as number[] });
  }
  return {
    kind: value.kind,
    players,
    sets: scores,
    viewerSlot: players.findIndex((player) => player.photoKey === ownKey),
  };
}

export interface ArchivedGame {
  readonly card?: ArchiveScorecard;
  readonly status: 'CONFIRMED' | 'PENDING_REVIEW';
  readonly result: string;
}
export interface ArchiveSlot {
  readonly id: string;
  readonly start: number;
  readonly end: number;
  readonly venue: string;
  readonly key: string | null;
  readonly booking?: string;
}

export function requestArchivePage(payload: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = createConnection('/run/ph-history/archive.sock');
    const chunks: Buffer[] = [];
    let size = 0;
    const timer = setTimeout(() => socket.destroy(new Error('archive timeout')), 7000);
    socket.on('connect', () => socket.end(payload));
    socket.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > 65536) socket.destroy(new Error('archive overflow'));
      else chunks.push(chunk);
    });
    socket.once('error', reject);
    socket.once('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    socket.once('close', () => {
      clearTimeout(timer);
      reject(new Error('archive closed'));
    });
  });
}

export async function readArchivedGames(
  input: { readonly viewerId: string; readonly slots: readonly ArchiveSlot[] },
  transport = requestArchivePage,
): Promise<ReadonlyMap<string, ArchivedGame>> {
  const withBooking = input.slots.some((slot) => slot.booking !== undefined);
  const slots = input.slots.map(({ start, end, venue, key, booking }) => ({
    start,
    end,
    key,
    ...(withBooking ? { booking: booking ?? null } : {}),
    venue: createHash('sha256').update(venue.trim().toLowerCase()).digest('hex'),
  }));
  const response: unknown = JSON.parse(
    await transport(
      JSON.stringify({
        viewerId: input.viewerId,
        slots,
        format: withBooking ? 'SCORECARD_V2' : 'SCORECARD_V1',
      }),
    ),
  );
  if (!Array.isArray(response) || response.length !== slots.length)
    throw new Error('archive response');
  const scores = new Map<string, ArchivedGame>();
  input.slots.forEach(({ id }, index) => {
    const row: unknown = response[index];
    if (row === null) return;
    if (
      typeof row !== 'object' ||
      !('status' in row) ||
      !('result' in row) ||
      Object.keys(row).length !== ('card' in row ? 3 : 2) ||
      (row.status !== 'CONFIRMED' && row.status !== 'PENDING_REVIEW') ||
      typeof row.result !== 'string' ||
      !/^\d{1,3}:\d{1,3}(?:, \d{1,3}:\d{1,3}){0,9}$/.test(row.result)
    )
      throw new Error('archive score');
    const card = 'card' in row ? decodeCard(row.card, row.result, input.viewerId) : undefined;
    scores.set(id, { status: row.status, result: row.result, ...(card ? { card } : {}) });
  });
  return scores;
}
