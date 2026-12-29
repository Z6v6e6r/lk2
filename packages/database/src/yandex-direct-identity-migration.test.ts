import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

describe('direct Yandex identity migration', () => {
  it('widens only the external identity and legal acceptance provider checks', async () => {
    const sql = await readFile(
      resolve(process.cwd(), 'packages/database/migrations/0142_yandex_direct_identity.sql'),
      'utf8',
    );

    expect(sql).toContain('external_identity_map_provider_check');
    expect(sql).toContain("provider in ('VIVA', 'LOCAL', 'YANDEX')");
    expect(sql).toContain('document_acceptances_source_check');
    expect(sql).toContain("source in ('VIVA_OAUTH', 'PHONE_OTP', 'YANDEX_OAUTH')");
    expect(sql).toContain("set local lock_timeout = '5s'");
    expect(sql).toContain("set local statement_timeout = '30s'");
    expect(sql).toContain('Rollback:');
    expect(sql).not.toMatch(/drop\s+(table|column)|alter\s+column|truncate/i);
  });
});
