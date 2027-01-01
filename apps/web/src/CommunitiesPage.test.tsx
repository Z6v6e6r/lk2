// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { CommunitiesPage } from './CommunitiesPage.js';
afterEach(cleanup);
it('opens only the exact pilot chat when community details are disabled', async () => {
  const id = '22222222-2222-4222-8222-222222222222',
    other = '33333333-3333-4333-8333-333333333333';
  const route = '/chats/communities/' + id;
  const pilot = { title: 'Team', id, route, logoUrl: null, isVerified: false, unreadChatCount: 0 };
  render(
    <CommunitiesPage
      tenantName="Test"
      loadPage={() => Promise.resolve({ items: [pilot, { ...pilot, id: other, title: 'Local' }] })}
    />,
  );
  expect((await screen.findByRole('link', { name: /Team/ })).getAttribute('href')).toBe(route);
  expect(screen.queryByRole('link', { name: /Local/ })).toBeNull();
});
