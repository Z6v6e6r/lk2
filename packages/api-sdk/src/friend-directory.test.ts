import { expect, it, vi } from 'vitest';
import { PadlHubApiClient } from './index.js';
it('scopes directory reads and uses one command key on network retry', async () => {
  const fetchImplementation = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({}))
    .mockRejectedValueOnce(new TypeError())
    .mockResolvedValueOnce(Response.json({ status: 'SENT' }));
  const client = new PadlHubApiClient({
    baseUrl: 'https://example.test',
    tenantKey: 'local-padel',
    platform: 'web',
    appVersion: 'test',
    fetchImplementation,
  });
  await client.getFriendDirectory({ tab: 'players', search: 'Ф & А', after: 'cursor' });
  const url = new URL(String(fetchImplementation.mock.calls[0]![0]));
  expect(url.pathname).toBe('/user/api/v1/local-padel/profile/friend-directory');
  expect(url.searchParams.get('search')).toBe('Ф & А');
  const action = { action: 'SEND' as const, id: 'game', recipient: 'player' };
  await client.actOnFriend(action);
  const [one, two] = fetchImplementation.mock.calls
    .slice(1)
    .map(([, init]) => new Headers(init?.headers).get('Idempotency-Key'));
  expect(one).toBeTruthy();
  expect(two).toBe(one);
  expect(fetchImplementation.mock.calls[2]![1]?.body).toBe(JSON.stringify(action));
});
