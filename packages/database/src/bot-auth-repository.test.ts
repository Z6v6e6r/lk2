import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { attestBotLoginContact, readBotLoginRecipient } from './bot-login.js';
import { describe, expect, it, vi } from 'vitest';

import { createIdentityAuthRepository } from './auth-repository.js';

const tenantId = '86afbe01-0318-4dd2-bc25-303b7bf0d430';
const userId = '22222222-2222-4222-8222-222222222222';
const otherUserId = '33333333-3333-4333-8333-333333333333';
const phone = '+79990000001';
const vivaClientId = '11111111-1111-4111-8111-111111111111';

function repo(handler: (text: string, values: readonly unknown[]) => unknown) {
  const statements: string[] = [];
  const query = vi.fn((text: string, values: readonly unknown[] = []) => {
    if (text === 'begin' || text === 'commit' || text === 'rollback') {
      statements.push(text);
      return Promise.resolve({ rows: [], rowCount: 0 });
    }
    if (text.includes("set_config('app.tenant_id'")) {
      return Promise.resolve({ rows: [], rowCount: 1 });
    }
    statements.push(text);
    return Promise.resolve(handler(text, values) as never);
  });
  const pool = {
    connect: vi.fn().mockResolvedValue({ query, release: vi.fn() }),
    query: vi.fn(),
  };
  return { repository: createIdentityAuthRepository(pool as never), statements, query };
}

function authUserRow(id: string, status = 'ACTIVE') {
  return { id, tenant_id: tenantId, status, display_name: 'Игрок', phone_last_4: '0001' };
}

describe('bot-auth identity resolution', () => {
  it('locks the same phone and bot proof before issuing a session and rolls back if revoked', async () => {
    const { repository, statements } = repo((text, values) => {
      if (text.includes('as current_phone')) {
        expect(text).toContain('for share of u,p,e');
        expect(text).toContain("proof.entity_type='bot_login_contact'");
        expect(text).toContain('proof.external_version=encode');
        expect(values).toEqual([tenantId, phone, 'current-phone-tag']);
        return {
          rows: [
            {
              user_id: userId,
              provider: 'MAX',
              subject: '123',
              id: 'mapping',
              current_phone: false,
            },
          ],
        };
      }
      return { rows: [] };
    });
    await expect(
      repository.createRefreshSession({
        tenantId,
        userId,
        tokenHash: 'a'.repeat(64),
        expiresAt: new Date(Date.now() + 60000),
        correlationId: 'synthetic',
        botLogin: {
          userId,
          phoneE164: phone,
          phoneTag: 'current-phone-tag',
          fingerprint: 'b'.repeat(64),
          publicOfferVersion: '2026-07-18',
          personalDataPolicyVersion: '2026-07-18',
        },
      }),
    ).rejects.toThrow('AUTH_BOT_BINDING_CHANGED');
    expect(statements).toContain('rollback');
    expect(statements.some((s) => s.includes('insert into identity.refresh_sessions'))).toBe(false);
  });

  it('creates one new user and links a matched Viva client in the same transaction', async () => {
    const { repository, statements } = repo((text, values) => {
      if (text.includes('from integration.external_identity_map e')) return { rows: [] };
      if (text.includes('p.phone_e164 = $2')) return { rows: [] };
      if (text.includes('from integration.external_entity_map e')) return { rows: [] };
      if (text.includes('insert into identity.users (tenant_id)'))
        return { rows: [{ id: userId }] };
      if (text.includes('insert into integration.external_identity_map')) {
        return { rows: [{ user_id: userId }], rowCount: 1 };
      }
      if (text.includes('select external_id')) return { rows: [] };
      if (text.includes("'bot_login_contact'")) {
        expect(text).toContain("'bot_login_contact',m.id,m.id::text");
        expect(text).toContain("m.user_id::text||':'||m.subject");
        expect(values).toContain('synthetic-phone-attestation');
        expect(values).not.toContain(phone);
        return { rows: [], rowCount: 1 };
      }
      if (text.includes('insert into integration.external_entity_map')) {
        expect(values).toContain(vivaClientId);
        return { rows: [{ internal_id: userId }], rowCount: 1 };
      }
      if (text.includes('and u.id = $2') && text.includes("u.status = 'ACTIVE'")) {
        return { rows: [authUserRow(userId)] };
      }
      return { rows: [], rowCount: 1 };
    });

    await expect(
      repository.resolveBotAuthUser({
        phoneTag: 'synthetic-phone-attestation',
        tenantId,
        provider: 'TELEGRAM',
        issuer: 'padlhub-bot:telegram',
        subject: '777001',
        phoneE164: phone,
        displayName: 'Игрок из Telegram',
        correlationId: 'bot-db-create',
        publicOfferVersion: '2026-07-18',
        personalDataPolicyVersion: '2026-07-18',
        legalSource: 'TELEGRAM_BOT',
        vivaProfileClientId: vivaClientId,
      }),
    ).resolves.toMatchObject({ id: userId, tenantId });

    expect(statements.some((text) => text.includes('insert into identity.users (tenant_id)'))).toBe(
      true,
    );
    expect(
      statements.some((text) => text.includes('insert into integration.external_entity_map')),
    ).toBe(true);
    expect(statements.some((text) => text.includes("external_system = 'VIVA'"))).toBe(true);
    expect(statements.some((text) => text.includes("'bot_login_contact'"))).toBe(true);
    const legalIndex = statements.findIndex((text) =>
      text.includes('insert into legal.document_acceptances'),
    );
    expect(legalIndex).toBeGreaterThan(-1);
    expect(legalIndex).toBeLessThan(statements.indexOf('commit'));
  });

  it('refuses to merge two distinct existing users selected by subject and phone', async () => {
    const { repository, statements } = repo((text) => {
      if (text.includes('from integration.external_identity_map e')) {
        return { rows: [authUserRow(userId)] };
      }
      if (text.includes('p.phone_e164 = $2')) return { rows: [authUserRow(otherUserId)] };
      if (text.includes('from integration.external_entity_map e')) return { rows: [] };
      if (text.includes('and u.id = $2') && text.includes("u.status = 'ACTIVE'")) {
        return { rows: [authUserRow(userId)] };
      }
      return { rows: [], rowCount: 1 };
    });

    await expect(
      repository.resolveBotAuthUser({
        phoneTag: 'synthetic-phone-attestation',
        tenantId,
        provider: 'MAX',
        issuer: 'padlhub-bot:max',
        subject: '777002',
        phoneE164: phone,
        displayName: 'Игрок из MAX',
        correlationId: 'bot-db-conflict',
        publicOfferVersion: '2026-07-18',
        personalDataPolicyVersion: '2026-07-18',
        legalSource: 'MAX_BOT',
      }),
    ).rejects.toThrow('AUTH_CANONICAL_IDENTITY_CONFLICT');
    expect(
      statements.some(
        (text) =>
          text.includes('insert into identity.users') ||
          text.includes('insert into integration.external_identity_map'),
      ),
    ).toBe(false);
    expect(statements).toContain('rollback');
  });

  it('reuses the Viva-linked user and fills only a missing verified phone', async () => {
    let phoneSet = false;
    const { repository, statements } = repo((text) => {
      if (text.includes('from integration.external_identity_map e')) return { rows: [] };
      if (text.includes('p.phone_e164 = $2')) return { rows: [] };
      if (text.includes('from integration.external_entity_map e')) {
        return { rows: [authUserRow(userId)] };
      }
      if (text.includes('select phone_e164 from profile.user_summaries')) {
        return { rows: [{ phone_e164: null }] };
      }
      if (text.includes('update profile.user_summaries set phone_e164')) {
        phoneSet = true;
        return { rows: [], rowCount: 1 };
      }
      if (text.includes('select external_id')) return { rows: [] };
      if (text.includes('insert into integration.external_identity_map')) {
        return { rows: [{ user_id: userId }], rowCount: 1 };
      }
      if (text.includes('insert into integration.external_entity_map')) {
        return { rows: [{ internal_id: userId }], rowCount: 1 };
      }
      if (text.includes('and u.id = $2') && text.includes("u.status = 'ACTIVE'")) {
        return { rows: [authUserRow(userId)] };
      }
      return { rows: [], rowCount: 1 };
    });

    await expect(
      repository.resolveBotAuthUser({
        phoneTag: 'synthetic-phone-attestation',
        tenantId,
        provider: 'MAX',
        issuer: 'padlhub-bot:max',
        subject: '777003',
        phoneE164: phone,
        displayName: 'Игрок из MAX',
        correlationId: 'bot-db-viva-owner',
        publicOfferVersion: '2026-07-18',
        personalDataPolicyVersion: '2026-07-18',
        legalSource: 'MAX_BOT',
        vivaProfileClientId: vivaClientId,
      }),
    ).resolves.toMatchObject({ id: userId });
    expect(phoneSet).toBe(true);
    expect(statements.some((text) => text.includes('insert into identity.users'))).toBe(false);
    expect(
      statements.some(
        (text) => text.includes('update profile.user_summaries') && text.includes('display_name'),
      ),
    ).toBe(false);
    expect(statements.some((text) => text.includes('insert into legal.document_acceptances'))).toBe(
      true,
    );
    expect(statements).toContain('commit');
  });
});

// Exercise PostgreSQL constraints and row locks only in the migrated disposable CI database.
const ciDatabase =
  process.env.GITHUB_ACTIONS === 'true' &&
  process.env.APP_ENV === 'ci' &&
  !!process.env.DATABASE_URL;
it.skipIf(!ciDatabase)(
  'rechecks each private contact after a phone change on PostgreSQL',
  async () => {
    const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
    const db = await pool.connect();
    const tenant = randomUUID(),
      user = randomUUID();
    const changed = '+79990000002';
    try {
      await db.query('begin');
      await db.query("select set_config('app.tenant_id',$1,true)", [tenant]);
      await db.query(
        "insert into identity.tenants(id,tenant_key,display_name) values ($1,$2,'Synthetic')",
        [tenant, 'bot-' + tenant],
      );
      await db.query('insert into identity.users(tenant_id,id) values ($1,$2)', [tenant, user]);
      await db.query(
        "insert into profile.user_summaries(tenant_id,user_id,display_name,phone_e164) values ($1,$2,'Synthetic',$3)",
        [tenant, user, phone],
      );
      await db.query(
        `insert into integration.external_identity_map(tenant_id,user_id,provider,issuer,subject) values
      ($1,$2,'TELEGRAM','padlhub-bot:telegram','123'),
      ($1,$2,'MAX','padlhub-bot:max','456'),
      ($1,$2,'VIVA','test-viva','synthetic')`,
        [tenant, user],
      );
      const attest = (provider: 'TELEGRAM' | 'MAX', phoneTag: string) =>
        attestBotLoginContact(db, user, {
          tenantId: tenant,
          provider,
          subject: provider === 'TELEGRAM' ? '123' : '456',
          issuer: 'padlhub-bot:' + provider.toLowerCase(),
          phoneTag,
        });
      const lookup = (value: string, tag: string) =>
        readBotLoginRecipient(db, tenant, value, tag, true);
      expect(await lookup(phone, 'old')).toBeUndefined();
      await attest('TELEGRAM', 'old');
      await attest('MAX', 'old');
      expect((await lookup(phone, 'old'))?.subjects).toEqual({ TELEGRAM: '123', MAX: '456' });
      await db.query(
        'update profile.user_summaries set phone_e164=$3 where tenant_id=$1 and user_id=$2',
        [tenant, user, changed],
      );
      expect(await lookup(phone, 'old')).toBeUndefined();
      expect(await lookup(changed, 'new')).toBeUndefined();
      await attest('TELEGRAM', 'new');
      expect((await lookup(changed, 'new'))?.subjects).toEqual({ TELEGRAM: '123' });
    } finally {
      await db.query('rollback');
      db.release();
      await pool.end();
    }
  },
);
