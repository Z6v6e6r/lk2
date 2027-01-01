import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { createVivaBreakReader, type BreakReadPort } from '@phub/viva-adapter';
import { inspectSaleWindow } from './game-window-protection.js';

import { channel, instant, coverage } from './game-window-coverage.js';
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

// For host integrations that report actual intervals instead of an already
// certified aggregate. A failed parse must never fall back to a summary.
export function createIntervalObservation(tenantId: string, source: BreakReadPort) {
  const observe = createWindowObservation(tenantId, source);
  return (request: Args[0], scope: Args[1], binding: Args[2], inventory: unknown) => {
    const actual = structuredClone(request);
    return observe(actual, scope, binding, coverage(actual, inventory, Date.now()));
  };
}
