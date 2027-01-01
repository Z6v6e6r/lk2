import { pilotPath, useWebSalePilot, type WebSalePilot } from './game-sales/useWebSalePilot.js';
import { WebSalePilotPage } from './game-sales/WebSalePilotPage.js';
import { clearHomeEvents, type HomeEventCache } from './home-event-cache.js';
import { RallyPage } from './RallyLoader.js';
import { QR_QUIET_ZONE_MODULES, qrCodePath, tryCreateQrCode } from './qr-code.js';
import { ProfileOnboarding } from './ProfileOnboarding.js';
import type { ProfileOnboarding as OnboardingStatus } from '@phub/api-sdk';
import { LegacyGameDiscoveryDetail } from './LegacyGameDiscovery.js';
import { watchOwnPadelLevel } from './profile-padel-level.js';
import { HomePushPrompt } from './HomePushPrompt.js';
import { MonthlyPurchasePanel } from './MonthlyPurchasePanel.js';
import { cancelGameAndRead } from './game-cancel-readback.js';
import type { NativeJoinRequest } from './native-game-join-attempt.js';
import { NativeGames } from './NativeGames.js';
import { NativeGameJoin } from './NativeGameJoin.js';
import { NativeSelfLeave } from './NativeSelfLeave.js';
import { NativeGameChat } from './NativeGameChat.js';
import { TournamentChatPage } from './TournamentChatPage.js';
import { communityChatsCacheKey } from './chats-ui/community-chats-cache.js';
import { threadPageCacheKey } from './chats-ui/thread-page-cache.js';
import { QuarterCreatePanel } from './QuarterCreatePanel.js';
import { GameDetailView, type GameDetailTab } from './GameDetailView.js';
import { handleGameDetailBack } from './game-detail-navigation.js';
import { normalizePhoneE164 } from '@phub/auth';
import { PrimaryButton } from '@phub/ui';
import { lazy, useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import type { ChangeEvent, FormEvent } from 'react';

import padlHubLogoUrl from './assets/padlhub-logo.svg';
import vkIconUrl from './assets/vk-auth.svg';
import yandexIconUrl from './assets/yandex-auth.svg';
import { connectChatRealtime } from './chat-realtime-client.js';
import type { ChatRealtimeConnectionState } from './chat-realtime-client.js';
import type { ChatRealtimeUiState, ChatUiError, PendingChatMessage } from './ChatsPage.js';
import { consumeCommunityInviteToken } from './community-invite-token.js';
import { CupSupportHandoffPage } from './CupSupportHandoffPage.js';
import { readCupSupportHandoffDraft } from './cup-support-staging-handoff.js';
import {
  clearGameChatNavigation,
  consumeGameChatNavigation,
  type GameChatNavigationHint,
} from './game-chat-navigation.js';
import {
  createCommunityRealtimeTransport,
  type CommunityRealtimeSocket,
} from './community-realtime-transport.js';
import {
  isIOSBrowser,
  preferredAuthEntryView,
  type AuthEntryView,
} from './browser-auth-context.js';
import type { HomeSectionEnvelope } from './HomeDashboardPage.js';
import type {
  AuthGateway,
  AuthenticatedSession,
  BookingPreferences,
  BookingPreferencesUpdateRequest,
  CommunityMembershipPage,
  ConversationMessage,
  ConversationNotificationPolicyUpdate,
  ConversationPage,
  ConversationSummary,
  MessagingMediaAsset,
  MessagingMediaUploadGrant,
  HomeBase,
  HomeBookingRecommendationPage,
  HomeDashboard,
  LocationDetail,
  LocationList,
  NotificationInboxPage,
  NotificationPreferencesUpdateRequest,
  NotificationPreferencesView,
  PlayerProfileView,
  PhoneChallenge,
  ProfilePrivacySettings,
  ProfilePrivacyUpdateRequest,
  ProfileFriendPage,
  ProfileFriendRequestSummary,
  ProfileFriendship,
  UserProfile,
  UserUpcomingBookings,
  VivaOAuthProvider,
  WebPushConfiguration,
} from './auth-gateway.js';
import { createMessagingCommandId } from './auth-gateway.js';
import {
  attachmentMediaType,
  normalizeAttachmentContentType,
  normalizeAttachmentFileName,
  sha256Hex,
  type ChatAttachmentDraft,
} from './chats-ui/chat-attachments.js';
import { prepareChatPhotoForUpload } from './chats-ui/chat-image-webp.js';
import type { ChatComposerSend } from './chats-ui/ChatComposer.js';
import {
  CHATS_UNREAD_REFRESH_INTERVAL_MS,
  setChatsUnreadCount,
  totalUnreadConversations,
} from './chats-unread.js';
import {
  disableWebPush,
  enableWebPush,
  getWebPushBrowserState,
  type WebPushBrowserState,
} from './web-push-client.js';
import {
  readPushAttribution,
  rememberAuthContinuation,
  safeCommunityReturnTo,
  takeAuthContinuation,
} from './push-opt-in.js';

const BookingsPage = lazy(() =>
  import('./BookingsPage.js').then((module) => ({ default: module.BookingsPage })),
);
const SupportPage = lazy(() =>
  import('./SupportPage.js').then((module) => ({ default: module.SupportPage })),
);
const ChatsPage = lazy(() =>
  import('./ChatsPage.js').then((module) => ({ default: module.ChatsPage })),
);
const CommunitiesPage = lazy(() =>
  import('./CommunitiesPage.js').then((module) => ({ default: module.CommunitiesPage })),
);
const CommunityReadOnlyPage = lazy(() =>
  import('./CommunityReadOnlyPage.js').then((module) => ({
    default: module.CommunityReadOnlyPage,
  })),
);
const CommunityDetailPage = lazy(() =>
  import('./CommunityDetailPage.js').then((module) => ({ default: module.CommunityDetailPage })),
);
const CommunityInvitePage = lazy(() =>
  import('./CommunityInvitePage.js').then((module) => ({ default: module.CommunityInvitePage })),
);
const GamesPage = lazy(() =>
  import('./GamesPage.js').then((module) => ({ default: module.GamesPage })),
);
const CreateGamePage = lazy(() =>
  import('./CreateGamePage.js').then((module) => ({ default: module.CreateGamePage })),
);
const GameCreateSchedulePage = lazy(() =>
  import('./GameCreateSchedulePage.js').then((module) => ({
    default: module.GameCreateSchedulePage,
  })),
);
const GiftCertificatesPage = lazy(() =>
  import('./GiftCertificatesPage.js').then((module) => ({ default: module.GiftCertificatesPage })),
);
const loadHomeDashboard = () => import('./HomeDashboardPage.js');
const HomeDashboardPage = lazy(() =>
  loadHomeDashboard().then((module) => ({ default: module.HomeDashboardPage })),
);
const LocationDetailPage = lazy(() =>
  import('./LocationDetailPage.js').then((module) => ({ default: module.LocationDetailPage })),
);
const LocationsPage = lazy(() =>
  import('./LocationsPage.js').then((module) => ({ default: module.LocationsPage })),
);
const NotificationsPage = lazy(() =>
  import('./NotificationsPage.js').then((module) => ({ default: module.NotificationsPage })),
);
const PushOptInPage = lazy(() =>
  import('./PushOptInPage.js').then((module) => ({ default: module.PushOptInPage })),
);
const SubscriptionsPage = lazy(() =>
  import('./SubscriptionsPage.js').then((module) => ({ default: module.SubscriptionsPage })),
);
const ProfilePage = lazy(() =>
  import('./ProfilePage.js').then((module) => ({ default: module.ProfilePage })),
);
const ProfileGamesPage = lazy(() =>
  import('./ProfileGamesPage.js').then((module) => ({ default: module.ProfileGamesPage })),
);
const ProfileLevelHistoryPage = lazy(() =>
  import('./ProfileLevelHistoryPage.js').then((module) => ({
    default: module.ProfileLevelHistoryPage,
  })),
);
const TrainingsPage = lazy(() =>
  import('./TrainingsPage.js').then((module) => ({ default: module.TrainingsPage })),
);
const TournamentDirectoryPage = lazy(() =>
  import('./TournamentDirectoryPage.js').then((module) => ({
    default: module.TournamentDirectoryPage,
  })),
);
const TournamentDetailPage = lazy(() =>
  import('./TournamentDetailPage.js').then((module) => ({ default: module.TournamentDetailPage })),
);

type View = 'restoring' | 'oauth' | 'phone' | 'otp' | 'home';
type BusyAction = 'start-viva' | 'request-code' | 'verify-code' | 'logout' | null;

type ProtectedRoute =
  | { readonly kind: 'home' }
  | { readonly kind: 'home-v2' }
  | { readonly kind: 'home-v3' }
  | { readonly kind: 'profile'; readonly userId?: string }
  | { readonly kind: 'profile-games' }
  | { readonly kind: 'profile-level-history' }
  | { readonly kind: 'bookings' }
  | {
      readonly kind: 'chats';
      readonly communityId?: string;
      readonly mode: 'list' | 'new' | 'thread';
      readonly conversationId?: string;
    }
  | { readonly kind: 'notifications' }
  | { readonly kind: 'push' }
  | { readonly kind: 'support'; readonly ticketId?: string }
  | { readonly kind: 'communities' }
  | { readonly kind: 'community'; readonly communityId: string }
  | { readonly kind: 'community-invite' }
  | { readonly kind: 'locations' }
  | { readonly kind: 'location'; readonly locationId: string }
  | { readonly kind: 'games' }
  | { readonly kind: 'game-create' }
  | { readonly kind: 'legacy-game'; readonly discoveryId: string }
  | { readonly kind: 'game'; readonly gameId: string }
  | { readonly kind: 'trainings' }
  | { readonly kind: 'tournaments' }
  | { readonly kind: 'tournament-chat'; readonly tournamentId: string }
  | { readonly kind: 'subscriptions'; readonly subscriptionId?: string }
  | { readonly kind: 'gift-certificates' }
  | { readonly kind: 'section'; readonly title: string }
  | { readonly kind: 'not-found' };

const visibleWorkInProgressSections = [
  ['/coaches', 'Индивидуальные тренировки'],
  ['/promotions', 'Акции'],
  ['/offers', 'Предложения'],
] as const;

function resolveProtectedRoute(pathname: string): ProtectedRoute {
  const normalizedPath = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
  if (normalizedPath === '/') return { kind: 'home' };
  if (normalizedPath === '/home-v2') return { kind: 'home-v2' };
  if (normalizedPath === '/home-v3') return { kind: 'home-v3' };
  if (normalizedPath === '/profile') return { kind: 'profile' };
  if (normalizedPath === '/profile/games') return { kind: 'profile-games' };
  if (normalizedPath === '/profile/level-history') return { kind: 'profile-level-history' };
  const profileMatch = normalizedPath.match(
    /^\/profile\/([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/i,
  );
  if (profileMatch?.[1]) return { kind: 'profile', userId: profileMatch[1] };
  if (normalizedPath === '/bookings') return { kind: 'bookings' };
  const tournamentChat =
    /^\/tournaments\/([a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12})\/chat$/.exec(
      normalizedPath,
    );
  if (tournamentChat?.[1]) return { kind: 'tournament-chat', tournamentId: tournamentChat[1] };
  if (normalizedPath === '/chats') return { kind: 'chats', mode: 'list' };
  if (normalizedPath === '/chats/new') return { kind: 'chats', mode: 'new' };
  const communityChat = normalizedPath.match(
    /^\/chats\/communities\/([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/i,
  );
  if (communityChat?.[1])
    return { kind: 'chats', mode: 'list', communityId: communityChat[1].toLowerCase() };
  const chatMatch = normalizedPath.match(
    /^\/chats\/([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/i,
  );
  if (chatMatch?.[1]) {
    return { kind: 'chats', mode: 'thread', conversationId: chatMatch[1] };
  }
  if (normalizedPath === '/notifications') return { kind: 'notifications' };
  if (normalizedPath === '/push') return { kind: 'push' };
  if (normalizedPath === '/support') return { kind: 'support' };
  const supportMatch = normalizedPath.match(
    /^\/support\/([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/i,
  );
  if (supportMatch?.[1]) return { kind: 'support', ticketId: supportMatch[1] };
  if (normalizedPath === '/communities') return { kind: 'communities' };
  if (normalizedPath === '/community-invite') return { kind: 'community-invite' };
  const communityMatch = normalizedPath.match(
    /^\/communities\/([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/i,
  );
  if (communityMatch?.[1]) return { kind: 'community', communityId: communityMatch[1] };
  if (normalizedPath === '/locations') return { kind: 'locations' };
  const locationMatch = normalizedPath.match(
    /^\/locations\/([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/i,
  );
  if (locationMatch?.[1]) return { kind: 'location', locationId: locationMatch[1] };
  if (normalizedPath === '/games') return { kind: 'games' };
  const discoveryMatch = /^\/games\/discovery\/([0-9a-f]{64})$/u.exec(normalizedPath);
  if (discoveryMatch?.[1]) return { kind: 'legacy-game', discoveryId: discoveryMatch[1] };
  if (normalizedPath === '/games/new') return { kind: 'game-create' };
  if (normalizedPath === '/trainings') return { kind: 'trainings' };
  if (normalizedPath === '/tournaments') return { kind: 'tournaments' };
  if (normalizedPath === '/subscriptions') return { kind: 'subscriptions' };
  const subscriptionMatch = normalizedPath.match(
    /^\/subscriptions\/([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/i,
  );
  if (subscriptionMatch?.[1])
    return { kind: 'subscriptions', subscriptionId: subscriptionMatch[1].toLowerCase() };
  if (normalizedPath === '/gift-certificates') return { kind: 'gift-certificates' };
  const gameMatch = normalizedPath.match(
    /^\/games\/([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/i,
  );
  if (gameMatch?.[1]) return { kind: 'game', gameId: gameMatch[1] };
  const section = visibleWorkInProgressSections.find(
    ([prefix]) => normalizedPath === prefix || normalizedPath.startsWith(`${prefix}/`),
  );
  if (section) return { kind: 'section', title: section[1] };
  return { kind: 'not-found' };
}

type BotAuthFlowStatus =
  'CREATED' | 'PRESENCE_VERIFIED' | 'APPROVED' | 'CONSUMED' | 'CANCELLED' | 'FAILED' | 'EXPIRED';

interface BotAuthFlow {
  readonly resendAt: number;
  readonly attemptId: string;
  readonly botUrl: string;
  readonly maxBotUrl?: string;
  readonly expiresAt: string;
  readonly status: BotAuthFlowStatus;
}

interface AuthState {
  readonly view: View;
  readonly busy: BusyAction;
  readonly phoneInput: string;
  readonly phoneE164: string | null;
  readonly code: string;
  readonly challenge: PhoneChallenge | null;
  readonly session: AuthenticatedSession | null;
  readonly error: string | null;
  readonly notice: string | null;
  readonly publicOfferAccepted: boolean;
  readonly personalDataPolicyAccepted: boolean;
}

type AuthAction =
  | {
      readonly type: 'restore-completed';
      readonly session: AuthenticatedSession | null;
      readonly entryView: AuthEntryView;
    }
  | { readonly type: 'restore-failed'; readonly message: string; readonly entryView: AuthEntryView }
  | { readonly type: 'oauth-view' }
  | { readonly type: 'phone-changed'; readonly value: string }
  | { readonly type: 'acceptance-toggled'; readonly acceptance: 'public-offer' | 'personal-data' }
  | { readonly type: 'code-changed'; readonly value: string }
  | { readonly type: 'oauth-started' }
  | { readonly type: 'request-started' }
  | {
      readonly type: 'request-completed';
      readonly phoneE164: string;
      readonly challenge: PhoneChallenge;
    }
  | { readonly type: 'operation-failed'; readonly message: string }
  | { readonly type: 'verify-started' }
  | { readonly type: 'verify-completed'; readonly session: AuthenticatedSession }
  | { readonly type: 'edit-phone' }
  | { readonly type: 'logout-started' }
  | { readonly type: 'logout-failed'; readonly message: string }
  | {
      readonly type: 'logout-completed';
      readonly entryView: AuthEntryView;
      readonly message?: string;
    };

const initialState: AuthState = {
  view: 'restoring',
  busy: null,
  phoneInput: '+7',
  phoneE164: null,
  code: '',
  challenge: null,
  session: null,
  error: null,
  notice: null,
  publicOfferAccepted: false,
  personalDataPolicyAccepted: false,
};

function reducer(state: AuthState, action: AuthAction): AuthState {
  switch (action.type) {
    case 'restore-completed':
      return action.session
        ? { ...state, view: 'home', session: action.session, error: null }
        : { ...state, view: action.entryView, session: null, error: null };
    case 'restore-failed':
      return { ...state, view: action.entryView, error: action.message };
    case 'oauth-view':
      return { ...state, view: 'oauth', busy: null, error: null, notice: null };
    case 'phone-changed':
      return { ...state, phoneInput: action.value, error: null };
    case 'acceptance-toggled':
      return action.acceptance === 'public-offer'
        ? { ...state, publicOfferAccepted: !state.publicOfferAccepted, error: null }
        : { ...state, personalDataPolicyAccepted: !state.personalDataPolicyAccepted, error: null };
    case 'code-changed':
      return { ...state, code: action.value, error: null };
    case 'oauth-started':
      return { ...state, busy: 'start-viva', error: null, notice: null };
    case 'request-started':
      return { ...state, busy: 'request-code', error: null, notice: null };
    case 'request-completed':
      return {
        ...state,
        view: 'otp',
        busy: null,
        phoneE164: action.phoneE164,
        challenge: action.challenge,
        code: '',
        error: null,
        notice: `Код отправлен на номер ${action.challenge.maskedPhone}`,
      };
    case 'operation-failed':
      return {
        ...state,
        busy: null,
        code: state.view === 'otp' ? '' : state.code,
        error: action.message,
      };
    case 'verify-started':
      return { ...state, busy: 'verify-code', error: null, notice: null };
    case 'verify-completed':
      return {
        ...state,
        view: 'home',
        busy: null,
        code: '',
        challenge: null,
        session: action.session,
        error: null,
        notice: null,
      };
    case 'edit-phone':
      return {
        ...state,
        view: 'phone',
        busy: null,
        code: '',
        challenge: null,
        phoneE164: null,
        error: null,
        notice: null,
      };
    case 'logout-started':
      return { ...state, busy: 'logout', error: null, notice: null };
    case 'logout-failed':
      return { ...state, busy: null, error: action.message, notice: null };
    case 'logout-completed':
      return {
        ...initialState,
        view: action.entryView,
        phoneInput: state.phoneInput,
        error: action.message ?? null,
        notice: action.message ? null : 'Вы вышли из аккаунта',
      };
  }
}

function errorCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null || !('code' in error)) return undefined;
  return typeof error.code === 'string' ? error.code : undefined;
}

function errorStatus(error: unknown): number | undefined {
  if (typeof error !== 'object' || error === null || !('status' in error)) return undefined;
  return typeof error.status === 'number' ? error.status : undefined;
}

type ChatOperation = 'list' | 'create' | 'history' | 'send' | 'read';

function chatUiError(error: unknown, operation: ChatOperation): ChatUiError {
  const code = errorCode(error);
  const status = errorStatus(error);
  if (status === 401 || code === 'AUTH_REQUIRED' || code === 'AUTH_TOKEN_INVALID') {
    return {
      kind: 'AUTH',
      message: 'Сессия завершилась. После входа безопасно откройте ссылку на чат ещё раз.',
    };
  }
  if (status === 403 || code === 'CONVERSATION_ACCESS_DENIED' || code === 'TENANT_ACCESS_DENIED') {
    return {
      kind: 'FORBIDDEN',
      message: 'Текущая учётная запись не является активным участником этого диалога.',
    };
  }
  if (
    code === 'FEATURE_UNAVAILABLE' ||
    code === 'MESSAGING_DISABLED' ||
    code === 'MESSAGING_HTTP_DISABLED' ||
    // A switched-off direct or contextual contour also answers 404; without these codes the client
    // would report a missing dialog and hide the real cause.
    code === 'DIRECT_MESSAGING_DISABLED' ||
    code === 'CONTEXTUAL_MESSAGING_DISABLED' ||
    (status === 404 && operation === 'list') ||
    status === 503
  ) {
    return {
      kind: 'FEATURE_UNAVAILABLE',
      message: 'Контур чатов ещё не включён для этой организации. Остальные разделы работают.',
    };
  }
  // A refused peer is terminal for this chat: the server will neither create nor deliver it, so the
  // generic "check your connection and retry" copy would only mislead the sender.
  if (code === 'CHAT_PARTICIPANT_UNREACHABLE' || code === 'CHAT_PARTICIPANT_CHAT_ACCESS_REQUIRED') {
    return {
      kind: 'PARTICIPANT_UNAVAILABLE',
      message:
        code === 'CHAT_PARTICIPANT_CHAT_ACCESS_REQUIRED'
          ? 'У игрока ещё не открыт доступ к личным чатам: он не увидит этот диалог.'
          : 'Игрок ещё не входил в ПадлхАБ: он не увидит диалог, пока не войдёт в приложение.',
    };
  }
  if (
    status === 404 ||
    code === 'CONVERSATION_NOT_FOUND' ||
    code === 'CHAT_PARTICIPANT_NOT_FOUND' ||
    code === 'USER_NOT_FOUND'
  ) {
    return {
      kind: 'NOT_FOUND',
      message:
        operation === 'create'
          ? 'Получатель недоступен для личного чата.'
          : 'Чат недоступен для этой учётной записи. Если список диалогов пуст, доступ к личным чатам ещё не открыт.',
    };
  }
  return {
    kind: 'RETRYABLE',
    message:
      operation === 'send'
        ? 'Сервер не подтвердил отправку. Повтор использует тот же идентификатор сообщения.'
        : operation === 'read'
          ? 'Не удалось подтвердить прочтение. История сообщений сохранена.'
          : 'Проверьте соединение и повторите запрос.',
  };
}

const PADLHUB_UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function mergeConversationMessages(
  current: readonly ConversationMessage[],
  incoming: readonly ConversationMessage[],
): readonly ConversationMessage[] {
  const bySequence = new Map(current.map((message) => [message.sequence, message]));
  for (const message of incoming) bySequence.set(message.sequence, message);
  return [...bySequence.values()].sort((left, right) => left.sequence - right.sequence);
}

const CHAT_ATTACHMENT_SCAN_POLL_MS = 1_500;
const CHAT_ATTACHMENT_SCAN_TIMEOUT_MS = 60_000;

/**
 * Attachment drafts and their notice stay bound to the conversation that
 * reserved them, so switching threads cannot leak a chip or an error into
 * another chat.
 */
interface ChatAttachmentUiState {
  readonly conversationId: string;
  readonly drafts: readonly ChatAttachmentDraft[];
  readonly notice: string | null;
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, milliseconds));
}

function chatAttachmentUploadErrorMessage(error: unknown): string {
  switch (errorCode(error)) {
    case 'MESSAGING_MEDIA_DISABLED':
    case 'FEATURE_UNAVAILABLE':
      return 'Вложения в чате пока недоступны.';
    case 'MESSAGING_MEDIA_REJECTED':
      return 'Файл не прошёл проверку безопасности и не был прикреплён.';
    case 'MESSAGING_MEDIA_EXPIRED':
    case 'MESSAGING_MEDIA_SCAN_TIMEOUT':
      return 'Время загрузки истекло. Прикрепите файл заново.';
    case 'MESSAGING_MEDIA_LIMIT_EXCEEDED':
      return 'Можно прикрепить не более 4 файлов.';
    default:
      return 'Не удалось загрузить файл. Проверьте связь и попробуйте ещё раз.';
  }
}

/**
 * `fetch` cannot report upload progress, so the raw bytes go to the signed
 * quarantine URL through a dedicated XMLHttpRequest with the grant headers
 * copied verbatim. The request stays abortable so leaving the conversation or
 * removing the chip cancels the transfer.
 */
function putChatAttachmentBytes(
  grant: MessagingMediaUploadGrant,
  file: File,
  onProgress: (progress: number) => void,
): { readonly promise: Promise<void>; readonly abort: () => void } {
  const request = new XMLHttpRequest();
  const promise = new Promise<void>((resolve, reject) => {
    request.open(grant.method, grant.url, true);
    for (const [name, value] of Object.entries(grant.requiredHeaders)) {
      request.setRequestHeader(name, value);
    }
    request.upload.addEventListener('progress', (event) => {
      if (!event.lengthComputable || event.total <= 0) return;
      onProgress(Math.min(100, Math.round((event.loaded / event.total) * 100)));
    });
    request.addEventListener('load', () => {
      if (request.status >= 200 && request.status < 300) {
        onProgress(100);
        resolve();
        return;
      }
      reject(new Error(`MESSAGING_MEDIA_UPLOAD_${request.status}`));
    });
    request.addEventListener('error', () => reject(new Error('MESSAGING_MEDIA_UPLOAD_FAILED')));
    request.addEventListener('abort', () => reject(new Error('MESSAGING_MEDIA_UPLOAD_ABORTED')));
    request.send(file);
  });
  return { promise, abort: () => request.abort() };
}

async function waitForChatAttachmentReady(
  gateway: AuthGateway,
  conversationId: string,
  mediaId: string,
  isActive: () => boolean,
): Promise<MessagingMediaAsset> {
  const deadline = Date.now() + CHAT_ATTACHMENT_SCAN_TIMEOUT_MS;
  for (;;) {
    const asset = await gateway.getConversationMedia(conversationId, mediaId);
    if (asset.state === 'READY') return asset;
    if (asset.state === 'REJECTED' || asset.state === 'EXPIRED' || asset.state === 'PURGED') {
      throw new Error(asset.rejectionCode ?? `MESSAGING_MEDIA_${asset.state}`);
    }
    if (!isActive()) throw new Error('MESSAGING_MEDIA_UPLOAD_ABORTED');
    if (Date.now() >= deadline) throw new Error('MESSAGING_MEDIA_SCAN_TIMEOUT');
    await delay(CHAT_ATTACHMENT_SCAN_POLL_MS);
  }
}

function userMessage(
  error: unknown,
  operation: 'restore' | 'request' | 'verify' | 'oauth' | 'logout' | 'bot',
): string {
  switch (errorCode(error)) {
    case 'PHONE_INVALID':
    case 'AUTH_PHONE_INVALID':
      return 'Проверьте номер телефона.';
    case 'OTP_INVALID':
    case 'AUTH_CODE_INVALID':
      return 'Код не подошёл. Попробуйте ещё раз.';
    case 'OTP_EXPIRED':
    case 'AUTH_CODE_EXPIRED':
      return 'Срок действия кода истёк. Получите новый код.';
    case 'OTP_ATTEMPTS_EXHAUSTED':
      return 'Слишком много попыток. Получите новый код.';
    case 'RATE_LIMIT_EXCEEDED':
    case 'AUTH_RATE_LIMITED':
      return 'Слишком много запросов. Подождите немного и попробуйте снова.';
    case 'AUTH_REQUIRED':
    case 'AUTH_TOKEN_INVALID':
      return 'Сессия завершилась. Войдите ещё раз.';
    case 'AUTH_PROVIDER_UNAVAILABLE':
      return operation === 'bot'
        ? 'Вход через бота сейчас недоступен. Попробуйте позже.'
        : 'Сервис входа сейчас недоступен. Попробуйте позже.';
    case 'LEGAL_ACCEPTANCE_REQUIRED':
      return 'Подтвердите публичную оферту и обработку персональных данных.';
  }

  if (operation === 'restore') {
    return 'Не удалось проверить сессию. Войдите по номеру телефона.';
  }
  if (operation === 'logout') {
    return 'Не удалось выйти: сессия осталась активной. Проверьте связь и повторите.';
  }
  if (operation === 'oauth') {
    return 'Не удалось открыть страницу входа. Попробуйте ещё раз.';
  }
  if (operation === 'bot') {
    return 'Не удалось начать вход через бота. Проверьте связь и попробуйте ещё раз.';
  }
  return operation === 'request'
    ? 'Не удалось отправить код. Проверьте связь и попробуйте снова.'
    : 'Не удалось войти. Проверьте связь и попробуйте снова.';
}

function Brand(): React.JSX.Element {
  return <img className="brand" src={padlHubLogoUrl} alt="ПадлхАБ" />;
}

function CommunityRuntimeUnavailablePage(): React.JSX.Element {
  return (
    <main className="community-runtime-unavailable">
      <header className="community-runtime-unavailable__header">
        <a href="/" aria-label="Вернуться на главную">
          ←
        </a>
        <h1>Сообщества временно недоступны</h1>
      </header>
      <section className="community-runtime-unavailable__content">
        <p role="status">
          Сервис сообществ ещё не подключён для этой организации. Попробуйте позднее.
        </p>
      </section>
    </main>
  );
}

function BusyStatus({ action }: { readonly action: BusyAction }): React.JSX.Element {
  const message =
    action === 'start-viva'
      ? 'Открываем страницу входа…'
      : action === 'request-code'
        ? 'Отправляем код…'
        : action === 'verify-code'
          ? 'Проверяем код…'
          : action === 'logout'
            ? 'Завершаем сессию…'
            : '';
  return (
    <p className="sr-only" role="status" aria-live="polite">
      {message}
    </p>
  );
}

function VivaProviderIcon({
  provider,
}: {
  readonly provider: VivaOAuthProvider;
}): React.JSX.Element {
  return provider === 'vkid' ? (
    <img className="viva-provider-icon" src={vkIconUrl} alt="" aria-hidden="true" />
  ) : (
    <img
      className="viva-provider-icon viva-provider-icon--yandex"
      src={yandexIconUrl}
      alt=""
      aria-hidden="true"
    />
  );
}

function botAuthStatusMessage(status: BotAuthFlowStatus): string {
  switch (status) {
    case 'CREATED':
      return 'Проверьте Telegram и MAX. Код придёт во все привязанные к номеру чаты с ботом.';
    case 'PRESENCE_VERIFIED':
      return 'Подтвердите свой номер телефона в боте.';
    case 'APPROVED':
      return 'Телефон подтверждён. Введите код или вернитесь в ЛК по кнопке в сообщении.';
    case 'CONSUMED':
      return 'Вход уже завершён. Если страница не открылась, начните заново.';
    case 'CANCELLED':
      return 'Вход отменён. Можно начать заново.';
    case 'FAILED':
      return 'Не удалось подтвердить вход. Начните заново.';
    case 'EXPIRED':
      return 'Время входа истекло. Начните заново.';
  }
}

function BotLoginQr({ url }: { readonly url: string }) {
  const qr = useMemo(() => tryCreateQrCode(url), [url]);
  if (!qr) return null;
  const size = qr.size + 2 * QR_QUIET_ZONE_MODULES;
  return (
    <details className="bot-login-qr">
      <summary>Открыть бота на телефоне по QR-коду</summary>
      <svg
        role="img"
        aria-label="QR-код для перехода в бота"
        width="196"
        height="196"
        viewBox={`0 0 ${size} ${size}`}
        shapeRendering="crispEdges"
      >
        <rect width={size} height={size} fill="white" />
        <path d={qrCodePath(qr)} fill="#1f1e20" />
      </svg>
      <p>Отсканируйте код камерой телефона. Не пересылайте его другим людям.</p>
    </details>
  );
}

export interface AppProps {
  readonly salePilot?: WebSalePilot;
  readonly botReturn?: { readonly attemptId: string; readonly returnToken: string } | null;
  readonly clientPlatform?: 'web' | 'android';
  /** @deprecated Viva OAuth Android login is retired; Android always uses phone login. */
  readonly androidYandexLogin?: boolean;
  readonly gateway: AuthGateway;
  readonly tenantKey: string;
  readonly realtimeBaseUrl?: string;
  readonly realtimeUrl?: string;
  readonly devicePush?: {
    readonly enabled: boolean;
    readonly state: WebPushBrowserState;
    readonly busy: boolean;
    readonly error?: string;
    readonly enable: () => void;
    readonly disable: () => void;
  };
}

const HOME_REFRESH_INTERVAL_MS = 30_000;
const NOTIFICATIONS_REFRESH_INTERVAL_MS = 15_000;
const CHATS_REFRESH_INTERVAL_MS = 5_000;
const CHAT_GAP_PAGE_LIMIT = 20;
const CHAT_HISTORY_PAGE_SIZE = 100;
const HOME_INITIAL_RETRY_DELAYS_MS = [
  400, 1_000, 2_000, 5_000, 10_000, 20_000, 30_000, 30_000, 30_000,
] as const;

function NativeCreatedGame({
  gateway,
  gameId,
  scope,
  publicGameOrigin,
}: {
  gateway: AuthGateway;
  gameId: string;
  scope: { tenantId: string; userId: string };
  publicGameOrigin?: string;
}) {
  const [detailTab, setDetailTab] = useState<GameDetailTab>('GAME');
  const joinGateway = useMemo(
    () => ({
      principal: () => gateway.quarterCreatePrincipal?.() ?? null,
      getGame: gateway.getGame,
      getHomeDashboard: gateway.getHomeDashboard,
      request: (request: NativeJoinRequest) => {
        if (!gateway.nativeGameJoin) return Promise.reject(new Error('NATIVE_JOIN_UNAVAILABLE'));
        return gateway.nativeGameJoin(request);
      },
    }),
    [gateway],
  );
  const leaveGateway = useMemo(
    () => ({
      leaveGame: gateway.leaveGame,
      ...(gateway.getManagedLeaveOperation
        ? { getManagedLeaveOperation: gateway.getManagedLeaveOperation }
        : {}),
      ...(gateway.reconcileManagedLeaveOperation
        ? { reconcileManagedLeaveOperation: gateway.reconcileManagedLeaveOperation }
        : {}),
      principal: () => gateway.quarterCreatePrincipal?.() ?? null,
    }),
    [gateway],
  );
  const [game, setGame] = useState<Awaited<ReturnType<AuthGateway['getGame']>> | null>(null);
  const adoptGame = useCallback(
    (next: Awaited<ReturnType<AuthGateway['getGame']>>) => {
      if (next.id !== gameId || !Number.isSafeInteger(next.revision)) return;
      setGame((previous) =>
        previous &&
        (next.revision < previous.revision ||
          (previous.displayState === 'CANCELLED' && next.displayState !== 'CANCELLED'))
          ? previous
          : next,
      );
    },
    [gameId],
  );
  const [failed, setFailed] = useState(false);
  const [notice, setNotice] = useState(''),
    [busy, setBusy] = useState(false);
  const active = useRef(false),
    inFlight = useRef(false),
    cancellationAttempted = useRef(false);
  useEffect(() => {
    let retired = false;
    active.current = true;
    const principal = gateway.quarterCreatePrincipal?.();
    void gateway.getGame(gameId).then(
      (v) => {
        if (
          !retired &&
          active.current &&
          principal &&
          gateway.quarterCreatePrincipal?.() === principal
        )
          adoptGame(v);
      },
      () => {
        if (!retired && active.current) setFailed(true);
      },
    );
    return () => {
      retired = true;
      active.current = false;
    };
  }, [gateway, gameId, adoptGame]);
  async function run(cancel: boolean) {
    const principal = gateway.gameCancelPrincipal?.();
    if (!principal || inFlight.current || !active.current) return;
    if (
      cancel &&
      (!game ||
        game.viewerRelation !== 'ORGANIZER' ||
        !game.allowedActions.includes('CANCEL') ||
        !window.confirm('Отменить игру для всех участников?'))
    )
      return;
    const current = () => active.current && gateway.gameCancelPrincipal?.() === principal;
    if (!current()) return;
    inFlight.current = true;
    setBusy(true);
    try {
      if (cancel) cancellationAttempted.current = true;
      const observed = cancel
        ? await cancelGameAndRead({
            gameId,
            cancel: gateway.cancelGame,
            read: gateway.getGame,
            isCurrent: current,
          })
        : await gateway.getGame(gameId);
      if (!current()) return;
      if (observed?.id === gameId) {
        adoptGame(observed);
        setFailed(false);
      }
      setNotice(
        observed?.id === gameId && observed.displayState === 'CANCELLED'
          ? 'Игра отменена.'
          : cancellationAttempted.current
            ? 'Отмена пока не подтверждена. Обновите статус позже.'
            : 'Статус игры обновлён.',
      );
    } catch {
      if (current()) setNotice('Статус временно недоступен. Повторите обновление.');
    } finally {
      inFlight.current = false;
      if (current()) setBusy(false);
    }
  }
  return (
    <main className="games-page games-page--detail">
      <header className="games-header">
        <a className="games-back" href="/" aria-label="Назад" onClick={handleGameDetailBack}>
          <span aria-hidden="true">←</span>Назад
        </a>
        <div>
          <h1>Детали матча</h1>
        </div>
      </header>
      <button
        className="game-detail-secondary"
        type="button"
        disabled={busy}
        onClick={() => void run(false)}
      >
        Обновить статус игры
      </button>
      {game ? (
        <>
          <GameDetailView
            game={game}
            activeTab={detailTab}
            onTabChange={setDetailTab}
            busy={busy}
            viewerUserId={scope.userId}
            readOnly
            publicGameOrigin={publicGameOrigin ?? null}
            onAction={() => {
              throw new Error('NATIVE_GAME_ACTION_REQUIRES_CONTROLLER');
            }}
            onChatOpen={() => {
              throw new Error('NATIVE_GAME_CHAT_REQUIRES_CONTROLLER');
            }}
            onSubmit={() => Promise.reject(new Error('NATIVE_GAME_RESULT_UNAVAILABLE'))}
          />
          {/* Keep command owners mounted across tabs: pending attempts retain their lifetime/key. */}
          <section
            className="game-detail-native-actions game-detail-card"
            aria-label="Действия игры"
            hidden={detailTab !== 'GAME'}
          >
            {game.viewerRelation === 'ORGANIZER' && game.allowedActions.includes('CANCEL') && (
              <button
                className="game-detail-secondary"
                type="button"
                disabled={busy}
                onClick={() => void run(true)}
              >
                Отменить игру
              </button>
            )}
            <NativeGameJoin
              key={`join:${game.id}`}
              game={game}
              gateway={joinGateway}
              scope={scope}
              onCanonicalGame={adoptGame}
            />
            <NativeSelfLeave
              key={`${game.id}:${game.viewerRelation}`}
              game={game}
              gateway={leaveGateway}
              scope={scope}
            />
            <NativeGameChat
              key={game.id}
              game={game}
              principal={() => gateway.quarterCreatePrincipal?.() ?? null}
              open={(id) => gateway.getOrCreateGameConversation(id)}
            />
          </section>
        </>
      ) : (
        <p role="status">{failed ? 'Игра пока недоступна.' : 'Загружаем игру…'}</p>
      )}
      {notice && <p role="status">{notice}</p>}
    </main>
  );
}

export function App({
  salePilot,
  clientPlatform = 'web',
  botReturn,
  gateway,
  tenantKey,
  realtimeBaseUrl,
  realtimeUrl,
  devicePush,
}: AppProps): React.JSX.Element {
  const [auth, dispatch] = useReducer(reducer, initialState);
  const [completed, setCompleted] = useState<{
    session: AuthenticatedSession;
    status: OnboardingStatus & { editedAvatar?: string };
    gateway: AuthGateway;
  } | null>(null);
  const completeOnboarding = useCallback(
    (status: OnboardingStatus) => {
      if (auth.session) setCompleted({ session: auth.session, status, gateway });
    },
    [auth.session, gateway],
  );
  const checked =
    completed && completed.session === auth.session && completed.gateway === gateway
      ? completed.status
      : null;
  const support =
    typeof window !== 'undefined' &&
    resolveProtectedRoute(window.location.pathname).kind === 'support';
  const onboarding =
    auth.session?.context.runtimeCapabilities?.profileOnboarding === true &&
    !checked &&
    !support &&
    !(import.meta.env.DEV && import.meta.env.VITE_LK2_REAL_ACCOUNT === '1')
      ? gateway.onboarding
      : undefined;
  // Do not start destination effects (including chat creation) before the server admits this session.
  const state: AuthState = onboarding ? { ...auth, session: null, view: 'restoring' } : auth;

  const communityRealtimeTransport = useMemo(() => {
    if (!realtimeUrl || typeof WebSocket === 'undefined') return undefined;
    return createCommunityRealtimeTransport({
      url: realtimeUrl,
      issueTicket: gateway.issueRealtimeTicket,
      createSocket: (url) => new WebSocket(url) as unknown as CommunityRealtimeSocket,
    });
  }, [gateway, realtimeUrl]);
  // Stable identity: the Chats screen keys the station-support loaders on this object, so a new
  // object on every parent render would re-issue provider reads on the five-second chat tick.
  const stationSupportSource = useMemo(
    () => ({
      loadStations: () => gateway.listStationSupportStations(),
      loadDialogs: () => gateway.listStationSupportDialogs(),
      loadMessages: (dialogId: string, before?: string) =>
        gateway.listStationSupportMessages(dialogId, before),
      sendMessage: (command: {
        readonly text: string;
        readonly clientMessageId: string;
        readonly stationId?: string;
        readonly dialogId?: string;
        readonly attachmentIds?: readonly string[];
      }) => gateway.sendStationSupportMessage(command),
      uploadAttachment: (input: {
        readonly fileName: string;
        readonly contentType: string;
        readonly data: string;
      }) => gateway.uploadStationSupportAttachment(input),
      loadAttachment: (attachmentId: string) => gateway.loadStationSupportAttachment(attachmentId),
      createMessageId: () => createMessagingCommandId(),
    }),
    [gateway],
  );
  /**
   * The Сообщества tab reads the same member directory the profile shows, so its loaders share the
   * stable-identity rule above: a new object per render would re-issue the read on every chat tick.
   * A runtime that publishes the directory without the read-only chat projection keeps the rows and
   * leaves the thread to its "not connected" state.
   */
  const communityDirectoryAvailable =
    state.session !== null &&
    state.busy !== 'logout' &&
    state.session.context.runtimeCapabilities?.communityDirectory !== false;
  const communityChatReadAvailable =
    state.session !== null && state.session.context.runtimeCapabilities?.communityReadChat === true;
  // A canonical directory never has legacy thread pages. Only its explicit chat
  // links can be resolved through the shared owner.
  const scopedCommunityChats =
    communityChatReadAvailable &&
    state.session?.context.runtimeCapabilities?.communityCanonical === true;
  const communityChatsSource = useMemo(() => {
    const principal = gateway.stationMessagePrincipal?.();
    const current = () => Boolean(principal && gateway.stationMessagePrincipal?.() === principal);
    const read = async <T,>(load: () => Promise<T>): Promise<T> => {
      if (clientPlatform === 'android' && !current()) throw new Error('AUTH_PRINCIPAL_CHANGED');
      const result = await load();
      if (clientPlatform === 'android' && !current()) throw new Error('AUTH_PRINCIPAL_CHANGED');
      return result;
    };
    return communityDirectoryAvailable
      ? {
          ...((clientPlatform === 'web' || clientPlatform === 'android') &&
          gateway.sendStationCommunityMessage &&
          gateway.getStationCommunityMessageRequest
            ? {
                custodyScope: JSON.stringify([tenantKey, state.session?.context.user.id]),
                ...(clientPlatform === 'android'
                  ? { custodyStorage: 'native-local' as const, isCurrent: current }
                  : {}),
                sendMessage: gateway.sendStationCommunityMessage,
                getMessageRequest: gateway.getStationCommunityMessageRequest,
              }
            : {}),
          ...((clientPlatform === 'web' || clientPlatform === 'android') &&
          communityChatReadAvailable &&
          gateway.listStationStreamSummaries &&
          gateway.getStationCommunityStream &&
          gateway.requestStationCommunityRead &&
          gateway.getStationCommunityReadRequest &&
          principal
            ? {
                stream: {
                  ...(clientPlatform === 'android' ? { readStorage: 'native-local' as const } : {}),
                  scope: JSON.stringify([tenantKey, state.session?.context.user.id]),
                  principal,
                  isCurrent: current,
                  summaries: gateway.listStationStreamSummaries,
                  page: gateway.getStationCommunityStream,
                  read: gateway.requestStationCommunityRead,
                  status: gateway.getStationCommunityReadRequest,
                },
              }
            : {}),
          scopedCommunityChats,
          loadCommunities: (cursor?: string) => read(() => gateway.listMyCommunities(cursor, 50)),
          ...(communityChatReadAvailable && !scopedCommunityChats
            ? {
                loadMessages: (communityId: string, cursor?: string) =>
                  read(() => gateway.listCommunityReadExperienceChat(communityId, cursor)),
              }
            : {}),
        }
      : null;
  }, [
    gateway,
    communityDirectoryAvailable,
    communityChatReadAvailable,
    scopedCommunityChats,
    clientPlatform,
    tenantKey,
    state.session?.context.user.id,
  ]);
  const [communityInviteToken] = useState(() =>
    typeof window === 'undefined'
      ? null
      : consumeCommunityInviteToken(window.location, window.history),
  );
  const browserNavigator = typeof navigator === 'undefined' ? undefined : navigator;
  const iosBrowser = isIOSBrowser(browserNavigator);
  const localPreview = import.meta.env.DEV && import.meta.env.VITE_LK2_LOCAL_PREVIEW === '1';
  const realAccountPreview = import.meta.env.DEV && import.meta.env.VITE_LK2_REAL_ACCOUNT === '1';
  const iosWeb = clientPlatform === 'web' && iosBrowser;
  const entryView =
    // A community invitation is a transient bearer fragment. Keep it in this tab across SMS sign-in.
    localPreview || realAccountPreview || communityInviteToken
      ? 'phone'
      : clientPlatform === 'android'
        ? 'phone'
        : preferredAuthEntryView(browserNavigator);
  const [currentTime, setCurrentTime] = useState(() => Date.now());
  const [botAuthFlow, setBotAuthFlow] = useState<BotAuthFlow | null>(null);
  const [botAuthError, setBotAuthError] = useState<string | null>(null);
  const [botAuthCompletionCode, setBotAuthCompletionCode] = useState('');
  const [botLoginOpen, setBotLoginOpen] = useState(false);
  const [botBusy, setBotBusy] = useState<'start' | 'complete' | 'cancel' | null>(null);
  const botPhoneInput = useRef<HTMLInputElement>(null);
  const botCodeInput = useRef<HTMLInputElement>(null);
  const botAuthCompletingRef = useRef(false);
  const [homeBase, setHomeBase] = useState<HomeBase | null>(null);
  const [homeError, setHomeError] = useState<string | null>(null);
  const [homeReloadToken, setHomeReloadToken] = useState(0);
  const [homeViewer, setHomeViewer] = useState<HomeSectionEnvelope<UserProfile> | null>(null);
  const [homeViewerReloadToken, setHomeViewerReloadToken] = useState(0);
  const [homeUpcoming, setHomeUpcoming] =
    useState<HomeSectionEnvelope<UserUpcomingBookings> | null>(null);
  const [homeUpcomingRequested, setHomeUpcomingRequested] = useState(false);
  const [homeUpcomingReloadToken, setHomeUpcomingReloadToken] = useState(0);
  const [locations, setLocations] = useState<LocationList | null>(null);
  const [locationDetail, setLocationDetail] = useState<LocationDetail | null>(null);
  const [locationsError, setLocationsError] = useState<string | null>(null);
  const [userProfile, setUserProfile] = useState<PlayerProfileView | null>(null);
  const [profileError, setProfileError] = useState<string | null>(null);
  const profileSettingsPending = useRef(new Map<string, object>());
  const profileSettingsAlive = useRef(false);
  useEffect(() => {
    profileSettingsAlive.current = true;
    return () => {
      profileSettingsAlive.current = false;
    };
  }, []);

  const [profilePrivacy, setProfilePrivacy] = useState<ProfilePrivacySettings | null>(null);
  const [profilePrivacyBusy, setProfilePrivacyBusy] = useState(false);
  const [profilePrivacyError, setProfilePrivacyError] = useState<string | null>(null);
  const [profilePrivacyNotice, setProfilePrivacyNotice] = useState<string | null>(null);
  const [bookingPreferences, setBookingPreferences] = useState<BookingPreferences | null>(null);
  const [homeBookingPreferencesResolved, setHomeBookingPreferencesResolved] = useState(false);
  const [homeRead, setHomeRead] = useState<{
    session: AuthenticatedSession;
    gateway: AuthGateway;
    limit: number;
    cache: HomeEventCache | null;
    preview: Promise<HomeBookingRecommendationPage | null>;
    initial: Promise<HomeBookingRecommendationPage | null>;
  } | null>(null);
  const [bookingPreferencesBusy, setBookingPreferencesBusy] = useState(false);
  const [bookingPreferencesError, setBookingPreferencesError] = useState<string | null>(null);
  const [bookingPreferencesNotice, setBookingPreferencesNotice] = useState<string | null>(null);
  const settingsScope =
    gateway.quarterCreatePrincipal?.() ?? state.session?.context.user.id ?? state.view;
  useEffect(() => {
    profileSettingsPending.current.clear();
    setProfilePrivacyBusy(false);
    setBookingPreferencesBusy(false);
    setProfilePrivacyNotice(null);
    setBookingPreferencesNotice(null);
    setProfilePrivacyError(null);
    setBookingPreferencesError(null);
  }, [settingsScope]);

  const [bookingPreferenceStations, setBookingPreferenceStations] = useState<
    readonly { readonly id: string; readonly name: string }[]
  >([]);
  const [profileCommunities, setProfileCommunities] = useState<CommunityMembershipPage | null>(
    null,
  );
  const [profileCommunitiesError, setProfileCommunitiesError] = useState<string | null>(null);
  const [profileSubscriptions, setProfileSubscriptions] = useState<
    HomeDashboard['subscriptions'] | null
  >(null);
  const [profileSubscriptionsUnavailable, setProfileSubscriptionsUnavailable] = useState(false);
  const [profileFriends, setProfileFriends] = useState<ProfileFriendPage | null>(null);
  const [profileFriendship, setProfileFriendship] = useState<ProfileFriendship | null>(null);
  const [profileFriendsBusy, setProfileFriendsBusy] = useState(false);
  const [profileFriendsError, setProfileFriendsError] = useState<string | null>(null);
  const [upcomingBookings, setUpcomingBookings] = useState<UserUpcomingBookings | null>(null);
  const [bookingsFailed, setBookingsFailed] = useState(false);
  const [conversations, setConversations] = useState<ConversationPage | null>(null);
  const [conversationMessages, setConversationMessages] = useState<readonly ConversationMessage[]>(
    [],
  );
  const [chatsError, setChatsError] = useState<ChatUiError | null>(null);
  const [chatsBusy, setChatsBusy] = useState<'create' | 'send' | 'refresh' | 'load-earlier' | null>(
    null,
  );
  const [chatPolicyBusyId, setChatPolicyBusyId] = useState<string | null>(null);
  const [chatsReloadToken, setChatsReloadToken] = useState(0);
  const [loadedRealtimeConversationId, setLoadedRealtimeConversationId] = useState<string | null>(
    null,
  );
  const [pendingChatMessage, setPendingChatMessage] = useState<
    (PendingChatMessage & { readonly conversationId: string }) | null
  >(null);
  const [chatAttachmentState, setChatAttachmentState] = useState<ChatAttachmentUiState | null>(
    null,
  );
  const [chatRealtimeState, setChatRealtimeState] = useState<ChatRealtimeUiState | null>(null);
  const [hasEarlierChatMessages, setHasEarlierChatMessages] = useState(false);
  const [notifications, setNotifications] = useState<NotificationInboxPage | null>(null);
  // Conversation summaries give a grouped chat row its real name and last-message preview; the
  // notifications feed itself stays the single source for what is unread.
  const [notificationConversations, setNotificationConversations] = useState<
    readonly ConversationSummary[]
  >([]);
  const [webPushConfiguration, setWebPushConfiguration] = useState<WebPushConfiguration | null>(
    null,
  );
  const [webPushBrowserState, setWebPushBrowserState] =
    useState<WebPushBrowserState>('unsupported');
  const [notificationsError, setNotificationsError] = useState<string | null>(null);
  const [notificationsBusy, setNotificationsBusy] = useState(false);
  const [notificationsInboxUnavailable, setNotificationsInboxUnavailable] = useState(false);
  const [notificationPreferences, setNotificationPreferences] =
    useState<NotificationPreferencesView | null>(null);
  const [notificationPreferencesBusy, setNotificationPreferencesBusy] = useState(false);
  const [notificationPreferencesError, setNotificationPreferencesError] = useState<string | null>(
    null,
  );
  const [friendRequests, setFriendRequests] = useState<readonly ProfileFriendRequestSummary[]>([]);
  const [friendRequestsError, setFriendRequestsError] = useState<string | null>(null);
  const [outgoingFriendRequests, setOutgoingFriendRequests] = useState<
    readonly ProfileFriendRequestSummary[]
  >([]);
  const [friendRequestBusyId, setFriendRequestBusyId] = useState<string | null>(null);
  const [, refreshLocation] = useReducer((revision: number) => revision + 1, 0);
  const chatNavigationEpoch = useRef(0);
  useEffect(() => {
    const handlePopState = (): void => {
      chatNavigationEpoch.current += 1;
      setChatsBusy((current) => (current === 'create' ? null : current));
      setChatsError(null);
      refreshLocation();
    };
    window.addEventListener('popstate', handlePopState);
    return () => {
      chatNavigationEpoch.current += 1;
      window.removeEventListener('popstate', handlePopState);
    };
  }, []);
  const requestedRoute = resolveProtectedRoute(
    typeof window === 'undefined' ? '/' : window.location.pathname,
  );
  // The first native increment exposes canonical API screens. Browser-only provider, payment
  // and upload routes stay unavailable until their native handoff contracts are implemented.
  const nativeSections = new Set([
    'subscriptions',
    'games',
    'trainings',
    'tournaments',
    'home',
    'home-v2',
    'home-v3',
    'game-create',
    'game',
    'legacy-game',
    'profile',
    'profile-games',
    'profile-level-history',
    'support',
    'bookings',
    'notifications',
    'chats',
    'locations',
    'location',
    'tournament-chat',
  ]);
  const protectedRoute: ProtectedRoute =
    clientPlatform === 'android' && !nativeSections.has(requestedRoute.kind)
      ? { kind: 'section', title: 'Раздел появится в следующей версии приложения' }
      : requestedRoute;
  const publicGiftRoute =
    clientPlatform === 'web' &&
    typeof window !== 'undefined' &&
    window.location.pathname.replace(/\/+$/, '') === '/giftcard';
  const requestedProfileUserId =
    protectedRoute.kind === 'profile' ? protectedRoute.userId : undefined;
  const requestedLocationId =
    protectedRoute.kind === 'location' ? protectedRoute.locationId : undefined;
  const requestedConversationId =
    protectedRoute.kind === 'chats' ? protectedRoute.conversationId : undefined;
  const requestedChatRecipientId =
    protectedRoute.kind === 'chats' &&
    protectedRoute.mode === 'new' &&
    typeof window !== 'undefined'
      ? new URLSearchParams(window.location.search).get('recipientUserId')?.trim()
      : undefined;
  const validChatRecipientId =
    requestedChatRecipientId && PADLHUB_UUID_PATTERN.test(requestedChatRecipientId)
      ? requestedChatRecipientId
      : undefined;
  // The profile's "Открыть чат" action carries `open=1` and asks this screen to run the create
  // command on arrival instead of asking the person to confirm a second time.
  const chatRecipientAutoOpen =
    validChatRecipientId !== undefined &&
    protectedRoute.kind === 'chats' &&
    protectedRoute.mode === 'new' &&
    typeof window !== 'undefined' &&
    new URLSearchParams(window.location.search).get('open') === '1';
  const pushReturnTo =
    protectedRoute.kind === 'push' && typeof window !== 'undefined'
      ? safeCommunityReturnTo(new URLSearchParams(window.location.search).get('returnTo'))
      : null;
  const pushAttribution =
    protectedRoute.kind === 'push' && typeof window !== 'undefined'
      ? readPushAttribution(window.location.search)
      : {};
  const isHomeRoute =
    protectedRoute.kind === 'home' ||
    protectedRoute.kind === 'home-v2' ||
    protectedRoute.kind === 'home-v3';
  const session = state.session;
  const salePath = pilotPath(typeof window === 'undefined' ? '' : window.location.pathname);
  const sales = useWebSalePilot(
    clientPlatform === 'web' && (isHomeRoute || salePath) ? salePilot : undefined,
    state.view === 'home' && state.busy !== 'logout' ? session : null,
    salePath ?? '/',
    navigateToNotificationTarget,
  );
  const viewerId = session?.context.user.id;
  const pushScope = JSON.stringify([tenantKey, viewerId]);
  const ownPadelLevelRoute =
    state.view === 'home' && viewerId && gateway.getOwnPlayerLevel
      ? isHomeRoute
        ? 'home'
        : protectedRoute.kind === 'profile' && (requestedProfileUserId ?? viewerId) === viewerId
          ? 'profile'
          : null
      : null;
  const [profileLevelReload, setProfileLevelReload] = useState(0);
  const [confirmedPlayerSession, setConfirmedPlayerSession] = useState<AuthenticatedSession | null>(
    null,
  );
  const ownPadelLevelReload =
    ownPadelLevelRoute === 'home' ? homeViewerReloadToken : profileLevelReload;
  const [ownPadelLevelRead, setOwnPadelLevelRead] = useState<{
    readonly gateway: AuthGateway;
    readonly session: AuthenticatedSession;
    readonly route: 'home' | 'profile';
    readonly reload: number;
    readonly level: UserProfile['level'] | null;
    readonly pending: boolean;
  } | null>(null);
  const currentLevelRead =
    ownPadelLevelRead?.gateway === gateway &&
    ownPadelLevelRead.session === session &&
    ownPadelLevelRead.route === ownPadelLevelRoute &&
    ownPadelLevelRead.reload === ownPadelLevelReload
      ? ownPadelLevelRead
      : null;
  const ownPadelLevel = currentLevelRead?.level ?? null;
  useEffect(() => {
    if (!session || !viewerId || !ownPadelLevelRoute || !gateway.getOwnPlayerLevel) return;
    const readLevel = gateway.getOwnPlayerLevel.bind(gateway);
    return watchOwnPadelLevel(
      () => readLevel('PADEL'),
      viewerId,
      (level, pending) =>
        setOwnPadelLevelRead({
          gateway,
          session,
          route: ownPadelLevelRoute,
          reload: ownPadelLevelReload,
          level,
          pending,
        }),
    );
  }, [gateway, session, viewerId, ownPadelLevelRoute, ownPadelLevelReload]);

  // A stale proof may have been revoked while the session stayed open. Pending
  // also means a delayed CUP snapshot, so ask the server before offering SMS.
  useEffect(() => {
    if (
      !checked ||
      !session ||
      !gateway.onboarding ||
      !currentLevelRead?.pending ||
      session.context.runtimeCapabilities?.playerIdentityLink !== true ||
      /\d{4}$/.test(session.context.user.phoneMasked ?? '')
    )
      return;
    let live = true;
    void gateway.onboarding
      .getProfileOnboarding()
      .then((next) => {
        if (live && next.userId === session.context.user.id && next.missing.includes('phone')) {
          setCompleted(null);
        }
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [checked, session, gateway, currentLevelRead?.pending]);

  const showingOwnProfile =
    protectedRoute.kind === 'profile' &&
    state.view === 'home' &&
    viewerId &&
    (requestedProfileUserId ?? viewerId) === viewerId &&
    userProfile?.access.audience === 'SELF' &&
    userProfile.profile.userId === viewerId;
  // Opening the summary must not download game cards or directory pages for totals.
  const [friendsRevision, setFriendsRevision] = useState(0);
  const [communitiesRevision, setCommunitiesRevision] = useState(0);
  const [stationsRequested, setStationsRequested] = useState(false);
  const requestStations = useCallback(() => setStationsRequested(true), []);
  useEffect(() => {
    setFriendsRevision(0);
    setCommunitiesRevision(0);
    setStationsRequested(false);
    setProfileFriends(null);
    setProfileFriendsError(null);
    setProfileCommunities(null);
    setProfileCommunitiesError(null);
    setBookingPreferenceStations([]);
  }, [session, gateway, requestedProfileUserId]);
  useEffect(() => {
    if (!session || !showingOwnProfile || !stationsRequested) return;
    let active = true;
    void gateway.listPublicGames({ availability: 'INCLUDE_FULL', limit: 50 }).then(
      (page) => {
        if (!active) return;
        const stations = new Map<string, string>();
        page.items.forEach((game) => stations.set(game.station.id, game.station.name));
        setBookingPreferenceStations(
          [...stations]
            .map(([id, name]) => ({ id, name }))
            .sort((left, right) => left.name.localeCompare(right.name, 'ru-RU')),
        );
      },
      () => {
        if (active) setBookingPreferenceStations([]);
      },
    );
    return () => {
      active = false;
    };
  }, [session, showingOwnProfile, gateway, stationsRequested]);
  useEffect(() => {
    if (!session || !showingOwnProfile || !communitiesRevision) return;
    let active = true;
    void gateway.listMyCommunities().then(
      (page) => {
        if (!active) return;
        setProfileCommunities(page);
        setProfileCommunitiesError(null);
      },
      () => {
        if (!active) return;
        setProfileCommunities(null);
        setProfileCommunitiesError('Не удалось загрузить сообщества.');
      },
    );
    return () => {
      active = false;
    };
  }, [session, showingOwnProfile, gateway, communitiesRevision]);
  useEffect(() => {
    if (!session || !showingOwnProfile || !friendsRevision) return;
    let active = true;
    void gateway.listProfileFriends(8).then(
      (page) => {
        if (!active) return;
        setProfileFriends(page);
        setProfileFriendsError(null);
      },
      () => {
        if (!active) return;
        setProfileFriends(null);
        setProfileFriendsError('Не удалось загрузить друзей.');
      },
    );
    return () => {
      active = false;
    };
  }, [session, showingOwnProfile, gateway, friendsRevision]);

  const phoneInput = useRef<HTMLInputElement>(null);
  const codeInput = useRef<HTMLInputElement>(null);
  const chatLastSequenceRef = useRef(0);
  const chatReadThroughRef = useRef(0);
  const chatRefreshInFlightRef = useRef(false);
  const chatRefreshPendingRef = useRef(false);
  const chatRefreshRef = useRef<() => void>(() => undefined);
  const chatEarlierAfterSequenceRef = useRef(0);
  const chatGameNavigationRef = useRef<{
    readonly tenantKey: string;
    readonly userId: string;
    readonly hint: GameChatNavigationHint;
  } | null>(null);
  const chatPendingMessageRef = useRef<
    (PendingChatMessage & { readonly conversationId: string }) | null
  >(null);
  const chatAttachmentGenerationRef = useRef(0);
  const chatAttachmentAbortRef = useRef(new Map<string, () => void>());
  const chatCreateCommandRef = useRef<{
    readonly recipientUserId: string;
    readonly idempotencyKey: string;
  } | null>(null);

  // An attachment reservation is bound to one conversation. Switching threads
  // aborts any in-flight transfer; the derived values below stop rendering the
  // previous conversation's chips and notice immediately, without an effect
  // writing state during the route change.
  useEffect(() => {
    chatAttachmentGenerationRef.current += 1;
    for (const abort of chatAttachmentAbortRef.current.values()) abort();
    chatAttachmentAbortRef.current.clear();
  }, [requestedConversationId]);
  const activeChatAttachmentState =
    chatAttachmentState && chatAttachmentState.conversationId === requestedConversationId
      ? chatAttachmentState
      : null;
  const chatAttachments = activeChatAttachmentState?.drafts ?? [];
  const chatAttachmentNotice = activeChatAttachmentState?.notice ?? null;

  const realtimeSessionActive =
    state.view === 'home' &&
    state.session !== null &&
    state.session.context.runtimeCapabilities?.communityRealtime === true &&
    state.busy !== 'logout';
  useEffect(() => {
    if (!communityRealtimeTransport || !realtimeSessionActive) {
      communityRealtimeTransport?.stop();
      return;
    }
    communityRealtimeTransport.start();
    return () => communityRealtimeTransport.stop();
  }, [communityRealtimeTransport, realtimeSessionActive]);

  useEffect(() => () => communityRealtimeTransport?.clear(), [communityRealtimeTransport]);

  // The bottom navigation renders on every page, so the unread-chat badge is refreshed from here
  // instead of from the chats route only. Accounts without the direct-chat permission never call
  // the conversations endpoint.
  useEffect(() => {
    if (state.view !== 'home' || !state.session) return;
    if (!state.session.context.permissions.includes('chat.direct.create')) {
      setChatsUnreadCount(0);
      return;
    }
    let active = true;
    const loadUnreadChats = (): void => {
      void gateway.listConversations().then(
        (page) => {
          if (active) setChatsUnreadCount(totalUnreadConversations(page));
        },
        () => undefined,
      );
    };
    loadUnreadChats();
    const handleVisibilityChange = (): void => {
      if (document.visibilityState === 'visible') loadUnreadChats();
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);
    const interval = window.setInterval(loadUnreadChats, CHATS_UNREAD_REFRESH_INTERVAL_MS);
    return () => {
      active = false;
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.clearInterval(interval);
    };
  }, [gateway, state.session, state.view]);

  // A return opened in a new tab must not race refresh or complete twice in StrictMode.
  const returnRequest = useRef<Promise<AuthenticatedSession> | null>(null);
  const [returnFailed, setReturnFailed] = useState<'invalid' | 'retry' | null>(null);
  const [returnRetry, setReturnRetry] = useState(0);
  const returnDone = useRef(false);
  useEffect(() => {
    if (publicGiftRoute) return;
    let active = true;
    if (botReturn !== undefined) {
      if (returnDone.current) return;
      if (!botReturn || !gateway.completeBotAuth) {
        setReturnFailed('invalid');
        return;
      }
      returnRequest.current ??= gateway.completeBotAuth(botReturn);
      void returnRequest.current.then(
        (session) => {
          if (active) {
            returnDone.current = true;
            returnRequest.current = null;
            dispatch({ type: 'verify-completed', session });
          }
        },
        (error: unknown) => {
          const status = errorStatus(error);
          if (active) setReturnFailed(status === undefined || status >= 500 ? 'retry' : 'invalid');
        },
      );
      return () => {
        active = false;
      };
    }
    void gateway.restoreSession().then(
      (session) => {
        if (active) dispatch({ type: 'restore-completed', session, entryView });
      },
      (error: unknown) => {
        if (active) {
          dispatch({
            type: 'restore-failed',
            message: userMessage(error, 'restore'),
            entryView,
          });
        }
      },
    );
    return () => {
      active = false;
    };
  }, [botReturn, entryView, gateway, publicGiftRoute, returnRetry]);

  // Restore before collecting missing fields so reloading a step keeps the destination.
  const [, forceRouteRender] = useReducer((value: number) => value + 1, 0);
  useEffect(() => {
    if (auth.view !== 'home' || !auth.session) return;
    const target = takeAuthContinuation();
    if (!target || window.location.pathname !== '/') return;
    const current = `${window.location.pathname}${window.location.search}`;
    if (current === target) return;
    window.history.replaceState(window.history.state, '', target);
    forceRouteRender();
  }, [auth.session, auth.view]);

  useEffect(() => {
    if (state.view !== 'home' || !state.session || !isHomeRoute) return;
    let active = true;
    void (gateway.getHomeViewerProfile?.() ?? gateway.getSelfProfile()).then(
      (profile) => {
        if (active) setHomeViewer({ state: 'READY', value: profile });
      },
      () => {
        if (active) {
          setHomeViewer({
            state: 'UNAVAILABLE',
            message: 'Не удалось обновить данные игрока.',
          });
        }
      },
    );
    return () => {
      active = false;
    };
  }, [gateway, homeViewerReloadToken, isHomeRoute, state.session, state.view]);

  // Start alongside HomeBase and preferences. Neither read waits for the other. The
  // dashboard may mount after both promises settle, or never mount after navigation.
  const homeLimit = protectedRoute.kind === 'home-v3' ? 14 : 6;
  useEffect(() => {
    // Preload only code while the session is being restored. No user data before admission.
    if (isHomeRoute && clientPlatform === 'web') void loadHomeDashboard().catch(() => undefined);
  }, [clientPlatform, isHomeRoute]);
  useEffect(() => {
    if (
      state.view !== 'home' ||
      !session ||
      !isHomeRoute ||
      clientPlatform !== 'web' ||
      !gateway.listHomeBookingRecommendations
    ) {
      setHomeRead(null);
      return;
    }
    let active = true;
    const list = gateway.listHomeBookingRecommendations;
    const device = gateway.openHomeEventCache?.(session, homeLimit);
    function start(cache: HomeEventCache | null) {
      if (!active || !session) return;
      const preview = cache?.snapshot
        ? Promise.resolve(null)
        : list({ limit: homeLimit, preview: true }).catch(() => null);
      const initial = list({ limit: homeLimit }).catch(() => null);
      setHomeRead({ session, gateway, limit: homeLimit, cache, preview, initial });
    }
    if (device) void device.then(start, () => start(null));
    else start(null);
    return () => {
      active = false;
    };
  }, [gateway, isHomeRoute, homeLimit, session, state.view, clientPlatform]);

  useEffect(() => {
    if (state.view !== 'home' || !state.session || !isHomeRoute) return;
    let active = true;
    void gateway.getBookingPreferences().then(
      (settings) => {
        if (active) {
          setBookingPreferences(settings);
          setHomeBookingPreferencesResolved(true);
        }
      },
      () => {
        if (active) {
          setBookingPreferences(null);
          setHomeBookingPreferencesResolved(true);
        }
      },
    );
    return () => {
      active = false;
    };
  }, [gateway, isHomeRoute, state.session, state.view]);

  useEffect(() => {
    if (state.view !== 'home' || !state.session || !isHomeRoute) {
      setHomeUpcomingRequested(false);
      return;
    }
    if (!homeUpcomingRequested) return;
    let active = true;
    void gateway.getUpcomingBookings().then(
      (bookings) => {
        if (!active) return;
        // The API answers 200 with an explicit UNAVAILABLE state when the
        // bookings section has no local projection; that is not "no bookings".
        if (bookings.state === 'UNAVAILABLE') {
          setHomeUpcoming({
            state: 'UNAVAILABLE',
            message: 'Не удалось загрузить мои записи. Остальные разделы продолжают работать.',
          });
          return;
        }
        setHomeUpcoming({
          state: Date.parse(bookings.staleAt) <= Date.now() ? 'STALE' : 'READY',
          value: bookings,
        });
      },
      () => {
        if (active) {
          setHomeUpcoming({
            state: 'UNAVAILABLE',
            message:
              'Не удалось получить актуальные записи. Остальные разделы продолжают работать.',
          });
        }
      },
    );
    const refresh = (): void => {
      if (document.visibilityState === 'visible') setHomeUpcomingReloadToken((token) => token + 1);
    };
    const interval = window.setInterval(refresh, 30_000);
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      active = false;
      window.clearInterval(interval);
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [
    gateway,
    homeUpcomingReloadToken,
    homeUpcomingRequested,
    isHomeRoute,
    state.session,
    state.view,
  ]);

  // The initial profile already includes the counters. Re-read only the local self
  // profile while an incomplete snapshot is visible. Never walk game lists here.
  useEffect(() => {
    const self = state.session?.context.user.id;
    const refresh = gateway.refreshOwnCounters;
    if (!refresh || !self || !showingOwnProfile || userProfile?.counters?.historyComplete !== false)
      return;
    let active = true;
    let busy = false;
    const check = () => {
      if (busy || document.visibilityState === 'hidden') return;
      busy = true;
      void refresh(self)
        .then(
          (counters) => {
            if (active && counters?.historyComplete)
              setUserProfile((previous) =>
                previous?.profile.userId === self && previous.access.audience === 'SELF'
                  ? { ...previous, counters }
                  : previous,
              );
          },
          () => undefined,
        )
        .finally(() => {
          busy = false;
        });
    };
    const timer = window.setInterval(check, 30000);
    document.addEventListener('visibilitychange', check);
    return () => {
      active = false;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', check);
    };
  }, [gateway, state.session, showingOwnProfile, userProfile?.counters?.historyComplete]);

  useEffect(() => {
    if (state.view !== 'home' || !state.session) return;
    let active = true;
    if (protectedRoute.kind === 'profile') {
      const targetUserId = requestedProfileUserId ?? state.session.context.user.id;
      const isSelfProfile = targetUserId === state.session.context.user.id;
      if (isSelfProfile) {
        void gateway.getProfilePrivacy().then(
          (settings) => {
            if (active) {
              setProfilePrivacy(settings);
              setProfilePrivacyError(null);
              setProfilePrivacyNotice(null);
            }
          },
          () => {
            if (active) {
              setProfilePrivacyError('Не удалось загрузить настройки приватности.');
              setProfilePrivacyNotice(null);
            }
          },
        );
        void gateway.getBookingPreferences().then(
          (settings) => {
            if (active) {
              setBookingPreferences(settings);
              setBookingPreferencesError(null);
              setBookingPreferencesNotice(null);
            }
          },
          () => {
            if (active) {
              setBookingPreferencesError('Не удалось загрузить предпочтения для рекомендаций.');
              setBookingPreferencesNotice(null);
            }
          },
        );
        void gateway.getHomeDashboard().then(
          (dashboard) => {
            if (!active) return;
            setProfileSubscriptions(dashboard.subscriptions);
            setProfileSubscriptionsUnavailable(false);
          },
          () => {
            if (!active) return;
            setProfileSubscriptions(null);
            setProfileSubscriptionsUnavailable(true);
          },
        );
        // Pending requests belong to the profile's friends block, not only to the notifications
        // feed, so the viewer sees them without opening another screen.
        void gateway.listProfileFriendRequests(8).then(
          (page) => {
            if (!active) return;
            setFriendRequests(page.items);
            setFriendRequestsError(null);
          },
          () => {
            if (!active) return;
            setFriendRequests([]);
            setFriendRequestsError('Не удалось загрузить заявки в друзья.');
          },
        );
        void gateway.listProfileFriendRequests(8, 'outgoing').then(
          (page) => {
            if (!active) return;
            setOutgoingFriendRequests(page.items);
          },
          () => {
            if (!active) return;
            setOutgoingFriendRequests([]);
          },
        );
      } else {
        void gateway.getProfileFriendship(targetUserId).then(
          (friendship) => {
            if (!active) return;
            setProfileFriendship(friendship);
            setProfileFriendsError(null);
          },
          () => {
            if (!active) return;
            setProfileFriendsError('Не удалось проверить статус дружбы.');
          },
        );
      }
      void gateway.listNotifications().then(
        (page) => {
          if (active) setNotifications(page);
        },
        () => undefined,
      );
      void gateway.getPlayerProfile(targetUserId).then(
        (profile) => {
          if (active) {
            setUserProfile(profile);
            setProfileError(null);
            if (!isSelfProfile) {
              setProfilePrivacy(null);
              setProfilePrivacyError(null);
              setProfilePrivacyNotice(null);
              setBookingPreferences(null);
              setBookingPreferencesError(null);
              setBookingPreferencesNotice(null);
              setBookingPreferenceStations([]);
              setProfileCommunities(null);
              setProfileCommunitiesError(null);
              setProfileSubscriptions(null);
              setProfileSubscriptionsUnavailable(false);
            }
          }
        },
        () => {
          if (active) setProfileError('Не удалось загрузить профиль. Проверьте связь и повторите.');
        },
      );
      return () => {
        active = false;
      };
    }
    if (protectedRoute.kind === 'bookings') {
      void gateway.getUpcomingBookings().then(
        (bookings) => {
          if (active) {
            setUpcomingBookings(bookings);
            setBookingsFailed(false);
          }
        },
        () => {
          if (active) setBookingsFailed(true);
        },
      );
      return () => {
        active = false;
      };
    }
    if (protectedRoute.kind === 'chats') {
      chatLastSequenceRef.current = 0;
      chatReadThroughRef.current = 0;
      chatRefreshInFlightRef.current = false;
      chatRefreshPendingRef.current = false;
      chatEarlierAfterSequenceRef.current = 0;
      const previousPendingMessage = chatPendingMessageRef.current;
      const preservedFailedMessage =
        previousPendingMessage?.state === 'failed' &&
        previousPendingMessage.conversationId === requestedConversationId
          ? previousPendingMessage
          : null;
      chatPendingMessageRef.current = preservedFailedMessage;
      const chatNavigationUserId = state.session.context.user.id;
      const cachedGameChatNavigation = chatGameNavigationRef.current;
      const gameChatNavigation =
        requestedConversationId &&
        cachedGameChatNavigation?.tenantKey === tenantKey &&
        cachedGameChatNavigation.userId === chatNavigationUserId &&
        cachedGameChatNavigation.hint.conversationId === requestedConversationId
          ? cachedGameChatNavigation.hint
          : requestedConversationId
            ? consumeGameChatNavigation(
                { tenantKey, userId: chatNavigationUserId },
                requestedConversationId,
              )
            : undefined;
      chatGameNavigationRef.current = gameChatNavigation
        ? { tenantKey, userId: chatNavigationUserId, hint: gameChatNavigation }
        : null;
      let initialHistoryOutcome: 'pending' | 'loaded' | 'failed' = requestedConversationId
        ? 'pending'
        : 'loaded';

      const readMessageGap = async (
        conversationId: string,
        afterSequence: number,
      ): Promise<readonly ConversationMessage[]> => {
        const messages: ConversationMessage[] = [];
        let cursor = afterSequence;
        for (let pageIndex = 0; pageIndex < CHAT_GAP_PAGE_LIMIT; pageIndex += 1) {
          const page = await gateway.listConversationMessages(conversationId, cursor);
          messages.push(...page.messages);
          const newestSequence = page.messages.at(-1)?.sequence ?? cursor;
          const nextCursor = page.nextAfterSequence ?? newestSequence;
          if (nextCursor <= cursor || page.messages.length === 0 || !page.nextAfterSequence) break;
          cursor = nextCursor;
        }
        return messages;
      };

      const refreshChats = async (): Promise<void> => {
        if (!active) return;
        if (chatRefreshInFlightRef.current) {
          chatRefreshPendingRef.current = true;
          return;
        }
        chatRefreshInFlightRef.current = true;
        const listResult = await gateway.listConversations().then(
          (page) => ({ status: 'fulfilled' as const, page }),
          (error: unknown) => ({ status: 'rejected' as const, error }),
        );
        const navigationConversation: ConversationPage['items'][number] | undefined =
          gameChatNavigation
            ? {
                id: gameChatNavigation.conversationId,
                kind: 'GAME' as const,
                contextId: gameChatNavigation.contextId,
                title: gameChatNavigation.title,
                unreadCount: 0,
                updatedAt: gameChatNavigation.updatedAt,
              }
            : undefined;
        const effectiveConversationPage =
          listResult.status === 'fulfilled' &&
          navigationConversation &&
          !listResult.page.items.some(
            (conversation) => conversation.id === navigationConversation.id,
          )
            ? { items: [navigationConversation, ...listResult.page.items] }
            : listResult.status === 'fulfilled'
              ? listResult.page
              : undefined;
        const selectedConversation = requestedConversationId
          ? effectiveConversationPage?.items.find(
              (conversation) => conversation.id === requestedConversationId,
            )
          : undefined;
        const initialAfterSequence =
          initialHistoryOutcome === 'pending' && chatLastSequenceRef.current === 0
            ? Math.max(
                0,
                (selectedConversation?.lastMessage?.sequence ??
                  gameChatNavigation?.lastSequence ??
                  0) - CHAT_HISTORY_PAGE_SIZE,
              )
            : chatLastSequenceRef.current;
        const historyResult = requestedConversationId
          ? await readMessageGap(requestedConversationId, initialAfterSequence).then(
              (messages) => ({ status: 'fulfilled' as const, messages }),
              (error: unknown) => ({ status: 'rejected' as const, error }),
            )
          : ({ status: 'skipped' } as const);
        chatRefreshInFlightRef.current = false;
        if (chatRefreshPendingRef.current && active) {
          chatRefreshPendingRef.current = false;
          void Promise.resolve().then(refreshChats);
        }
        if (!active) return;

        if (listResult.status === 'fulfilled') {
          setConversations(listResult.page);
          setChatsUnreadCount(totalUnreadConversations(listResult.page));
        } else {
          setConversations(null);
          setLoadedRealtimeConversationId(null);
          setChatsError(chatUiError(listResult.error, 'list'));
          setChatsBusy((current) => (current === 'refresh' ? null : current));
          return;
        }

        if (historyResult.status === 'rejected') {
          if (initialHistoryOutcome === 'pending') {
            initialHistoryOutcome = 'failed';
            setLoadedRealtimeConversationId(null);
          }
          setChatsError(chatUiError(historyResult.error, 'history'));
          setChatsBusy((current) => (current === 'refresh' ? null : current));
          return;
        }
        if (historyResult.status === 'fulfilled') {
          setConversations(effectiveConversationPage ?? listResult.page);
          const loadingInitialHistory = initialHistoryOutcome === 'pending';
          const pending = chatPendingMessageRef.current;
          if (
            pending &&
            historyResult.messages.some(
              (message) => message.clientMessageId === pending.clientMessageId,
            )
          ) {
            chatPendingMessageRef.current = null;
            setPendingChatMessage(null);
            setChatsBusy((current) => (current === 'send' ? null : current));
          }
          if (requestedConversationId && initialHistoryOutcome === 'pending') {
            initialHistoryOutcome = 'loaded';
            setLoadedRealtimeConversationId(requestedConversationId);
          } else if (initialHistoryOutcome === 'failed') {
            setLoadedRealtimeConversationId(null);
          }
          const newestSequence = historyResult.messages.at(-1)?.sequence;
          if (newestSequence !== undefined) {
            chatLastSequenceRef.current = Math.max(chatLastSequenceRef.current, newestSequence);
            setConversationMessages((current) =>
              mergeConversationMessages(current, historyResult.messages),
            );
            if (loadingInitialHistory) {
              chatEarlierAfterSequenceRef.current = initialAfterSequence;
              setHasEarlierChatMessages(initialAfterSequence > 0);
            }
            if (
              requestedConversationId &&
              chatLastSequenceRef.current > chatReadThroughRef.current
            ) {
              const readThroughSequence = chatLastSequenceRef.current;
              const readCommandId = createMessagingCommandId();
              void gateway
                .markConversationRead(requestedConversationId, readThroughSequence, readCommandId)
                .then(
                  () => {
                    chatReadThroughRef.current = Math.max(
                      chatReadThroughRef.current,
                      readThroughSequence,
                    );
                  },
                  () => undefined,
                );
            }
          }
        }
        setChatsError(null);
        setChatsBusy((current) => (current === 'refresh' ? null : current));
      };
      chatRefreshRef.current = () => void refreshChats();

      void Promise.resolve().then(() => {
        if (!active) return;
        setLoadedRealtimeConversationId(null);
        setChatRealtimeState(requestedConversationId && !realtimeBaseUrl ? 'polling' : null);
        setConversationMessages([]);
        setHasEarlierChatMessages(false);
        setPendingChatMessage(preservedFailedMessage);
        setChatsError(null);
        void refreshChats();
      });
      const refreshInterval = window.setInterval(
        () => void refreshChats(),
        CHATS_REFRESH_INTERVAL_MS,
      );
      return () => {
        active = false;
        chatRefreshInFlightRef.current = false;
        chatRefreshPendingRef.current = false;
        chatRefreshRef.current = () => undefined;
        setLoadedRealtimeConversationId(null);
        setChatRealtimeState(null);
        window.clearInterval(refreshInterval);
      };
    }
    if (protectedRoute.kind === 'push') {
      const serviceWorkerUrl =
        window.__PHUB_BOOTSTRAP__?.serviceWorkerUrl ?? '/phub-notification-sw.js';
      const pushConfig: Promise<WebPushConfiguration> =
        clientPlatform === 'android'
          ? Promise.resolve({ enabled: false })
          : gateway.getWebPushConfiguration();
      void Promise.allSettled([
        pushConfig,
        clientPlatform === 'android'
          ? Promise.resolve('unsupported' as const)
          : pushConfig.then((config) =>
              getWebPushBrowserState(serviceWorkerUrl, pushScope, config.publicKey),
            ),
      ]).then(([configurationResult, browserStateResult]) => {
        if (!active) return;
        if (configurationResult.status !== 'fulfilled') {
          setWebPushConfiguration({ enabled: false, reason: 'RUNTIME_UNAVAILABLE' });
          setNotificationsError('Настройки уведомлений временно недоступны.');
          return;
        }
        setWebPushConfiguration(configurationResult.value);
        setWebPushBrowserState(
          browserStateResult.status === 'fulfilled' ? browserStateResult.value : 'unsupported',
        );
        setNotificationsError(null);
      });
      return () => {
        active = false;
      };
    }
    if (protectedRoute.kind === 'notifications') {
      const serviceWorkerUrl =
        window.__PHUB_BOOTSTRAP__?.serviceWorkerUrl ?? '/phub-notification-sw.js';
      const loadFriendRequests = (): void => {
        void gateway.listProfileFriendRequests().then(
          (page) => {
            if (!active) return;
            setFriendRequests(page.items);
            setFriendRequestsError(null);
          },
          () => {
            if (!active) return;
            setFriendRequests([]);
            setFriendRequestsError('Не удалось загрузить заявки в друзья.');
          },
        );
        void gateway.listProfileFriendRequests(8, 'outgoing').then(
          (page) => {
            if (!active) return;
            setOutgoingFriendRequests(page.items);
          },
          () => {
            if (!active) return;
            setOutgoingFriendRequests([]);
          },
        );
      };
      const loadConversations = (): void => {
        void gateway.listConversations().then(
          (result) => {
            if (!active) return;
            setNotificationConversations(result.items);
          },
          () => undefined,
        );
      };
      const refreshNotifications = (): void => {
        loadFriendRequests();
        void gateway.listNotifications().then(
          (page) => {
            if (!active) return;
            setNotifications(page);
            setNotificationsInboxUnavailable(false);
            setNotificationsError((current) => {
              const next = current?.replace('Лента оповещений временно недоступна.', '').trim();
              return next || null;
            });
          },
          () => undefined,
        );
      };
      const refreshVisibleNotifications = (): void => {
        if (document.visibilityState === 'visible') refreshNotifications();
      };
      // Chat names and last-message previews change far more slowly than the inbox, so they are
      // loaded on entry and when the tab regains focus, not on every inbox poll.
      const refreshOnFocus = (): void => {
        loadConversations();
        refreshNotifications();
      };
      loadConversations();
      const pushConfig: Promise<WebPushConfiguration> =
        clientPlatform === 'android'
          ? Promise.resolve({ enabled: false })
          : gateway.getWebPushConfiguration();
      void Promise.allSettled([
        gateway.listNotifications(),
        pushConfig,
        clientPlatform === 'android'
          ? Promise.resolve('unsupported' as const)
          : pushConfig.then((config) =>
              getWebPushBrowserState(serviceWorkerUrl, pushScope, config.publicKey),
            ),
        gateway.listProfileFriendRequests(),
        gateway.listProfileFriendRequests(8, 'outgoing'),
        gateway.getNotificationPreferences(),
      ]).then(
        ([
          pageResult,
          pushConfigurationResult,
          browserStateResult,
          friendRequestResult,
          outgoingFriendRequestResult,
          preferenceResult,
        ]) => {
          if (!active) return;
          const errors: string[] = [];
          setOutgoingFriendRequests(
            outgoingFriendRequestResult.status === 'fulfilled'
              ? outgoingFriendRequestResult.value.items
              : [],
          );
          if (preferenceResult.status === 'fulfilled') {
            setNotificationPreferences(preferenceResult.value);
            setNotificationPreferencesError(null);
          } else {
            setNotificationPreferences(null);
            setNotificationPreferencesError('Настройки уведомлений временно недоступны.');
          }
          if (friendRequestResult.status === 'fulfilled') {
            setFriendRequests(friendRequestResult.value.items);
            setFriendRequestsError(null);
          } else {
            setFriendRequests([]);
            setFriendRequestsError('Не удалось загрузить заявки в друзья.');
          }
          if (pageResult.status === 'fulfilled') {
            setNotifications(pageResult.value);
            setNotificationsInboxUnavailable(false);
          } else {
            setNotifications({ items: [], unreadCount: 0 });
            setNotificationsInboxUnavailable(true);
            errors.push('Лента оповещений временно недоступна.');
          }
          if (pushConfigurationResult.status === 'fulfilled') {
            setWebPushConfiguration(pushConfigurationResult.value);
          } else {
            setWebPushConfiguration({ enabled: false, reason: 'RUNTIME_UNAVAILABLE' });
            errors.push('Настройки Web Push временно недоступны.');
          }
          if (browserStateResult.status === 'fulfilled') {
            setWebPushBrowserState(browserStateResult.value);
          } else {
            setWebPushBrowserState('unsupported');
            errors.push('Не удалось проверить поддержку Web Push.');
          }
          setNotificationsError(errors.length > 0 ? errors.join(' ') : null);
        },
      );
      const refreshInterval = window.setInterval(
        refreshNotifications,
        NOTIFICATIONS_REFRESH_INTERVAL_MS,
      );
      window.addEventListener('focus', refreshOnFocus);
      document.addEventListener('visibilitychange', refreshVisibleNotifications);
      return () => {
        active = false;
        window.clearInterval(refreshInterval);
        window.removeEventListener('focus', refreshOnFocus);
        document.removeEventListener('visibilitychange', refreshVisibleNotifications);
      };
    }
    if (protectedRoute.kind === 'locations') {
      void gateway.listLocations().then(
        (result) => {
          if (!active) return;
          setLocations(result);
          setLocationsError(null);
        },
        () => {
          if (active)
            setLocationsError('Не удалось загрузить локации. Проверьте связь и повторите.');
        },
      );
      return () => {
        active = false;
      };
    }
    if (protectedRoute.kind === 'location' && requestedLocationId) {
      void gateway.getLocation(requestedLocationId).then(
        (result) => {
          if (!active) return;
          setLocationDetail(result);
          setLocationsError(null);
        },
        () => {
          if (active) setLocationsError('Не удалось загрузить карточку локации.');
        },
      );
      return () => {
        active = false;
      };
    }
    if (
      protectedRoute.kind !== 'home' &&
      protectedRoute.kind !== 'home-v2' &&
      protectedRoute.kind !== 'home-v3'
    )
      return;
    let homeRetryTimer: number | undefined;
    let homeLoaded = false;
    const refreshHome = (attempt = 0): void => {
      // A scheduled retry already owns the next read; focus and interval refreshes must not start
      // parallel retry chains (each would restart at the shortest delay).
      if (attempt === 0 && homeRetryTimer !== undefined) return;
      homeRetryTimer = undefined;
      void gateway.getHomeBase().then(
        (dashboard) => {
          if (active) {
            homeLoaded = true;
            setHomeBase(dashboard);
            setHomeError(null);
          }
        },
        () => {
          if (!active) return;
          const retryDelay = HOME_INITIAL_RETRY_DELAYS_MS[attempt];
          if (!homeLoaded && retryDelay !== undefined) {
            homeRetryTimer = window.setTimeout(() => refreshHome(attempt + 1), retryDelay);
            return;
          }
          setHomeError('Не удалось загрузить Главную. Проверьте связь и повторите.');
        },
      );
    };
    const refreshNotificationBadge = (): void => {
      void gateway.listNotifications().then(
        (page) => {
          if (active) setNotifications(page);
        },
        () => undefined,
      );
      // Pending friend requests are actionable from the bell, so the badge counts them too.
      void gateway.listProfileFriendRequests().then(
        (page) => {
          if (active) setFriendRequests(page.items);
        },
        () => undefined,
      );
    };
    const refreshHomeContent = (): void => {
      refreshHome();
      refreshNotificationBadge();
    };
    const refreshVisibleHome = (): void => {
      if (document.visibilityState === 'visible') refreshHomeContent();
    };
    refreshHomeContent();
    const homeRefreshInterval = window.setInterval(() => refreshHome(), HOME_REFRESH_INTERVAL_MS);
    const notificationRefreshInterval = window.setInterval(
      refreshNotificationBadge,
      NOTIFICATIONS_REFRESH_INTERVAL_MS,
    );
    window.addEventListener('focus', refreshHomeContent);
    document.addEventListener('visibilitychange', refreshVisibleHome);
    return () => {
      active = false;
      if (homeRetryTimer !== undefined) window.clearTimeout(homeRetryTimer);
      window.clearInterval(homeRefreshInterval);
      window.clearInterval(notificationRefreshInterval);
      window.removeEventListener('focus', refreshHomeContent);
      document.removeEventListener('visibilitychange', refreshVisibleHome);
    };
  }, [
    gateway,
    chatsReloadToken,
    clientPlatform,
    protectedRoute.kind,
    pushScope,
    realtimeBaseUrl,
    requestedConversationId,
    requestedLocationId,
    requestedProfileUserId,
    homeReloadToken,
    state.session,
    state.view,
    tenantKey,
  ]);

  useEffect(() => {
    if (
      !loadedRealtimeConversationId ||
      loadedRealtimeConversationId !== requestedConversationId ||
      !realtimeBaseUrl
    ) {
      return;
    }
    const realtime = connectChatRealtime({
      baseUrl: realtimeBaseUrl,
      tenantKey,
      conversationId: loadedRealtimeConversationId,
      getTicket: () => gateway.createRealtimeTicket(),
      getAfterSequence: () => chatLastSequenceRef.current,
      onRecoveryRequired: (afterSequence) => {
        if (afterSequence < chatLastSequenceRef.current) {
          chatLastSequenceRef.current = afterSequence;
          chatReadThroughRef.current = Math.min(chatReadThroughRef.current, afterSequence);
          if (afterSequence === 0) {
            setConversationMessages([]);
            setHasEarlierChatMessages(false);
            chatEarlierAfterSequenceRef.current = 0;
          }
        }
        chatRefreshRef.current();
      },
      onConnectionStateChange: (connectionState: ChatRealtimeConnectionState) =>
        setChatRealtimeState(connectionState),
    });
    return () => realtime.stop();
  }, [gateway, loadedRealtimeConversationId, realtimeBaseUrl, requestedConversationId, tenantKey]);

  useEffect(() => {
    if (state.busy) return;
    if (state.view === 'phone') phoneInput.current?.focus();
    if (state.view === 'otp') codeInput.current?.focus();
  }, [state.busy, state.view]);

  useEffect(() => {
    if (!botLoginOpen || botBusy) return;
    if (botAuthFlow?.attemptId) botCodeInput.current?.focus();
    else botPhoneInput.current?.focus();
  }, [botLoginOpen, botBusy, botAuthFlow?.attemptId]);

  useEffect(() => {
    if (!botAuthFlow) return;
    const attemptId = botAuthFlow.attemptId;
    const approved = botAuthFlow.status === 'APPROVED';
    if (!approved && botAuthFlow.status !== 'CREATED' && botAuthFlow.status !== 'PRESENCE_VERIFIED')
      return;
    const getStatus = gateway.getBotAuthAttempt;
    if (!getStatus) return;
    let active = true;
    const poll = (): void => {
      void getStatus(attemptId).then(
        (status) => {
          if (!active) return;
          setBotAuthFlow((current) => {
            if (!current || current.attemptId !== attemptId) return current;
            if (current.status === status.state && current.expiresAt === status.expiresAt) {
              return current;
            }
            return { ...current, status: status.state, expiresAt: status.expiresAt };
          });
        },
        (error: unknown) => {
          if (!active) return;
          if (errorCode(error) === 'AUTH_CODE_EXPIRED' || errorStatus(error) === 410) {
            setBotAuthFlow((current) =>
              current && current.attemptId === attemptId
                ? { ...current, status: 'EXPIRED' }
                : current,
            );
          }
        },
      );
    };
    if (!approved) poll();
    const interval = approved ? undefined : window.setInterval(poll, 2_000);
    const expiryDelay = Math.max(0, Date.parse(botAuthFlow.expiresAt) - Date.now());
    const expiryTimer = window.setTimeout(() => {
      if (!active) return;
      setBotAuthFlow((current) =>
        current &&
        current.attemptId === attemptId &&
        (current.status === 'CREATED' ||
          current.status === 'PRESENCE_VERIFIED' ||
          current.status === 'APPROVED')
          ? { ...current, status: 'EXPIRED' }
          : current,
      );
    }, expiryDelay);
    return () => {
      active = false;
      window.clearInterval(interval);
      window.clearTimeout(expiryTimer);
    };
  }, [botAuthFlow, gateway]);

  useEffect(() => {
    if ((state.view !== 'otp' || !state.challenge) && !botAuthFlow) return;
    const interval = window.setInterval(() => setCurrentTime(Date.now()), 1000);
    return () => window.clearInterval(interval);
  }, [state.challenge, state.view, botAuthFlow]);

  function requestCode(phoneE164: string): void {
    dispatch({ type: 'request-started' });
    void gateway.requestCode(phoneE164).then(
      (challenge) => dispatch({ type: 'request-completed', phoneE164, challenge }),
      (error: unknown) => {
        dispatch({ type: 'operation-failed', message: userMessage(error, 'request') });
      },
    );
  }

  function handlePhoneSubmit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (!state.publicOfferAccepted || !state.personalDataPolicyAccepted) {
      dispatch({
        type: 'operation-failed',
        message: 'Подтвердите публичную оферту и обработку персональных данных.',
      });
      return;
    }
    const phoneE164 = normalizePhoneE164(state.phoneInput);
    if (!phoneE164) {
      dispatch({ type: 'operation-failed', message: 'Введите российский номер в формате +7.' });
      return;
    }
    requestCode(phoneE164);
  }

  function handleCodeSubmit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (!state.challenge || state.code.length !== 4) {
      dispatch({ type: 'operation-failed', message: 'Введите код из четырёх цифр.' });
      return;
    }
    dispatch({ type: 'verify-started' });
    void gateway
      .verifyCode({
        challengeId: state.challenge.challengeId,
        code: state.code,
        acceptance: {
          publicOfferAccepted: state.publicOfferAccepted,
          personalDataPolicyAccepted: state.personalDataPolicyAccepted,
        },
      })
      .then(
        (session) => dispatch({ type: 'verify-completed', session }),
        (error: unknown) => {
          dispatch({ type: 'operation-failed', message: userMessage(error, 'verify') });
        },
      );
  }

  function handlePhoneChange(event: ChangeEvent<HTMLInputElement>): void {
    dispatch({ type: 'phone-changed', value: event.currentTarget.value });
  }

  function startYandexOAuth(): void {
    if (!state.publicOfferAccepted || !state.personalDataPolicyAccepted) {
      dispatch({
        type: 'operation-failed',
        message: 'Подтвердите публичную оферту и согласие на обработку персональных данных.',
      });
      return;
    }
    rememberAuthContinuation(window.location.href);
    dispatch({ type: 'oauth-started' });
    void gateway
      .startYandexOAuth({
        acceptance: {
          publicOfferAccepted: state.publicOfferAccepted,
          personalDataPolicyAccepted: state.personalDataPolicyAccepted,
        },
      })
      .catch((error: unknown) => {
        dispatch({
          type: 'operation-failed',
          message: userMessage(error, 'oauth'),
        });
      });
  }

  function handleCodeChange(event: ChangeEvent<HTMLInputElement>): void {
    const code = event.currentTarget.value.replace(/\D/g, '').slice(0, 4);
    dispatch({ type: 'code-changed', value: code });
  }

  function startBotAuth(): void {
    const start = gateway.startBotAuth;
    if (!start || botBusy) return;
    const phoneE164 = normalizePhoneE164(state.phoneInput);
    if (!phoneE164 || !/^[+\d ()-]+$/.test(state.phoneInput)) {
      setBotAuthError('Проверьте номер телефона. Укажите 10 цифр после +7.');
      return;
    }
    if (!state.publicOfferAccepted || !state.personalDataPolicyAccepted) {
      setBotAuthError('Подтвердите публичную оферту и согласие на обработку персональных данных.');
      return;
    }
    rememberAuthContinuation(window.location.href);
    setBotAuthError(null);
    setBotBusy('start');
    void start({
      provider: 'TELEGRAM',
      phoneE164,
      acceptance: {
        publicOfferAccepted: state.publicOfferAccepted,
        personalDataPolicyAccepted: state.personalDataPolicyAccepted,
      },
    }).then(
      (started) => {
        setBotBusy(null);
        setCurrentTime(Date.now());
        setBotAuthCompletionCode('');
        setBotAuthFlow({
          resendAt: Date.now() + 60_000,
          attemptId: started.attemptId,
          botUrl: started.botUrl,
          ...(started.maxBotUrl ? { maxBotUrl: started.maxBotUrl } : {}),
          expiresAt: started.expiresAt,
          status: 'CREATED',
        });
      },
      (error: unknown) => {
        setBotBusy(null);
        setBotAuthError(userMessage(error, 'bot'));
      },
    );
  }

  function completeBotAuth(completionCode: string): void {
    if (!botAuthFlow || botAuthCompletingRef.current) return;
    const complete = gateway.completeBotAuth;
    if (!complete) return;
    botAuthCompletingRef.current = true;
    setBotBusy('complete');
    setBotAuthError(null);
    void complete({
      attemptId: botAuthFlow.attemptId,
      completionCode,
    }).then(
      (session) => {
        botAuthCompletingRef.current = false;
        setBotBusy(null);
        setBotAuthFlow(null);
        setBotLoginOpen(false);
        setBotAuthError(null);
        setBotAuthCompletionCode('');
        dispatch({ type: 'verify-completed', session });
      },
      (error: unknown) => {
        botAuthCompletingRef.current = false;
        setBotBusy(null);
        setBotAuthError(userMessage(error, 'verify'));
      },
    );
  }

  function handleBotAuthCodeSubmit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (botBusy) return;
    if (!botAuthFlow || botAuthTerminal) return startBotAuth();
    if (botAuthCompletionCode.length !== 6) {
      setBotAuthError('Введите шестизначный код из сообщения бота.');
      return;
    }
    completeBotAuth(botAuthCompletionCode);
  }

  function cancelBotAuth(edit = false): void {
    if (botBusy) return;
    const flow = botAuthFlow;
    setBotAuthFlow(null);
    setBotAuthError(null);
    setBotAuthCompletionCode('');
    if (!edit) setBotLoginOpen(false);
    if (flow && gateway.cancelBotAuth) {
      // Wait for the old cookie clear before allowing another attempt.
      setBotBusy('cancel');
      void gateway
        .cancelBotAuth(flow.attemptId)
        .catch(() => undefined)
        .finally(() => setBotBusy(null));
    }
  }

  function handleLogout(): void {
    signOut(entryView);
  }
  function signOut(nextEntry: AuthEntryView): void {
    if (clientPlatform === 'web') clearHomeEvents();
    chatNavigationEpoch.current += 1;
    gateway.closeQuarterCreate?.();
    if (clientPlatform === 'android') {
      try {
        const userId = state.session?.context.user.id;
        if (userId) {
          const scope = JSON.stringify([tenantKey, userId]);
          const prefix = threadPageCacheKey('community-thread', scope, '');
          for (const key of Object.keys(window.sessionStorage)) {
            if (key.startsWith(prefix) || key === communityChatsCacheKey(userId))
              window.sessionStorage.removeItem(key);
          }
        }
      } catch {
        /* A denied cache cannot authorize a new message; durable metadata is untouched. */
      }
    }
    communityRealtimeTransport?.stop();
    dispatch({ type: 'logout-started' });
    const serviceWorkerUrl =
      window.__PHUB_BOOTSTRAP__?.serviceWorkerUrl ?? '/phub-notification-sw.js';
    void (
      clientPlatform === 'android'
        ? Promise.resolve()
        : disableWebPush({ gateway, serviceWorkerUrl })
    )
      .catch(() => undefined)
      .then(() => gateway.logout())
      .then(
        () => {
          clearGameChatNavigation();
          setHomeBase(null);
          setHomeBookingPreferencesResolved(false);
          setHomeError(null);
          setHomeViewer(null);
          setProfileFriends(null);
          setProfileFriendsError(null);
          setHomeUpcoming(null);
          setHomeUpcomingRequested(false);
          setLocations(null);
          setLocationDetail(null);
          setLocationsError(null);
          setUserProfile(null);
          setProfileError(null);
          setBookingPreferences(null);
          setBookingPreferencesError(null);
          setBookingPreferencesNotice(null);
          setBookingPreferenceStations([]);
          setProfileCommunities(null);
          setProfileCommunitiesError(null);
          setProfileSubscriptions(null);
          setProfileSubscriptionsUnavailable(false);
          setUpcomingBookings(null);
          setBookingsFailed(false);
          setConversations(null);
          setConversationMessages([]);
          setHasEarlierChatMessages(false);
          setChatsError(null);
          setChatsBusy(null);
          setPendingChatMessage(null);
          chatPendingMessageRef.current = null;
          chatAttachmentGenerationRef.current += 1;
          for (const abort of chatAttachmentAbortRef.current.values()) abort();
          chatAttachmentAbortRef.current.clear();
          setChatAttachmentState(null);
          chatGameNavigationRef.current = null;
          setChatRealtimeState(null);
          chatCreateCommandRef.current = null;
          setChatsUnreadCount(0);
          setNotifications(null);
          setNotificationConversations([]);
          setWebPushConfiguration(null);
          setNotificationsError(null);
          setCompleted(null);
          dispatch({ type: 'logout-completed', entryView: nextEntry });
        },
        (error: unknown) => {
          dispatch({ type: 'logout-failed', message: userMessage(error, 'logout') });
        },
      );
  }

  function handleCreateDirectConversation(): void {
    if (!validChatRecipientId) return;
    const existingCommand = chatCreateCommandRef.current;
    const command =
      existingCommand?.recipientUserId === validChatRecipientId
        ? existingCommand
        : {
            recipientUserId: validChatRecipientId,
            idempotencyKey: createMessagingCommandId(),
          };
    chatCreateCommandRef.current = command;
    const epoch = chatNavigationEpoch.current;
    const route = window.location.pathname + window.location.search;
    const principal = gateway.quarterCreatePrincipal?.();
    const isCurrent = (): boolean =>
      chatNavigationEpoch.current === epoch &&
      chatCreateCommandRef.current === command &&
      window.location.pathname + window.location.search === route &&
      gateway.quarterCreatePrincipal?.() === principal;
    setChatsBusy('create');
    setChatsError(null);
    void gateway.createDirectConversation(command.recipientUserId, command.idempotencyKey).then(
      (result) => {
        if (!isCurrent()) return;
        chatCreateCommandRef.current = null;
        setChatsBusy(null);
        window.history.pushState({}, '', `/chats/${result.conversation.id}`);
        setChatsReloadToken((token) => token + 1);
      },
      (error: unknown) => {
        if (!isCurrent()) return;
        setChatsError(chatUiError(error, 'create'));
        setChatsBusy(null);
      },
    );
  }

  function updateChatAttachment(localId: string, patch: Partial<ChatAttachmentDraft>): void {
    setChatAttachmentState((current) =>
      current
        ? {
            ...current,
            drafts: current.drafts.map((attachment) =>
              attachment.localId === localId ? { ...attachment, ...patch } : attachment,
            ),
          }
        : current,
    );
  }

  async function uploadChatAttachment(input: {
    readonly conversationId: string;
    readonly localId: string;
    readonly file: File;
    readonly generation: number;
  }): Promise<void> {
    const { conversationId, localId, generation } = input;
    const isActive = (): boolean => chatAttachmentGenerationRef.current === generation;
    try {
      // Storage serves the exact uploaded bytes, so re-encoding here is the only place a chat photo
      // can get smaller for both this upload and every later open of the message.
      const file = await prepareChatPhotoForUpload(input.file);
      if (!isActive()) return;
      const fileName = normalizeAttachmentFileName(file.name);
      const contentType = normalizeAttachmentContentType(file.type);
      if (file !== input.file) {
        updateChatAttachment(localId, {
          fileName,
          contentType,
          byteSize: file.size,
          mediaType: attachmentMediaType(contentType),
        });
      }
      const sha256 = await sha256Hex(await file.arrayBuffer());
      if (!isActive()) return;
      const issued = await gateway.issueConversationMediaUpload(
        conversationId,
        { fileName, contentType, byteSize: file.size, sha256 },
        createMessagingCommandId(),
      );
      if (!isActive()) return;
      const mediaId = issued.media.id;
      updateChatAttachment(localId, {
        mediaId,
        mediaType: issued.media.mediaType,
        progress: 0,
      });
      const transfer =
        clientPlatform === 'android'
          ? (() => {
              const upload = gateway.uploadConversationMediaBytes;
              if (!upload) throw new Error('NATIVE_REQUEST_REJECTED');
              const controller = new AbortController();
              return {
                promise: upload(
                  conversationId,
                  mediaId,
                  file,
                  createMessagingCommandId(),
                  controller.signal,
                ),
                abort: () => controller.abort(),
              };
            })()
          : putChatAttachmentBytes(issued.upload, file, (progress) => {
              if (isActive()) updateChatAttachment(localId, { progress });
            });
      chatAttachmentAbortRef.current.set(localId, transfer.abort);
      try {
        await transfer.promise;
      } finally {
        chatAttachmentAbortRef.current.delete(localId);
      }
      if (!isActive()) return;
      updateChatAttachment(localId, { state: 'SCANNING', progress: 100 });
      await gateway.finalizeConversationMediaUpload(
        conversationId,
        mediaId,
        file.size,
        createMessagingCommandId(),
      );
      if (!isActive()) return;
      await waitForChatAttachmentReady(gateway, conversationId, mediaId, isActive);
      if (!isActive()) return;
      updateChatAttachment(localId, { state: 'READY', progress: 100 });
    } catch (error: unknown) {
      if (!isActive()) return;
      updateChatAttachment(localId, {
        state: 'FAILED',
        errorMessage: chatAttachmentUploadErrorMessage(error),
      });
      setChatAttachmentState((current) =>
        current ? { ...current, notice: chatAttachmentUploadErrorMessage(error) } : current,
      );
    }
  }

  function handleAttachChatFiles(files: readonly File[]): void {
    const conversationId = requestedConversationId;
    if (!conversationId || files.length === 0) return;
    const generation = chatAttachmentGenerationRef.current;
    const drafts = files.map((file) => {
      const contentType = normalizeAttachmentContentType(file.type);
      return {
        localId: createMessagingCommandId(),
        fileName: normalizeAttachmentFileName(file.name),
        contentType,
        byteSize: file.size,
        mediaType: attachmentMediaType(contentType),
        state: 'UPLOADING' as const,
        progress: 0,
      };
    });
    setChatAttachmentState((current) => ({
      conversationId,
      drafts: [...(current?.conversationId === conversationId ? current.drafts : []), ...drafts],
      notice: null,
    }));
    for (const [index, draft] of drafts.entries()) {
      const file = files[index];
      if (!file) continue;
      void uploadChatAttachment({
        conversationId,
        localId: draft.localId,
        file,
        generation,
      });
    }
  }

  function handleRemoveChatAttachment(localId: string): void {
    chatAttachmentAbortRef.current.get(localId)?.();
    chatAttachmentAbortRef.current.delete(localId);
    setChatAttachmentState((current) =>
      current
        ? {
            ...current,
            drafts: current.drafts.filter((attachment) => attachment.localId !== localId),
            notice: null,
          }
        : current,
    );
  }

  function sendChatCommand(command: {
    readonly conversationId: string;
    readonly clientMessageId: string;
    readonly body: string;
    readonly attachmentIds?: readonly string[];
  }): void {
    setChatsBusy('send');
    setChatsError(null);
    const sendingMessage = { ...command, state: 'sending' as const };
    chatPendingMessageRef.current = sendingMessage;
    setPendingChatMessage(sendingMessage);
    void gateway
      .sendConversationMessage(command.conversationId, {
        clientMessageId: command.clientMessageId,
        body: command.body,
        ...(command.attachmentIds && command.attachmentIds.length > 0
          ? { attachmentIds: command.attachmentIds }
          : {}),
      })
      .then(
        (result) => {
          if (chatPendingMessageRef.current?.clientMessageId !== command.clientMessageId) return;
          setConversationMessages((current) =>
            mergeConversationMessages(current, [result.message]),
          );
          chatLastSequenceRef.current = Math.max(
            chatLastSequenceRef.current,
            result.message.sequence,
          );
          chatPendingMessageRef.current = null;
          setPendingChatMessage(null);
          setChatsBusy(null);
          setChatsError(null);
          chatRefreshRef.current();
        },
        (error: unknown) => {
          if (chatPendingMessageRef.current?.clientMessageId !== command.clientMessageId) return;
          const failedMessage = { ...command, state: 'failed' as const };
          chatPendingMessageRef.current = failedMessage;
          setPendingChatMessage(failedMessage);
          setChatsError(chatUiError(error, 'send'));
          setChatsBusy(null);
        },
      );
  }

  function handleSendConversationMessage(input: ChatComposerSend): void {
    if (!requestedConversationId) return;
    const command = {
      conversationId: requestedConversationId,
      clientMessageId: createMessagingCommandId(),
      body: input.body,
      ...(input.attachmentIds.length > 0 ? { attachmentIds: input.attachmentIds } : {}),
    };
    // The composer blocks sending while anything is uploading or scanning, so
    // every remaining chip is either READY (now part of the message) or FAILED
    // (discarded together with the local draft).
    for (const abort of chatAttachmentAbortRef.current.values()) abort();
    chatAttachmentAbortRef.current.clear();
    setChatAttachmentState(null);
    sendChatCommand(command);
  }

  function handleRetryConversationMessage(): void {
    if (pendingChatMessage?.state === 'failed') sendChatCommand(pendingChatMessage);
  }

  function handleRefreshChats(): void {
    setChatsBusy('refresh');
    setChatsError(null);
    setChatsReloadToken((token) => token + 1);
  }

  function handleSetConversationNotificationPolicy(
    conversationId: string,
    update: ConversationNotificationPolicyUpdate,
  ): void {
    if (chatPolicyBusyId) return;
    setChatPolicyBusyId(conversationId);
    setChatsError(null);
    void gateway
      .setConversationNotificationPolicy(conversationId, update, createMessagingCommandId())
      .then(
        (result) => {
          setConversations((current) =>
            current
              ? {
                  items: current.items.map((item) =>
                    item.id === conversationId
                      ? { ...item, notificationPolicy: result.policy }
                      : item,
                  ),
                }
              : current,
          );
          setChatPolicyBusyId(null);
        },
        () => {
          setChatsError({
            kind: 'RETRYABLE',
            message: 'Не удалось изменить уведомления в этом чате.',
          });
          setChatPolicyBusyId(null);
        },
      );
  }

  function handleLoadEarlierChatMessages(): void {
    if (!requestedConversationId) return;
    const earliestSequence = conversationMessages[0]?.sequence;
    const earlierCursor = chatEarlierAfterSequenceRef.current;
    if (!earliestSequence || earlierCursor <= 0) {
      setHasEarlierChatMessages(false);
      return;
    }
    const afterSequence = Math.max(0, earlierCursor - CHAT_HISTORY_PAGE_SIZE);
    setChatsBusy('load-earlier');
    setChatsError(null);
    void gateway.listConversationMessages(requestedConversationId, afterSequence).then(
      (page) => {
        const earlier = page.messages.filter((message) => message.sequence < earliestSequence);
        setConversationMessages((current) => mergeConversationMessages(current, earlier));
        chatEarlierAfterSequenceRef.current = afterSequence;
        setHasEarlierChatMessages(afterSequence > 0);
        setChatsBusy(null);
      },
      (error: unknown) => {
        setChatsError(chatUiError(error, 'history'));
        setChatsBusy(null);
      },
    );
  }

  function handleEnableWebPush(): void {
    if (!webPushConfiguration?.enabled || !webPushConfiguration.publicKey) return;
    setNotificationsBusy(true);
    setNotificationsError(null);
    void enableWebPush({
      scope: pushScope,
      gateway,
      publicKey: webPushConfiguration.publicKey,
      serviceWorkerUrl: window.__PHUB_BOOTSTRAP__?.serviceWorkerUrl ?? '/phub-notification-sw.js',
      ...pushAttribution,
    }).then(
      () => {
        setWebPushBrowserState('subscribed');
        setNotificationsBusy(false);
      },
      () => {
        const notificationPermission =
          typeof Notification === 'undefined' ? 'default' : Notification.permission;
        setNotificationsError(
          notificationPermission === 'denied'
            ? 'Браузер запретил уведомления. Разрешите их в настройках сайта.'
            : 'Не удалось включить Web Push.',
        );
        setNotificationsBusy(false);
      },
    );
  }

  function handleDisableWebPush(): void {
    setNotificationsBusy(true);
    setNotificationsError(null);
    void disableWebPush({
      gateway,
      serviceWorkerUrl: window.__PHUB_BOOTSTRAP__?.serviceWorkerUrl ?? '/phub-notification-sw.js',
    }).then(
      () => {
        setWebPushBrowserState('ready');
        setNotificationsBusy(false);
      },
      () => {
        setNotificationsError('Не удалось отключить Web Push.');
        setNotificationsBusy(false);
      },
    );
  }

  function handleMarkAllNotificationsRead(): void {
    const newest = notifications?.items[0];
    if (!newest) return;
    setNotificationsBusy(true);
    void gateway
      .markNotificationsRead(newest.id)
      .then(
        () => gateway.listNotifications(),
        () => {
          throw new Error('NOTIFICATION_READ_FAILED');
        },
      )
      .then(
        (page) => {
          setNotifications(page);
          setNotificationsBusy(false);
        },
        () => {
          setNotificationsError('Не удалось отметить оповещения прочитанными.');
          setNotificationsBusy(false);
        },
      );
  }

  function handleSaveNotificationPreferences(update: NotificationPreferencesUpdateRequest): void {
    if (notificationPreferencesBusy) return;
    setNotificationPreferencesBusy(true);
    setNotificationPreferencesError(null);
    void gateway.updateNotificationPreferences(update).then(
      (preferences) => {
        setNotificationPreferences(preferences);
        setNotificationPreferencesBusy(false);
      },
      () => {
        setNotificationPreferencesError('Не удалось сохранить настройки уведомлений.');
        setNotificationPreferencesBusy(false);
      },
    );
  }

  function navigateToNotificationTarget(href: string): void {
    window.history.pushState({}, '', href);
    refreshLocation();
  }

  function handleOpenNotification(
    item: NotificationInboxPage['items'][number],
    href: string,
    navigate: boolean,
  ): void {
    if (item.readAt) {
      if (navigate) navigateToNotificationTarget(href);
      return;
    }
    setNotificationsBusy(true);
    setNotificationsError(null);
    void gateway.markNotificationsRead(item.id).then(
      () => {
        if (navigate) navigateToNotificationTarget(href);
        setNotificationsBusy(false);
      },
      () => {
        setNotificationsError('Не удалось отметить оповещение прочитанным. Повторите переход.');
        setNotificationsBusy(false);
      },
    );
  }

  function handleRetryNotificationInbox(): void {
    if (notificationsBusy) return;
    setNotificationsBusy(true);
    void gateway.listNotifications().then(
      (page) => {
        setNotifications(page);
        setNotificationsInboxUnavailable(false);
        setNotificationsError(null);
        setNotificationsBusy(false);
      },
      () => {
        setNotificationsInboxUnavailable(true);
        setNotificationsError('Лента оповещений временно недоступна.');
        setNotificationsBusy(false);
      },
    );
  }

  function handleSaveProfilePrivacy(input: ProfilePrivacyUpdateRequest): void {
    if (realAccountPreview || profileSettingsPending.current.has('privacy')) return;
    const principal = gateway.quarterCreatePrincipal?.();
    const attempt = {};
    const current = () =>
      profileSettingsAlive.current &&
      gateway.quarterCreatePrincipal?.() === principal &&
      profileSettingsPending.current.get('privacy') === attempt;
    profileSettingsPending.current.set('privacy', attempt);
    setProfilePrivacyBusy(true);
    setProfilePrivacyError(null);
    setProfilePrivacyNotice(null);
    void gateway.updateProfilePrivacy(input).then(
      (settings) => {
        if (!current()) return;
        profileSettingsPending.current.delete('privacy');
        setProfilePrivacy(settings);
        setProfilePrivacyBusy(false);
        setProfilePrivacyNotice('Настройки сохранены');
      },
      () => {
        if (!current()) return;
        profileSettingsPending.current.delete('privacy');
        setProfilePrivacyBusy(false);
        setProfilePrivacyError('Не удалось сохранить. Обновите профиль и повторите.');
      },
    );
  }

  function handleSaveBookingPreferences(input: BookingPreferencesUpdateRequest): void {
    if (realAccountPreview || profileSettingsPending.current.has('preferences')) return;
    const principal = gateway.quarterCreatePrincipal?.();
    const attempt = {};
    const current = () =>
      profileSettingsAlive.current &&
      gateway.quarterCreatePrincipal?.() === principal &&
      profileSettingsPending.current.get('preferences') === attempt;
    profileSettingsPending.current.set('preferences', attempt);
    setBookingPreferencesBusy(true);
    setBookingPreferencesError(null);
    setBookingPreferencesNotice(null);
    void gateway.updateBookingPreferences(input).then(
      (settings) => {
        if (!current()) return;
        profileSettingsPending.current.delete('preferences');
        setBookingPreferences(settings);
        setBookingPreferencesBusy(false);
        setBookingPreferencesNotice('Предпочтения сохранены');
      },
      () => {
        if (!current()) return;
        profileSettingsPending.current.delete('preferences');
        setBookingPreferencesBusy(false);
        setBookingPreferencesError('Не удалось сохранить. Обновите профиль и повторите.');
      },
    );
  }

  function handleAddProfileFriend(): void {
    if (!requestedProfileUserId) return;
    if (profileFriendship && profileFriendship.status !== 'NONE') return;
    setProfileFriendsBusy(true);
    setProfileFriendsError(null);
    void gateway.addProfileFriend(requestedProfileUserId).then(
      (friendship) => {
        setProfileFriendship(friendship);
        setProfileFriendsBusy(false);
      },
      () => {
        setProfileFriendsBusy(false);
        setProfileFriendsError('Не удалось добавить игрока в друзья. Повторите попытку.');
      },
    );
  }

  function handleRemoveProfileFriend(): void {
    if (
      !requestedProfileUserId ||
      profileFriendsBusy ||
      profileFriendship?.userId !== requestedProfileUserId ||
      profileFriendship.status !== 'FRIEND' ||
      !profileFriendship.createdAt
    )
      return;
    if (
      !window.confirm(
        'Удалить игрока из друзей? Чтобы снова стать друзьями, потребуется новая заявка.',
      )
    )
      return;
    const targetUserId = requestedProfileUserId;
    const isCurrentProfile = (): boolean => {
      const route = resolveProtectedRoute(window.location.pathname);
      return route.kind === 'profile' && route.userId === targetUserId;
    };
    setProfileFriendsBusy(true);
    setProfileFriendsError(null);
    void gateway.removeProfileFriend(targetUserId, profileFriendship.createdAt).then(
      (friendship) => {
        setProfileFriendsBusy(false);
        setProfileFriends((current) =>
          current
            ? { items: current.items.filter((friend) => friend.userId !== targetUserId) }
            : current,
        );
        if (isCurrentProfile()) setProfileFriendship(friendship);
      },
      () => {
        setProfileFriendsBusy(false);
        if (isCurrentProfile())
          setProfileFriendsError(
            'Не удалось удалить игрока из друзей. Обновите профиль и повторите попытку.',
          );
      },
    );
  }

  function settleFriendRequest(requestId: string, action: 'accept' | 'decline'): void {
    setFriendRequestBusyId(requestId);
    setFriendRequestsError(null);
    const command =
      action === 'accept'
        ? gateway.acceptProfileFriendRequest(requestId)
        : gateway.declineProfileFriendRequest(requestId);
    void command.then(
      () => {
        setFriendRequests((current) =>
          current.filter((request) => request.requestId !== requestId),
        );
        setFriendRequestBusyId(null);
        if (action === 'accept') setFriendsRevision((revision) => revision + 1);
        if (profileFriendship?.requestId === requestId) {
          void gateway.getProfileFriendship(profileFriendship.userId).then(
            (friendship) => setProfileFriendship(friendship),
            () => undefined,
          );
        }
      },
      () => {
        setFriendRequestBusyId(null);
        setFriendRequestsError(
          action === 'accept'
            ? 'Не удалось принять заявку. Повторите попытку.'
            : 'Не удалось отклонить заявку. Повторите попытку.',
        );
      },
    );
  }

  function handleAcceptFriendRequest(requestId: string): void {
    settleFriendRequest(requestId, 'accept');
  }

  function handleDeclineFriendRequest(requestId: string): void {
    settleFriendRequest(requestId, 'decline');
  }

  if (publicGiftRoute) {
    return (
      <GiftCertificatesPage
        surface="public"
        gateway={{
          getCatalog: gateway.getPublicGiftCertificateCatalog,
          recordOpening: gateway.recordGiftCertificateOpening,
          createOrder: gateway.createPublicGiftCertificateOrder,
          createPayment: gateway.createPublicGiftCertificatePaymentIntent,
          getOrder: gateway.getPublicGiftCertificateOrder,
          downloadCertificate: gateway.downloadPublicGiftCertificate,
        }}
      />
    );
  }

  const checkingSession = auth.session;
  if (returnFailed)
    return (
      <main className="auth-layout" aria-labelledby="bot-return-title">
        <section className="auth-panel">
          <div className="auth-card bot-login">
            <Brand />
            {returnFailed === 'retry' ? (
              <>
                <h1 id="bot-return-title">Не удалось проверить вход</h1>
                <p role="alert">Проверьте соединение и повторите попытку в этом окне.</p>
                <button
                  className="primary-button"
                  type="button"
                  onClick={() => {
                    returnRequest.current = null;
                    setReturnFailed(null);
                    setReturnRetry((value) => value + 1);
                  }}
                >
                  Повторить вход
                </button>
              </>
            ) : (
              <>
                <h1 id="bot-return-title">Вернитесь в окно, где начали вход</h1>
                <p role="alert" className="form-lead">
                  Ссылка открылась в другом браузере, уже использована или устарела.
                </p>
                <p>
                  Если вы открыли ссылку внутри мессенджера или начали вход на компьютере, введите в
                  исходном окне шестизначный код из сообщения бота.
                </p>
              </>
            )}
            <p>Никому не сообщайте код. Если вы не начинали вход, закройте эту страницу.</p>
            <a className="primary-button bot-auth-open" href="/">
              Открыть личный кабинет
            </a>
          </div>
        </section>
      </main>
    );

  if (onboarding && checkingSession) {
    return (
      <ProfileOnboarding
        key={checkingSession.context.user.id}
        api={onboarding}
        userId={checkingSession.context.user.id}
        canLink={
          clientPlatform === 'web' &&
          checkingSession.context.runtimeCapabilities?.playerIdentityLink === true
        }
        gateway={gateway}
        onComplete={completeOnboarding}
        signingOut={auth.busy === 'logout'}
        onLogout={handleLogout}
        onPhoneLogin={() => signOut('phone')}
      />
    );
  }

  if (state.view === 'restoring') {
    return <RallyPage id="restore-title" label="Открываем кабинет" variant="start" />;
  }

  if (state.view === 'home' && state.session) {
    const { context } = state.session;
    const cupDraft =
      tenantKey === 'local-padel' && typeof window !== 'undefined'
        ? readCupSupportHandoffDraft(window.location)
        : undefined;
    if (cupDraft && gateway.issueCupSupportStagingHandoff) {
      return (
        <CupSupportHandoffPage draft={cupDraft} issue={gateway.issueCupSupportStagingHandoff} />
      );
    }
    if (salePath && sales.source) {
      return (
        <WebSalePilotPage
          loading={sales.loading}
          grant={sales.grant}
          source={sales.source}
          path={salePath}
          back={() => {
            setHomeUpcomingRequested(true);
            navigateToNotificationTarget('/');
          }}
        />
      );
    }
    if (protectedRoute.kind === 'profile-games') {
      return (
        <ProfileGamesPage
          key={context.tenant.id + ':' + context.user.id}
          userId={context.user.id}
          loadHistory={gateway.getActivityHistory}
        />
      );
    }
    if (protectedRoute.kind === 'profile-level-history') {
      return (
        <ProfileLevelHistoryPage
          key={context.tenant.id + ':' + context.user.id}
          userId={context.user.id}
          load={gateway.getProfileLevelChanges}
        />
      );
    }
    if (protectedRoute.kind === 'profile') {
      if (!userProfile) {
        if (!profileError) {
          return (
            <RallyPage id="profile-loading-title" label="Загружаем профиль" variant="profile" />
          );
        }
        return (
          <main className="app-shell app-shell-loading" aria-labelledby="profile-loading-title">
            <Brand />
            <section className="loading-card">
              <h1 id="profile-loading-title">Профиль недоступен</h1>
              <p className="error-message" role="alert">
                {profileError}
              </p>
            </section>
          </main>
        );
      }
      return (
        <ProfilePage
          onProfileEdited={({ userId, firstName, lastName, avatarUrl }) => {
            setCompleted((current) =>
              current &&
              current.session === session &&
              current.gateway === gateway &&
              current.status.userId === userId
                ? {
                    ...current,
                    status: {
                      ...current.status,
                      ...(firstName && lastName ? { displayName: firstName + ' ' + lastName } : {}),
                      ...(typeof avatarUrl === 'string' ? { editedAvatar: avatarUrl } : {}),
                    },
                  }
                : current,
            );
          }}
          editorApi={
            showingOwnProfile &&
            clientPlatform === 'web' &&
            session?.context.runtimeCapabilities?.profileEditor
              ? gateway.profileEditor
              : undefined
          }
          subscriptionRenewalAvailable={clientPlatform === 'web'}
          profile={
            showingOwnProfile && checked && userProfile.profile.userId === checked.userId
              ? {
                  ...userProfile,
                  profile: {
                    ...userProfile.profile,
                    displayName: checked.displayName,
                    ...(checked.editedAvatar ? { avatarUrl: checked.editedAvatar } : {}),
                  },
                }
              : userProfile
          }
          {...(showingOwnProfile && checked?.preliminaryLevel != null
            ? { preliminaryLevel: checked.preliminaryLevel }
            : {})}
          {...(showingOwnProfile && checked?.city ? { initialCity: checked.city } : {})}
          onOpenFriends={() => setFriendsRevision((r) => r + 1)}
          onOpenCommunities={() => setCommunitiesRevision((r) => r + 1)}
          onOpenPreferences={requestStations}
          {...(showingOwnProfile && currentLevelRead && !ownPadelLevel
            ? {
                levelPending: currentLevelRead.pending,
                onReloadLevel: () => setProfileLevelReload((value) => value + 1),
              }
            : {})}
          {...(ownPadelLevelRoute === 'profile'
            ? { padelLevel: userProfile.profile.userId === viewerId ? ownPadelLevel : null }
            : {})}
          logoutBusy={state.busy === 'logout'}
          notificationUnreadCount={(notifications?.unreadCount ?? 0) + friendRequests.length}
          privacySettings={profilePrivacy}
          privacyBusy={profilePrivacyBusy}
          privacyError={profilePrivacyError}
          privacyNotice={profilePrivacyNotice}
          bookingPreferences={bookingPreferences}
          bookingPreferencesBusy={bookingPreferencesBusy}
          bookingPreferencesError={bookingPreferencesError}
          bookingPreferencesNotice={bookingPreferencesNotice}
          stationChoices={bookingPreferenceStations}
          subscriptions={profileSubscriptions}
          subscriptionsUnavailable={profileSubscriptionsUnavailable}
          communities={profileCommunities}
          communitiesError={profileCommunitiesError}
          loadCommunityPage={gateway.listMyCommunities}
          friends={profileFriends}
          friendship={profileFriendship}
          friendsBusy={profileFriendsBusy}
          friendsError={profileFriendsError}
          friendRequests={friendRequests}
          friendRequestsError={friendRequestsError}
          friendRequestBusyId={friendRequestBusyId}
          error={state.error}
          {...(showingOwnProfile &&
          clientPlatform === 'web' &&
          !realAccountPreview &&
          context.runtimeCapabilities?.playerIdentityLink === true &&
          !checked &&
          currentLevelRead?.pending &&
          confirmedPlayerSession !== session &&
          !/\d{4}$/.test(context.user.phoneMasked ?? '')
            ? {
                playerLink: {
                  start: (phone: string) => gateway.startIdentitySubjectLink(phone, 'PLAYER_ID'),
                  verify: async (input: {
                    challengeId: string;
                    code: string;
                    playerPhone: string;
                  }) => {
                    const result = await gateway.verifyIdentitySubjectLink(input);
                    setConfirmedPlayerSession(session);
                    setProfileLevelReload((v) => v + 1);
                    return result;
                  },
                },
              }
            : {})}
          subjectLinkAvailable={
            !realAccountPreview && context.runtimeCapabilities?.phoneSubjectLink === true
          }
          {...(!realAccountPreview && context.runtimeCapabilities?.phoneSubjectLink === true
            ? {
                onStartSubjectLink: gateway.startIdentitySubjectLink,
                onVerifySubjectLink: gateway.verifyIdentitySubjectLink,
              }
            : {})}
          {...(!realAccountPreview ? { onSavePrivacy: handleSaveProfilePrivacy } : {})}
          {...(!realAccountPreview
            ? { onSaveBookingPreferences: handleSaveBookingPreferences }
            : {})}
          onAddFriend={handleAddProfileFriend}
          onRemoveFriend={handleRemoveProfileFriend}
          onAcceptFriendRequest={handleAcceptFriendRequest}
          onDeclineFriendRequest={handleDeclineFriendRequest}
          onLogout={handleLogout}
        />
      );
    }
    if (protectedRoute.kind === 'bookings') {
      return (
        <BookingsPage
          key={`${context.tenant.id}:${context.user.id}`}
          bookings={upcomingBookings}
          bookingsFailed={bookingsFailed}
          tenantName={context.tenant.name}
          loadHistory={gateway.getActivityHistory}
          loadRecommendations={() => gateway.listBookingRecommendations({ limit: 20 })}
        />
      );
    }
    if (protectedRoute.kind === 'chats') {
      return (
        <ChatsPage
          key={JSON.stringify([tenantKey, context.user.id, protectedRoute.communityId])}
          initialCommunityId={protectedRoute.communityId}
          page={conversations}
          messages={conversationMessages}
          mode={protectedRoute.mode}
          stationSupport={stationSupportSource}
          {...(context.runtimeCapabilities?.cupSupport === true &&
          gateway.loadCupSupportReplies &&
          gateway.sendCupSupportMessage
            ? {
                cupSupport: {
                  load: gateway.loadCupSupportReplies,
                  send: gateway.sendCupSupportMessage,
                  createMessageId: createMessagingCommandId,
                },
              }
            : {})}
          communityChats={communityChatsSource}
          {...(requestedConversationId ? { selectedConversationId: requestedConversationId } : {})}
          hasExplicitRecipient={Boolean(validChatRecipientId)}
          autoOpenDirect={chatRecipientAutoOpen}
          currentUserId={context.user.id}
          busy={chatsBusy}
          error={chatsError}
          pendingMessage={
            pendingChatMessage?.conversationId === requestedConversationId
              ? pendingChatMessage
              : null
          }
          realtimeState={requestedConversationId ? chatRealtimeState : null}
          hasEarlierMessages={hasEarlierChatMessages}
          canRetrySend={
            pendingChatMessage?.state === 'failed' &&
            pendingChatMessage.conversationId === requestedConversationId
          }
          onCreateDirect={handleCreateDirectConversation}
          attachments={chatAttachments}
          attachmentNotice={chatAttachmentNotice}
          loadMedia={gateway.loadConversationMedia}
          onAttachFiles={handleAttachChatFiles}
          onRemoveAttachment={handleRemoveChatAttachment}
          onSendMessage={handleSendConversationMessage}
          onRetrySend={handleRetryConversationMessage}
          onRefresh={handleRefreshChats}
          onLoadEarlier={handleLoadEarlierChatMessages}
          policyBusy={chatPolicyBusyId !== null && chatPolicyBusyId === requestedConversationId}
          onSetNotificationPolicy={(update) => {
            if (requestedConversationId) {
              handleSetConversationNotificationPolicy(requestedConversationId, update);
            }
          }}
        />
      );
    }
    if (protectedRoute.kind === 'push') {
      if (!webPushConfiguration) {
        return <RallyPage id="push-loading-title" label="Настраиваем уведомления" />;
      }
      return (
        <PushOptInPage
          webPush={devicePush ? { enabled: devicePush.enabled } : webPushConfiguration}
          browserState={devicePush?.state ?? webPushBrowserState}
          busy={notificationsBusy || Boolean(devicePush?.busy)}
          error={devicePush?.error ?? notificationsError}
          ios={iosBrowser}
          returnTo={pushReturnTo}
          onEnable={devicePush?.enable ?? handleEnableWebPush}
        />
      );
    }
    if (protectedRoute.kind === 'notifications') {
      if (!notifications || !webPushConfiguration) {
        if (!notificationsError) {
          return <RallyPage id="notifications-loading-title" label="Загружаем оповещения" />;
        }
        return (
          <main
            className="app-shell app-shell-loading"
            aria-labelledby="notifications-loading-title"
          >
            <Brand />
            <section className="loading-card">
              <h1 id="notifications-loading-title">Оповещения недоступны</h1>
              <p className="error-message" role="alert">
                {notificationsError}
              </p>
            </section>
          </main>
        );
      }
      return (
        <NotificationsPage
          key={session?.context.user.id}
          botGateway={gateway}
          page={notifications}
          webPush={devicePush ? { enabled: devicePush.enabled } : webPushConfiguration}
          browserState={devicePush?.state ?? webPushBrowserState}
          platform={clientPlatform}
          conversations={notificationConversations}
          busy={notificationsBusy || Boolean(devicePush?.busy)}
          error={devicePush?.error ?? notificationsError}
          inboxUnavailable={notificationsInboxUnavailable}
          preferences={notificationPreferences}
          preferencesBusy={notificationPreferencesBusy}
          preferencesError={notificationPreferencesError}
          friendRequests={friendRequests}
          friendRequestsError={friendRequestsError}
          outgoingFriendRequests={outgoingFriendRequests}
          friendRequestBusyId={friendRequestBusyId}
          onAcceptFriendRequest={handleAcceptFriendRequest}
          onDeclineFriendRequest={handleDeclineFriendRequest}
          onEnableWebPush={devicePush?.enable ?? handleEnableWebPush}
          onDisableWebPush={devicePush?.disable ?? handleDisableWebPush}
          onSavePreferences={handleSaveNotificationPreferences}
          onMarkAllRead={handleMarkAllNotificationsRead}
          onRetryInbox={handleRetryNotificationInbox}
          onOpenNotification={handleOpenNotification}
        />
      );
    }
    if (protectedRoute.kind === 'support') {
      return (
        <SupportPage
          key={state.session.context.user.id}
          gateway={gateway}
          readOnly={realAccountPreview}
          {...(protectedRoute.ticketId ? { initialTicketId: protectedRoute.ticketId } : {})}
        />
      );
    }
    if (protectedRoute.kind === 'communities') {
      if (context.runtimeCapabilities?.communityDirectory === false) {
        return <CommunityRuntimeUnavailablePage />;
      }
      return (
        <CommunitiesPage
          tenantName={context.tenant.name}
          loadPage={gateway.listMyCommunities}
          readExperienceEnabled={context.runtimeCapabilities?.communityReadDetail === true}
          {...(context.runtimeCapabilities?.communityCanonical === true
            ? { discoverPage: gateway.discoverCommunities }
            : {})}
        />
      );
    }
    if (protectedRoute.kind === 'community-invite') {
      if (context.runtimeCapabilities?.communityDirectInvites !== true) {
        return <CommunityRuntimeUnavailablePage />;
      }
      return (
        <CommunityInvitePage
          token={communityInviteToken}
          previewInvite={gateway.previewCommunityDirectInvite}
          redeemInvite={gateway.redeemCommunityDirectInvite}
        />
      );
    }
    if (protectedRoute.kind === 'community') {
      if (context.runtimeCapabilities?.communityCanonical === true) {
        return (
          <CommunityDetailPage
            key={protectedRoute.communityId}
            communityId={protectedRoute.communityId}
            communityDirectInvitesEnabled={
              state.session.context.runtimeCapabilities?.communityDirectInvites === true
            }
            loadDetail={gateway.getCommunityDetail}
            loadMembershipState={gateway.getMyCommunityMembershipState}
            joinOrRequestMembership={gateway.joinOrRequestCommunityMembership}
            cancelJoinRequest={gateway.cancelMyCommunityJoinRequest}
            leaveMembership={gateway.leaveCommunity}
            loadInvites={gateway.listCommunityDirectInvites}
            createInvite={gateway.createCommunityDirectInvite}
            revokeInvite={gateway.revokeCommunityDirectInvite}
            loadFeed={gateway.listCommunityFeed}
            issueMediaUpload={gateway.issueCommunityMediaUpload}
            finalizeMediaUpload={gateway.finalizeCommunityMediaUpload}
            getMediaStatus={gateway.getCommunityMediaStatus}
            createPost={gateway.createCommunityPost}
            loadMediaVariant={gateway.downloadCommunityMediaVariant}
            recoverCommunityEvents={gateway.recoverCommunityEvents}
            {...(communityRealtimeTransport
              ? { realtimeTransport: communityRealtimeTransport }
              : {})}
          />
        );
      }
      if (context.runtimeCapabilities?.communityReadDetail === true) {
        return (
          <CommunityReadOnlyPage
            openChat={
              communityChatsSource?.loadMessages
                ? (id) => window.location.assign('/chats/communities/' + encodeURIComponent(id))
                : undefined
            }
            key={protectedRoute.communityId}
            communityId={protectedRoute.communityId}
            feedEnabled={context.runtimeCapabilities?.communityReadFeed === true}
            chatEnabled={context.runtimeCapabilities?.communityReadChat === true}
            ratingEnabled={context.runtimeCapabilities?.communityReadRating === true}
            loadDetail={gateway.getCommunityReadExperienceDetail}
            loadFeed={gateway.listCommunityReadExperienceFeed}
            loadChat={gateway.listCommunityReadExperienceChat}
            loadRating={gateway.getCommunityReadExperienceRating}
          />
        );
      }
      return <CommunityRuntimeUnavailablePage />;
    }
    if (protectedRoute.kind === 'locations') {
      if (!locations) {
        if (!locationsError) {
          return <RallyPage id="locations-loading-title" label="Загружаем клубы" />;
        }
        return (
          <main className="app-shell app-shell-loading" aria-labelledby="locations-loading-title">
            <Brand />
            <section className="loading-card">
              <h1 id="locations-loading-title">Локации недоступны</h1>
              <p className="error-message" role="alert">
                {locationsError}
              </p>
              <a className="secondary-button logout-button" href="/">
                На Главную
              </a>
            </section>
          </main>
        );
      }
      return <LocationsPage locations={locations} />;
    }
    if (protectedRoute.kind === 'location') {
      if (!locationDetail || locationDetail.id !== protectedRoute.locationId) {
        if (!locationsError) {
          return <RallyPage id="location-loading-title" label="Открываем клуб" />;
        }
        return (
          <main className="app-shell app-shell-loading" aria-labelledby="location-loading-title">
            <Brand />
            <section className="loading-card">
              <h1 id="location-loading-title">Карточка недоступна</h1>
              <p className="error-message" role="alert">
                {locationsError}
              </p>
              <a className="secondary-button logout-button" href="/locations">
                К локациям
              </a>
            </section>
          </main>
        );
      }
      return <LocationDetailPage location={locationDetail} />;
    }
    const bookingEventId =
      protectedRoute.kind === 'games'
        ? new URLSearchParams(window.location.search).get('event')
        : null;
    if (clientPlatform === 'android' && protectedRoute.kind === 'games' && !bookingEventId)
      return <NativeGames gateway={gateway} />;
    if (clientPlatform === 'android' && protectedRoute.kind === 'game') {
      return (
        <NativeCreatedGame
          key={`${context.tenant.id}:${context.user.id}:${protectedRoute.gameId}`}
          gateway={gateway}
          gameId={protectedRoute.gameId}
          scope={{ tenantId: context.tenant.id, userId: context.user.id }}
          {...(realtimeBaseUrl ? { publicGameOrigin: realtimeBaseUrl } : {})}
        />
      );
    }
    if (protectedRoute.kind === 'games' || protectedRoute.kind === 'game') {
      return (
        <GamesPage
          gateway={gateway}
          chatNavigationScope={{ tenantKey, userId: context.user.id }}
          joinPrincipal={{ tenantId: context.tenant.id, userId: context.user.id }}
          {...(protectedRoute.kind === 'game' ? { gameId: protectedRoute.gameId } : {})}
          {...(bookingEventId ? { eventId: bookingEventId } : {})}
        />
      );
    }
    if (protectedRoute.kind === 'legacy-game') {
      return (
        <LegacyGameDiscoveryDetail
          key={`${context.tenant.id}:${context.user.id}:${protectedRoute.discoveryId}`}
          id={protectedRoute.discoveryId}
          load={realAccountPreview ? undefined : gateway.listLegacyGameDiscovery}
        />
      );
    }
    if (protectedRoute.kind === 'game-create') {
      if (realAccountPreview) {
        return (
          <GameCreateSchedulePage
            key={`${context.tenant.id}:${context.user.id}`}
            gateway={gateway}
          />
        );
      }
      const query = new URLSearchParams(window.location.search);
      const scheduleView =
        !query.has('paymentReturn') &&
        (query.get('view') === 'schedule' ||
          (clientPlatform === 'web' &&
            gateway.listGameCreateSlots &&
            gateway.getGameCreateScheduleQuote &&
            query.get('view') !== 'legacy' &&
            query.get('quarterCreate') !== '1' &&
            query.get('commercialCreate') !== '1'));
      const createGamePrincipal = {
        tenantId: state.session.context.tenant.id,
        userId: state.session.context.user.id,
      };
      if (scheduleView) {
        return (
          <CreateGamePage
            key={`${createGamePrincipal.tenantId}:${createGamePrincipal.userId}`}
            gateway={gateway}
            principal={createGamePrincipal}
            useSchedule
          />
        );
      }
      if (clientPlatform === 'android')
        return (
          <QuarterCreatePanel
            gamesHref="/"
            gateway={gateway}
            principal={createGamePrincipal}
            navigate={(url) => {
              window.history.pushState(null, '', url);
              window.dispatchEvent(new PopStateEvent('popstate'));
            }}
          />
        );
      return (
        <CreateGamePage
          key={`${createGamePrincipal.tenantId}:${createGamePrincipal.userId}`}
          gateway={gateway}
          principal={createGamePrincipal}
        />
      );
    }
    if (protectedRoute.kind === 'trainings') {
      return (
        <TrainingsPage
          key={`${context.tenant.id}:${context.user.id}`}
          gateway={gateway}
          principal={{ tenantId: context.tenant.id, userId: context.user.id }}
          {...(typeof window !== 'undefined' &&
          new URLSearchParams(window.location.search).get('event')
            ? { eventId: new URLSearchParams(window.location.search).get('event')! }
            : {})}
        />
      );
    }
    if (protectedRoute.kind === 'tournament-chat') {
      if (
        !gateway.tournamentChatPrincipal ||
        !gateway.tournamentChatPrincipal() ||
        !gateway.sendTournamentChatMessage ||
        !gateway.getTournamentChatRequest ||
        !gateway.getTournamentChatHistory
      )
        return (
          <main>
            <h1>Чат турнира пока недоступен</h1>
            <a href="/games">К событиям</a>
          </main>
        );
      return (
        <TournamentChatPage
          key={`${context.tenant.id}:${context.user.id}:${protectedRoute.tournamentId}`}
          tournamentId={protectedRoute.tournamentId}
          principal={{ tenantId: context.tenant.id, userId: context.user.id }}
          gateway={{
            tournamentChatPrincipal: gateway.tournamentChatPrincipal,
            sendTournamentChatMessage: gateway.sendTournamentChatMessage,
            getTournamentChatRequest: gateway.getTournamentChatRequest,
            getTournamentChatHistory: gateway.getTournamentChatHistory,
            ...(gateway.getTournamentChatReadPosition &&
            gateway.advanceTournamentChatRead &&
            gateway.getTournamentChatReadRequest
              ? {
                  getTournamentChatReadPosition: gateway.getTournamentChatReadPosition,
                  advanceTournamentChatRead: gateway.advanceTournamentChatRead,
                  getTournamentChatReadRequest: gateway.getTournamentChatReadRequest,
                }
              : {}),
          }}
        />
      );
    }
    if (protectedRoute.kind === 'tournaments') {
      const tournamentId =
        typeof window === 'undefined'
          ? null
          : new URLSearchParams(window.location.search).get('event');
      if (!tournamentId) return <TournamentDirectoryPage gateway={gateway} />;
      return (
        <TournamentDetailPage
          key={`${context.tenant.id}:${context.user.id}`}
          gateway={gateway}
          tournamentId={tournamentId}
          chatAvailable={
            clientPlatform === 'web' &&
            Boolean(gateway.tournamentChatPrincipal?.() && gateway.getTournamentChatHistory)
          }
          principal={{ tenantId: context.tenant.id, userId: context.user.id }}
        />
      );
    }
    if (protectedRoute.kind === 'subscriptions') {
      return (
        <>
          {clientPlatform !== 'web' && gateway.monthlyPurchase ? (
            <MonthlyPurchasePanel
              gateway={gateway.monthlyPurchase}
              principal={{ tenantId: context.tenant.id, userId: context.user.id }}
            />
          ) : null}
          <SubscriptionsPage
            key={`${context.tenant.id}:${context.user.id}`}
            loadDashboard={gateway.getHomeDashboard}
            {...(protectedRoute.subscriptionId
              ? { subscriptionId: protectedRoute.subscriptionId }
              : {})}
            onNavigate={(href, method) => {
              if (method === 'back') {
                window.history.back();
                return;
              }
              if (method === 'replace') window.history.replaceState({}, '', href);
              else window.history.pushState({}, '', href);
              refreshLocation();
            }}
          />
        </>
      );
    }
    if (protectedRoute.kind === 'gift-certificates') {
      return (
        <GiftCertificatesPage
          surface="user"
          gateway={{
            getCatalog: gateway.getPublicGiftCertificateCatalog,
            recordOpening: gateway.recordGiftCertificateOpening,
            createOrder: gateway.createGiftCertificateOrder,
            createPayment: gateway.createGiftCertificatePaymentIntent,
            getOrder: gateway.getGiftCertificateOrder,
            downloadCertificate: gateway.downloadGiftCertificate,
          }}
        />
      );
    }
    if (protectedRoute.kind === 'section' || protectedRoute.kind === 'not-found') {
      const title =
        protectedRoute.kind === 'section' ? protectedRoute.title : 'Страница не найдена';
      return (
        <main className="app-shell app-shell-loading" aria-labelledby="route-title">
          <Brand />
          <section className="loading-card">
            <h1 id="route-title">{title}</h1>
            <p>
              {protectedRoute.kind === 'section'
                ? 'Раздел подключается к API ПадлхАБ.'
                : 'Проверьте адрес или вернитесь на Главную.'}
            </p>
            <a className="secondary-button logout-button" href="/">
              Вернуться на Главную
            </a>
          </section>
        </main>
      );
    }
    const currentHomeRead =
      homeRead &&
      homeRead.session === session &&
      homeRead.gateway === gateway &&
      homeRead.limit === homeLimit
        ? homeRead
        : null;
    // On history navigation the shell can already be warm. Mount with this visit's
    // promises, without waiting for either network response.
    if (
      ((!homeBase || !homeBookingPreferencesResolved) && !currentHomeRead?.cache?.snapshot) ||
      (isHomeRoute &&
        clientPlatform === 'web' &&
        gateway.listHomeBookingRecommendations &&
        !currentHomeRead)
    ) {
      const homeActions = (
        <>
          <button
            className="secondary-button logout-button"
            type="button"
            onClick={() => {
              setHomeError(null);
              setHomeReloadToken((token) => token + 1);
            }}
          >
            Обновить
          </button>
          <button
            className="secondary-button logout-button"
            type="button"
            disabled={state.busy === 'logout'}
            onClick={handleLogout}
          >
            {state.busy === 'logout' ? 'Выходим…' : 'Выйти'}
          </button>
        </>
      );
      if (!homeError) {
        return (
          <RallyPage id="home-loading-title" label="Открываем кабинет" variant="start">
            {homeActions}
          </RallyPage>
        );
      }
      return (
        <main className="app-shell app-shell-loading" aria-labelledby="home-loading-title">
          <Brand />
          <section className="loading-card">
            <h1 id="home-loading-title">Главная недоступна</h1>
            <p className="error-message" role="alert">
              {homeError}
            </p>
            {homeActions}
          </section>
        </main>
      );
    }
    return (
      <>
        <HomePushPrompt
          scope={pushScope}
          key={`${context.tenant.id}:${context.user.id}`}
          gateway={gateway}
          clientPlatform={clientPlatform}
          {...(devicePush ? { devicePush } : {})}
        />
        <HomeDashboardPage
          key={`${context.tenant.id}:${context.user.id}:${homeLimit}`}
          {...(currentHomeRead ? { earlyRecommendations: currentHomeRead } : {})}
          {...sales.home}
          startWithMyBookings={!!sales.source && homeUpcomingRequested}
          dashboard={homeBase}
          homePreferences={homeBookingPreferencesResolved ? bookingPreferences : null}
          viewerFallback={context.user}
          viewer={homeViewer}
          {...(ownPadelLevelRoute === 'home' ? { viewerPadelLevel: ownPadelLevel } : {})}
          upcoming={homeUpcoming}
          tenantName={context.tenant.name}
          layoutVariant={
            protectedRoute.kind === 'home-v2'
              ? 'v2'
              : protectedRoute.kind === 'home-v3'
                ? 'v3'
                : 'default'
          }
          recommendationDisplay={
            bookingPreferences?.recommendationDisplay ??
            currentHomeRead?.cache?.snapshot?.display ??
            'CARDS'
          }
          notificationUnreadCount={(notifications?.unreadCount ?? 0) + friendRequests.length}
          loadCommunityPage={gateway.listMyCommunities}
          communityPageSize={10}
          loadBookingRecommendations={(input) =>
            gateway.listHomeBookingRecommendations
              ? gateway.listHomeBookingRecommendations(input)
              : gateway.listBookingRecommendations(input)
          }
          recordPromotionEngagement={(promotionId, kind) =>
            gateway.recordPromotionEngagement(promotionId, kind)
          }
          loadActivityHistory={gateway.getActivityHistory}
          logoutBusy={state.busy === 'logout'}
          error={state.error}
          onRetryViewer={() => {
            setHomeViewer(null);
            setHomeViewerReloadToken((token) => token + 1);
          }}
          onActivateUpcoming={() => setHomeUpcomingRequested(true)}
          onDeactivateUpcoming={() => setHomeUpcomingRequested(false)}
          onRetryUpcoming={() => {
            setHomeUpcoming(null);
            setHomeUpcomingReloadToken((token) => token + 1);
          }}
          onLogout={handleLogout}
        />
      </>
    );
  }

  const isRequesting = state.busy === 'request-code';
  const isVerifying = state.busy === 'verify-code';
  const isStartingViva = state.busy === 'start-viva';
  const isStartingAuth = isStartingViva || botBusy !== null;
  const botLoginAvailable =
    clientPlatform === 'web' &&
    Boolean(
      gateway.startBotAuth &&
      gateway.getBotAuthAttempt &&
      gateway.completeBotAuth &&
      gateway.cancelBotAuth,
    );
  const botAuthRemainingSeconds = botAuthFlow
    ? Math.max(0, Math.ceil((Date.parse(botAuthFlow.expiresAt) - currentTime) / 1000))
    : 0;
  const botAuthTerminal =
    botAuthFlow !== null &&
    (botAuthFlow.status === 'EXPIRED' ||
      botAuthFlow.status === 'CANCELLED' ||
      botAuthFlow.status === 'FAILED' ||
      botAuthFlow.status === 'CONSUMED');
  const resendSeconds = state.challenge
    ? Math.max(0, Math.ceil((Date.parse(state.challenge.resendAt) - currentTime) / 1000))
    : 0;
  const errorId = state.error ? 'auth-error' : undefined;

  const legalAcceptances = (
    <div className="legal-acceptances">
      <label className="legal-acceptance">
        <input
          type="checkbox"
          checked={state.publicOfferAccepted}
          disabled={isStartingAuth}
          onChange={() => dispatch({ type: 'acceptance-toggled', acceptance: 'public-offer' })}
        />
        <span>
          Принимаю условия{' '}
          <a href="https://padlhub.ru/docs" target="_blank" rel="noreferrer">
            публичной оферты
          </a>
        </span>
      </label>
      <label className="legal-acceptance">
        <input
          type="checkbox"
          checked={state.personalDataPolicyAccepted}
          disabled={isStartingAuth}
          onChange={() => dispatch({ type: 'acceptance-toggled', acceptance: 'personal-data' })}
        />
        <span>
          Даю согласие на{' '}
          <a href="https://padlhub.ru/politica" target="_blank" rel="noreferrer">
            обработку персональных данных
          </a>
        </span>
      </label>
    </div>
  );
  const waitingForBotCode = Boolean(botAuthFlow && !botAuthTerminal);
  const botResendSeconds = botAuthFlow
    ? Math.max(0, Math.ceil((botAuthFlow.resendAt - currentTime) / 1000))
    : 0;
  return (
    <main className="auth-layout" aria-labelledby="auth-title" data-tenant-key={tenantKey}>
      <section className="auth-panel">
        <div className={botLoginOpen ? 'auth-card bot-login' : 'auth-card'}>
          <Brand />
          {botLoginOpen ? (
            <>
              <h1 id="auth-title">Вход по коду</h1>
              <p className="bot-login-intro">Через Telegram и MAX</p>
              <form onSubmit={handleBotAuthCodeSubmit} noValidate aria-busy={Boolean(botBusy)}>
                <div className="bot-field-heading">
                  <label htmlFor="bot-phone">Номер телефона</label>
                  {waitingForBotCode ? (
                    <button
                      className="text-button"
                      type="button"
                      disabled={Boolean(botBusy)}
                      onClick={() => cancelBotAuth(true)}
                    >
                      Изменить
                    </button>
                  ) : null}
                </div>
                <input
                  ref={botPhoneInput}
                  id="bot-phone"
                  name="tel"
                  className="text-input"
                  type="tel"
                  inputMode="tel"
                  autoComplete="tel"
                  placeholder="+7 999 000-00-00"
                  value={state.phoneInput}
                  readOnly={waitingForBotCode}
                  required
                  disabled={Boolean(botBusy)}
                  aria-invalid={Boolean(botAuthError && !waitingForBotCode)}
                  onPaste={(event) => {
                    const pasted = normalizePhoneE164(event.clipboardData.getData('text'));
                    if (pasted && !waitingForBotCode) {
                      event.preventDefault();
                      dispatch({ type: 'phone-changed', value: pasted });
                      setBotAuthError(null);
                    }
                  }}
                  onChange={(event) => {
                    handlePhoneChange(event);
                    setBotAuthError(null);
                  }}
                />
                <div className="bot-field-heading">
                  <label htmlFor="bot-auth-code">Код из сообщения</label>
                  {waitingForBotCode ? (
                    <span role="timer" aria-label="Осталось времени">
                      {Math.floor(botAuthRemainingSeconds / 60)}:
                      {String(botAuthRemainingSeconds % 60).padStart(2, '0')}
                    </span>
                  ) : null}
                </div>
                <input
                  ref={botCodeInput}
                  id="bot-auth-code"
                  name="bot-auth-code"
                  className="text-input otp-input"
                  type="text"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  placeholder="••••••"
                  aria-invalid={Boolean(botAuthError && waitingForBotCode)}
                  aria-describedby={botAuthFlow ? 'bot-instructions' : undefined}
                  value={botAuthCompletionCode}
                  disabled={!waitingForBotCode || Boolean(botBusy)}
                  onChange={(event) => {
                    setBotAuthCompletionCode(
                      event.currentTarget.value.replace(/\D/g, '').slice(0, 6),
                    );
                    setBotAuthError(null);
                  }}
                />
                {botAuthFlow ? (
                  <p id="bot-instructions" role="status">
                    {botAuthStatusMessage(botAuthFlow.status)}
                  </p>
                ) : null}
                {!botAuthFlow ? legalAcceptances : null}
                {botAuthError ? (
                  <p id="auth-error" className="error-message" role="alert">
                    {botAuthError}
                  </p>
                ) : null}
                <button
                  className="primary-button"
                  type="submit"
                  disabled={
                    Boolean(botBusy) || (waitingForBotCode && botAuthCompletionCode.length !== 6)
                  }
                >
                  {botBusy === 'start'
                    ? 'Запрашиваем код…'
                    : botBusy === 'complete'
                      ? 'Проверяем код…'
                      : waitingForBotCode
                        ? 'Войти по коду'
                        : 'Получить код'}
                </button>
              </form>
              {botAuthFlow?.status === 'CREATED' ? (
                <div className="bot-login-fallback">
                  <p>Первый вход или код не пришёл? Поделитесь своим номером в Telegram.</p>
                  <a
                    className="bot-auth-open"
                    href={botAuthFlow.botUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    Авторизоваться в боте
                  </a>
                  {botAuthFlow.maxBotUrl ? (
                    <a
                      className="bot-max-link"
                      href={botAuthFlow.maxBotUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      Поделиться номером в MAX
                    </a>
                  ) : null}
                  <BotLoginQr url={botAuthFlow.botUrl} />
                </div>
              ) : null}
              {waitingForBotCode && !botResendSeconds ? (
                <button
                  className="text-button"
                  type="button"
                  disabled={Boolean(botBusy)}
                  onClick={startBotAuth}
                >
                  Получить новый код
                </button>
              ) : null}
              <button
                className="text-button auth-alternative"
                type="button"
                disabled={Boolean(botBusy)}
                onClick={() => cancelBotAuth()}
              >
                Другие способы входа
              </button>
            </>
          ) : state.view === 'oauth' ? (
            <>
              <h1 id="auth-title" className="auth-badge">
                Войти в личный кабинет
              </h1>

              {iosWeb ? (
                <div id="ios-oauth-guidance" className="ios-auth-guidance" role="note">
                  <strong>Если вы открыли сайт в Telegram</strong>
                  <span>
                    Войдите по СМС. Для входа через Яндекс нажмите ••• → «Открыть в Safari».
                  </span>
                </div>
              ) : null}

              <div className="viva-login-options" aria-label="Способ входа">
                {clientPlatform === 'web' ? (
                  <button
                    className="viva-login-button"
                    type="button"
                    aria-describedby={iosWeb ? 'ios-oauth-guidance' : undefined}
                    disabled={isStartingAuth}
                    onClick={() => startYandexOAuth()}
                  >
                    <VivaProviderIcon provider="yandex" />
                    <span>Yandex</span>
                  </button>
                ) : null}
                {botLoginAvailable ? (
                  <button
                    className="viva-login-button"
                    type="button"
                    disabled={isStartingAuth}
                    onClick={() => setBotLoginOpen(true)}
                  >
                    Войти через Telegram или MAX
                  </button>
                ) : null}
                {iosWeb ? (
                  <button
                    className="viva-login-button"
                    type="button"
                    disabled={isStartingAuth}
                    onClick={() => dispatch({ type: 'edit-phone' })}
                  >
                    Войти по СМС
                  </button>
                ) : null}
              </div>

              {legalAcceptances}

              {state.error ? (
                <p id="auth-error" className="error-message" role="alert">
                  {state.error}
                </p>
              ) : null}
              {!iosWeb ? (
                <button
                  className="text-button auth-alternative"
                  type="button"
                  disabled={isStartingAuth}
                  onClick={() => dispatch({ type: 'edit-phone' })}
                >
                  Войти по номеру телефона
                </button>
              ) : null}
            </>
          ) : state.view === 'phone' ? (
            <>
              <span className="step-label">Шаг 1 из 2</span>
              <h1 id="auth-title">Вход по номеру</h1>
              <p className="form-lead">
                {localPreview
                  ? 'Локальный тестовый вход. СМС не отправляется.'
                  : 'Мы отправим короткий код для подтверждения.'}
              </p>

              <form
                onSubmit={handlePhoneSubmit}
                noValidate
                aria-busy={isRequesting || isStartingViva}
              >
                <label htmlFor="phone">Номер телефона</label>
                <input
                  ref={phoneInput}
                  id="phone"
                  name="phone"
                  className="text-input"
                  type="tel"
                  inputMode="tel"
                  autoComplete="tel"
                  value={state.phoneInput}
                  placeholder="+7 999 000-00-01"
                  aria-describedby={`phone-help${errorId ? ` ${errorId}` : ''}`}
                  aria-invalid={Boolean(state.error)}
                  disabled={isRequesting || isStartingViva}
                  required
                  onChange={handlePhoneChange}
                />
                <p id="phone-help" className="field-help">
                  Укажите российский номер с кодом +7.
                </p>

                <div className="legal-acceptances">
                  <label className="legal-acceptance">
                    <input
                      type="checkbox"
                      checked={state.publicOfferAccepted}
                      disabled={isRequesting || isStartingViva}
                      onChange={() =>
                        dispatch({ type: 'acceptance-toggled', acceptance: 'public-offer' })
                      }
                    />
                    <span>
                      Принимаю условия{' '}
                      <a href="https://padlhub.ru/docs" target="_blank" rel="noreferrer">
                        публичной оферты
                      </a>
                    </span>
                  </label>
                  <label className="legal-acceptance">
                    <input
                      type="checkbox"
                      checked={state.personalDataPolicyAccepted}
                      disabled={isRequesting || isStartingViva}
                      onChange={() =>
                        dispatch({ type: 'acceptance-toggled', acceptance: 'personal-data' })
                      }
                    />
                    <span>
                      Даю согласие на{' '}
                      <a href="https://padlhub.ru/politica" target="_blank" rel="noreferrer">
                        обработку персональных данных
                      </a>
                    </span>
                  </label>
                </div>

                {state.error ? (
                  <p id="auth-error" className="error-message" role="alert">
                    {state.error}
                  </p>
                ) : null}
                {state.notice ? (
                  <p className="notice-message" role="status" aria-live="polite">
                    {state.notice}
                  </p>
                ) : null}

                <PrimaryButton
                  className="primary-button"
                  type="submit"
                  disabled={isRequesting || isStartingViva}
                  aria-busy={isRequesting || isStartingViva}
                >
                  {isRequesting ? 'Отправляем…' : 'Получить код'}
                </PrimaryButton>
              </form>

              {import.meta.env.DEV && !realAccountPreview ? (
                <p className="dev-hint">Тестовый вход: +79990000001 / 0000</p>
              ) : null}
              {clientPlatform === 'web' &&
              !communityInviteToken &&
              !localPreview &&
              !realAccountPreview ? (
                <button
                  className="text-button auth-alternative"
                  type="button"
                  onClick={() => dispatch({ type: 'oauth-view' })}
                >
                  ← Другие способы входа
                </button>
              ) : null}
            </>
          ) : (
            <>
              <span className="step-label">Шаг 2 из 2</span>
              <h1 id="auth-title">Введите код</h1>
              <p className="form-lead">
                {localPreview
                  ? 'Введите тестовый код 0000. СМС не отправляется.'
                  : `Код из четырёх цифр отправлен на ${state.challenge?.maskedPhone}.`}
              </p>

              <form onSubmit={handleCodeSubmit} noValidate aria-busy={isVerifying || isRequesting}>
                <label htmlFor="otp">{localPreview ? 'Тестовый код' : 'Код из СМС'}</label>
                <input
                  ref={codeInput}
                  id="otp"
                  name="otp"
                  className="text-input otp-input"
                  type="text"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  pattern="[0-9]{4}"
                  maxLength={4}
                  value={state.code}
                  aria-describedby={`otp-help${errorId ? ` ${errorId}` : ''}`}
                  aria-invalid={Boolean(state.error)}
                  disabled={isVerifying || isRequesting}
                  required
                  onChange={handleCodeChange}
                />
                <p id="otp-help" className="field-help">
                  Можно вставить код целиком.
                </p>

                {state.error ? (
                  <p id="auth-error" className="error-message" role="alert">
                    {state.error}
                  </p>
                ) : null}
                {state.notice ? (
                  <p className="notice-message" role="status" aria-live="polite">
                    {localPreview ? 'Тестовый код готов.' : state.notice}
                  </p>
                ) : null}

                <PrimaryButton
                  className="primary-button"
                  type="submit"
                  disabled={isVerifying || isRequesting}
                  aria-busy={isVerifying}
                >
                  {isVerifying ? 'Проверяем…' : 'Войти'}
                </PrimaryButton>
              </form>

              <div className="form-actions">
                <button
                  className="text-button"
                  type="button"
                  disabled={isVerifying || isRequesting}
                  onClick={() => dispatch({ type: 'edit-phone' })}
                >
                  Изменить номер
                </button>
                <button
                  className="text-button"
                  type="button"
                  disabled={isVerifying || isRequesting || !state.phoneE164 || resendSeconds > 0}
                  onClick={() => {
                    if (state.phoneE164) requestCode(state.phoneE164);
                  }}
                >
                  {isRequesting
                    ? 'Отправляем…'
                    : resendSeconds > 0
                      ? `Новый код через ${resendSeconds} с`
                      : 'Получить новый код'}
                </button>
              </div>
            </>
          )}
          <BusyStatus action={state.busy} />
        </div>
      </section>
    </main>
  );
}
