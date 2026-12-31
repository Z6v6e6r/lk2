import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';

const sql = readFileSync(
  new URL('../migrations/0148_open_game_seats.sql', import.meta.url),
  'utf8',
);

describe('D02 storage safety', () => {
  it('expands without altering V1 tables, role grants or any existing order', () => {
    expect(sql).not.toMatch(
      /\b(?:grant|revoke|truncate|delete from|drop|alter table games\.sale_)\b/i,
    );
    const tables = [...sql.matchAll(/create table games\.(\w+) \(([^;]+)\);/g)];
    expect(tables).toHaveLength(4);
    for (const [, name, body] of tables) {
      expect(name).toMatch(/^open_/);
      expect(body).toContain('tenant_id uuid not null');
      expect(body).toContain('primary key (tenant_id,');
      expect(sql.slice(sql.indexOf('foreach relation'))).toContain("'" + name + "'");
    }
    for (const [, from, to] of sql.matchAll(
      /foreign key \(([^)]+)\)\s+references [a-z_.]+\(([^)]+)\)/g,
    )) {
      expect(from).toMatch(/^tenant_id,/);
      expect(to).toMatch(/^tenant_id,/);
    }
    expect(sql).toContain('enable row level security');
    expect(sql).toContain('force row level security');
    expect(sql).toContain('as restrictive');
    expect(sql.match(/current_setting\('app.open_payer_id',true\)/g)).toHaveLength(2);
    expect(sql.match(/current_setting\('app.tenant_id',true\)/g)).toHaveLength(2);
  });
  it('retains the original court and versioned consent and fences every occupied position', () => {
    expect(sql).toContain('unique (tenant_id,booking_id)');
    expect(sql).toContain("g.payment_mode='SPLIT'");
    expect(sql).toContain('open_one_active_player');
    expect(sql).toContain('open_one_active_seat');
    expect(sql).toContain("where state in ('invited','held','pending','paid','covered')");
    expect(sql).toContain('open_one_topup');
    expect(sql).toContain('confirmed_conversion=coalesce(cardinality(topup_seats)=3,false)');
    expect(sql).toContain('expected is distinct from actual');
    expect(sql.match(/deferrable initially deferred/g)).toHaveLength(2);
    expect(sql).toContain("closes_at=starts_at-interval '2 hours'");
    expect(sql).toContain("topup_until=closes_at+interval '15 minutes'");
  });
});
