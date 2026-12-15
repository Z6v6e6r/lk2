import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { numericPlayerGrade } from './discovery-fields.js';
import { MongoClient } from 'mongodb';

type Position = { at: string; id: string };
export class InvalidHistoryCursor extends Error {}

function seal(key: Buffer, scope: Buffer, position: Position): string {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(scope);
  const body = Buffer.concat([cipher.update(JSON.stringify(position)), cipher.final()]);
  return Buffer.concat([nonce, cipher.getAuthTag(), body]).toString('base64url');
}

function open(key: Buffer, scope: Buffer, cursor: string): Position {
  try {
    const bytes = Buffer.from(cursor, 'base64url');
    if (bytes.toString('base64url') !== cursor) throw new InvalidHistoryCursor();
    const cipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
    cipher.setAAD(scope);
    cipher.setAuthTag(bytes.subarray(12, 28));
    return JSON.parse(
      Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString(),
    ) as Position;
  } catch {
    throw new InvalidHistoryCursor();
  }
}

type RatingEvent = {
  id: string;
  occurredAt: string;
  eventType: string;
  player: { key: string; clientId?: string | null };
  change: { before: number | null; after: number; gradeAfter: string };
  source?: { kind?: string; domain?: string };
};
function validLevel(value: number) {
  return (
    Number.isFinite(value) && Math.round(value * 1e5) / 1e5 === value && value >= 1 && value <= 7
  );
}
function category(row: RatingEvent) {
  const type = row.eventType;
  if (row.change.before === null) return 'INITIAL';
  if (
    /CORRECTION|REVERTED|ANNULLED|MANUALLY_CHANGED|RECONCIL|START_RATING_CHANGED/.test(type) ||
    row.source?.kind === 'ADMIN_MANUAL'
  )
    return 'CORRECTION';
  if (
    type.startsWith('TOURNAMENT_') ||
    row.source?.kind === 'TOURNAMENT' ||
    row.source?.domain?.startsWith('TOURNAMENT')
  )
    return 'TOURNAMENT';
  if (
    type.startsWith('GAME_RESULT_') ||
    row.source?.kind === 'GAME' ||
    row.source?.domain?.startsWith('GAME_RESULT')
  )
    return 'GAME';
  return 'OTHER';
}
const pageSize = 10;
export function createCupLevelHistorySource(
  uri: string,
  key: Buffer,
  client: Pick<MongoClient, 'db' | 'startSession' | 'close'> = new MongoClient(uri, {
    maxPoolSize: 4,
    serverSelectionTimeoutMS: 2500,
    connectTimeoutMS: 2500,
    socketTimeoutMS: 3500,
    waitQueueTimeoutMS: 1500,
    retryReads: false,
    readPreference: 'primary',
  }),
) {
  let unavailableUntil = 0;
  return {
    close: () => client.close(),
    async list(tenantId: string, userId: string, clientId: string, cursor?: string) {
      if (Date.now() < unavailableUntil) throw new Error('HISTORY_UNAVAILABLE');
      const session = client.startSession({ snapshot: true });
      const options = { session, signal: AbortSignal.timeout(5500), maxTimeMS: 2000 };
      try {
        const db = client.db('games');
        const states = await db
          .collection<{ clientId: string; playerKey: string; ownership: string }>(
            'player_rating_state',
          )
          .find(
            { clientId },
            { ...options, projection: { _id: 0, clientId: 1, playerKey: 1, ownership: 1 } },
          )
          .limit(2)
          .toArray();
        const state = states[0];
        if (!state && !cursor) return { items: [], nextCursor: null };
        if (
          !state ||
          states.length !== 1 ||
          state.ownership !== 'CUP_CANONICAL' ||
          state.clientId !== clientId ||
          typeof state.playerKey !== 'string' ||
          !state.playerKey
        )
          throw new Error('HISTORY_IDENTITY_UNAVAILABLE');
        const scope = Buffer.from(
          JSON.stringify(['level-history-v1', tenantId, userId, clientId, state.playerKey]),
        );
        const pos = cursor ? open(key, scope, cursor) : null;

        // The CUP index orders a player's events by time. Only sort a timestamp
        // bucket on Mongo when it straddles the page boundary.
        const events = db.collection<RatingEvent>('rating_events');
        const filter = {
          'player.key': state.playerKey,
          $expr: {
            $or: [
              { $ne: ['$change.before', '$change.after'] },
              { $ne: ['$change.gradeBefore', '$change.gradeAfter'] },
            ],
          },
        };
        const fields = {
          ...options,
          projection: {
            _id: 0,
            id: 1,
            occurredAt: 1,
            eventType: 1,
            'player.key': 1,
            'player.clientId': 1,
            'change.before': 1,
            'change.after': 1,
            'change.gradeAfter': 1,
            'source.kind': 1,
            'source.domain': 1,
          },
        };
        const rows = await events
          .find(
            {
              ...filter,
              ...(pos
                ? {
                    occurredAt: { $lte: pos.at },
                    $or: [
                      { occurredAt: { $lt: pos.at } },
                      { occurredAt: pos.at, id: { $gt: pos.id } },
                    ],
                  }
                : {}),
            },
            fields,
          )
          .sort({ occurredAt: -1 })
          .limit(pageSize + 1)
          .toArray();
        const boundary = rows[pageSize]?.occurredAt;
        let page = rows.slice(0, pageSize);
        if (typeof boundary === 'string' && page.at(-1)?.occurredAt === boundary) {
          const newer = page.filter((row) => row.occurredAt !== boundary);
          const tied = await events
            .find(
              {
                ...filter,
                occurredAt: boundary,
                ...(pos?.at === boundary ? { id: { $gt: pos.id } } : {}),
              },
              fields,
            )
            .sort({ id: 1 })
            .limit(pageSize - newer.length)
            .toArray();
          page = [...newer, ...tied];
          if (page.length !== pageSize) throw new Error('HISTORY_PAGE_INVALID');
        }
        page.sort((a, b) =>
          a.occurredAt === b.occurredAt
            ? a.id === b.id
              ? 0
              : a.id < b.id
                ? -1
                : 1
            : a.occurredAt > b.occurredAt
              ? -1
              : 1,
        );
        const items = page.map((row) => {
          const { before, after, gradeAfter } = row.change;
          if (
            row.player.key !== state.playerKey ||
            (row.player.clientId != null && row.player.clientId !== clientId) ||
            typeof row.id !== 'string' ||
            !/^[A-Za-z0-9._:~-]{1,256}$/.test(row.id) ||
            typeof row.occurredAt !== 'string' ||
            new Date(row.occurredAt).toISOString() !== row.occurredAt ||
            !validLevel(after) ||
            (before !== null && !validLevel(before)) ||
            numericPlayerGrade(after) !== gradeAfter
          )
            throw new Error('HISTORY_EVENT_INVALID');
          return {
            changedAt: row.occurredAt,
            levelLabel: gradeAfter,
            levelValue: after,
            previousValue: before,
            kind: category(row),
          };
        });
        const last = page.at(-1);
        return {
          items,
          nextCursor:
            rows.length > pageSize && last
              ? seal(key, scope, { at: last.occurredAt, id: last.id })
              : null,
        };
      } catch (error) {
        if (
          !(error instanceof InvalidHistoryCursor) &&
          error instanceof Error &&
          error.name.startsWith('Mongo')
        )
          unavailableUntil = Date.now() + 5000;
        throw error;
      } finally {
        await session.endSession();
      }
    },
  };
}
