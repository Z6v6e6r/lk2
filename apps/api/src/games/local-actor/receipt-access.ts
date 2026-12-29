import type { PoolClient } from 'pg';
import { z } from 'zod';

import { assertLocalGameActor, LocalGameAccessError, type LocalGameActor } from './local-actor.js';

const selection = z.strictObject({
  contactId: z.uuid(),
  version: z.number().int().positive().max(2147483647),
});
const receiptBinding = selection.extend({ tenantId: z.uuid(), payerId: z.uuid() });

export interface ReceiptContact {
  readonly tenantId: string;
  readonly payerId: string;
  readonly contactId: string;
  readonly version: number;
}

/** Server capability only. The owner must check current verification, revocation
 * and expiry against this immutable contact in the same tenant transaction. */
export type ReadPhoneProof = (
  client: PoolClient,
  target: ReceiptContact,
) => Promise<(ReceiptContact & { readonly active: true; readonly expiresAt: Date }) | null>;

/** Request-scoped L08 OrderServices.verifiedContact. Never cache across requests. */
export function forOrderAdmission(actor: LocalGameActor, readPhoneProof?: ReadPhoneProof) {
  return async (client: PoolClient, input: ReceiptContact): Promise<ReceiptContact | null> => {
    assertLocalGameActor(actor);
    const parsed = receiptBinding.safeParse(input);
    if (
      !parsed.success ||
      parsed.data.tenantId !== actor.tenantId ||
      parsed.data.payerId !== actor.userId
    )
      return null;
    const { contactId, version } = parsed.data;
    return resolveReceiptContact(client, actor, { contactId, version }, readPhoneProof);
  };
}

/** Call in the L08 admission transaction. profile.contacts is an address book
 * (0096), not proof of verification. Never return the address from PostgreSQL.
 */
export async function resolveReceiptContact(
  client: PoolClient,
  actor: LocalGameActor,
  input: unknown,
  readPhoneProof?: ReadPhoneProof,
): Promise<ReceiptContact | null> {
  assertLocalGameActor(actor);
  const parsed = selection.safeParse(input);
  if (!parsed.success) return null;
  const { contactId, version } = parsed.data;
  const { tenantId, userId: payerId } = actor;
  const binding = Object.freeze({ tenantId, payerId, contactId, version });
  try {
    const { rows } = await client.query<{
      id: string;
      user_id: string;
      tenant_id: string;
      version: number;
      type: string;
      verified_email: boolean;
      current_phone: boolean;
      unambiguous: boolean;
    }>(
      `select c.id, c.user_id, c.tenant_id, c.version, c.type,
              c.type = 'EMAIL' and s.email = c.normalized_value
                and s.profile_verified_email = c.normalized_value as verified_email,
              c.type = 'PHONE' and s.phone_e164 = c.normalized_value as current_phone,
              not exists (select 1 from profile.contacts other
                          where other.tenant_id = c.tenant_id and other.user_id <> c.user_id
                            and other.type = c.type and other.normalized_value = c.normalized_value)
                as unambiguous
         from profile.contacts c
         join profile.user_summaries s on s.tenant_id = c.tenant_id and s.user_id = c.user_id
        where c.tenant_id = $1 and c.user_id = $2 and c.id = $3 and c.version = $4
        for share of c, s`,
      [tenantId, payerId, contactId, version],
    );
    const row = rows[0];
    if (
      rows.length !== 1 ||
      !row ||
      row.tenant_id !== tenantId ||
      row.user_id !== payerId ||
      row.id !== contactId ||
      row.version !== version ||
      row.unambiguous !== true
    )
      return null;
    if (row.type === 'EMAIL' && row.verified_email === true) {
      assertLocalGameActor(actor);
      return binding;
    }
    if (row.type !== 'PHONE' || row.current_phone !== true || !readPhoneProof) return null;
    const proof = await readPhoneProof(client, binding);
    assertLocalGameActor(actor);
    if (
      proof?.active !== true ||
      proof.tenantId !== tenantId ||
      proof.payerId !== payerId ||
      proof.contactId !== contactId ||
      proof.version !== version ||
      !(proof.expiresAt instanceof Date && proof.expiresAt.getTime() > Date.now())
    )
      return null;
    return binding;
  } catch {
    // Includes unavailable proof, missing grants, timeouts and unknown outcomes.
    // No original database/provider exception crosses the boundary.
    throw new LocalGameAccessError('GAME_ACCESS_UNAVAILABLE');
  }
}

const resource = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('order'), orderId: z.uuid() }),
  z.strictObject({ kind: z.literal('receipt'), orderId: z.uuid(), documentId: z.uuid() }),
]);

/** Use only the returned scope for the private read in the same transaction.
 * Missing, foreign and mismatched resources have the same non-enumerating denial.
 * A later change of phone/email cannot transfer ownership of a historical order.
 */
export async function resolveOwnSaleRead(
  client: PoolClient,
  actor: LocalGameActor,
  input: unknown,
) {
  assertLocalGameActor(actor);
  const parsed = resource.safeParse(input);
  if (!parsed.success) throw new LocalGameAccessError('GAME_SALE_NOT_FOUND');
  const scope = parsed.data;
  const documentId = scope.kind === 'receipt' ? scope.documentId : null;
  const { tenantId, userId: payerId } = actor;
  try {
    const { rows } = await client.query<{
      tenant_id: string;
      id: string;
      payer_id: string;
      document_id: string | null;
    }>(
      `select o.tenant_id, o.id, o.payer_id, d.id as document_id
         from games.sale_orders o
         left join games.sale_documents d on d.tenant_id = o.tenant_id
              and d.order_id = o.id and d.id = $4::uuid
        where o.tenant_id = $1 and o.payer_id = $2 and o.id = $3
          and ($4::uuid is null or d.id is not null)`,
      [tenantId, payerId, scope.orderId, documentId],
    );
    const row = rows[0];
    if (
      rows.length === 1 &&
      row?.tenant_id === tenantId &&
      row.payer_id === payerId &&
      row.id === scope.orderId &&
      row.document_id === documentId
    ) {
      assertLocalGameActor(actor);
      return Object.freeze({ tenantId, payerId, ...scope });
    }
  } catch {
    throw new LocalGameAccessError('GAME_ACCESS_UNAVAILABLE');
  }
  throw new LocalGameAccessError('GAME_SALE_NOT_FOUND');
}
