export function checkContentTrees(
  source: string,
  workflow: string,
  git: (...args: string[]) => string,
): void;
export function checkContentCi(
  run: unknown,
  inventory: unknown,
  id: string,
  sha: string,
  isMain: boolean,
): void;
