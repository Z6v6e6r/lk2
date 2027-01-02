import type { FriendDirectory, FriendPlayer } from '@phub/api-sdk';
export function noun(n: number, one: string, few: string, many: string) {
  const mod = n % 10;
  return n % 100 >= 11 && n % 100 <= 14
    ? many
    : mod === 1
      ? one
      : mod >= 2 && mod <= 4
        ? few
        : many;
}
export function gameCount(n: number, partial = false) {
  if (!n && partial) return '—';
  return (partial ? 'от ' : '') + n + ' ' + noun(n, 'игра', 'игры', 'игр');
}
export function percentage({ wins, losses }: FriendPlayer['record']['pair']) {
  return wins + losses ? Math.round((100 * wins) / (wins + losses)) + '%' : '—';
}
export function appendDirectory(first: FriendDirectory, second: FriendDirectory) {
  function unique<T>(items: T[], key: (item: T) => string) {
    return [...new Map(items.map((item) => [key(item), item])).values()];
  }
  const items = unique([...first.items, ...second.items], (p) => p.userId);
  const history = unique([...first.history, ...second.history], (m) => m.id);
  const next = second.next;
  if (
    next &&
    (next === first.next ||
      first.items.some((p) => p.userId === next) ||
      first.history.some((m) => m.id === next))
  )
    throw new Error('REPEATED_CURSOR');
  return { ...second, items, history };
}
