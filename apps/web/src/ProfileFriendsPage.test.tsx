// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, within, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { FriendDirectory, FriendPlayer } from '@phub/api-sdk';
import type { AuthGateway } from './auth-gateway.js';
import { ProfileFriendsPage } from './ProfileFriendsPage.js';
import { appendDirectory, percentage } from './friend-directory-model.js';

afterEach(cleanup);
const player: FriendPlayer = {
  userId: 'p',
  displayName: 'Игрок',
  avatarUrl: null,
  levelLabel: null,
  levelValue: null,
  status: 'FRIEND',
  requestId: null,
  record: {
    games: 18,
    last: '',
    venue: null,
    pair: { wins: 13, losses: 5, last: '' },
    vs: { wins: 0, losses: 0, last: '' },
  },
};
const page: FriendDirectory = {
  friends: 1,
  total: 18,
  incoming: 0,
  items: [player],
  partial: false,
  moreArchive: false,
  pair: [player],
  vs: [],
  history: [],
  next: null,
};
const gateway = (load: AuthGateway['getFriendDirectory']) =>
  ({ getFriendDirectory: load }) as AuthGateway;
it('counts decided outcomes and rejects repeated or circular cursors', () => {
  expect(percentage(player.record.pair)).toBe('72%');
  expect(percentage(player.record.vs)).toBe('—');
  expect(() => appendDirectory({ ...page, next: 'p' }, { ...page, next: 'p' })).toThrow(
    'REPEATED_CURSOR',
  );
  expect(appendDirectory(page, page).items).toHaveLength(1);
});
it('loads the page after retry, opens a friend and switches to an empty mode', async () => {
  const load = vi.fn().mockRejectedValueOnce(new Error()).mockResolvedValue(page);
  render(<ProfileFriendsPage gateway={gateway(load)} />);
  fireEvent.click(await screen.findByText('Повторить'));
  fireEvent.click(await screen.findByText('72%', { exact: false }));
  const dialog = await screen.findByRole('dialog');
  expect(await within(dialog).findByText('72%')).toBeVisible();
  fireEvent.click(within(dialog).getByLabelText('Закрыть'));
  fireEvent.click(screen.getByText('Против'));
  expect(await screen.findByText(/нет подтверждённых результатов/)).toBeVisible();
});
it('discards late results after a principal change', async () => {
  let finish!: (value: FriendDirectory) => void;
  const load = vi.fn().mockReturnValue(
    new Promise<FriendDirectory>((ok) => {
      finish = ok;
    }),
  );
  const app = render(<ProfileFriendsPage key="first" gateway={gateway(load)} />);
  await waitFor(() => expect(load).toHaveBeenCalledOnce());
  app.rerender(
    <ProfileFriendsPage
      key="second"
      gateway={gateway(
        vi.fn().mockResolvedValue({ ...page, friends: 0, total: 0, items: [], pair: [] }),
      )}
    />,
  );
  finish(page);
  expect(await screen.findByText('Добавьте первого друга')).toBeVisible();
  expect(screen.queryByText('Игрок')).toBeNull();
});
it.each([
  ['FRIEND', 'Теперь вы друзья'],
  ['NONE', 'Заявка больше не активна'],
])('refreshes incoming requests after the server returns %s', async (status, message) => {
  const incoming = { ...player, status: 'PENDING_INCOMING', requestId: 'req' };
  const load = vi
    .fn()
    .mockResolvedValueOnce({ ...page, incoming: 1 })
    .mockResolvedValueOnce({ ...page, incoming: 1, items: [incoming] })
    .mockResolvedValue({ ...page, items: [] });
  const accept = vi.fn().mockResolvedValue({ status });
  render(<ProfileFriendsPage gateway={{ ...gateway(load), acceptProfileFriendRequest: accept }} />);
  fireEvent.click(await screen.findByText('Заявки'));
  const button = await screen.findByText('Принять');
  fireEvent.click(button);
  fireEvent.click(button);
  expect(await screen.findByText('Заявок пока нет')).toBeVisible();
  expect(screen.getByText(message)).toBeVisible();
  expect(accept).toHaveBeenCalledExactlyOnceWith('req');
});
