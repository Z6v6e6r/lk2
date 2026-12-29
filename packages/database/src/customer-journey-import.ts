import { verify, type KeyObject } from 'node:crypto';
import type { Pool } from 'pg';
import { z } from 'zod';
import {
  hashCustomerJourneyFact,
  parseJourneyFact,
  type JourneyFact,
} from './customer-journey-facts.js';
import { createCustomerJourneyWriter } from './customer-journey-writer.js';

const envelope = z.strictObject({
  purpose: z.literal('customer.journey.v1'),
  issued: z.int().positive(),
  expires: z.int().positive(),
  fact: z.unknown(),
});

// Entry point for an owner adapter. The local host binds the source's verification key, allowed
// record types and station. The same receipt can recover a lost delivery without duplicating money.
export function createCustomerJourneyImporter(
  pool: Pool,
  authority: {
    tenant: string;
    station: string;
    origin: JourneyFact['origin'];
    kinds: readonly JourneyFact['kind'][];
    accountIds?: readonly string[];
    verifier: KeyObject;
    stillCurrent: () => Promise<boolean>;
  },
) {
  const { tenant, station, origin, verifier, stillCurrent } = authority;
  const allowed = new Set(authority.kinds);
  const accounts = new Set(authority.accountIds ?? []);
  return async (payload: string, signature: string) => {
    const denied = new Error('CUSTOMER_JOURNEY_EVIDENCE_INVALID');
    if (
      typeof payload !== 'string' ||
      Buffer.byteLength(payload) > 24576 ||
      typeof signature !== 'string' ||
      !/^[A-Za-z0-9_-]{86}$/.test(signature) ||
      verifier.type !== 'public' ||
      verifier.asymmetricKeyType !== 'ed25519' ||
      !verify(null, Buffer.from(payload), verifier, Buffer.from(signature, 'base64url'))
    )
      throw denied;
    const e = (() => {
      try {
        return envelope.parse(JSON.parse(payload));
      } catch {
        throw denied;
      }
    })();
    const fact = parseJourneyFact(e.fact);
    const timely = () =>
      e.issued <= Date.now() && Date.now() < e.expires && e.expires - e.issued <= 86400000;
    if (
      fact.tenant !== tenant ||
      fact.station !== station ||
      fact.origin !== origin ||
      !allowed.has(fact.kind) ||
      ('accountId' in fact && !accounts.has(fact.accountId)) ||
      !timely()
    )
      throw denied;
    const hash = hashCustomerJourneyFact(fact);
    return createCustomerJourneyWriter(pool, {
      tenant,
      station,
      origin,
      authorize: async (digest) =>
        digest === hash && timely() && (await stillCurrent()) && timely(),
    })(fact);
  };
}
