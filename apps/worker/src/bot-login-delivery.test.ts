import { describe, it, expect, vi } from 'vitest';
import { readBotLoginRecipient } from '@phub/database';
import { botLoginEnvelope, type BotLoginMessage } from '@phub/notifications';
import type { Pool, PoolClient } from 'pg';
import { deliverBotLogin } from './bot-login-delivery.js';

const tenantId = '86afbe01-0318-4dd2-bc25-303b7bf0d430';
const userId = '22222222-2222-4222-8222-222222222222';
const phone = '+79990000001';
const phoneTag = 'p'.repeat(43);
const rows = [
  { user_id: userId, id: 'm', provider: 'MAX', subject: '123', current_phone: true },
  { user_id: userId, id: 't', provider: 'TELEGRAM', subject: '456', current_phone: true },
];
function setup(identities = rows) {
  const client = {
    release: vi.fn(),
    query: vi.fn((sql: string) =>
      Promise.resolve({
        rows: sql.includes('as current_phone') ? identities : [],
      }),
    ),
  } as unknown as PoolClient;
  const pool = { connect: vi.fn().mockResolvedValue(client) } as unknown as Pool;
  const redis = { eval: vi.fn().mockResolvedValue(1) };
  const fetcher = vi.fn<typeof fetch>();
  return { client, pool, redis, fetcher };
}
const telegram = { tenantId, provider: 'TELEGRAM', token: 'synthetic-only' } as const;
const max = { ...telegram, provider: 'MAX' } as const;
async function job(): Promise<BotLoginMessage> {
  const recipient = await readBotLoginRecipient(setup().client, tenantId, phone, phoneTag);
  return {
    tenantId,
    attemptId: 'ed120c5d-0a4f-45f7-8b1d-7f6a1e2d3c4b',
    phone,
    ...recipient!.binding,
    code: '012345',
    nonce: 'n'.repeat(43),
    deadline: Date.now() + 30000,
  };
}

describe('private phone login dispatch', () => {
  it('only carries authenticated ciphertext across Redis', async () => {
    const cipher = botLoginEnvelope(
      JSON.stringify({ k: Buffer.alloc(32, 2).toString('base64') }),
      'k',
    );
    const message = await job();
    const raw = cipher.seal(message);
    expect(raw).not.toContain(phone);
    expect(raw).not.toContain(userId);
    expect(cipher.open(raw)).toEqual(message);
    expect(() => cipher.open(raw.slice(0, 20) + '!!!!' + raw.slice(24))).toThrow();
    expect(() => cipher.seal({ ...message, code: 'invalid' })).toThrow();
  });

  it('uses the same six digits in both private messages even if one channel fails', async () => {
    const { pool, redis, fetcher } = setup();
    const message = await job();
    fetcher
      .mockRejectedValueOnce(new Error('timeout'))
      .mockResolvedValueOnce(Response.json({ ok: true, result: { message_id: 1 } }));
    expect(await deliverBotLogin(pool, redis, max, message, fetcher)).toBe('UNKNOWN');
    expect(await deliverBotLogin(pool, redis, telegram, message, fetcher)).toBe('SENT');
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(fetcher.mock.calls[0]?.[0]).toContain('user_id=123');
    for (const [, init] of fetcher.mock.calls) {
      expect(init?.body).toContain('Код входа 012345');
      expect(init?.body).not.toContain(phone);
      expect(init?.body).not.toContain('#bot-return');
    }
    const body = fetcher.mock.calls[1]?.[1]?.body;
    if (typeof body !== 'string') throw new Error('Expected Telegram JSON body');
    expect(JSON.parse(body)).toMatchObject({
      chat_id: '456',
      protect_content: true,
      reply_markup: {
        inline_keyboard: [[{ text: 'Скопировать код', copy_text: { text: '012345' } }]],
      },
    });
  });
  it('suppresses missing, stale, ambiguous, group and changed bindings, wrong tenant, duplicates and expiry', async () => {
    const message = await job();
    for (const identities of [
      [],
      [...rows, rows[1]!],
      rows.map((r) => ({ ...r, subject: '-12' })),
      rows.map((r) => ({ ...r, current_phone: false })),
      rows.map((r) => ({ ...r, user_id: 'changed' })),
      rows.map((r) => ({ ...r, id: 'new' })),
    ]) {
      const { pool, redis, fetcher } = setup(identities);
      expect(await deliverBotLogin(pool, redis, telegram, message, fetcher)).toBe('SUPPRESSED');
      expect(fetcher).not.toHaveBeenCalled();
    }
    const { pool, redis, fetcher } = setup();
    redis.eval.mockResolvedValue(0);
    for (const input of [
      message,
      { ...message, tenantId: userId },
      { ...message, deadline: Date.now() - 1 },
    ]) {
      expect(await deliverBotLogin(pool, redis, telegram, input, fetcher)).toBe('SUPPRESSED');
    }
    expect(redis.eval).toHaveBeenCalledTimes(1);
    expect(fetcher).not.toHaveBeenCalled();
  });
});
