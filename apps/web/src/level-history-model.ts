import type { ProfileLevelChanges } from '@phub/api-sdk';
import { padelGradeForScore } from '@phub/domain';

export type Change = ProfileLevelChanges['items'][number];
export type Kind = Change['kind'];
export const names: Record<Kind, string> = {
  GAME: 'Рейтинговая игра',
  TOURNAMENT: 'Турнир',
  CORRECTION: 'Корректировка',
  INITIAL: 'Первичное определение уровня',
  OTHER: 'Изменение уровня',
};
export const labels: Record<Kind, string> = {
  GAME: 'Игры',
  TOURNAMENT: 'Турниры',
  CORRECTION: 'Корректировки',
  INITIAL: 'Начальный уровень',
  OTHER: 'Прочее',
};
const thresholds = [2, 3, 3.5, 4, 4.7, 5.5] as const;
const zone = 'Europe/Moscow';
const full = new Intl.DateTimeFormat('ru-RU', {
  day: 'numeric',
  month: 'long',
  year: 'numeric',
  timeZone: zone,
});
const short = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'long', timeZone: zone });
const dateParts = new Intl.DateTimeFormat('ru-RU', {
  day: 'numeric',
  month: 'numeric',
  year: 'numeric',
  timeZone: zone,
});
const months = ['янв', 'фев', 'мар', 'апр', 'май', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];
export function date(row: Change, year = true) {
  return (year ? full : short).format(new Date(row.changedAt));
}
export function stamp(row: Change) {
  const parts = dateParts.formatToParts(new Date(row.changedAt));
  const read = (key: string) => parts.find((p) => p.type === key)?.value ?? '';
  return { day: read('day'), month: months[Number(read('month')) - 1]!, year: read('year') };
}
export function period(rows: Change[]) {
  const first = rows.at(-1)!,
    last = rows[0]!;
  if (date(first) === date(last)) return date(last);
  const crossYear = stamp(first).year !== stamp(last).year;
  return date(first, crossYear) + ' — ' + date(last, crossYear);
}
// All differences are measured in 1/100000 of a rating unit. Round operands once.
export const units = (value: number) => Math.round(value * 100000);
export function format(value: number, digits = 5) {
  return (value / 100000).toFixed(digits).replace('.', ',');
}
export function compact(value: number, digits = 3) {
  const rounded = Math.round(value / 10 ** (5 - digits)) * 10 ** (5 - digits);
  // Rounding must never move a player across a grade boundary.
  if (
    padelGradeForScore(rounded / 1e5) !== padelGradeForScore(value / 1e5) ||
    (value !== 0 && rounded === 0)
  )
    return format(value);
  return format(rounded, digits);
}
export function signed(value: number, exact = false) {
  return (
    (value > 0 ? '+' : value < 0 ? '−' : '') +
    (exact ? format(Math.abs(value)) : compact(Math.abs(value)))
  );
}
export function change(row: Change) {
  return row.previousValue === null ? null : units(row.levelValue) - units(row.previousValue);
}
export function transition(row: Change) {
  if (row.previousValue === null) return null;
  const old = padelGradeForScore(row.previousValue);
  return old === row.levelLabel ? null : old + ' → ' + row.levelLabel;
}
export function goal(row: Change) {
  const limit = thresholds.find((x) => x > row.levelValue);
  if (!limit || row.levelLabel === 'A') return null;
  return {
    value: units(limit),
    label: padelGradeForScore(limit),
    gap: units(limit) - units(row.levelValue),
  };
}
export function contributions(rows: Change[]) {
  const groups = new Map<Kind, number>();
  let total: number | null = null;
  for (const row of rows) {
    const diff = change(row);
    if (diff === null) continue;
    groups.set(row.kind, (groups.get(row.kind) ?? 0) + diff);
    total = (total ?? 0) + diff;
  }
  return { groups: [...groups], total };
}
export function countLabel(count: number) {
  const last = count % 10,
    teens = count % 100;
  const noun =
    teens >= 11 && teens <= 14
      ? 'событий'
      : last === 1
        ? 'событие'
        : last >= 2 && last <= 4
          ? 'события'
          : 'событий';
  return count + ' ' + noun;
}
// Input order is the API's newest-first order, including ties on the same day.
export function series(rows: Change[]) {
  const chronological = [...rows].reverse();
  const base = chronological[0]!.previousValue;
  const points = chronological.map((row, i) => ({
    value: units(row.levelValue),
    row,
    connected:
      i === 0
        ? base !== null
        : row.previousValue !== null &&
          units(row.previousValue) === units(chronological[i - 1]!.levelValue),
  }));
  const values = points.map((p) => p.value);
  if (base !== null) values.unshift(units(base));
  const minimum = Math.min(...values),
    maximum = Math.max(...values);
  const span = Math.max(4000, maximum - minimum);
  const target = goal(rows[0]!);
  // Only label a nearby threshold. A faraway goal would flatten small changes.
  const limit = target && target.value <= maximum + span * 0.4 ? target : null;
  const lower = Math.max(100000, Math.floor((minimum - span * 0.09) / 1000) * 1000);
  const upper = Math.min(
    700000,
    Math.ceil((Math.max(maximum, limit?.value ?? 0) + span * 0.09) / 1000) * 1000,
  );
  const step = Math.max(1000, Math.ceil((upper - lower) / 4000) * 1000);
  const lo = Math.max(100000, Math.min(lower, 700000 - 4 * step));
  const hi = Math.min(700000, lo + 4 * step);
  return { base, points, values, lo, hi, limit };
}

// A comparison is meaningful only for consecutive, connected games.
export function recovery(row: Change, prior: Change | undefined) {
  if (
    row.kind !== 'GAME' ||
    prior?.kind !== 'GAME' ||
    row.previousValue === null ||
    units(row.previousValue) !== units(prior.levelValue)
  )
    return null;
  const gain = change(row),
    loss = change(prior);
  if (gain === null || loss === null || gain <= 0 || loss >= 0) return null;
  if (gain >= -loss) return 'Вы полностью отыграли потерю рейтинга за предыдущую игру.';
  const fraction = Math.round((100 * gain) / -loss);
  if (fraction < 1 || fraction >= 100) return null;
  return 'Вы отыграли ' + fraction + '% потери рейтинга за предыдущую игру.';
}
