import type { KeyObject } from 'node:crypto';
type Images = Record<string, { image: string; runtimeDigest: string }>;
type Plan = Record<
  'api' | 'web',
  {
    preimageSha256: string;
    retainId: string;
    from: string;
    to: string;
    runtimeDigest: string;
    nextId: string;
  }
>;
export function contentRollback(archive: Buffer, installedArchive: Buffer, lock?: string): Images;
export function contentCandidate(archive: Buffer, receipt: unknown, lock?: string): Images;
export function contentPlan(
  target: unknown,
  rollback: Images,
  candidate: Images,
  signature: Buffer,
  operatorPublicKey: KeyObject,
): Plan;
export function rehearseContent(
  plan: Plan,
  observations: unknown,
): Promise<{
  outcome: 'REHEARSED' | 'ROLLED_BACK';
  failure?: string;
  journal: string[];
  trace: string[];
  running: Record<string, string>;
  authorizesDeploy: false;
}>;
export function renderContentReplacement(
  plan: Plan,
  service: 'api' | 'web',
  value: unknown,
): {
  withPrivateRequest<T>(consume: (body: { Image: string; Env: string[] }) => T): T;
  retainId: string;
  restoreId: string;
  authorizesDeploy: false;
};
