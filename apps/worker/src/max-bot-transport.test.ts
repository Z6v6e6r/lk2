import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import { postMaxMessage, verifyMaxRoot } from './max-bot-transport.js';

const http = vi.hoisted(() => vi.fn());
vi.mock('node:https', () => ({ request: http }));
const endpoint = 'https://platform-api2.max.ru/messages?user_id=123&disable_link_preview=true';
const options = { method: 'POST', signal: AbortSignal.timeout(4000), body: '{}' };
function respond(statusCode: number, body: string) {
  http.mockImplementationOnce((_url: string, _init: unknown, accept: (res: Readable) => void) =>
    Object.assign(new EventEmitter(), {
      end: () =>
        accept(
          Object.assign(Readable.from([Buffer.from(body)]), {
            statusCode,
            headers: { 'content-type': 'application/json' },
          }),
        ),
    }),
  );
}

describe('MAX HTTPS request scope', () => {
  it('fails closed on a different trust root or recipient and does not send on another host', () => {
    expect(() => verifyMaxRoot(Buffer.from('other'))).toThrow('MAX_CA_MISMATCH');
    for (const url of [
      endpoint.replace('api2', 'api'),
      endpoint.replace('123', '-1'),
      endpoint + '&x=1',
    ])
      expect(() => postMaxMessage(url, options, 'fixture')).toThrow('MAX_REQUEST_INVALID');
    expect(() => postMaxMessage(endpoint, options, '')).toThrow('MAX_REQUEST_INVALID');
    expect(http).not.toHaveBeenCalled();
  });
  it('pins TLS settings per request, reads JSON and never follows a redirect', async () => {
    respond(200, '{"ok":true}');
    const response = await postMaxMessage(endpoint, options, 'fixture');
    expect(await response.text()).toBe('{"ok":true}');
    expect(http).toHaveBeenCalledWith(
      endpoint,
      expect.objectContaining({
        agent: false,
        rejectUnauthorized: true,
        ca: 'fixture',
        signal: options.signal,
      }),
      expect.any(Function),
    );
    respond(302, '');
    expect((await postMaxMessage(endpoint, options, 'fixture')).status).toBe(502);
    respond(403, 'untrusted');
    expect((await postMaxMessage(endpoint, options, 'fixture')).status).toBe(403);
    respond(200, 'x'.repeat(16385));
    await expect(postMaxMessage(endpoint, options, 'fixture')).rejects.toThrow(
      'MAX_RESPONSE_LIMIT',
    );
    expect(http).toHaveBeenCalledTimes(4);
  });
});
