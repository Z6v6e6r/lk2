import { z } from 'zod';

/**
 * Server-side contract for the delegated provider profile read that the native Android client
 * relays back (ADR-0023/0020 endpoint exception). The device holds the short-lived token and reads
 * this shape from Viva itself; the payload is untrusted input here, so it is re-validated with the
 * provider envelope used by older clients. Only the balance survives normalization. A player
 * level is supplied exclusively by the CUP projection, never by provider custom fields.
 */
const profileObservationCustomFieldSchema = z.object({
  id: z.string().uuid(),
  value: z.array(z.string()),
});

const profileObservationSourceSchema = z.object({
  id: z.string().uuid(),
  // The provider contract types this as an integer, but an unreadable value must degrade to
  // "balance unknown" rather than to a fabricated zero or a whole-result rejection.
  deposit: z.unknown().optional(),
  customFields: z.array(profileObservationCustomFieldSchema),
});

export interface VivaProfileObservation {
  /** Provider balance in minor units. Omitted when the payload carried no readable integer. */
  readonly balanceMinor?: number;
  readonly currency: 'RUB';
}

/** Typed rejection of a relayed provider profile payload; the route maps it to a 400. */
export class VivaProfileObservationInvalidError extends Error {
  public constructor() {
    super('VIVA_PROFILE_OBSERVATION_INVALID');
    this.name = 'VivaProfileObservationInvalidError';
  }
}

function readBalanceMinor(deposit: unknown): number | undefined {
  return typeof deposit === 'number' && Number.isSafeInteger(deposit) ? deposit : undefined;
}

export function normalizeVivaProfileObservation(input: unknown): VivaProfileObservation {
  let profile: z.infer<typeof profileObservationSourceSchema>;
  try {
    profile = profileObservationSourceSchema.parse(input);
  } catch {
    throw new VivaProfileObservationInvalidError();
  }
  const balanceMinor = readBalanceMinor(profile.deposit);
  return {
    ...(balanceMinor === undefined ? {} : { balanceMinor }),
    currency: 'RUB',
  };
}
