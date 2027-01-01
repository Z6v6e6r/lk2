import { StationStreamThread, type StationStreamSource } from './chats-ui/StationStreamThread.js';
import type { StationMessageReceipt, StationMessageRequest } from './auth-gateway.js';
import { useCallback, useEffect, useRef, useState } from 'react';

import { MainBottomNavigation } from './HomeDashboardPage.js';
import type {
  CommunityMembershipPage,
  CommunityReadExperienceChatPage,
  ConversationMessage,
  ConversationNotificationPolicyUpdate,
  ConversationPage,
  StationSupportAttachment,
  StationSupportDialog,
  StationSupportMessage,
  StationSupportMessagePage,
  StationSupportSendResult,
  StationSupportStation,
} from './auth-gateway.js';
import { ChatCategoryIcon } from './chats-ui/ChatCategoryIcon.js';
import {
  ChatFilterHeading,
  ChatFilters,
  ChatSearch,
  type ChatFilter,
} from './chats-ui/ChatFilters.js';
import { ChatList } from './chats-ui/ChatList.js';
import { ChatThread } from './chats-ui/ChatThread.js';
import { CupSupportChat, type CupReplySource } from './chats-ui/CupSupportChat.js';
import { CommunityChatList, CommunityThread } from './chats-ui/CommunityChats.js';
import {
  appendCommunityPage,
  mergeCommunityThreadPage,
  communityThreadPage,
  type CommunityChatMessage,
  type CommunityRow,
} from './chats-ui/community-chat-rows.js';
import { StationDialogList, StationThread } from './chats-ui/StationChats.js';
import {
  clearCommunityChatsCache,
  readCommunityChatsCache,
  writeCommunityChatsCache,
} from './chats-ui/community-chats-cache.js';
import { communityThreadCache, stationThreadCache } from './chats-ui/thread-page-cache.js';
import { stationHistoryRows } from './chats-ui/station-chat-rows.js';
import { type ChatComposerSend } from './chats-ui/ChatComposer.js';
import {
  describeStationAttachmentRejections,
  normalizeAttachmentContentType,
  normalizeAttachmentFileName,
  readFileAsBase64,
  validateStationAttachmentSelection,
  type ChatAttachmentDraft,
} from './chats-ui/chat-attachments.js';
import styles from './chats-ui/ChatsUi.module.css';

/**
 * Station support dialogs are backed by the legacy provider through PadlHub, so the Chats screen
 * loads them lazily on that tab instead of joining the 5-second LK2 conversation refresh. The loader
 * is injected so this component stays usable with a fake source in tests.
 */
export interface StationSupportSource {
  readonly loadStations: () => Promise<readonly StationSupportStation[]>;
  readonly loadDialogs: () => Promise<readonly StationSupportDialog[]>;
  /** One chronological page; `before` walks the thread backwards from an already read timestamp. */
  readonly loadMessages: (dialogId: string, before?: string) => Promise<StationSupportMessagePage>;
  readonly sendMessage: (command: {
    readonly text: string;
    readonly clientMessageId: string;
    readonly stationId?: string;
    readonly dialogId?: string;
    readonly attachmentIds?: readonly string[];
  }) => Promise<StationSupportSendResult>;
  /** Stores one picture in the PadlHub media bucket before the message exists. */
  readonly uploadAttachment: (input: {
    readonly fileName: string;
    readonly contentType: string;
    readonly data: string;
  }) => Promise<StationSupportAttachment>;
  readonly loadAttachment: (attachmentId: string) => Promise<Blob>;
  readonly createMessageId: () => string;
}

/**
 * Community chats live in the community projection rather than in the LK2 conversation page, so the
 * Сообщества tab lists the communities the viewer was added to and reads one community chat at a
 * time. `loadMessages` is optional because a runtime can publish the member directory without
 * enabling the read-only chat projection.
 */
export interface CommunityChatsSource {
  readonly scopedCommunityChats?: boolean;
  readonly stream?: StationStreamSource;
  readonly custodyScope?: string;
  readonly custodyStorage?: 'native-local';
  readonly isCurrent?: () => boolean;
  readonly sendMessage?: (
    communityId: string,
    request: StationMessageRequest,
  ) => Promise<StationMessageReceipt>;
  readonly getMessageRequest?: (
    communityId: string,
    requestId: string,
  ) => Promise<StationMessageReceipt>;
  /** One page of the member directory; `cursor` walks to the next page. */
  readonly loadCommunities: (cursor?: string) => Promise<CommunityMembershipPage>;
  /** One chat page, newest first, with `nextCursor` pointing at the older messages. */
  readonly loadMessages?:
    | ((communityId: string, cursor?: string) => Promise<CommunityReadExperienceChatPage>)
    | undefined;
}

function communityAccessLost(error: unknown) {
  return (
    (error instanceof Error && error.message === 'AUTH_PRINCIPAL_CHANGED') ||
    ['AUTH', 'FORBIDDEN'].includes(communityChatsError(error, 'list').kind)
  );
}
function directCommunityChat(item: CommunityRow) {
  return item.route === '/chats/communities/' + encodeURIComponent(item.id);
}
async function loadCommunityDirectory(
  source: CommunityChatsSource,
  cursor?: string,
): Promise<{ items: readonly CommunityRow[]; nextCursor?: string | null }> {
  if (source.stream && !source.stream.isCurrent()) throw new Error('AUTH_PRINCIPAL_CHANGED');
  const page = await source.loadCommunities(cursor);
  if (
    source.scopedCommunityChats &&
    (page.items.length !== 1 || !page.items.every(directCommunityChat))
  )
    return page;

  if (!source.stream || page.items.length === 0) return page;
  if (!source.stream.isCurrent()) throw new Error('AUTH_PRINCIPAL_CHANGED');
  let items: readonly CommunityRow[];
  try {
    const summaries = await source.stream.summaries(page.items.map((item) => item.id));
    if (!source.stream.isCurrent()) throw new Error('AUTH_PRINCIPAL_CHANGED');
    const map = new Map(summaries.items.map((item) => [item.communityId, item]));
    items = page.items.map((item) => ({
      ...item,
      stationStream: map.get(item.id) ?? { availability: 'UNAVAILABLE' as const },
    }));
  } catch (error) {
    if (communityAccessLost(error)) throw error;
    if (!source.stream.isCurrent()) throw new Error('AUTH_PRINCIPAL_CHANGED', { cause: error });
    items = page.items.map((item) => ({
      ...item,
      stationStream: { availability: 'UNAVAILABLE' as const },
    }));
  }
  return { ...page, items };
}
async function loadCommunitySelection(source: CommunityChatsSource, target?: string) {
  let page = await loadCommunityDirectory(source);
  const seen = new Set<string>();
  while (target && page.nextCursor && !page.items.some((item) => item.id === target)) {
    if (seen.has(page.nextCursor) || seen.size >= 19)
      throw new Error('COMMUNITY_DIRECTORY_INCOMPLETE');
    seen.add(page.nextCursor);
    const next = await loadCommunityDirectory(source, page.nextCursor);
    page = { ...next, items: appendCommunityPage(page.items, next.items) };
  }
  return page;
}
export type ChatRouteMode = 'list' | 'new' | 'thread';

export interface ChatUiError {
  readonly kind:
    | 'FEATURE_UNAVAILABLE'
    | 'AUTH'
    | 'FORBIDDEN'
    | 'NOT_FOUND'
    | 'RETRYABLE'
    /** The peer of a new or existing direct chat cannot use chats at all: retrying cannot help. */
    | 'PARTICIPANT_UNAVAILABLE'
    /** A terminal server refusal: retrying the same command cannot succeed. */
    | 'REJECTED';
  readonly message: string;
}

export interface PendingChatMessage {
  readonly clientMessageId: string;
  readonly body: string;
  readonly attachmentIds?: readonly string[];
  readonly state: 'sending' | 'failed';
}

export type ChatRealtimeUiState = 'connecting' | 'connected' | 'reconnecting' | 'polling';

const CHAT_FILTERS: readonly ChatFilter[] = [
  'ALL',
  'DIRECT',
  'GAME',
  'TOURNAMENT',
  'STATION',
  'COMMUNITY',
];

interface ChatViewState {
  readonly filter: ChatFilter;
  readonly query: string;
  readonly unreadOnly: boolean;
}

function chatViewStateKey(userId: string): string {
  return `lk2:chats:view-state:${userId}`;
}

function readChatViewState(userId: string): Partial<ChatViewState> {
  try {
    const stored = window.sessionStorage.getItem(chatViewStateKey(userId));
    if (!stored) return {};
    const parsed: unknown = JSON.parse(stored);
    if (!parsed || typeof parsed !== 'object') return {};
    const candidate = parsed as Record<string, unknown>;
    return {
      ...(typeof candidate.filter === 'string' &&
      CHAT_FILTERS.includes(candidate.filter as ChatFilter)
        ? { filter: candidate.filter as ChatFilter }
        : {}),
      ...(typeof candidate.query === 'string' ? { query: candidate.query.slice(0, 120) } : {}),
      ...(typeof candidate.unreadOnly === 'boolean' ? { unreadOnly: candidate.unreadOnly } : {}),
    };
  } catch {
    // Storage can be unavailable in private browsing and embedded previews.
    return {};
  }
}

/** The single busy slot of the chats screen, shared by the page and its error banner. */
type ChatBusy = 'create' | 'send' | 'refresh' | 'load-earlier' | null;

interface ChatsPageProps {
  readonly cupSupport?: CupReplySource;
  readonly page: ConversationPage | null;
  readonly messages: readonly ConversationMessage[];
  readonly mode: ChatRouteMode;
  readonly selectedConversationId?: string;
  readonly hasExplicitRecipient: boolean;
  /** The `/chats/new?open=1` deep link from a profile: create the conversation without a second tap. */
  readonly autoOpenDirect?: boolean | undefined;
  readonly currentUserId: string;
  readonly busy: ChatBusy;
  readonly error: ChatUiError | null;
  readonly pendingMessage: PendingChatMessage | null;
  readonly realtimeState: ChatRealtimeUiState | null;
  readonly hasEarlierMessages: boolean;
  readonly canRetrySend: boolean;
  readonly policyBusy: boolean;
  readonly attachments: readonly ChatAttachmentDraft[];
  readonly attachmentNotice: string | null;
  readonly loadMedia: (conversationId: string, mediaId: string) => Promise<Blob>;
  readonly onCreateDirect: () => void;
  readonly onAttachFiles: (files: readonly File[]) => void;
  readonly onRemoveAttachment: (localId: string) => void;
  readonly onSendMessage: (input: ChatComposerSend) => void;
  readonly onRetrySend: () => void;
  readonly onRefresh: () => void;
  readonly onLoadEarlier: () => void;
  readonly onSetNotificationPolicy: (update: ConversationNotificationPolicyUpdate) => void;
  /** Absent means the station tab is not wired in this runtime and keeps its "not connected" copy. */
  readonly stationSupport?: StationSupportSource | null | undefined;
  /** Absent means the communities tab is not wired in this runtime and keeps its "not connected" copy. */
  readonly initialCommunityId?: string | undefined;
  readonly communityChats?: CommunityChatsSource | null | undefined;
}

interface StationSupportState {
  readonly status: 'idle' | 'ready';
  readonly stations: readonly StationSupportStation[];
  readonly dialogs: readonly StationSupportDialog[];
  readonly messages: readonly StationSupportMessage[];
  readonly selectedDialogId: string | null;
  /** Which dialog the loaded `messages` belong to; a mismatch means the thread is still loading. */
  readonly messagesDialogId: string | null;
  /** True while the server says older pages are still unread. */
  readonly hasEarlierMessages: boolean;
  readonly loadingEarlier: boolean;
  /** The server-issued cursor of the page before the oldest message on screen. */
  readonly olderCursor: string | null;
  readonly pendingStationId: string | null;
  readonly pendingStationName: string | null;
  readonly sending: boolean;
  /** Buffered messages are on screen and a fresh page is replacing them. */
  readonly messagesRefreshing: boolean;
  readonly error: ChatUiError | null;
  /** A failed send keeps its command id so the retry replays the same command. */
  readonly failedMessage: {
    readonly clientMessageId: string;
    readonly text: string;
    readonly attachmentIds: readonly string[];
  } | null;
}

const EMPTY_STATION_STATE: StationSupportState = {
  status: 'idle',
  stations: [],
  dialogs: [],
  messages: [],
  selectedDialogId: null,
  messagesDialogId: null,
  hasEarlierMessages: false,
  loadingEarlier: false,
  olderCursor: null,
  pendingStationId: null,
  pendingStationName: null,
  sending: false,
  messagesRefreshing: false,
  error: null,
  failedMessage: null,
};

interface CommunityChatsState {
  readonly canRequestStationMessage?: boolean;
  readonly status: 'idle' | 'ready';
  readonly communities: readonly CommunityRow[];
  readonly nextCursor: string | null;
  /** A first-page read is in flight: with rows on screen this is the background refresh. */
  readonly loading: boolean;
  readonly loadingMore: boolean;
  readonly selectedCommunityId: string | null;
  readonly messages: readonly CommunityChatMessage[];
  /** Which community the loaded `messages` belong to; a mismatch means the thread is still loading. */
  readonly messagesCommunityId: string | null;
  /** The server-issued cursor of the page before the oldest message on screen. */
  readonly olderCursor: string | null;
  readonly loadingEarlier: boolean;
  /** Buffered messages are on screen and a fresh page is replacing them. */
  readonly threadRefreshing: boolean;
  /** The member directory and the chat thread fail independently and are retried independently. */
  readonly listError: ChatUiError | null;
  /** Which directory read failed, so the retry repeats that read instead of restarting the chain. */
  readonly listRetry: 'first' | 'more' | null;
  readonly threadError: ChatUiError | null;
}

const EMPTY_COMMUNITY_STATE: CommunityChatsState = {
  status: 'idle',
  communities: [],
  nextCursor: null,
  loading: false,
  loadingMore: false,
  selectedCommunityId: null,
  messages: [],
  messagesCommunityId: null,
  olderCursor: null,
  loadingEarlier: false,
  threadRefreshing: false,
  listError: null,
  listRetry: null,
  threadError: null,
};

/**
 * The Сообщества tab opens on the rows the person saw last: the legacy directory answers in seconds,
 * so the cached copy is painted immediately and the fresh read replaces it in the background. A
 * runtime without the community source has nothing to buffer and keeps its "not connected" copy.
 */
function initialCommunityState(
  userId: string,
  source: CommunityChatsSource | null,
): CommunityChatsState {
  if (!source) return EMPTY_COMMUNITY_STATE;
  const cached = readCommunityChatsCache(userId);
  if (!cached) return EMPTY_COMMUNITY_STATE;
  return {
    ...EMPTY_COMMUNITY_STATE,
    status: 'ready',
    communities: source?.stream
      ? cached.communities.map((item) => ({
          ...item,
          stationStream: { availability: 'UNAVAILABLE' as const },
        }))
      : cached.communities,
    nextCursor: cached.nextCursor,
  };
}

/**
 * The community read experience answers with the community envelope: a community the viewer is not
 * a member of is reported as not found, and `COMMUNITY_EXPERIENCE_UNAVAILABLE` (503) covers both a
 * projection that is switched off and a failed read of it. The two are indistinguishable here, so a
 * 503 stays retryable instead of telling a person that chats do not exist for their organization.
 * The runtime capabilities already decide whether the tab is wired at all.
 */
function communityChatsError(error: unknown, scope: 'list' | 'thread'): ChatUiError {
  const record =
    typeof error === 'object' && error !== null
      ? (error as { readonly status?: unknown; readonly code?: unknown })
      : {};
  const status = typeof record.status === 'number' ? record.status : undefined;
  const code = typeof record.code === 'string' ? record.code : undefined;
  if (status === 401) return { kind: 'AUTH', message: 'Нужно войти снова.' };
  if (status === 403) return { kind: 'FORBIDDEN', message: 'Нет доступа к чату сообщества.' };
  if (code === 'COMMUNITY_EXPERIENCE_NOT_FOUND' || status === 404) {
    // A missing chat is actionable for the open community; on the directory read the same 404 has no
    // community to name, so it is reported as a failed read of the list.
    return scope === 'thread'
      ? { kind: 'NOT_FOUND', message: 'Чат сообщества недоступен.' }
      : { kind: 'RETRYABLE', message: 'Не удалось загрузить чаты сообществ.' };
  }
  return scope === 'thread'
    ? { kind: 'RETRYABLE', message: 'Чат сообщества временно недоступен. Попробуйте ещё раз.' }
    : { kind: 'RETRYABLE', message: 'Не удалось загрузить чаты сообществ.' };
}

/**
 * The cursor of the next older page is issued by the server (`nextBefore`), never derived here from
 * a message timestamp: the provider pages on its own ordering instant, and a message may carry no
 * readable timestamp at all. A page that claims more history without a cursor is not paginable, so
 * the control is not offered for it.
 */
function stationPageCursor(page: StationSupportMessagePage): {
  readonly hasEarlierMessages: boolean;
  readonly olderCursor: string | null;
} {
  const olderCursor = page.nextBefore ?? null;
  return { hasEarlierMessages: page.hasMore && olderCursor !== null, olderCursor };
}

function stationAttachmentsUnavailable(error: unknown): boolean {
  const record =
    typeof error === 'object' && error !== null ? (error as { readonly code?: unknown }) : null;
  return record?.code === 'SUPPORT_ATTACHMENTS_UNAVAILABLE';
}

function stationSupportError(error: unknown): ChatUiError {
  const record =
    typeof error === 'object' && error !== null
      ? (error as { readonly status?: unknown; readonly code?: unknown })
      : {};
  const status = typeof record.status === 'number' ? record.status : undefined;
  const code = typeof record.code === 'string' ? record.code : undefined;
  if (code === 'SUPPORT_STATIONS_DISABLED') {
    return {
      kind: 'FEATURE_UNAVAILABLE',
      message: 'Чаты со станциями ещё не включены для этой организации.',
    };
  }
  if (code === 'SUPPORT_DIALOG_NOT_FOUND' || code === 'SUPPORT_STATION_UNKNOWN') {
    return { kind: 'NOT_FOUND', message: 'Диалог со станцией не найден.' };
  }
  if (code === 'SUPPORT_DIALOG_CLOSED') {
    return {
      kind: 'REJECTED',
      message: 'Обращение закрыто. Начните новое обращение к станции.',
    };
  }
  if (code === 'SUPPORT_MESSAGE_REJECTED') {
    return {
      kind: 'REJECTED',
      message: 'Станция отклонила обращение. Проверьте текст и попробуйте снова.',
    };
  }
  if (code === 'IDEMPOTENCY_KEY_REUSED') {
    return {
      kind: 'REJECTED',
      message: 'Сообщение уже отправлялось с другим текстом. Обновите переписку.',
    };
  }
  if (status === 404) {
    // An unknown 404 means the route itself is not published in this runtime.
    return {
      kind: 'FEATURE_UNAVAILABLE',
      message: 'Чаты со станциями ещё не включены для этой организации.',
    };
  }
  if (status === 401) return { kind: 'AUTH', message: 'Нужно войти снова.' };
  if (code === 'SUPPORT_IDENTITY_NOT_LINKED') {
    return {
      kind: 'FORBIDDEN',
      message: 'Чтобы написать станции, привяжите номер телефона в профиле.',
    };
  }
  if (status === 403) return { kind: 'FORBIDDEN', message: 'Нет доступа к обращениям в станции.' };
  if (status === 409) {
    return { kind: 'RETRYABLE', message: 'Обращение к станции сейчас недоступно.' };
  }
  return {
    kind: 'RETRYABLE',
    message: 'Сервис обращений к станциям временно недоступен. Попробуйте ещё раз.',
  };
}

/**
 * The title names the failed operation: opening a new chat and refreshing the inbox fail for
 * different reasons and the same code must not be described as "could not update chats" when the
 * person was starting a dialog.
 */
function errorTitle(kind: ChatUiError['kind'], creating: boolean): string {
  if (kind === 'FEATURE_UNAVAILABLE') return 'Чаты пока недоступны';
  if (kind === 'AUTH') return 'Нужно войти снова';
  if (kind === 'FORBIDDEN') return 'Нет доступа к диалогу';
  if (kind === 'PARTICIPANT_UNAVAILABLE' || (creating && kind === 'NOT_FOUND')) {
    return 'Получатель недоступен';
  }
  if (kind === 'NOT_FOUND') return 'Чат недоступен';
  if (kind === 'REJECTED') return 'Обращение отклонено';
  return creating ? 'Не удалось открыть чат' : 'Не удалось обновить чаты';
}

/**
 * The same refusal is reachable from the list, the thread and the "new chat" screen, so it renders in
 * both layouts. A silent failure is not an option here: a refused peer or a switched-off contour only
 * ever retries into the same answer, and the person needs to know that. `onRefresh` is the action that
 * failed, so "Повторить" repeats that action instead of an unrelated reload.
 */
function ChatErrorBanner({
  error,
  creating = false,
  busy,
  onRefresh,
}: {
  readonly error: ChatUiError | null;
  readonly creating?: boolean;
  readonly busy: ChatBusy;
  readonly onRefresh: () => void;
}): React.JSX.Element | null {
  if (!error) return null;
  return (
    <section className={styles.errorBanner} role="alert">
      <span>
        <strong>{errorTitle(error.kind, creating)}</strong>
        <small>{error.message}</small>
      </span>
      {error.kind === 'AUTH' ? (
        <a href="/">Перейти ко входу</a>
      ) : error.kind === 'FEATURE_UNAVAILABLE' ? null : (
        <button type="button" disabled={busy !== null} onClick={onRefresh}>
          Повторить
        </button>
      )}
    </section>
  );
}

function realtimeLabel(state: ChatRealtimeUiState | null): string | null {
  if (state === 'connecting') return 'Подключаем онлайн-доставку…';
  if (state === 'reconnecting') {
    return 'Связь восстанавливается · История обновляется через защищённый HTTP';
  }
  if (state === 'polling') return 'Онлайн-доставка недоступна · История обновляется автоматически';
  return null;
}

export function ChatsPage({
  page,
  messages,
  mode,
  selectedConversationId,
  hasExplicitRecipient,
  autoOpenDirect,
  currentUserId,
  busy,
  error,
  pendingMessage,
  realtimeState,
  hasEarlierMessages,
  canRetrySend,
  policyBusy,
  attachments,
  attachmentNotice,
  loadMedia,
  onCreateDirect,
  onAttachFiles,
  onRemoveAttachment,
  onSendMessage,
  onRetrySend,
  onRefresh,
  onLoadEarlier,
  onSetNotificationPolicy,
  stationSupport,
  communityChats,
  initialCommunityId,
  cupSupport,
}: ChatsPageProps): React.JSX.Element {
  const [cupOpen, setCupOpen] = useState(false);
  const [filter, setFilter] = useState<ChatFilter>(() =>
    initialCommunityId ? 'COMMUNITY' : (readChatViewState(currentUserId).filter ?? 'ALL'),
  );
  const [query, setQuery] = useState(() => readChatViewState(currentUserId).query ?? '');
  const [unreadOnly, setUnreadOnly] = useState(
    () => readChatViewState(currentUserId).unreadOnly ?? false,
  );
  const [stationState, setStationState] = useState<StationSupportState>(EMPTY_STATION_STATE);
  const [stationReloadToken, setStationReloadToken] = useState(0);
  const [stationAttachments, setStationAttachments] = useState<readonly ChatAttachmentDraft[]>([]);
  const [stationAttachmentNotice, setStationAttachmentNotice] = useState<string | null>(null);
  /** A deployment without a media bucket keeps the composer text-only instead of failing sends. */
  const [stationAttachmentsEnabled, setStationAttachmentsEnabled] = useState(true);
  const stationRequestRef = useRef(0);
  const stationSelection = useRef(0);
  const [communityState, setCommunityState] = useState<CommunityChatsState>(() =>
    initialCommunityState(currentUserId, communityChats ?? null),
  );
  const [communityReloadToken, setCommunityReloadToken] = useState(0);
  /** Directory pages and chat pages are read independently, so they count generations separately. */
  const requestedCommunity = useRef(initialCommunityId);
  const communityListRequestRef = useRef(0);
  // A thread denial invalidates older directory data, but a directory denial still applies.
  const communityAccessVersion = useRef(0);
  const communityRequestRef = useRef(0);
  const communityHeadLoadingRef = useRef(false);
  /** One directory read at a time: the screen prefetch and the tab refresh must not both fire. */
  const communityListLoadingRef = useRef(false);
  /** The tab refresh reads state without making it a dependency, which would loop on a failure. */
  const communityStateRef = useRef(communityState);
  const selected = page?.items.find((conversation) => conversation.id === selectedConversationId);
  const stationSource = stationSupport ?? null;
  const stationDialogs = stationState.dialogs;
  const stationSelectedDialog =
    stationDialogs.find((dialog) => dialog.id === stationState.selectedDialogId) ?? null;
  const communitySource = communityChats ?? null;
  const communityMessages = communitySource?.loadMessages;
  /** The read-only chat projection is optional, so a directory-only runtime has no thread to open. */
  const communityMessagesEnabled = communityMessages !== undefined;
  const communitySelected =
    communityState.communities.find(
      (community) => community.id === communityState.selectedCommunityId,
    ) ?? null;

  const streamSummary = communitySelected?.stationStream;
  const selectedStream =
    streamSummary?.availability === 'AVAILABLE'
      ? streamSummary
      : streamSummary?.availability === 'UNAVAILABLE'
        ? streamSummary.retryPosition
        : undefined;

  // Loading state is derived from the data, so the effect never sets state synchronously: `idle`
  // means "not loaded yet" and a dialog/messages id mismatch means "this thread is still loading".
  const loadStationSupport = useCallback((): void => {
    if (!stationSource) return;
    const generation = stationRequestRef.current + 1;
    stationRequestRef.current = generation;
    void Promise.all([stationSource.loadStations(), stationSource.loadDialogs()]).then(
      ([stations, dialogs]) => {
        if (stationRequestRef.current !== generation) return;
        setStationState((current) => ({
          ...current,
          status: 'ready',
          stations,
          dialogs,
          error: null,
        }));
      },
      (error: unknown) => {
        if (stationRequestRef.current !== generation) return;
        setStationState((current) => ({
          ...current,
          status: 'ready',
          error: stationSupportError(error),
        }));
      },
    );
  }, [stationSource]);

  // The unfiltered tab shows the station dialogs that already have correspondence next to the LK2
  // conversations, so the provider read belongs to "Все" as well as to the station tab. It stays a
  // single read per screen: both effects are gated on the `idle` status.
  useEffect(() => {
    if (filter !== 'STATION' && filter !== 'ALL') return;
    if (!stationSource || stationState.status !== 'idle') return;
    loadStationSupport();
  }, [filter, stationSource, stationState.status, loadStationSupport]);

  useEffect(() => {
    const dialogId = stationState.selectedDialogId;
    if (filter !== 'STATION' || !stationSource || !dialogId) return;
    let active = true;
    void stationSource.loadMessages(dialogId).then(
      (page) => {
        if (!active) return;
        stationThreadCache.write(currentUserId, dialogId, page.items);
        setStationState((current) => ({
          ...current,
          status: 'ready',
          messages: page.items,
          messagesDialogId: dialogId,
          ...stationPageCursor(page),
          loadingEarlier: false,
          messagesRefreshing: false,
          error: null,
        }));
      },
      (error: unknown) => {
        if (!active) return;
        setStationState((current) => ({
          ...current,
          status: 'ready',
          messagesDialogId: dialogId,
          hasEarlierMessages: false,
          olderCursor: null,
          loadingEarlier: false,
          messagesRefreshing: false,
          error: stationSupportError(error),
        }));
      },
    );
    return () => {
      active = false;
    };
  }, [filter, stationSource, stationState.selectedDialogId, stationReloadToken, currentUserId]);

  /**
   * Walking the thread backwards is the only read that is appended above the current view, so a page
   * that repeats what is already on screen ends the walk instead of leaving a "load more" control
   * that can never make progress.
   */
  function loadOlderStationMessages(): void {
    const dialogId = stationState.selectedDialogId;
    const before = stationState.olderCursor;
    if (!stationSource || !dialogId || !before || stationState.loadingEarlier) return;
    const generation = stationRequestRef.current;
    setStationState((current) => ({ ...current, loadingEarlier: true, error: null }));
    void stationSource.loadMessages(dialogId, before).then(
      (page) => {
        setStationState((current) => {
          if (current.selectedDialogId !== dialogId || stationRequestRef.current !== generation) {
            // The thread moved on; the page is dropped, but the flag must not stay stuck true or the
            // control would never be usable again.
            return current.loadingEarlier ? { ...current, loadingEarlier: false } : current;
          }
          const known = new Set(current.messages.map((message) => message.id));
          const older = page.items.filter((message) => !known.has(message.id));
          const cursor = older.length > 0 ? stationPageCursor(page) : null;
          return {
            ...current,
            loadingEarlier: false,
            hasEarlierMessages: cursor?.hasEarlierMessages ?? false,
            olderCursor: cursor?.olderCursor ?? null,
            messages: older.length > 0 ? [...older, ...current.messages] : current.messages,
          };
        });
      },
      (error: unknown) => {
        setStationState((current) =>
          current.selectedDialogId === dialogId
            ? { ...current, loadingEarlier: false, error: stationSupportError(error) }
            : current,
        );
      },
    );
  }

  const stationThreadLoading =
    stationState.selectedDialogId !== null &&
    stationState.messagesDialogId !== stationState.selectedDialogId;
  const stationListBusy: 'load' | 'send' | null = stationState.sending
    ? 'send'
    : stationState.status === 'idle' && stationDialogs.length === 0
      ? 'load'
      : null;
  const stationThreadBusy: 'load' | 'load-earlier' | 'send' | null = stationState.sending
    ? 'send'
    : stationThreadLoading || stationState.messagesRefreshing
      ? 'load'
      : stationState.loadingEarlier
        ? 'load-earlier'
        : null;
  /** Buffered messages are on screen while the fresh page is on its way. */
  const stationThreadRefreshing =
    stationState.messagesRefreshing && stationState.messages.length > 0 && !stationThreadLoading;
  // A station thread opens in place instead of navigating to `/chats/<id>`, so a phone has no route
  // change to swap panes with: the shell itself must leave list mode or the thread stays hidden.
  const stationThreadOpen =
    filter === 'STATION' &&
    stationSource !== null &&
    (stationSelectedDialog !== null || stationState.pendingStationId !== null);
  const communityThreadLoading =
    communityState.selectedCommunityId !== null &&
    communityState.messagesCommunityId !== communityState.selectedCommunityId;
  const communityListBusy: 'load' | 'more' | null = communityState.loadingMore
    ? 'more'
    : communityState.loading && communityState.communities.length === 0
      ? 'load'
      : null;
  /** Rows are already on screen, so the read is a refresh rather than the first paint. */
  const communityListRefreshing = communityState.loading && communityState.communities.length > 0;
  const communityThreadBusy: 'load' | 'load-earlier' | null =
    communityThreadLoading || communityState.threadRefreshing
      ? 'load'
      : communityState.loadingEarlier
        ? 'load-earlier'
        : null;
  /** Buffered messages are on screen while the fresh page is on its way. */
  const communityThreadRefreshing =
    communityState.threadRefreshing &&
    communityState.messages.length > 0 &&
    !communityThreadLoading;
  // A community chat opens in place instead of navigating to `/chats/<id>`, so a phone has no route
  // change to swap panes with: the shell itself must leave list mode or the thread stays hidden.
  const communityThreadOpen =
    filter === 'COMMUNITY' &&
    communitySelected !== null &&
    (communityMessagesEnabled ||
      Boolean(
        communitySource?.scopedCommunityChats &&
        communitySource.stream &&
        directCommunityChat(communitySelected),
      ));

  function retryStationMessage(): void {
    const failed = stationState.failedMessage;
    if (!failed) return;
    sendStationMessage(
      { body: failed.text, attachmentIds: failed.attachmentIds },
      failed.clientMessageId,
    );
  }

  /**
   * Each picture is stored by PadlHub before the message exists, so a rejected upload can be
   * retried on its own and a sent command only carries ids.
   */
  function handleAttachStationFiles(files: readonly File[]): void {
    if (!stationSource || files.length === 0) return;
    const generation = stationSelection.current;
    const selection = validateStationAttachmentSelection(stationAttachments.length, files);
    setStationAttachmentNotice(describeStationAttachmentRejections(selection.rejections));
    if (selection.accepted.length === 0) return;
    const drafts: readonly ChatAttachmentDraft[] = selection.accepted.map((file) => {
      const contentType = normalizeAttachmentContentType(file.type);
      return {
        localId: stationSource.createMessageId(),
        fileName: normalizeAttachmentFileName(file.name),
        contentType,
        byteSize: file.size,
        mediaType: 'IMAGE' as const,
        state: 'UPLOADING' as const,
        progress: 0,
      };
    });
    setStationAttachments((current) => [...current, ...drafts]);
    selection.accepted.forEach((file, index) => {
      const draft = drafts[index];
      if (!draft) return;
      void readFileAsBase64(file)
        .then((data) =>
          stationSource.uploadAttachment({
            fileName: draft.fileName,
            contentType: draft.contentType,
            data,
          }),
        )
        .then(
          (attachment) => {
            if (stationSelection.current !== generation) return;
            setStationAttachments((current) =>
              current.map((item) =>
                item.localId === draft.localId
                  ? {
                      ...item,
                      state: 'READY' as const,
                      progress: 100,
                      mediaId: attachment.id,
                      fileName: attachment.fileName,
                      contentType: attachment.contentType,
                      byteSize: attachment.byteSize,
                    }
                  : item,
              ),
            );
          },
          (error: unknown) => {
            if (stationSelection.current !== generation) return;
            if (stationAttachmentsUnavailable(error)) {
              setStationAttachmentsEnabled(false);
              setStationAttachmentNotice('Фотографии временно недоступны.');
            } else {
              setStationAttachmentNotice('Фото не загрузилось. Попробуйте ещё раз.');
            }
            setStationAttachments((current) =>
              current.map((item) =>
                item.localId === draft.localId
                  ? { ...item, state: 'FAILED' as const, errorMessage: 'не загрузилось' }
                  : item,
              ),
            );
          },
        );
    });
  }

  function handleRemoveStationAttachment(localId: string): void {
    setStationAttachments((current) =>
      current.filter((attachment) => attachment.localId !== localId),
    );
    setStationAttachmentNotice(null);
  }

  function reloadStationThread(): void {
    setStationState((current) => ({
      ...current,
      error: null,
      messagesRefreshing: current.messages.length > 0,
    }));
    setStationReloadToken((token) => token + 1);
  }

  function resetStationComposer(): void {
    stationSelection.current += 1;
    setStationAttachments([]);
    setStationAttachmentNotice(null);
  }

  function selectStationDialog(dialogId: string): void {
    if (stationState.selectedDialogId === dialogId) return;
    resetStationComposer();
    const buffered = stationThreadCache.read(currentUserId, dialogId);
    setStationState((current) => ({
      ...current,
      selectedDialogId: dialogId,
      failedMessage: null,
      sending: false,
      // A buffered dialog paints at once; its id match keeps the pane from showing "loading" while
      // the fresh page replaces it.
      messagesDialogId: buffered ? dialogId : null,
      hasEarlierMessages: false,
      loadingEarlier: false,
      olderCursor: null,
      pendingStationId: null,
      pendingStationName: null,
      messages: buffered ?? [],
      messagesRefreshing: buffered !== null,
      error: null,
    }));
  }

  /**
   * "Все" carries the station dialogs that already have correspondence, but their thread is rendered
   * by the station block. Opening one from the unfiltered list therefore switches to that block
   * instead of keeping a second copy of the same thread alive.
   */
  function openStationDialogFromList(dialogId: string): void {
    selectStationDialog(dialogId);
    setFilter('STATION');
  }

  function startStationDialog(stationId: string): void {
    const station = stationState.stations.find((item) => item.id === stationId);
    const existing = stationDialogs.find((dialog) => dialog.stationId === stationId);
    if (existing) {
      selectStationDialog(existing.id);
      return;
    }
    if (stationState.pendingStationId === stationId) return;
    resetStationComposer();
    setStationState((current) => ({
      ...current,
      failedMessage: null,
      sending: false,
      messagesRefreshing: false,
      selectedDialogId: null,
      messagesDialogId: null,
      hasEarlierMessages: false,
      loadingEarlier: false,
      olderCursor: null,
      pendingStationId: stationId,
      pendingStationName: station?.name ?? 'Станция',
      messages: [],
      error: null,
    }));
  }

  function sendStationMessage(input: ChatComposerSend, retryClientMessageId?: string): void {
    if (!stationSource || stationState.sending) return;
    const generation = stationSelection.current;
    const dialogId = stationState.selectedDialogId;
    const stationId = stationState.pendingStationId;
    if (!dialogId && !stationId) return;
    const text = input.body;
    const attachmentIds = [...input.attachmentIds];
    if (text.length === 0 && attachmentIds.length === 0) return;
    // A retry reuses the original command id so the provider replays instead of duplicating.
    const clientMessageId = retryClientMessageId ?? stationSource.createMessageId();
    // The upload already stored every picture, so the optimistic bubble can load it back through
    // the same authorized route the history uses.
    const optimisticAttachments: readonly StationSupportAttachment[] = stationAttachments
      .filter(
        (draft): draft is ChatAttachmentDraft & { mediaId: string } =>
          typeof draft.mediaId === 'string' && attachmentIds.includes(draft.mediaId),
      )
      .map((draft) => ({
        id: draft.mediaId,
        fileName: draft.fileName,
        contentType: draft.contentType,
        byteSize: draft.byteSize,
        url: '',
      }));
    const optimistic: StationSupportMessage = {
      id: `pending:${clientMessageId}`,
      body: text,
      author: 'ME',
      authorName: null,
      createdAt: new Date().toISOString(),
      attachments: optimisticAttachments,
    };
    // The drafts survive a failed send: the retry has to show the same pictures again, and the
    // stored uploads are still addressable by the same ids.
    setStationState((current) => ({
      ...current,
      sending: true,
      error: null,
      failedMessage: null,
      messages: [...current.messages, optimistic],
    }));
    void stationSource
      .sendMessage({
        text,
        clientMessageId,
        ...(attachmentIds.length > 0 ? { attachmentIds } : {}),
        ...(dialogId ? { dialogId } : { stationId: stationId as string }),
      })
      .then(
        (result) => {
          if (stationSelection.current !== generation) {
            // The background send may have created a row, but it no longer owns the active thread.
            void stationSource.loadDialogs().then(
              (dialogs) => setStationState((current) => ({ ...current, dialogs })),
              () => undefined,
            );
            return;
          }
          setStationAttachments([]);
          setStationAttachmentNotice(null);
          setStationState((current) => ({
            ...current,
            sending: false,
            selectedDialogId: result.dialogId,
            pendingStationId: null,
            pendingStationName: null,
          }));
          void Promise.all([
            stationSource.loadDialogs(),
            stationSource.loadMessages(result.dialogId),
          ]).then(
            ([dialogs, page]) => {
              if (stationSelection.current !== generation) return;
              stationThreadCache.write(currentUserId, result.dialogId, page.items);
              setStationState((current) => ({
                ...current,
                status: 'ready',
                dialogs,
                messages: page.items,
                messagesDialogId: result.dialogId,
                ...stationPageCursor(page),
                loadingEarlier: false,
                messagesRefreshing: false,
                error: null,
              }));
            },
            (error: unknown) => {
              if (stationSelection.current !== generation) return;
              setStationState((current) => ({ ...current, error: stationSupportError(error) }));
            },
          );
        },
        (error: unknown) => {
          if (stationSelection.current !== generation) return;
          setStationState((current) => ({
            ...current,
            sending: false,
            messages: current.messages.filter((message) => message.id !== optimistic.id),
            error: stationSupportError(error),
            failedMessage: { clientMessageId, text, attachmentIds },
          }));
        },
      );
  }

  /**
   * The Сообщества tab reads the member directory lazily, exactly like the station tab: a person who
   * never opens it pays nothing, and every page it has loaded stays on screen across re-renders of
   * the five-second chat tick. A full read invalidates a page read that is still in flight, so a
   * late page cannot rewind the cursor of the list that replaced it.
   */
  const loadCommunityChats = useCallback((): void => {
    if (!communitySource || communityListLoadingRef.current) return;
    communityListLoadingRef.current = true;
    const accessVersion = communityAccessVersion.current;
    const generation = communityListRequestRef.current + 1;
    communityListRequestRef.current = generation;
    // The refresh owns the list while it runs: a stale failure notice would otherwise sit above rows
    // that are already being replaced.
    setCommunityState((current) => ({
      ...current,
      loading: true,
      listError: null,
      listRetry: null,
    }));
    void loadCommunitySelection(
      communitySource,
      requestedCommunity.current ?? communityStateRef.current.selectedCommunityId ?? undefined,
    ).then(
      (page) => {
        if (communityListRequestRef.current !== generation) return;
        communityListLoadingRef.current = false;
        if (accessVersion !== communityAccessVersion.current) {
          setCommunityState((current) => ({ ...current, loading: false, loadingMore: false }));
          return;
        }
        const communities = appendCommunityPage([], page.items);
        const requested = requestedCommunity.current;
        requestedCommunity.current = undefined;
        const chosen = requested && communities.find((item) => item.id === requested);
        const nextCursor = page.nextCursor ?? null;
        writeCommunityChatsCache(currentUserId, communities, nextCursor);
        setCommunityState((current) => {
          // A refresh can drop a community the person has left while its chat is open; the thread
          // would otherwise keep a selection the list no longer offers.
          const selectionSurvives =
            current.selectedCommunityId === null ||
            communities.some((community) => community.id === current.selectedCommunityId);
          return {
            ...current,
            status: 'ready',
            loading: false,
            communities,
            nextCursor,
            loadingMore: false,
            listError: null,
            listRetry: null,
            ...(chosen ? { selectedCommunityId: chosen.id } : {}),
            ...(requested && !chosen
              ? { listError: communityChatsError({ status: 404 }, 'thread') }
              : {}),
            ...(selectionSurvives
              ? {}
              : {
                  selectedCommunityId: null,
                  messages: [],
                  messagesCommunityId: null,
                  olderCursor: null,
                  loadingEarlier: false,
                  threadError: null,
                }),
          };
        });
      },
      (error: unknown) => {
        if (communityListRequestRef.current !== generation) return;
        communityListLoadingRef.current = false;
        const denied = communityAccessLost(error);
        if (denied) {
          communityAccessVersion.current++;
          clearCommunityChatsCache(currentUserId);
        }
        setCommunityState((current) => ({
          ...(denied ? EMPTY_COMMUNITY_STATE : current),
          status: 'ready',
          loading: false,
          loadingMore: false,
          listError: communityChatsError(error, 'list'),
          listRetry: 'first',
        }));
      },
    );
  }, [communitySource, currentUserId]);

  useEffect(() => {
    communityStateRef.current = communityState;
  }, [communityState]);

  /**
   * The directory is read when the chats screen opens, not when the tab is tapped: the legacy
   * projection answers in seconds, so a person who taps Сообщества should already see rows. The read
   * runs once per mount and replaces whatever the cache painted.
   */
  useEffect(() => {
    if (!communitySource) return;
    loadCommunityChats();
  }, [communitySource, loadCommunityChats]);

  /**
   * Opening the tab refreshes the list behind the rows that are already on screen, which is the same
   * one read per tab open this screen always made. The state is read through a ref on purpose: a
   * dependency on it would re-enter the effect after a failed refresh and retry in a loop. The retry
   * bar owns that failure instead.
   */
  useEffect(() => {
    if (filter !== 'COMMUNITY' || !communitySource) return;
    const current = communityStateRef.current;
    if (current.listError !== null || current.loading) return;
    loadCommunityChats();
  }, [filter, communitySource, loadCommunityChats]);

  // The legacy source has no realtime directory events. Keep one request in flight
  // and do not collapse already paged lists or disturb the active thread.
  useEffect(() => {
    if (!communitySource?.stream || (filter !== 'ALL' && filter !== 'COMMUNITY')) return;
    const refresh = () => {
      const state = communityStateRef.current;
      if (
        document.visibilityState !== 'visible' ||
        !navigator.onLine ||
        state.listError ||
        state.loadingMore ||
        state.communities.length > 50 ||
        (filter === 'COMMUNITY' && state.selectedCommunityId)
      )
        return;
      loadCommunityChats();
    };
    const timer = window.setInterval(refresh, 45000);
    window.addEventListener('focus', refresh);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', refresh);
    };
  }, [filter, communitySource, loadCommunityChats]);

  // The thread belongs to the selected community: `messagesCommunityId` is what makes a thread that
  // is still arriving render as loading instead of rendering the previous community's history, and
  // the generation drops a page of a community the person has already left.
  useEffect(() => {
    const communityId = communityState.selectedCommunityId;
    if (filter !== 'COMMUNITY' || !communityMessages || !communityId) return;
    if (
      communitySource?.stream &&
      !['UNADOPTED', 'NOT_STATION'].includes(communitySelected?.stationStream?.availability ?? '')
    )
      return;
    let active = true;
    let pending = false;
    let stationHistory = false;
    const readHead = (): void => {
      if (!active || pending) return;
      pending = true;
      communityHeadLoadingRef.current = true;
      const generation = communityRequestRef.current + 1;
      communityRequestRef.current = generation;
      void communityMessages(communityId).then(
        (page) => {
          pending = false;
          if (active) communityHeadLoadingRef.current = false;
          if (!active || communityRequestRef.current !== generation) return;
          stationHistory = page.canRequestStationMessage === true;
          const messages = communityThreadPage(page);
          communityThreadCache.write(
            communitySource?.custodyScope ?? currentUserId,
            communityId,
            messages,
          );
          setCommunityState((current) => ({
            ...current,
            messages,
            canRequestStationMessage: page.canRequestStationMessage === true,
            messagesCommunityId: communityId,
            olderCursor: page.nextCursor ?? null,
            loadingEarlier: false,
            threadRefreshing: false,
            threadError: null,
          }));
        },
        (error: unknown) => {
          pending = false;
          if (active) communityHeadLoadingRef.current = false;
          if (!active || communityRequestRef.current !== generation) return;
          const denied = ['AUTH', 'FORBIDDEN', 'NOT_FOUND'].includes(
            communityChatsError(error, 'thread').kind,
          );
          if (denied)
            communityThreadCache.clear(communitySource?.custodyScope ?? currentUserId, communityId);
          setCommunityState((current) => ({
            ...current,
            canRequestStationMessage: false,
            messages:
              !denied && current.messagesCommunityId === communityId ? current.messages : [],
            messagesCommunityId: communityId,
            olderCursor: null,
            loadingEarlier: false,
            threadRefreshing: false,
            threadError: communityChatsError(error, 'thread'),
          }));
        },
      );
    };
    const refreshVisibleStation = (): void => {
      if (!stationHistory || pending || document.visibilityState !== 'visible' || !navigator.onLine)
        return;
      setCommunityState((current) => ({
        ...current,
        threadRefreshing: true,
        loadingEarlier: false,
      }));
      // Restart the history walk from the new head. Merging disconnected ranges could hide a gap
      // when more than one page arrived offline; reservation time cannot prove a catch-up frontier.
      readHead();
    };
    readHead();
    window.addEventListener('online', refreshVisibleStation);
    window.addEventListener('focus', refreshVisibleStation);
    document.addEventListener('visibilitychange', refreshVisibleStation);
    return () => {
      active = false;
      communityHeadLoadingRef.current = false;
      communityRequestRef.current += 1;
      window.removeEventListener('online', refreshVisibleStation);
      window.removeEventListener('focus', refreshVisibleStation);
      document.removeEventListener('visibilitychange', refreshVisibleStation);
    };
  }, [
    filter,
    communityMessages,
    communitySource?.custodyScope,
    communitySource?.stream,
    communitySelected?.stationStream?.availability,
    communityState.selectedCommunityId,
    communityReloadToken,
    currentUserId,
  ]);

  /**
   * A failed page keeps its cursor, so repeating this read repeats exactly the page that failed and
   * never rewinds the chain to page one.
   */
  function loadMoreCommunities(): void {
    const cursor = communityState.nextCursor;
    if (!communitySource || !cursor || communityState.loadingMore) return;
    const accessVersion = communityAccessVersion.current;
    const generation = communityListRequestRef.current;
    setCommunityState((current) => ({ ...current, loadingMore: true }));
    const settle = (update: (current: CommunityChatsState) => CommunityChatsState): void =>
      setCommunityState((current) => {
        if (communityListRequestRef.current !== generation) return current;
        return update(current);
      });
    void loadCommunityDirectory(communitySource, cursor).then(
      (page) =>
        settle((current) => {
          if (accessVersion !== communityAccessVersion.current)
            return { ...current, loadingMore: false };
          const communities = appendCommunityPage(current.communities, page.items);
          const nextCursor = page.nextCursor ?? null;
          writeCommunityChatsCache(currentUserId, communities, nextCursor);
          return {
            ...current,
            loadingMore: false,
            communities,
            nextCursor,
            listError: null,
            listRetry: null,
          };
        }),
      (error: unknown) => {
        const denied = communityAccessLost(error);
        if (denied && communityListRequestRef.current === generation) {
          communityAccessVersion.current++;
          clearCommunityChatsCache(currentUserId);
        }
        settle((current) => ({
          ...(denied ? EMPTY_COMMUNITY_STATE : current),
          loadingMore: false,
          listError: communityChatsError(error, 'list'),
          listRetry: denied ? 'first' : 'more',
        }));
      },
    );
  }

  /** The retry bar repeats the read that failed: a whole page or the page after the loaded ones. */
  function retryCommunityList(): void {
    if (communityState.listRetry === 'more') loadMoreCommunities();
    else loadCommunityChats();
  }

  /**
   * Receipt ACKs can already expose every row in an older page. Continue by the server cursor;
   * a repeated cursor is a retryable protocol error, never proof that history ended.
   */
  function loadOlderCommunityMessages(): void {
    const communityId = communityState.selectedCommunityId;
    const cursor = communityState.olderCursor;
    if (
      !communityMessages ||
      !communityId ||
      !cursor ||
      communityState.loadingEarlier ||
      communityHeadLoadingRef.current
    )
      return;
    const generation = communityRequestRef.current;
    setCommunityState((current) => ({ ...current, loadingEarlier: true, threadError: null }));
    void communityMessages(communityId, cursor).then(
      (page) => {
        setCommunityState((current) => {
          if (
            current.selectedCommunityId !== communityId ||
            communityRequestRef.current !== generation
          ) {
            // The thread moved on; the page is dropped, but the flag must not stay stuck true or the
            // control would never be usable again.
            return current.loadingEarlier ? { ...current, loadingEarlier: false } : current;
          }
          if (page.nextCursor === cursor)
            return {
              ...current,
              loadingEarlier: false,
              threadError: {
                kind: 'RETRYABLE',
                message: 'Не удалось загрузить предыдущие сообщения.',
              },
            };
          const merged = mergeCommunityThreadPage(current.messages, page);
          if (merged.added > 0)
            communityThreadCache.write(
              communitySource?.custodyScope ?? currentUserId,
              communityId,
              merged.messages,
            );
          return {
            ...current,
            loadingEarlier: false,
            olderCursor: page.nextCursor ?? null,
            messages: merged.messages,
          };
        });
      },
      (error: unknown) => {
        if (communityRequestRef.current !== generation) return;
        const denied = ['AUTH', 'FORBIDDEN', 'NOT_FOUND'].includes(
          communityChatsError(error, 'thread').kind,
        );
        if (denied)
          communityThreadCache.clear(communitySource?.custodyScope ?? currentUserId, communityId);
        setCommunityState((current) =>
          current.selectedCommunityId === communityId
            ? {
                ...current,
                loadingEarlier: false,
                ...(denied
                  ? { messages: [], canRequestStationMessage: false, olderCursor: null }
                  : {}),
                threadError: communityChatsError(error, 'thread'),
              }
            : current,
        );
      },
    );
  }

  /**
   * Re-tapping the community that is already open is not a reason to throw its history away: the
   * effect would not run again, and the person would be left with an empty thread and a disabled
   * refresh button. The row is `aria-current` anyway, so the tap is a no-op.
   */
  function selectCommunity(communityId: string): void {
    requestedCommunity.current = undefined;
    setFilter('COMMUNITY');
    const buffered = communitySource?.stream
      ? null
      : communityThreadCache.read(communitySource?.custodyScope ?? currentUserId, communityId);
    setCommunityState((current) =>
      current.selectedCommunityId === communityId
        ? current
        : {
            ...current,
            selectedCommunityId: communityId,
            canRequestStationMessage: false,
            // The buffered page paints immediately; its id match keeps the pane from showing the
            // loading state while the fresh page is on its way.
            messagesCommunityId: buffered ? communityId : null,
            messages: buffered ?? [],
            olderCursor: null,
            loadingEarlier: false,
            threadRefreshing: buffered !== null,
            threadError: null,
          },
    );
  }

  function reloadCommunityThread(): void {
    setCommunityState((current) => ({
      ...current,
      threadError: null,
      threadRefreshing: current.messages.length > 0,
    }));
    setCommunityReloadToken((token) => token + 1);
  }

  useEffect(() => {
    try {
      window.sessionStorage.setItem(
        chatViewStateKey(currentUserId),
        JSON.stringify({ filter, query: query.slice(0, 120), unreadOnly } satisfies ChatViewState),
      );
    } catch {
      // Storage can be unavailable in private browsing and embedded previews.
    }
  }, [currentUserId, filter, query, unreadOnly]);

  /**
   * A profile link carries `open=1`, so the conversation is created as soon as the screen mounts.
   * The ref keeps the command single-shot across the re-renders the create call itself causes; the
   * page keeps the idempotency key in `App`, so a retry after a failure replays the same command.
   */
  const autoOpenStarted = useRef(false);
  useEffect(() => {
    if (!autoOpenDirect || mode !== 'new' || !hasExplicitRecipient) return;
    if (autoOpenStarted.current) return;
    autoOpenStarted.current = true;
    onCreateDirect();
  }, [autoOpenDirect, mode, hasExplicitRecipient, onCreateDirect]);

  if (mode === 'new') {
    return (
      <main className={styles.page}>
        <ChatErrorBanner
          error={error}
          creating
          busy={busy}
          onRefresh={hasExplicitRecipient ? onCreateDirect : onRefresh}
        />
        {autoOpenDirect && hasExplicitRecipient && !error ? (
          <section className={styles.directStart} role="status" aria-live="polite">
            <h1>Открываем диалог…</h1>
            <p>Создаём личный чат ПадлхАБ с выбранным игроком.</p>
          </section>
        ) : (
          <section className={styles.directStart} aria-labelledby="chat-direct-start-title">
            <a href="/chats">← К диалогам</a>
            <h1 id="chat-direct-start-title">Новый личный чат</h1>
            {hasExplicitRecipient ? (
              <>
                <p>
                  Получатель выбран безопасной ссылкой ПадлхАБ. Контактные идентификаторы остаются
                  скрыты.
                </p>
                <button
                  type="button"
                  disabled={busy !== null || error?.kind === 'FEATURE_UNAVAILABLE'}
                  onClick={onCreateDirect}
                >
                  {busy === 'create' ? 'Открываем диалог…' : 'Начать диалог'}
                </button>
              </>
            ) : (
              <div role="note">
                <strong>Получатель не выбран</strong>
                <p>Откройте чат из профиля игрока по поддерживаемой безопасной ссылке.</p>
              </div>
            )}
          </section>
        )}
        <MainBottomNavigation active="chats" />
      </main>
    );
  }

  return (
    <main className={`${styles.page} ${mode === 'thread' ? styles.threadPage : ''}`}>
      <ChatErrorBanner error={error} busy={busy} onRefresh={onRefresh} />
      <section
        className={`${styles.shell} ${
          mode === 'thread' ||
          stationThreadOpen ||
          communityThreadOpen ||
          (cupOpen && filter === 'ALL')
            ? styles.threadMode
            : styles.listMode
        }`}
        aria-label="Чаты"
      >
        <aside className={styles.listPane} aria-label="Список чатов">
          <header className={styles.listHeader}>
            <ChatFilterHeading filter={filter} />
            <ChatSearch query={query} onQueryChange={setQuery} />
            {/* One tap on the marker itself is the whole filter: the previous three-dot panel hid the
                only unread control behind a menu and needed two taps for the same result. */}
            <button
              type="button"
              className={`${styles.unreadToggle} ${unreadOnly ? styles.unreadToggleOn : ''}`}
              aria-pressed={unreadOnly}
              aria-label="Только непрочитанные"
              title="Только непрочитанные"
              onClick={() => setUnreadOnly(!unreadOnly)}
            >
              <ChatCategoryIcon name="UNREAD" />
            </button>
          </header>
          <ChatFilters
            filter={filter}
            onFilterChange={(next) => {
              setCupOpen(false);
              setFilter(next);
            }}
          />
          {cupSupport &&
          filter === 'ALL' &&
          !unreadOnly &&
          'поддержка cup'.includes(query.toLowerCase().trim()) ? (
            <button
              type="button"
              className={styles.cupChatRow}
              aria-pressed={cupOpen}
              onClick={() => setCupOpen(true)}
            >
              Поддержка CUP
            </button>
          ) : null}
          {filter === 'STATION' ? (
            stationSource ? (
              <StationDialogList
                stations={stationState.stations}
                dialogs={stationDialogs}
                query={query}
                selectedDialogId={stationState.selectedDialogId}
                selectedStationId={stationState.pendingStationId}
                busy={stationListBusy}
                error={
                  stationSelectedDialog || stationState.pendingStationId ? null : stationState.error
                }
                onSelectDialog={selectStationDialog}
                onSelectStation={startStationDialog}
                onRetry={loadStationSupport}
              />
            ) : (
              <div className={styles.emptyState} role="status">
                <span className={styles.emptyIcon} aria-hidden="true">
                  <ChatCategoryIcon name="STATION" />
                </span>
                <strong>Чаты станций</strong>
                <p>Этот тип чатов ещё не подключён. Здесь появятся обсуждения с участниками.</p>
              </div>
            )
          ) : filter === 'COMMUNITY' ? (
            communitySource ? (
              <CommunityChatList
                communities={communityState.communities}
                query={query}
                unreadOnly={unreadOnly}
                hasMore={communityState.nextCursor !== null}
                refreshing={communityListRefreshing}
                selectedCommunityId={communityState.selectedCommunityId}
                busy={communityListBusy}
                error={communityState.listError}
                onSelectCommunity={selectCommunity}
                onRetry={retryCommunityList}
                onLoadMore={loadMoreCommunities}
              />
            ) : (
              <div className={styles.emptyState} role="status">
                <span className={styles.emptyIcon} aria-hidden="true">
                  <ChatCategoryIcon name="COMMUNITY" />
                </span>
                <strong>Чаты сообществ</strong>
                <p>Этот тип чатов ещё не подключён. Здесь появятся обсуждения с участниками.</p>
              </div>
            )
          ) : (
            <ChatList
              page={page}
              error={Boolean(error)}
              unreadOnly={unreadOnly}
              filter={filter}
              query={query}
              stationRows={stationHistoryRows({ dialogs: stationDialogs, query })}
              onOpenStation={openStationDialogFromList}
              communityHistory={
                communityMessagesEnabled
                  ? communityState.communities
                  : communitySource?.scopedCommunityChats && communitySource.stream
                    ? communityState.communities.filter(directCommunityChat)
                    : []
              }
              onOpenCommunity={selectCommunity}
              {...(selectedConversationId ? { selectedConversationId } : {})}
            />
          )}
        </aside>
        {/* An explicit `/chats/<id>` route is the strongest statement of what the person wants to
            read, so it wins over a chat-type filter restored from an earlier visit. */}
        {mode === 'thread' && selectedConversationId ? (
          <ChatThread
            conversation={selected}
            messages={messages}
            currentUserId={currentUserId}
            busy={busy}
            forbidden={error?.kind === 'FORBIDDEN'}
            pendingMessage={pendingMessage}
            connectionStatus={realtimeLabel(realtimeState)}
            hasEarlierMessages={hasEarlierMessages}
            canRetrySend={canRetrySend}
            policyBusy={policyBusy}
            attachments={attachments}
            attachmentNotice={attachmentNotice}
            loadMedia={loadMedia}
            onAttachFiles={onAttachFiles}
            onRemoveAttachment={onRemoveAttachment}
            onSendMessage={onSendMessage}
            onRetrySend={onRetrySend}
            onRefresh={onRefresh}
            onLoadEarlier={onLoadEarlier}
            onSetNotificationPolicy={onSetNotificationPolicy}
          />
        ) : cupSupport && cupOpen && filter === 'ALL' ? (
          <CupSupportChat key={currentUserId} source={cupSupport} close={() => setCupOpen(false)} />
        ) : filter === 'STATION' && stationSource ? (
          stationSelectedDialog || stationState.pendingStationId ? (
            <StationThread
              key={
                stationSelectedDialog?.stationId ??
                stationState.pendingStationId ??
                stationSelectedDialog?.id
              }
              dialog={stationSelectedDialog}
              stationName={
                stationSelectedDialog?.stationName ?? stationState.pendingStationName ?? 'Станция'
              }
              messages={stationState.messages}
              busy={stationThreadBusy}
              error={stationState.error}
              closed={stationSelectedDialog?.status.toUpperCase() === 'CLOSED'}
              canRetrySend={
                stationState.failedMessage !== null && stationState.error?.kind === 'RETRYABLE'
              }
              attachments={stationAttachments}
              attachmentNotice={stationAttachmentNotice}
              attachmentsEnabled={stationAttachmentsEnabled}
              onAttachFiles={handleAttachStationFiles}
              onRemoveAttachment={handleRemoveStationAttachment}
              onSendMessage={sendStationMessage}
              onRetrySend={retryStationMessage}
              onRetry={reloadStationThread}
              refreshing={stationThreadRefreshing}
              hasEarlierMessages={stationState.hasEarlierMessages}
              onLoadEarlier={loadOlderStationMessages}
              loadAttachment={stationSource.loadAttachment}
            />
          ) : (
            <section className={styles.threadPlaceholder} aria-label="Обращения к станциям">
              <span className={styles.placeholderIcon} aria-hidden="true">
                <ChatCategoryIcon name="STATION" />
              </span>
              <h2>Напишите станции</h2>
              <p>
                Выберите станцию и задайте вопрос — обращение попадёт в ЦУП.
                <br />
                Ответ появится здесь.
              </p>
            </section>
          )
        ) : filter === 'COMMUNITY' &&
          communitySelected &&
          communitySource?.stream &&
          selectedStream ? (
          <StationStreamThread
            key={`${communitySource.stream.principal}:${communitySelected.id}:${selectedStream.streamId}:${selectedStream.membershipEpoch}`}
            community={communitySelected}
            summary={selectedStream}
            source={communitySource.stream}
            chat={communitySource}
            onPosition={(position, state) => {
              const cleared = state === 'cleared';
              if (cleared) communityAccessVersion.current++;
              const stationStream = cleared
                ? { availability: 'UNAVAILABLE' as const, retryPosition: position }
                : position;
              setCommunityState((current) => ({
                ...current,
                communities: current.communities.map((item) =>
                  item.id === position.communityId ? { ...item, stationStream } : item,
                ),
              }));
            }}
          />
        ) : filter === 'COMMUNITY' &&
          communitySelected &&
          communitySource?.stream &&
          (communitySource.scopedCommunityChats
            ? directCommunityChat(communitySelected)
            : !['UNADOPTED', 'NOT_STATION'].includes(
                communitySelected.stationStream?.availability ?? '',
              )) ? (
          <section className={styles.threadPlaceholder} aria-label="Чат сообщества">
            <p role="status">Не удалось подтвердить доступ к истории и счётчику сообщений.</p>
            <button type="button" onClick={loadCommunityChats}>
              Обновить список чатов
            </button>
          </section>
        ) : filter === 'COMMUNITY' && communityMessagesEnabled && communitySelected ? (
          <CommunityThread
            community={communitySelected}
            composer={
              communitySource?.custodyScope &&
              communitySource.sendMessage &&
              communitySource.getMessageRequest
                ? {
                    scope: communitySource.custodyScope,
                    ...(communitySource.custodyStorage
                      ? { storage: communitySource.custodyStorage }
                      : {}),
                    ...(communitySource.isCurrent ? { isCurrent: communitySource.isCurrent } : {}),
                    communityId: communitySelected.id,
                    eligible:
                      communityState.messagesCommunityId === communitySelected.id &&
                      communityState.canRequestStationMessage === true &&
                      !communityState.threadError,
                    send: communitySource.sendMessage,
                    status: communitySource.getMessageRequest,
                    onConfirmed: (message) => {
                      // Invalidate earlier reads: they cannot replace the confirmed receipt with stale history.
                      communityRequestRef.current += 1;
                      setCommunityState((current) => {
                        if (current.selectedCommunityId !== communitySelected.id) return current;
                        const messages = mergeCommunityThreadPage(
                          current.messagesCommunityId === communitySelected.id
                            ? current.messages
                            : [],
                          { items: [message] },
                        ).messages;
                        communityThreadCache.write(
                          communitySource?.custodyScope ?? currentUserId,
                          communitySelected.id,
                          messages,
                        );
                        return {
                          ...current,
                          messages,
                          messagesCommunityId: communitySelected.id,
                          threadRefreshing: false,
                          threadError: null,
                        };
                      });
                    },
                    onAccessDenied: () => {
                      communityRequestRef.current += 1;
                      communityThreadCache.clear(
                        communitySource?.custodyScope ?? currentUserId,
                        communitySelected.id,
                      );
                      setCommunityState((current) => ({
                        ...current,
                        messages: [],
                        canRequestStationMessage: false,
                        threadRefreshing: false,
                        threadError: {
                          kind: 'FORBIDDEN',
                          message: 'Чат сообщества недоступен. Исходный запрос сохранён.',
                        },
                      }));
                    },
                  }
                : undefined
            }
            messages={communityState.messages}
            busy={communityThreadBusy}
            error={communityState.threadError}
            refreshing={communityThreadRefreshing}
            hasEarlierMessages={communityState.olderCursor !== null}
            onRetry={reloadCommunityThread}
            onLoadEarlier={loadOlderCommunityMessages}
          />
        ) : filter === 'COMMUNITY' ? (
          <section className={styles.threadPlaceholder} aria-label="Чат сообщества">
            <span className={styles.placeholderIcon} aria-hidden="true">
              <ChatCategoryIcon name="COMMUNITY" />
            </span>
            <h2>{communitySelected ? 'Чат сообщества' : 'Выберите чат сообщества'}</h2>
            <p>
              {communitySelected
                ? 'Чтение чата сообщества ещё не подключено для этой организации.'
                : communitySource
                  ? 'Чаты сообществ, в которые вы вступили, собраны слева.'
                  : 'Обсуждения сообществ появятся здесь после подключения.'}
            </p>
          </section>
        ) : (
          <section className={styles.threadPlaceholder} aria-label="История сообщений">
            <span className={styles.placeholderIcon} aria-hidden="true">
              <ChatCategoryIcon name="ALL" />
            </span>
            <h2>Будьте на связи</h2>
            <p>
              Обсуждайте игры и договаривайтесь о встречах.
              <br />
              Выберите чат, чтобы начать общение.
            </p>
          </section>
        )}
      </section>
      <MainBottomNavigation active="chats" />
    </main>
  );
}
