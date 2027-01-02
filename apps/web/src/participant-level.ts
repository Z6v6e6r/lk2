export function participantAccent(level: string | null | undefined): string {
  if (level?.startsWith('D')) return '#f0705f';
  if (level?.startsWith('C')) return '#f0925f';
  if (level?.startsWith('B')) return '#697ee8';
  return '#8766eb';
}

export function participantLevelProgress(levelValue: number | null | undefined): number {
  if (levelValue === null || levelValue === undefined) return 0;
  const fractionalProgress = levelValue - Math.floor(levelValue);
  return Math.round(fractionalProgress * 100);
}
