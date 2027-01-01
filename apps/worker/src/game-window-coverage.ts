import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import type { inspectSaleWindow } from './game-window-protection.js';
type Args = Parameters<typeof inspectSaleWindow>;

export const channel = z.enum(['lk1', 'partners', 'cup', 'web', 'desk', 'events', 'queues', 'lk2']);
export const instant = z.iso.datetime({ offset: true });
const range = z
  .strictObject({
    startsAt: instant,
    endsAt: instant,
    state: z.enum(['blocked', 'offer', 'reservation', 'unknown']),
  })
  .refine(
    (v) =>
      Date.parse(v.startsAt) < Date.parse(v.endsAt) &&
      ![v.startsAt, v.endsAt].some((s) => /\.\d{4,}/.test(s)),
  );
const inventory = z.strictObject({
  channel,
  window: z.unknown(),
  evidenceId: z.uuid(),
  sourceRevision: z.string().trim().min(1).max(128),
  observedAt: instant,
  validUntil: instant,
  complete: z.literal(true),
  nextCursor: z.null(),
  total: z.int().min(1).max(4096),
  includesCompoundBookings: z.boolean().optional(),
  includesLunda: z.boolean().optional(),
  intervals: z.array(range).min(1).max(4096),
});

// Normalized server-side inventory, before any provider request. A closed span
// is positive evidence only if the entire requested window is covered. An
// overlapping offer, even inside another span, always vetoes the observation.
export function coverage(request: Args[0], raw: unknown, now: number) {
  if (!Array.isArray(raw) || raw.length !== channel.options.length) return null;
  const from = Date.parse(request.window.startsAt),
    to = Date.parse(request.window.endsAt);
  let oldest = now,
    until = from;
  const channels = [];
  const names = new Set<string>();
  for (const candidate of raw as unknown[]) {
    if (
      !candidate ||
      typeof candidate !== 'object' ||
      !('intervals' in candidate) ||
      !Array.isArray(candidate.intervals) ||
      candidate.intervals.length > 4096
    )
      return null;
    const parsed = inventory.safeParse(candidate);
    if (!parsed.success) return null;
    const row = parsed.data;
    const stamp = Date.parse(row.observedAt),
      expires = Date.parse(row.validUntil);
    if (
      names.has(row.channel) ||
      row.total !== row.intervals.length ||
      !isDeepStrictEqual(row.window, request.window) ||
      row.evidenceId !== request.evidenceId ||
      (row.channel === 'lk1' && row.includesCompoundBookings !== true) ||
      (row.channel === 'partners' && row.includesLunda !== true) ||
      stamp > now ||
      stamp <= now - 300000 ||
      expires <= now ||
      [row.observedAt, row.validUntil].some((t) => /\.\d{4,}/.test(t))
    )
      return null;
    names.add(row.channel);
    oldest = Math.min(oldest, stamp);
    until = Math.min(until, expires);
    let cursor = from;
    const intervals = row.intervals
      .map((t) => ({ a: Date.parse(t.startsAt), b: Date.parse(t.endsAt), state: t.state }))
      .sort((x, y) => x.a - y.a);
    for (const { a, b, state } of intervals) {
      if (b <= from || a >= to) continue;
      if (state !== 'blocked' || a > cursor) return null;
      cursor = Math.max(cursor, b);
    }
    if (cursor < to) return null;
    channels.push({
      channel: row.channel,
      sourceRevision: row.sourceRevision,
      complete: true,
      state: 'EXCLUDED',
      intersections: 0,
      nextCursor: null,
    });
  }
  return {
    window: request.window,
    evidenceId: request.evidenceId,
    observedAt: new Date(oldest).toISOString(),
    validUntil: new Date(until).toISOString(),
    includesLunda: true,
    channels,
  };
}
