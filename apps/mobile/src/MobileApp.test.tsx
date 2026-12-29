// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../web/src/App.js';
import { createBrowserAuthGateway } from '../../web/src/auth-gateway.js';

const createGateway = () =>
  createBrowserAuthGateway({
    baseUrl: 'https://lk.nano.padlhub.su',
    tenantKey: 'local-padel',
    platform: 'android',
    appVersion: 'test',
    fetchImplementation: vi.fn(),
  });
afterEach(() => {
  cleanup();
  window.history.replaceState({}, '', '/');
});

describe('shared LK2 Android UI', () => {
  it('opens the existing phone screen without OAuth or obsolete session instructions', async () => {
    render(<App gateway={createGateway()} tenantKey="local-padel" clientPlatform="android" />);
    expect(await screen.findByRole('button', { name: 'Получить код' })).toBeInTheDocument();
    expect(screen.queryByText('VK ID или Mail.ru')).not.toBeInTheDocument();
    expect(screen.queryByText('Yandex')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Войти через Viva/ })).not.toBeInTheDocument();
    expect(
      screen.queryByText(/после закрытия приложения потребуется войти снова/),
    ).not.toBeInTheDocument();
  });
  it('always opens phone login on Android even if the legacy native Yandex hook is supplied', async () => {
    const gateway = createGateway();
    const vivaStart = vi.spyOn(gateway, 'startVivaOAuth');
    const yandexStart = vi.spyOn(gateway, 'startYandexOAuth');
    render(
      <App gateway={gateway} tenantKey="local-padel" clientPlatform="android" androidYandexLogin />,
    );
    expect(await screen.findByRole('textbox', { name: 'Номер телефона' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Получить код' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: /Yandex|Яндекс|Viva/ })).not.toBeInTheDocument();
    expect(vivaStart).not.toHaveBeenCalled();
    expect(yandexStart).not.toHaveBeenCalled();
  });

  it.each(['/giftcard', '/gift-certificates', '/games/new', '/communities'])(
    'keeps browser-only commerce/provider/upload controls unavailable at %s',
    async (path) => {
      window.history.replaceState({}, '', path);
      const gateway = createGateway();
      const payment = vi.spyOn(gateway, 'getPublicGiftCertificateCatalog');
      const legacyCreate = vi.spyOn(gateway, 'createGame');
      const quarterCreate = vi.spyOn(gateway, 'createQuarterGame');
      vi.spyOn(gateway, 'getQuarterCreateCapability').mockResolvedValue({
        contractVersion: 1,
        available: false,
      });
      const restore = vi.spyOn(gateway, 'restoreSession').mockResolvedValue({
        context: {
          user: { id: '00000000-0000-4000-8000-000000000001', displayName: 'Тестовый игрок' },
          tenant: {
            id: '00000000-0000-4000-8000-000000000002',
            key: 'local-padel',
            name: 'ПадлХАБ',
          },
          roles: ['client'],
          permissions: [],
        },
      });
      // Unread counters are independent of the selected section.
      vi.spyOn(gateway, 'listConversations').mockResolvedValue({ items: [] });
      render(<App gateway={gateway} tenantKey="local-padel" clientPlatform="android" />);
      expect(
        await screen.findByRole('heading', {
          name:
            path === '/games/new'
              ? 'Игра по подписке'
              : 'Раздел появится в следующей версии приложения',
        }),
      ).toBeInTheDocument();
      expect(
        screen.getByRole('link', {
          name: path === '/games/new' ? 'На главную' : 'Вернуться на Главную',
        }),
      ).toBeInTheDocument();
      if (path === '/games/new') {
        expect(screen.getByRole('button', { name: 'Создать игру по подписке' })).toBeDisabled();
        expect(screen.queryByRole('textbox', { name: 'Название игры' })).not.toBeInTheDocument();
      }
      expect(payment).not.toHaveBeenCalled();
      expect(legacyCreate).not.toHaveBeenCalled();
      expect(quarterCreate).not.toHaveBeenCalled();
      expect(restore).toHaveBeenCalled();
    },
  );
  it('opens Android chats through the authenticated PadlHub gateway', async () => {
    window.history.replaceState({}, '', '/chats');
    const gateway = createGateway();
    vi.spyOn(gateway, 'restoreSession').mockResolvedValue({
      context: {
        user: { id: '00000000-0000-4000-8000-000000000001', displayName: 'Тестовый игрок' },
        tenant: { id: '00000000-0000-4000-8000-000000000002', key: 'local-padel', name: 'ПадлХАБ' },
        roles: ['client'],
        permissions: [],
      },
    });
    const conversations = vi.spyOn(gateway, 'listConversations').mockResolvedValue({ items: [] });
    vi.spyOn(gateway, 'listStationSupportStations').mockResolvedValue([]);
    vi.spyOn(gateway, 'listStationSupportDialogs').mockResolvedValue([]);
    render(<App gateway={gateway} tenantKey="local-padel" clientPlatform="android" />);
    expect(
      await screen.findByRole('searchbox', { name: 'Поиск по чатам' }, { timeout: 5000 }),
    ).toBeInTheDocument();
    await waitFor(() => expect(conversations).toHaveBeenCalled());
    expect(
      screen.queryByText('Раздел появится в следующей версии приложения'),
    ).not.toBeInTheDocument();
  });
});
