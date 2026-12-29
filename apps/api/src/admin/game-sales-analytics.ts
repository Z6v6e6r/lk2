import { z } from 'zod';
import {
  assertBinding,
  binding,
  consistent,
  id,
  instant,
  readScoped,
  stationDay,
  type GameSalesReader,
} from './game-sales-source.js';

const stages = [
  'selected',
  'quoted',
  'held',
  'bank_redirect',
  'captured',
  'booking_shown',
] as const;
const refusals = [
  'price_changed',
  'rights_unconfirmed',
  'capacity_conflict',
  'protection_lost',
  'bank_declined',
  'timeout',
  'other',
] as const;
const origin = z.object({ tenantId: id, stationId: id, sellerId: id });
const data = z.object({
  binding,
  asOf: instant,
  complete: z.literal(true),
  nextCursor: z.null(),
  events: z
    .array(
      origin.extend({
        eventId: id,
        journeyId: id,
        occurredAt: instant,
        stage: z.enum(stages),
        // Only normalized refusal categories may leave the owner. Never copy text,
        // a payment URL or a provider response to analytics.
        refusal: z.enum(refusals).nullable(),
      }),
    )
    .max(50000),
  intervals: z
    .array(
      origin.extend({
        courtId: id,
        startsAt: instant,
        endsAt: instant,
        state: z.enum(['sold', 'available', 'idle', 'repair', 'technical_block']),
      }),
    )
    .max(50000),
});

// A day is the cohort of journeys started that day. Count each stage once
// per journey, including later stages across midnight. Do not invent missing steps.
export function readGameSalesAnalytics(
  owner: GameSalesReader,
  input: unknown,
  clock: () => number = Date.now,
) {
  return readScoped(
    owner,
    input,
    (raw, scope, now) => {
      const snapshot = data.parse(raw);
      assertBinding(scope, snapshot.binding);
      const cutoff = Date.parse(snapshot.asOf);
      consistent(cutoff <= now && now - cutoff <= 900000);
      const check = (v: z.infer<typeof origin>) =>
        consistent(
          v.tenantId === scope.tenantId &&
            v.stationId === scope.stationId &&
            v.sellerId === scope.sellerId,
        );
      const ids = new Map<string, string>();
      const journeys = new Map<string, Set<string>>();
      const funnel = Object.fromEntries(stages.map((stage) => [stage, 0]));
      const rejected = Object.fromEntries(refusals.map((reason) => [reason, 0]));
      for (const event of snapshot.events.sort(
        (a, b) =>
          a.occurredAt.localeCompare(b.occurredAt) ||
          stages.indexOf(a.stage) - stages.indexOf(b.stage),
      )) {
        check(event);
        consistent(Date.parse(event.occurredAt) <= cutoff);
        const previous = ids.get(event.eventId);
        if (previous) {
          consistent(previous === JSON.stringify(event));
          continue;
        }
        ids.set(event.eventId, JSON.stringify(event));
        let journey = journeys.get(event.journeyId);
        if (!journey) {
          consistent(event.stage === 'selected' && stationDay(event.occurredAt) === scope.day);
          journey = new Set<string>();
          journeys.set(event.journeyId, journey);
        }
        const key = event.refusal ?? event.stage;
        if (journey.has(key)) continue;
        journey.add(key);
        if (event.refusal) rejected[event.refusal] = (rejected[event.refusal] ?? 0) + 1;
        else funnel[event.stage] = (funnel[event.stage] ?? 0) + 1;
      }

      // One disjoint partition of physical capacity from the local owner. A
      // technical isolation mirror never consumes extra minutes. Clip at midnight.
      const minutes = { sold: 0, available: 0, idle: 0, repair: 0 };
      const through = new Map<string, number>();
      const midnight = Date.parse(scope.day + 'T00:00:00+03:00');
      for (const slot of snapshot.intervals.sort((a, b) => a.startsAt.localeCompare(b.startsAt))) {
        check(slot);
        if (slot.state === 'technical_block') continue;
        const start = Math.max(midnight, Date.parse(slot.startsAt));
        const end = Math.min(midnight + 86400000, Date.parse(slot.endsAt));
        consistent(
          start < end &&
            (end - start) % 60000 === 0 &&
            (through.get(slot.courtId) ?? start) <= start,
        );
        through.set(slot.courtId, end);
        minutes[slot.state] += (end - start) / 60000;
      }
      return {
        day: scope.day,
        asOf: snapshot.asOf,
        stationId: scope.stationId,
        sellerId: scope.sellerId,
        funnel,
        rejected,
        minutes,
      };
    },
    clock,
  );
}
