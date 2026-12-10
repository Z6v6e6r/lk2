import type { Pool, QueryResultRow } from 'pg';

import { queryOne, withTenantTransaction } from './connection.js';

export interface GiftCertificateCheckResult {
  readonly certificateNumber: string;
  readonly amountMinor: number;
  readonly buyerEmail: string;
  readonly recipientEmail: string;
  readonly validUntil: string | null;
  readonly activationDeadlineAt: string | null;
  readonly validityDays: number;
  readonly status: 'NOT_ACTIVATED' | 'EXPIRED' | 'VOIDED';
}

export interface GiftCertificateCheckRepository {
  findByCodeDigest(tenantId: string, digest: string): Promise<GiftCertificateCheckResult | null>;
}

interface CertificateRow extends QueryResultRow {
  readonly certificate_number: string;
  readonly amount_minor: string;
  readonly buyer_email: string;
  readonly recipient_email: string;
  readonly valid_until: Date | null;
  readonly activation_deadline_at: Date | null;
  readonly validity_days: number;
  readonly check_status: GiftCertificateCheckResult['status'];
}

export function createGiftCertificateCheckRepository(pool: Pool): GiftCertificateCheckRepository {
  return {
    findByCodeDigest(tenantId, digest) {
      return withTenantTransaction(pool, tenantId, async (client) => {
        const row = await queryOne<CertificateRow>(
          client,
          `select c.certificate_number, c.amount_minor, o.buyer_email, o.recipient_email,
                  c.valid_until, c.activation_deadline_at, c.validity_days,
                  case when c.status = 'VOIDED' then 'VOIDED'
                       when coalesce(c.valid_until, c.activation_deadline_at) <= now()
                         then 'EXPIRED'
                       else 'NOT_ACTIVATED' end as check_status
             from gift_certificates.certificates c
             join gift_certificates.orders o on o.tenant_id = c.tenant_id and o.id = c.order_id
            where c.tenant_id = $1 and c.activation_token_digest = $2
              and c.status in ('ISSUED', 'VOIDED') and o.status = 'PAID'`,
          [tenantId, digest],
        );
        if (!row) return null;
        return {
          certificateNumber: row.certificate_number,
          amountMinor: Number(row.amount_minor),
          buyerEmail: row.buyer_email,
          recipientEmail: row.recipient_email,
          validUntil: row.valid_until?.toISOString() ?? null,
          activationDeadlineAt: row.activation_deadline_at?.toISOString() ?? null,
          validityDays: row.validity_days,
          status: row.check_status,
        };
      });
    },
  };
}
