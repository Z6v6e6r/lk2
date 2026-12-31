import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { createVivaBreakReader, type BreakReadPort } from '@phub/viva-adapter';
import { inspectSaleWindow } from './game-window-protection.js';

const channel = z.enum(['lk1', 'partners', 'cup', 'web', 'desk', 'events', 'queues', 'lk2']);
const instant = z.iso.datetime({ offset: true });
const snapshot = z.strictObject({
  window: z.unknown(),
  evidenceId: z.uuid(),
  observedAt: instant,
  validUntil: instant,
  channels: z
    .array(
      z.strictObject({
        channel,
        complete: z.literal(true),
        state: z.literal('EXCLUDED'),
        intersections: z.literal(0),
        nextCursor: z.null(),
        sourceRevision: z.string().trim().min(1).max(128),
      }),
    )
    .length(8),
  includesLunda: z.literal(true),
});
type Args = Parameters<typeof inspectSaleWindow>;

// Diagnostics only. The partner inventory includes Lunda. A summary flag cannot
// replace separate, complete checks for the eight non-Viva channel groups.
// Nothing here reserves a court, updates protection or enables an order.
export function createWindowObservation(tenantId: string, source: BreakReadPort) {
  const reader = createVivaBreakReader(tenantId, source);
  return async (request: Args[0], scope: Args[1], binding: Args[2], evidence: unknown) => {
    const input = structuredClone(request);
    const proof = snapshot.safeParse(evidence);
    const names = new Set(proof.success ? proof.data.channels.map((c) => c.channel) : []);
    const exclusions =
      proof.success &&
      names.size === channel.options.length &&
      isDeepStrictEqual(proof.data.window, input.window)
        ? {
            window: proof.data.window,
            evidenceId: proof.data.evidenceId,
            observedAt: proof.data.observedAt,
            validUntil: proof.data.validUntil,
            lk1: 'EXCLUDED',
            lunda: 'EXCLUDED',
            desk: 'EXCLUDED',
            other: 'EXCLUDED',
          }
        : null;
    return inspectSaleWindow(input, scope, structuredClone(binding), exclusions, reader);
  };
}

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
function coverage(request: Args[0], raw: unknown, now: number) {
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

// For host integrations that report actual intervals instead of an already
// certified aggregate. A failed parse must never fall back to a summary.
export function createIntervalObservation(tenantId: string, source: BreakReadPort) {
  const observe = createWindowObservation(tenantId, source);
  return (request: Args[0], scope: Args[1], binding: Args[2], inventory: unknown) => {
    const actual = structuredClone(request);
    return observe(actual, scope, binding, coverage(actual, inventory, Date.now()));
  };
}
