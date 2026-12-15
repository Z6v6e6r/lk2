import { publicPlayerName } from '@phub/domain';

// Old dashboard snapshots and imported rosters can predate validation at sign-in.
// Copy only changed branches. Do not edit cached objects, message text, URLs or media.
export function redactPlayerNames(value: unknown): unknown {
  if (!value || typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    let copy: unknown[] | undefined;
    for (let i = 0; i < value.length; i++) {
      const item: unknown = value[i];
      const next = redactPlayerNames(item);
      if (next !== item) {
        copy ??= (value as unknown[]).slice();
        copy[i] = next;
      }
    }
    return copy ?? value;
  }
  if (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)
    return value;
  const record = value as Record<string, unknown>;
  let copy: Record<string, unknown> | undefined;
  for (const [key, item] of Object.entries(record)) {
    const next =
      typeof item === 'string' &&
      item &&
      (key === 'displayName' || key === 'firstName' || key === 'lastName')
        ? publicPlayerName(item)
        : redactPlayerNames(item);
    if (next !== item) {
      copy ??= { ...record };
      copy[key] = next;
    }
  }
  return copy ?? value;
}
