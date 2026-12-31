import { z } from 'zod';

export const id = z.uuid().transform((value) => value.toLowerCase());
export const instant = z.iso
  .datetime({ offset: true })
  .refine((value) => Number.isFinite(Date.parse(value)) && !/\.\d{3}\d*[1-9]/.test(value))
  .transform((value) => new Date(value).toISOString());
export const version = z.int().positive().max(2147483647);
export const money = z.int().nonnegative().max(10_000_000);
const day = z.iso.date();
const query = z.strictObject({ stationId: id, sellerId: id, day });
const grant = z.object({
  tenantId: id,
  stationId: id,
  sellerId: id,
  actorId: id,
  grantId: id,
  audience: z.literal('admin'),
  permission: z.literal('game_sales.shift.read'),
  active: z.literal(true),
  environment: z.enum(['production', 'test']),
  expiresAt: instant,
});
export const binding = grant
  .pick({
    tenantId: true,
    stationId: true,
    sellerId: true,
    actorId: true,
    grantId: true,
    environment: true,
  })
  .extend({ day });
export type GameSalesBinding = z.infer<typeof binding>;

// This is a scoped, server-only read port. No caller-supplied actor or tenant,
// unscoped reader, legacy fallback or monetary command is accepted.
export interface GameSalesReader {
  current(): Promise<unknown>;
  read(target: Readonly<GameSalesBinding>): Promise<unknown>;
}

export class GameSalesReadError extends Error {
  constructor(public readonly code: 'GAME_SALES_DENIED' | 'GAME_SALES_UNAVAILABLE') {
    super(code);
  }
}
export function consistent(value: unknown): asserts value {
  if (!value) throw new GameSalesReadError('GAME_SALES_UNAVAILABLE');
}

export async function readScoped<T>(
  owner: GameSalesReader,
  input: unknown,
  project: (snapshot: unknown, target: GameSalesBinding, now: number) => T,
  clock: () => number,
): Promise<T> {
  const request = query.safeParse(input);
  const deny = () => new GameSalesReadError('GAME_SALES_DENIED');
  if (!request.success) throw deny();
  try {
    const current = async () => {
      const parsed = grant.safeParse(await owner.current());
      if (
        !parsed.success ||
        parsed.data.stationId !== request.data.stationId ||
        parsed.data.sellerId !== request.data.sellerId ||
        !(Date.parse(parsed.data.expiresAt) > clock())
      )
        throw deny();
      return parsed.data;
    };
    const first = await current();
    const target = Object.freeze(binding.parse({ ...first, day: request.data.day }));
    const raw = await owner.read(target);
    // Validate the live grant again after potentially costly projection work,
    // immediately before returning any financial data.
    const result = project(raw, target, clock());
    const latest = await current();
    const now = clock();
    if (
      JSON.stringify(binding.parse({ ...latest, day: target.day })) !== JSON.stringify(target) ||
      !(Date.parse(first.expiresAt) > now && Date.parse(latest.expiresAt) > now)
    )
      throw deny();
    return result;
  } catch (error) {
    if (error instanceof GameSalesReadError) throw error;
    throw new GameSalesReadError('GAME_SALES_UNAVAILABLE');
  }
}

const formatter = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Moscow' });
export function stationDay(at: string): string {
  return formatter.format(new Date(at));
}

export function assertBinding(scope: GameSalesBinding, raw: unknown) {
  consistent(JSON.stringify(binding.parse(raw)) === JSON.stringify(scope));
}
