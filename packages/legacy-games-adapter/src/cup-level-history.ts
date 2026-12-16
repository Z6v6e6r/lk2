import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { numericPlayerGrade } from './discovery-fields.js';
import { requestArchivePage } from './archive.js';

type Position = { at: string; id: string; binding: string };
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

function validLevel(value: number) {
  return (
    Number.isFinite(value) && Math.round(value * 1e5) / 1e5 === value && value >= 1 && value <= 7
  );
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function decode(row: unknown) {
  if (!record(row)) throw new Error('HISTORY_EVENT_INVALID');
  const { changedAt, levelValue, previousValue, levelLabel, kind, legacyTournament } = row;
  if (
    typeof changedAt !== 'string' ||
    new Date(changedAt).toISOString() !== changedAt ||
    typeof levelValue !== 'number' ||
    !validLevel(levelValue) ||
    !(previousValue === null || (typeof previousValue === 'number' && validLevel(previousValue))) ||
    !(
      kind === 'INITIAL' ||
      kind === 'TOURNAMENT' ||
      kind === 'GAME' ||
      kind === 'CORRECTION' ||
      kind === 'OTHER'
    )
  )
    throw new Error('HISTORY_EVENT_INVALID');
  const grade = numericPlayerGrade(levelValue);
  // Older CUP tournament writers stored D throughout [2,3). Preserve the exact score.
  if (
    levelLabel !== grade &&
    !(
      legacyTournament === true &&
      levelLabel === 'D' &&
      grade === 'D+' &&
      kind !== 'GAME' &&
      kind !== 'OTHER'
    )
  )
    throw new Error('HISTORY_GRADE_INVALID');
  return { changedAt, levelValue, previousValue, levelLabel: grade, kind };
}

export function createCupLevelHistorySource(transport = requestArchivePage) {
  // The single API instance owns the key. After restart clients refresh the first page.
  const key = randomBytes(32);
  let unavailableUntil = 0;
  let active = 0;
  return {
    async list(
      tenantId: string,
      userId: string,
      mappingId: string,
      clientId: string,
      cursor?: string,
    ) {
      if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/iu.test(clientId))
        throw new Error('HISTORY_IDENTITY_UNAVAILABLE');
      const scope = Buffer.from(
        JSON.stringify(['level-history-v1', tenantId, userId, mappingId, clientId]),
      );
      const after = cursor ? open(key, scope, cursor) : null;
      if (Date.now() < unavailableUntil || active >= 4) throw new Error('HISTORY_UNAVAILABLE');
      active++;
      try {
        const payload = JSON.stringify({ format: 'LEVEL_CHANGES_V1', viewerId: clientId, after });
        const response = await transport(payload).catch((error: unknown) => {
          unavailableUntil = Date.now() + 5000;
          throw error;
        });
        if (!response) {
          unavailableUntil = Date.now() + 5000;
          throw new Error('HISTORY_UNAVAILABLE');
        }
        const raw: unknown = JSON.parse(response);
        if (!record(raw) || !Array.isArray(raw.items) || raw.items.length > 10)
          throw new Error('HISTORY_PAGE_INVALID');
        const items = raw.items.map(decode);
        const next = raw.next;
        if (next === null) return { items, nextCursor: null };
        if (
          !record(next) ||
          items.length !== 10 ||
          typeof next.at !== 'string' ||
          next.at !== items.at(-1)?.changedAt ||
          typeof next.id !== 'string' ||
          !/^[A-Za-z0-9._:~-]{1,256}$/.test(next.id) ||
          typeof next.binding !== 'string' ||
          !/^[0-9a-f]{32}$/.test(next.binding) ||
          (after &&
            (after.binding !== next.binding ||
              next.at > after.at ||
              (next.at === after.at && next.id <= after.id)))
        )
          throw new Error('HISTORY_POSITION_INVALID');
        return {
          items,
          nextCursor: seal(key, scope, { at: next.at, id: next.id, binding: next.binding }),
        };
      } finally {
        active--;
      }
    },
  };
}
