// @vitest-environment jsdom
import { afterEach, it, expect, vi } from 'vitest';
import { webcrypto } from 'node:crypto';
import { act, cleanup, render, screen, fireEvent, within } from '@testing-library/react';
import { ChatsPage, type CommunityChatsSource } from './ChatsPage.js';
import {
  readCommunityChatsCache,
  writeCommunityChatsCache,
} from './chats-ui/community-chats-cache.js';
const id = '11111111-1111-4111-8111-111111111111';
const row = {
  id,
  title: 'Station stream',
  logoUrl: null,
  isVerified: true,
  unreadChatCount: 0,
  route: '/communities/' + id,
};
const position = {
  streamId: id,
  membershipEpoch: 0,
  baselineSequence: 0,
  readThroughSequence: 0,
  publishedThroughSequence: 0,
  unreadCount: 0,
};
const props = {
  mode: 'list' as const,
  hasExplicitRecipient: false,
  page: { items: [] },
  messages: [],
  currentUserId: id,
  busy: null,
  error: null,
  pendingMessage: null,
  realtimeState: null,
  hasEarlierMessages: false,
  canRetrySend: false,
  policyBusy: false,
  attachments: [],
  attachmentNotice: null,
  loadMedia: () => Promise.resolve(new Blob()),
  onCreateDirect: vi.fn(),
  onAttachFiles: vi.fn(),
  onRemoveAttachment: vi.fn(),
  onSendMessage: vi.fn(),
  onRetrySend: vi.fn(),
  onRefresh: vi.fn(),
  onLoadEarlier: vi.fn(),
  onSetNotificationPolicy: vi.fn(),
};
function source(
  availability: 'AVAILABLE' | 'UNADOPTED' | 'NOT_STATION' | 'ERROR',
): CommunityChatsSource {
  return {
    loadCommunities: vi.fn(() => Promise.resolve({ items: [row] })),
    loadMessages: vi.fn(() => Promise.resolve({ items: [] })),
    stream: {
      scope: 'tenant:user',
      principal: 'first',
      isCurrent: () => true,
      summaries: vi.fn(() =>
        availability === 'ERROR'
          ? Promise.reject(new Error('unavailable'))
          : Promise.resolve({
              contractVersion: 1 as const,
              contract: 'station-stream-summaries' as const,
              items: [
                availability === 'AVAILABLE'
                  ? { communityId: id, availability, ...position }
                  : { communityId: id, availability },
              ],
            }),
      ),
      page: vi.fn(() =>
        Promise.resolve({
          historyVersion: 3 as const,
          mode: 'STREAM' as const,
          ...position,
          afterSequence: 0,
          throughSequence: 0,
          items: [],
          nextCursor: null,
          catchUpCursor: 'abcdefghijklmnop',
          olderCursor: null,
          archiveCursor: null,
          canRequestStationMessage: true,
        }),
      ),
      read: vi.fn(),
      status: vi.fn(),
    },
  };
}
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  sessionStorage.clear();
});
it.each(['AVAILABLE', 'UNADOPTED', 'NOT_STATION', 'ERROR'] as const)(
  'fresh %s selects only its authorized history mode',
  async (availability) => {
    const s = source(availability);
    render(<ChatsPage {...props} communityChats={s} />);
    fireEvent.click(screen.getByRole('button', { name: 'Сообщества' }));
    fireEvent.click(await screen.findByText('Station stream'));
    if (availability === 'AVAILABLE') {
      await screen.findByText('Непрочитанных сообщений: 0');
      expect(s.stream!.page).toHaveBeenCalledOnce();
      expect(s.loadMessages).not.toHaveBeenCalled();
    } else if (availability === 'ERROR') {
      await screen.findByText('Не удалось подтвердить доступ к истории и счётчику сообщений.');
      expect(s.stream!.page).not.toHaveBeenCalled();
      expect(s.loadMessages).not.toHaveBeenCalled();
      expect(screen.getByLabelText('Число непрочитанных сообщений недоступно')).toBeTruthy();
    } else {
      await vi.waitFor(() => expect(s.loadMessages).toHaveBeenCalledOnce());
      expect(s.stream!.page).not.toHaveBeenCalled();
    }
    expect(s.stream!.read).not.toHaveBeenCalled();
  },
);
it('cached AVAILABLE is not adoption authority before fresh summaries', async () => {
  writeCommunityChatsCache(
    id,
    [{ ...row, stationStream: { communityId: id, availability: 'AVAILABLE', ...position } }],
    null,
  );
  const s = source('ERROR');
  vi.mocked(s.loadCommunities).mockReturnValue(new Promise(() => {}));
  render(<ChatsPage {...props} communityChats={s} />);
  fireEvent.click(screen.getByRole('button', { name: 'Сообщества' }));
  fireEvent.click(screen.getByText('Station stream'));
  await screen.findByText('Не удалось подтвердить доступ к истории и счётчику сообщений.');
  expect(s.stream!.page).not.toHaveBeenCalled();
  expect(s.loadMessages).not.toHaveBeenCalled();
});

it('shows only active community chats in All and keeps previews out of storage', async () => {
  const s = source('AVAILABLE');
  vi.mocked(s.stream!.summaries).mockResolvedValue({
    contractVersion: 1,
    contract: 'station-stream-summaries',
    items: [
      {
        communityId: id,
        availability: 'AVAILABLE',
        ...position,
        lastMessage: { body: 'Тестовая переписка', sentAt: '2026-09-10T00:00:00.000Z' },
      },
    ],
  });
  render(<ChatsPage {...props} communityChats={s} />);
  const preview = await screen.findByText('Тестовая переписка');
  expect(JSON.stringify(sessionStorage)).not.toContain('Тестовая переписка');
  expect(JSON.stringify(localStorage)).not.toContain('Тестовая переписка');
  fireEvent.click(preview);
  await screen.findByText('Непрочитанных сообщений: 0');
  expect(s.stream!.page).toHaveBeenCalledWith(id, undefined);
  expect(s.loadMessages).not.toHaveBeenCalled();
});
it('resolves a deep link beyond page one and opens the legacy archive of an empty stream', async () => {
  const s = source('AVAILABLE');
  vi.mocked(s.loadCommunities).mockResolvedValueOnce({ items: [], nextCursor: 'page2' });
  const stream = s.stream!;
  const page = await stream.page(id);
  vi.mocked(stream.page)
    .mockClear()
    .mockResolvedValueOnce({ ...page, archiveCursor: 'archive-cursor-1' })
    .mockResolvedValueOnce({
      ...page,
      mode: 'ARCHIVE',
      items: [
        {
          id,
          sequence: null,
          body: 'Из старой истории',
          sentAt: '2026-09-10T00:00:00.000Z',
          author: { displayName: 'Игрок' },
          isViewer: false,
        },
      ],
    });
  render(<ChatsPage {...props} initialCommunityId={id} communityChats={s} />);
  await within(
    await screen.findByRole('region', { name: 'Чат сообщества Station stream' }),
  ).findByText('Из старой истории');
  expect(stream.page).toHaveBeenNthCalledWith(2, id, 'archive-cursor-1');
  expect(s.loadCommunities).toHaveBeenCalledWith('page2');
});
it('never loads a deep linked chat absent from the fresh directory', async () => {
  const s = source('AVAILABLE');
  writeCommunityChatsCache(id, [row], null);
  vi.mocked(s.loadCommunities).mockResolvedValue({ items: [] });
  render(<ChatsPage {...props} initialCommunityId={id} communityChats={s} />);
  await screen.findByText('Чат сообщества недоступен.');
  expect(s.stream!.page).not.toHaveBeenCalled();
  expect(s.loadMessages).not.toHaveBeenCalled();
});

it('drops directory previews after revoked access on refresh', async () => {
  const s = source('AVAILABLE');
  vi.mocked(s.stream!.summaries).mockResolvedValue({
    contractVersion: 1,
    contract: 'station-stream-summaries',
    items: [
      {
        communityId: id,
        availability: 'AVAILABLE',
        ...position,
        lastMessage: { body: 'Private preview', sentAt: '2026-09-10T00:00:00.000Z' },
      },
    ],
  });
  render(<ChatsPage {...props} communityChats={s} />);
  await screen.findByText('Private preview');
  vi.mocked(s.loadCommunities).mockRejectedValueOnce({ status: 403 });
  fireEvent.click(screen.getByRole('button', { name: 'Сообщества' }));
  await screen.findByText('Нет доступа к чату сообщества.');
  expect(screen.queryByText('Private preview')).toBeNull();
  expect(screen.queryByText(row.title)).toBeNull();
  expect(s.stream!.page).not.toHaveBeenCalled();
});

it('discards an older history response after the composer loses access', async () => {
  vi.stubGlobal('crypto', webcrypto);
  const s = source('AVAILABLE');
  const stream = s.stream!;
  const page = await stream.page(id);
  if (page.mode !== 'STREAM') throw new Error('Expected stream');
  let deliver!: () => void;
  vi.mocked(stream.page)
    .mockClear()
    .mockResolvedValueOnce(page)
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          deliver = () =>
            resolve({
              ...page,
              items: [
                {
                  id,
                  sequence: 1,
                  body: 'Запоздалая история',
                  sentAt: '2026-09-10T00:00:00.000Z',
                  author: { displayName: 'Игрок' },
                  isViewer: false,
                },
              ],
              publishedThroughSequence: 1,
              throughSequence: 1,
              unreadCount: 1,
            });
        }),
    );
  const sendMessage = vi
    .fn<NonNullable<CommunityChatsSource['sendMessage']>>()
    .mockRejectedValue({ status: 403 });
  const chat = { ...s, sendMessage, getMessageRequest: vi.fn() };
  render(<ChatsPage {...props} initialCommunityId={id} communityChats={chat} />);
  const region = within(
    await screen.findByRole('region', { name: 'Чат сообщества Station stream' }),
  );
  const input = await region.findByRole('textbox');
  fireEvent.change(input, { target: { value: 'Синтетический тест' } });
  fireEvent.click(screen.getByRole('button', { name: 'Обновить историю' }));
  expect(stream.page).toHaveBeenCalledTimes(2);
  fireEvent.click(region.getByRole('button', { name: 'Отправить' }));
  await screen.findByText('Доступ к чату не подтверждён.');
  expect(sendMessage).toHaveBeenCalledOnce();
  await act(() => Promise.resolve(deliver()));
  expect(screen.queryAllByText('Запоздалая история')).toHaveLength(0);
  expect(screen.queryByRole('button', { name: 'Отправить' })).toBeNull();
  expect(screen.getByLabelText('Число непрочитанных сообщений недоступно')).toBeTruthy();
  let retry!: () => void;
  vi.mocked(stream.page).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        retry = () => resolve(page);
      }),
  );
  fireEvent.click(screen.getByRole('button', { name: 'Обновить историю' }));
  expect(screen.getByText('Непрочитанных сообщений: недоступно')).toBeTruthy();
  await act(() => Promise.resolve(retry()));
  await region.findByRole('textbox');
  expect(stream.page).toHaveBeenNthCalledWith(3, id, undefined);
  expect(sendMessage).toHaveBeenCalledOnce();
});

it.each(['preview', 'denial'] as const)(
  'handles a delayed directory %s after the history denies access',
  async (result) => {
    const s = source('AVAILABLE');
    const stream = s.stream!;
    const summary = {
      contractVersion: 1 as const,
      contract: 'station-stream-summaries' as const,
      items: [
        {
          communityId: id,
          availability: 'AVAILABLE' as const,
          ...position,
          lastMessage: { body: 'Запоздалое превью', sentAt: '2026-09-10T00:00:00.000Z' },
        },
      ],
    };
    let deliver!: () => void;
    vi.mocked(stream.summaries)
      .mockResolvedValueOnce(summary)
      .mockImplementationOnce(
        () =>
          new Promise((resolve, reject) => {
            deliver = () =>
              result === 'preview'
                ? resolve(summary)
                : reject(Object.assign(new Error('denied'), { status: 403 }));
          }),
      );
    vi.mocked(stream.page).mockRejectedValueOnce({ status: 403 });
    render(<ChatsPage {...props} communityChats={s} />);
    await screen.findByText('Запоздалое превью');
    fireEvent.click(screen.getByRole('button', { name: 'Сообщества' }));
    await vi.waitFor(() => expect(stream.summaries).toHaveBeenCalledTimes(2));
    fireEvent.click(screen.getByText('Station stream'));
    await screen.findByText('Не удалось подтвердить доступ к истории. Повторите обновление.');
    expect(screen.queryAllByText('Запоздалое превью')).toHaveLength(0);
    await act(() => Promise.resolve(deliver()));
    if (result === 'denial') {
      await screen.findByText('Нет доступа к чату сообщества.');
      expect(screen.queryByText(row.title)).toBeNull();
      expect(readCommunityChatsCache(id)).toBeNull();
      return;
    }
    expect(screen.queryAllByText('Запоздалое превью')).toHaveLength(0);
    expect(screen.getByLabelText('Число непрочитанных сообщений недоступно')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Обновить историю' }));
    await screen.findByText('Непрочитанных сообщений: 0');
    expect(stream.page).toHaveBeenCalledTimes(2);
    expect(s.loadMessages).not.toHaveBeenCalled();
  },
);

it('does not reopen the thread on a late send receipt after history access is denied', async () => {
  vi.stubGlobal('crypto', webcrypto);
  const s = source('AVAILABLE');
  const stream = s.stream!;
  let deliver!: () => void;
  const sendMessage = vi.fn<NonNullable<CommunityChatsSource['sendMessage']>>(
    (_communityId, request) =>
      new Promise((resolve) => {
        deliver = () =>
          resolve({
            contractVersion: 1,
            contract: 'station-message',
            requestId: request.requestId,
            outcome: 'CONFIRMED',
            message: {
              id,
              body: request.text,
              sentAt: '2026-09-10T00:00:00.000Z',
              author: { displayName: 'Игрок' },
              isViewer: true,
            },
          });
      }),
  );
  const chat = { ...s, sendMessage, getMessageRequest: vi.fn() };
  render(<ChatsPage {...props} initialCommunityId={id} communityChats={chat} />);
  const region = within(
    await screen.findByRole('region', { name: 'Чат сообщества Station stream' }),
  );
  const input = await region.findByRole('textbox');
  fireEvent.change(input, { target: { value: 'Позднее подтверждение' } });
  fireEvent.click(region.getByRole('button', { name: 'Отправить' }));
  await vi.waitFor(() => expect(sendMessage).toHaveBeenCalledOnce());
  vi.mocked(stream.page).mockRejectedValueOnce({ status: 403 });
  fireEvent.click(screen.getByRole('button', { name: 'Обновить историю' }));
  await screen.findByText('Не удалось подтвердить доступ к истории. Повторите обновление.');
  await act(() => Promise.resolve(deliver()));
  await screen.findByText('Сообщение сохранено. Это не подтверждение прочтения.');
  expect(screen.queryAllByText('Позднее подтверждение')).toHaveLength(0);
  expect(stream.page).toHaveBeenCalledTimes(2);
  expect(sendMessage).toHaveBeenCalledOnce();
});
