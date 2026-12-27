import { createHash } from 'node:crypto';
import type { Pool } from 'pg';
import { describe, it, expect, vi } from 'vitest';
import { botSenders, dispatchBotNotification, sendBotNotification } from './bot-notifications.js';

const tenantId = 'fccc6989-5c66-4a30-ae56-95020a9ac323';
const sender = { tenantId, provider: 'MAX', token: 'synthetic-only-bot-fixture' } as const;
const ok = () => Response.json({ message: { body: { mid: 'receipt' } } });

describe('personal bot dispatch', () => {
  it('requires an independently pinned production tenant and bot', () => {
    const config = { tenantId, MAX: sender.token };
    const env = {
      APP_ENV: 'production',
      BOT_NOTIFICATIONS_TENANT_ID: tenantId,
      BOT_NOTIFICATIONS_MAX_SHA256: createHash('sha256')
        .update(['production', tenantId, 'MAX', sender.token].join('\n'))
        .digest('hex'),
    };
    expect(botSenders(config, env)).toEqual([sender]);
    expect(() => botSenders(config, { ...env, APP_ENV: 'ci' })).toThrow('SCOPE');
    expect(() => botSenders(config, { ...env, BOT_NOTIFICATIONS_TENANT_ID: 'other' })).toThrow(
      'SCOPE',
    );
    expect(() => botSenders({ ...config, MAX: sender.token + 'x' }, env)).toThrow('PIN');
  });
  it('addresses only a private recipient and never follows redirects', async () => {
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(ok())
      .mockResolvedValueOnce(Response.json({ ok: true, result: { message_id: 1 } }));
    expect(await sendBotNotification(sender, '-1', request)).toBe('SUPPRESSED');
    expect(await sendBotNotification(sender, '123', request)).toBe('SENT');
    expect(await sendBotNotification({ ...sender, provider: 'TELEGRAM' }, '456', request)).toBe(
      'SENT',
    );
    expect(request).toHaveBeenCalledTimes(2);
    expect(request.mock.calls[0]?.[0]).toBe(
      'https://platform-api2.max.ru/messages?user_id=123&disable_link_preview=true',
    );
    expect(request.mock.calls[0]?.[1]).toMatchObject({
      redirect: 'error',
      headers: { Authorization: sender.token },
    });
    expect(request.mock.calls[1]?.[0]).toBe(
      'https://api.telegram.org/bot' + sender.token + '/sendMessage',
    );
    const payload = request.mock.calls[1]?.[1]?.body;
    expect(payload).toContain('"chat_id":"456"');
    expect(payload).toContain('/notifications');
  });
  it('never retries ambiguous, malformed or rejected responses', async () => {
    const send = vi
      .fn<typeof fetch>()
      .mockRejectedValueOnce(new Error('timeout'))
      .mockResolvedValueOnce(Response.json({}))
      .mockResolvedValueOnce(new Response(null, { status: 403 }))
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(new Response(null, { status: 429 }))
      .mockResolvedValueOnce(Response.json({ message: { body: { mid: 'X'.repeat(17000) } } }));
    for (const outcome of ['UNKNOWN', 'UNKNOWN', 'REJECTED', 'UNKNOWN', 'REJECTED', 'UNKNOWN'])
      expect(await sendBotNotification(sender, '123', send)).toBe(outcome);
    expect(send).toHaveBeenCalledTimes(6);
  });
  it.each(['duplicate', 'revoked', 'quiet', 'send', 'commit-failed'])(
    'checks the final consent under lock after durable reservation (%s)',
    async (mode) => {
      const trace: string[] = [];
      const request = vi.fn(() => {
        trace.push('provider');
        return Promise.resolve(ok());
      });
      const client = {
        release: vi.fn(),
        query: (sql: string) => {
          trace.push(sql);
          if (sql.includes('select i.id,i.user_id'))
            return { rows: [{ id: 'inbox', user_id: 'owner' }] };
          if (sql.includes('insert into notifications.bot_dispatches'))
            return { rowCount: mode === 'duplicate' ? 0 : 1 };
          if (sql.includes('select i.id,m.subject'))
            return {
              rows:
                mode === 'revoked'
                  ? []
                  : [
                      {
                        subject: '123',
                        quiet_from: mode === 'quiet' ? '22:00' : null,
                        quiet_until: '07:00',
                        timezone: 'UTC',
                        now: new Date('2026-01-01T23:00:00Z'),
                      },
                    ],
            };
          if (mode === 'commit-failed' && sql === 'commit' && trace.includes('provider'))
            throw new Error('commit lost');
          return { rowCount: 1 };
        },
      };
      const result = dispatchBotNotification(
        { connect: () => Promise.resolve(client) } as unknown as Pool,
        sender,
        request,
      );
      if (mode === 'commit-failed') await expect(result).rejects.toThrow('commit lost');
      else
        expect(await result).toBe(
          mode === 'duplicate' ? undefined : mode === 'send' ? 'SENT' : 'SUPPRESSED',
        );
      if (mode === 'send' || mode === 'commit-failed') {
        expect(request).toHaveBeenCalledOnce();
        const lock = trace.findIndex(
          (sql) =>
            sql.includes('select user_id from notifications.bot_subscriptions') &&
            sql.includes('for update'),
        );
        expect(lock).toBeGreaterThan(trace.indexOf('commit'));
        expect(trace.indexOf('provider')).toBeGreaterThan(lock);
        expect(trace.lastIndexOf('commit')).toBeGreaterThan(trace.indexOf('provider'));
      } else expect(request).not.toHaveBeenCalled();
    },
  );
});
