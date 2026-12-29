import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';

const sql = readFileSync(new URL('../migrations/0146_game_sales.sql', import.meta.url), 'utf8');
const parts = [...sql.matchAll(/create table games\.(sale_\w+) \(([\s\S]+?)\n\);/g)];
const tables = new Map(parts.map(([, name, definition]) => [name!, definition!]));

describe('preblocked game sales migration shape (static only)', () => {
  it('only expands new sale tables and never grants runtime privileges', () => {
    expect(tables.size).toBe(12);
    expect(sql).not.toMatch(/\b(?:drop|truncate|delete|grant|revoke|update|insert)\b/i);
    expect(sql).not.toMatch(/alter table (?!games\.%I)/i);
    expect(sql).toContain("set local lock_timeout = '2s'");
    expect(sql).toContain("set local statement_timeout = '30s'");
  });
  it('enumerates every tenant-owned table in the mandatory RLS loop and scopes parent keys', () => {
    const loop = sql.slice(sql.indexOf('foreach relation'), sql.indexOf('\n  loop'));
    for (const [table, definition] of tables) {
      expect(loop).toContain("'" + table + "'");
      expect(definition).toContain('tenant_id uuid not null');
      expect(definition).toMatch(/primary key \(tenant_id,/);
      for (const fk of definition.matchAll(
        /foreign key \(([^)]+)\)\s+references \w+\.\w+\(([^)]+)\)/g,
      )) {
        expect(fk[1]).toMatch(/^tenant_id,/);
        expect(fk[2]).toMatch(/^tenant_id,/);
      }
    }
    expect(sql).toContain('enable row level security');
    expect(sql).toContain('force row level security');
    expect(
      sql.match(/tenant_id=nullif\(current_setting\('app.tenant_id',true\),''\)::uuid/g),
    ).toHaveLength(2);
  });
  it('reserves the same court including the buffer for desk and customer until explicit release', () => {
    const booking = tables.get('sale_bookings');
    expect(booking).toContain("source in ('desk','customer')");
    expect(booking).toContain(
      "exclude using gist (tenant_id with =, court_id with =, tstzrange(starts_at,blocked_until,'[)') with &&)",
    );
    expect(booking).toContain("where (state <> 'released')");
    expect(booking).toContain(
      'references games.sale_intervals(tenant_id,id,court_id,starts_at,ends_at)',
    );
    expect(booking).toContain('references games.sale_quotes(tenant_id,id,interval_id,payer_id)');
  });
  it('links an order to one booking, quote and amount, fencing a second unresolved attempt', () => {
    expect(tables.get('sale_orders')).toContain('unique (tenant_id,booking_id)');
    expect(tables.get('sale_orders')).toContain(
      'references games.sale_quotes(tenant_id,id,payer_id,amount_minor)',
    );
    expect(tables.get('sale_attempts')).toContain(
      'references games.sale_orders(tenant_id,id,amount_minor)',
    );
    expect(sql).toContain(
      "unique index sale_one_live_attempt on games.sale_attempts(tenant_id,order_id) where state <> 'declined'",
    );
    expect(tables.get('sale_commands')).toContain(
      'unique (tenant_id,actor_id,operation,key_digest)',
    );
  });
  it('separates refund approval, evidence, fiscal documents and attendance', () => {
    expect(tables.get('sale_orders')).toContain(
      'refunded_minor+refund_reserved_minor<=captured_minor',
    );
    expect(tables.get('sale_orders')).toContain('references profile.contacts(tenant_id,id)');
    expect(tables.get('sale_refunds')).toContain('decided_by<>requested_by');
    expect(tables.get('sale_refunds')).toContain(
      "check ((state='requested')=(decided_by is null))",
    );
    expect(tables.get('sale_refunds')).toContain(
      "'cancellation','overpayment','service_adjustment'",
    );
    expect(tables.get('sale_refunds')).toContain('verified_by<>recorded_by');
    expect(tables.get('sale_refunds')).toContain('verified_evidence_id is not null');
    expect(tables.get('sale_documents')).toContain(
      'references games.sale_refunds(tenant_id,id,order_id)',
    );
    expect(tables.get('sale_attendance')).toContain('correction_evidence_id is not null');
  });
});
