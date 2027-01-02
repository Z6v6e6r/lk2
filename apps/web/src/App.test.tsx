// @vitest-environment jsdom

import '@testing-library/jest-dom/vitest';
import { StrictMode } from 'react';
import { takeBotReturn } from './bot-return.js';
import {
  act,
  cleanup,
  configure,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ApiClientError, type PlayerLevelState } from '@phub/api-sdk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const realtimeMocks = vi.hoisted(() => ({
  connect: vi.fn(() => ({ stop: vi.fn() })),
}));

vi.mock('./chat-realtime-client.js', () => ({ connectChatRealtime: realtimeMocks.connect }));

import { App } from './App.js';
import { installMobileNavigation } from '../../mobile/src/navigation.js';
import type { TournamentLocalResult, TournamentLocalInput } from '@phub/api-contracts';
import { consumeCommunityInviteToken } from './community-invite-token.js';
import { prepareCreateGameAttempt } from './create-game-attempt.js';
import { rememberGameChatNavigation } from './game-chat-navigation.js';
import { rememberAuthContinuation } from './push-opt-in.js';
import type {
  AuthGateway,
  AuthenticatedSession,
  BookingPreferences,
  BookingRecommendationPage,
  CommunityMembershipPage,
  HomeBase,
  HomeDashboard,
  NotificationInboxPage,
  NotificationPreferencesView,
  PlayerProfileView,
  PublicGiftCertificateCatalog,
  UserUpcomingBookings,
} from './auth-gateway.js';

configure({ asyncUtilTimeout: 3_000 });

const session: AuthenticatedSession = {
  context: {
    user: {
      id: '00000000-0000-4000-8000-000000000001',
      displayName: 'Анна Петрова',
      phoneMasked: '+7 *** ***-**-01',
    },
    tenant: {
      id: '00000000-0000-4000-8000-000000000002',
      key: 'padlhub',
      name: 'ПадлхАБ',
    },
    roles: ['client'],
    permissions: ['profile.read'],
  },
};

const cupProjectedLevel: PlayerLevelState = {
  sportCode: 'PADEL',
  scaleVersion: 1,
  levels: [],
  projectionStatus: 'PROJECTED',
  currentLevel: {
    playerId: session.context.user.id,
    sportCode: 'PADEL',
    levelId: 'synthetic-level',
    source: 'MANUAL',
    numericValue: 4.70001,
    code: 'B+',
    title: 'B+',
    rank: 5,
    scaleVersion: 1,
    updatedAt: '2026-11-25T00:00:00.000Z',
  },
};

function pendingPlayerLevel() {
  let resolve!: (value: PlayerLevelState) => void;
  const promise = new Promise<PlayerLevelState>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}

const homeDashboard: HomeDashboard = {
  snapshot: {
    version: 'home-v1-test',
    generatedAt: '2026-07-15T09:00:00.000Z',
    staleAt: '2026-07-15T09:01:00.000Z',
    source: 'LOCAL_MOCK',
  },
  profile: {
    userId: session.context.user.id,
    displayName: session.context.user.displayName,
    firstName: 'Анна',
    avatarUrl: null,
    phoneLast4: '0001',
    balanceMinor: 54000,
    currency: 'RUB',
    level: { label: 'C+', value: 3.8, assessmentRequired: false },
  },
  counters: { unreadChats: 2, upcomingEvents: 1, activeSubscriptions: 1 },
  quickActions: [
    {
      id: 'play',
      title: 'Найти игру',
      subtitle: 'Открытые игры рядом',
      route: '/games',
      tone: 'violet',
    },
  ],
  upcoming: [
    {
      id: '751fe6a8-b0b1-4b2b-873d-a2d785c4e191',
      kind: 'game',
      title: 'Американо · уровень C',
      startsAt: '2026-07-16T18:00:00.000Z',
      venue: 'ПадлхАБ · корт 2',
      status: 'confirmed',
      route: '/games/751fe6a8-b0b1-4b2b-873d-a2d785c4e191',
    },
  ],
  subscriptions: [
    {
      id: '24793a5a-0931-4a76-8600-267015be0ac9',
      title: 'Лето · Падел · Спорт',
      status: 'active',
      remainingUnits: 8,
      validUntil: '2026-09-15T00:00:00.000Z',
      route: '/subscriptions/24793a5a-0931-4a76-8600-267015be0ac9',
    },
  ],
  communities: [
    {
      id: '42c05c91-da23-4dc5-bf97-3d136a2d12bd',
      title: 'Padel Friends',
      logoUrl: null,
      isVerified: true,
      unreadChatCount: 2,
      route: '/communities/42c05c91-da23-4dc5-bf97-3d136a2d12bd',
    },
    {
      id: '2abf4d16-35d5-445b-91ff-75676469ad12',
      title: 'Тест',
      logoUrl: null,
      isVerified: false,
      unreadChatCount: 0,
      route: '/communities/2abf4d16-35d5-445b-91ff-75676469ad12',
    },
  ],
  promotion: null,
  promotions: { rotationEnabled: false, intervalSeconds: 6, items: [] },
  locations: [
    {
      id: 'a8df730b-6a67-41a5-8772-48bca84f73bc',
      title: 'Селигерская',
      courtCount: 5,
      imageUrl: null,
      route: '/locations/a8df730b-6a67-41a5-8772-48bca84f73bc',
    },
  ],
  additionalLinks: [
    { id: 'promotions', title: 'Все акции', route: '/promotions' },
    {
      id: 'gift_certificates',
      title: 'Подарочные сертификаты',
      route: '/gift-certificates',
    },
    { id: 'offers', title: 'Предложения', route: '/offers' },
  ],
  capabilities: {
    canCreateGame: true,
    canManageTournaments: false,
    canViewCommunities: true,
  },
};

const homeBase: HomeBase = {
  snapshot: {
    version: 'home-base-v1-test',
    generatedAt: '2026-07-15T09:00:00.000Z',
    source: 'LOCAL_PROJECTION',
    completeness: 'PARTIAL',
  },
  viewerUserId: session.context.user.id,
  quickActions: homeDashboard.quickActions,
  communities: {
    status: 'READY',
    revision: '1',
    observedAt: '2026-07-15T09:00:00.000Z',
    staleAt: '2026-07-15T09:05:00.000Z',
    value: homeDashboard.communities,
  },
  promotions: {
    status: 'READY',
    revision: '1',
    observedAt: '2026-07-15T09:00:00.000Z',
    staleAt: '2026-07-15T09:05:00.000Z',
    value: {
      hero: homeDashboard.promotions,
      standard: homeDashboard.promotions,
    },
  },
  locations: homeDashboard.locations,
  additionalLinks: homeDashboard.additionalLinks,
  capabilities: homeDashboard.capabilities,
};

const userProfile: PlayerProfileView = {
  profile: {
    userId: homeDashboard.profile.userId,
    displayName: homeDashboard.profile.displayName,
    firstName: 'Анна',
    avatarUrl: null,
    ...(homeDashboard.profile.level ? { level: homeDashboard.profile.level } : {}),
  },
  privateAccount: {
    phoneLast4: '0001',
    ...(homeDashboard.profile.balanceMinor === undefined
      ? {}
      : { balanceMinor: homeDashboard.profile.balanceMinor }),
    ...(homeDashboard.profile.currency === undefined
      ? {}
      : { currency: homeDashboard.profile.currency }),
  },
  reachable: true,
  access: {
    audience: 'SELF',
    tier: 'SELF',
    visibleSections: ['BASIC', 'PLAYER_LEVEL', 'PLAYER_RATING', 'PRIVATE_ACCOUNT'],
    contact: { status: 'HIDDEN', reason: 'SELF_PROFILE' },
    chat: { status: 'HIDDEN', reason: 'SELF_PROFILE' },
  },
};
const profilePrivacy = {
  contactPolicy: 'AUTHORIZED' as const,
  chatPolicy: 'AUTHORIZED' as const,
  version: 1,
  updatedAt: '2026-07-17T12:00:00.000Z',
};
const upcomingBookings: UserUpcomingBookings = {
  state: 'READY',
  version: homeDashboard.snapshot.version,
  generatedAt: homeDashboard.snapshot.generatedAt,
  staleAt: homeDashboard.snapshot.staleAt,
  items: homeDashboard.upcoming,
};
const notificationInbox: NotificationInboxPage = {
  unreadCount: 1,
  items: [
    {
      id: '3e0ea679-e151-41ab-8c82-4b5da38a0fd4',
      category: 'BOOKING_REMINDER',
      title: 'Игра уже скоро',
      body: 'Начало сегодня в 18:00.',
      deepLink: '/games/751fe6a8-b0b1-4b2b-873d-a2d785c4e191',
      createdAt: '2026-07-16T15:00:00.000Z',
    },
  ],
};
const notificationPreferences: NotificationPreferencesView = {
  categories: [
    {
      category: 'MESSAGING',
      channels: [
        {
          channel: 'IN_APP',
          enabled: true,
          timezone: 'Europe/Moscow',
          available: true,
        },
        {
          channel: 'PUSH',
          enabled: true,
          timezone: 'Europe/Moscow',
          available: false,
        },
      ],
    },
  ],
};
const communityMemberships: CommunityMembershipPage = {
  items: homeDashboard.communities,
};
const bookingPreferences: BookingPreferences = {
  favoriteStationIds: [],
  preferredTimeWindows: [{ weekday: 'ANY', startsAt: '09:00', endsAt: '22:00' }],
  useHistory: true,
  recommendFriends: true,
  recommendationDisplay: 'CARDS',
  version: 0,
  updatedAt: null,
};
const bookingRecommendations: BookingRecommendationPage = {
  version: 'a'.repeat(64),
  generatedAt: '2026-07-18T09:00:00.000Z',
  staleAt: '2026-07-18T09:05:00.000Z',
  personalization: 'BASIC',
  items: [],
  nextCursor: null,
};
const giftCertificateCatalog: PublicGiftCertificateCatalog = {
  id: '11111111-1111-4111-8111-111111111111',
  catalogNumber: 1,
  title: 'Подарочные сертификаты',
  availableFrom: null,
  availableTo: null,
  flowSteps: ['DESIGN', 'DENOMINATION', 'REVIEW'],
  policy: {
    validityStart: 'ISSUE',
    validityDays: 365,
    activationDeadlineDays: null,
    scheduledDeliveryEnabled: false,
    emailAttachmentEnabled: false,
  },
  designs: [
    {
      id: '22222222-2222-4222-8222-222222222222',
      key: 'classic',
      audience: 'UNIVERSAL',
      title: 'Классический',
      description: null,
      imageUrl: 'https://cdn.padlhub.test/gift/classic.webp',
      alt: 'Сертификат',
      codeXPercent: 5.1,
      codeYPercent: 88,
      amountXPercent: 78.3,
      amountYPercent: 88,
      active: true,
      sortOrder: 10,
    },
  ],
  denominations: [
    {
      id: '33333333-3333-4333-8333-333333333333',
      amountMinor: 500_000,
      currency: 'RUB',
      active: true,
      sortOrder: 10,
    },
  ],
  publishedAt: '2026-07-19T10:00:00.000Z',
};

function createGateway(overrides: Partial<AuthGateway> = {}): AuthGateway {
  return {
    restoreSession: vi.fn().mockResolvedValue(null),
    requestCode: vi.fn().mockResolvedValue({
      challengeId: 'challenge-1',
      maskedPhone: '+7 *** ***-**-01',
      expiresAt: '2026-07-11T12:05:00.000Z',
      resendAt: '2026-07-11T12:01:00.000Z',
    }),
    verifyCode: vi.fn().mockResolvedValue(session),
    startIdentitySubjectLink: vi.fn().mockResolvedValue({
      challengeId: 'subject-link-challenge-1',
      maskedPhone: '+7 *** ***-**-01',
      expiresAt: '2026-07-11T12:05:00.000Z',
      resendAt: '2026-07-11T12:01:00.000Z',
    }),
    verifyIdentitySubjectLink: vi.fn().mockResolvedValue({ status: 'linked' }),
    startVivaOAuth: vi.fn().mockResolvedValue(undefined),
    startYandexOAuth: vi.fn().mockResolvedValue(undefined),
    getVivaAccessToken: vi.fn().mockReturnValue(undefined),
    refreshVivaAccessToken: vi.fn().mockResolvedValue('viva-access-token'),
    getRoutingPlan: vi.fn().mockResolvedValue({
      revision: '1',
      mode: 'PADLHUB_ONLY',
      issuedAt: '2026-07-15T08:00:00.000Z',
      expiresAt: '2099-07-15T08:01:00.000Z',
      operations: [],
    }),
    getSelfProfile: vi.fn().mockResolvedValue(homeDashboard.profile),
    getUserProfile: vi.fn().mockResolvedValue(homeDashboard.profile),
    getPlayerProfile: vi.fn().mockResolvedValue(userProfile),
    getProfilePrivacy: vi.fn().mockResolvedValue(profilePrivacy),
    updateProfilePrivacy: vi.fn().mockResolvedValue(profilePrivacy),
    listProfileFriends: vi.fn().mockResolvedValue({ items: [] }),
    getProfileFriendship: vi.fn().mockResolvedValue({
      userId: '6a81e965-c508-4321-812c-4be323606a70',
      status: 'NONE',
      createdAt: null,
      requestId: null,
    }),
    removeProfileFriend: vi.fn().mockResolvedValue({
      userId: '6a81e965-c508-4321-812c-4be323606a70',
      status: 'NONE',
      createdAt: null,
      requestId: null,
    }),
    addProfileFriend: vi.fn().mockResolvedValue({
      userId: '6a81e965-c508-4321-812c-4be323606a70',
      status: 'PENDING_OUTGOING',
      createdAt: '2026-07-26T10:00:00.000Z',
      requestId: '18f7c9a6-8a1b-4c27-9d0e-3e34bb4c2b91',
    }),
    listProfileFriendRequests: vi.fn().mockResolvedValue({ items: [] }),
    acceptProfileFriendRequest: vi.fn().mockResolvedValue({
      userId: '6a81e965-c508-4321-812c-4be323606a70',
      status: 'FRIEND',
      createdAt: '2026-07-26T10:00:00.000Z',
      requestId: null,
    }),
    declineProfileFriendRequest: vi.fn().mockResolvedValue({
      userId: '6a81e965-c508-4321-812c-4be323606a70',
      status: 'NONE',
      createdAt: null,
      requestId: null,
    }),
    getBookingPreferences: vi.fn().mockResolvedValue(bookingPreferences),
    updateBookingPreferences: vi.fn().mockResolvedValue(bookingPreferences),
    getUpcomingBookings: vi.fn().mockResolvedValue(upcomingBookings),
    listBookingRecommendations: vi.fn().mockResolvedValue(bookingRecommendations),
    recordPromotionEngagement: vi.fn().mockResolvedValue({ accepted: true }),
    listTrainingSchedule: vi.fn().mockResolvedValue({
      version: 'a'.repeat(64),
      generatedAt: '2026-07-30T09:00:00.000Z',
      staleAt: '2026-07-30T09:01:00.000Z',
      items: [],
    }),
    listEventCatalog: vi.fn().mockResolvedValue({
      state: 'READY',
      snapshotVersion: 'a'.repeat(64),
      generatedAt: '2026-07-30T09:00:00.000Z',
      staleAt: '2026-07-30T09:01:00.000Z',
      items: [],
      nextCursor: null,
      totalMatched: 0,
      facets: { kinds: [], categories: [], stations: [] },
      sourceStatus: [{ source: 'SCHEDULE', localDate: null, state: 'READY', errorCode: null }],
    }),
    continueEventCatalog: vi.fn().mockRejectedValue(new Error('CATALOG_CURSOR_INVALID')),
    getHomeBase: vi.fn().mockResolvedValue(homeBase),
    getHomeDashboard: vi.fn().mockResolvedValue(homeDashboard),
    getPublicGiftCertificateCatalog: vi.fn().mockRejectedValue(new Error('GIFT_CATALOG_MISSING')),
    createPublicGiftCertificateOrder: vi.fn().mockRejectedValue(new Error('GIFT_SALE_DISABLED')),
    createPublicGiftCertificatePaymentIntent: vi
      .fn()
      .mockRejectedValue(new Error('GIFT_SALE_DISABLED')),
    getPublicGiftCertificateOrder: vi.fn().mockRejectedValue(new Error('GIFT_ORDER_NOT_FOUND')),
    downloadPublicGiftCertificate: vi
      .fn()
      .mockRejectedValue(new Error('GIFT_CERTIFICATE_ARTIFACT_NOT_READY')),
    createGiftCertificateOrder: vi.fn().mockRejectedValue(new Error('GIFT_SALE_DISABLED')),
    createGiftCertificatePaymentIntent: vi.fn().mockRejectedValue(new Error('GIFT_SALE_DISABLED')),
    getGiftCertificateOrder: vi.fn().mockRejectedValue(new Error('GIFT_ORDER_NOT_FOUND')),
    downloadGiftCertificate: vi
      .fn()
      .mockRejectedValue(new Error('GIFT_CERTIFICATE_ARTIFACT_NOT_READY')),
    listPublicGames: vi.fn().mockResolvedValue({ items: [], nextCursor: null }),
    listMyGames: vi.fn().mockResolvedValue({ items: [], nextCursor: null }),
    getActivityHistory: vi.fn().mockResolvedValue({
      items: [],
      nextCursor: null,
      freshness: 'FRESH',
      coverage: 'COMPLETE',
      generatedAt: '2026-07-21T09:00:00.000Z',
    }),
    getGame: vi.fn().mockRejectedValue(new Error('GAME_NOT_FOUND')),
    createGame: vi.fn().mockRejectedValue(new Error('GAME_COMMAND_NOT_CONFIGURED')),
    cancelGame: vi.fn().mockRejectedValue(new Error('GAME_COMMAND_NOT_CONFIGURED')),
    joinGame: vi.fn().mockRejectedValue(new Error('GAME_COMMAND_NOT_CONFIGURED')),
    leaveGame: vi.fn().mockRejectedValue(new Error('GAME_COMMAND_NOT_CONFIGURED')),
    joinGameWaitlist: vi.fn().mockRejectedValue(new Error('GAME_COMMAND_NOT_CONFIGURED')),
    leaveGameWaitlist: vi.fn().mockRejectedValue(new Error('GAME_COMMAND_NOT_CONFIGURED')),
    submitGameResult: vi.fn().mockRejectedValue(new Error('GAME_COMMAND_NOT_CONFIGURED')),
    confirmGameResult: vi.fn().mockRejectedValue(new Error('GAME_COMMAND_NOT_CONFIGURED')),
    disputeGameResult: vi.fn().mockRejectedValue(new Error('GAME_COMMAND_NOT_CONFIGURED')),
    getGameOperation: vi.fn().mockRejectedValue(new Error('GAME_COMMAND_NOT_CONFIGURED')),
    listLocations: vi.fn<AuthGateway['listLocations']>().mockResolvedValue({ items: [] }),
    getLocation: vi
      .fn<AuthGateway['getLocation']>()
      .mockRejectedValue(new Error('LOCATION_NOT_FOUND')),
    listMyCommunities: vi.fn().mockResolvedValue(communityMemberships),
    getCommunityReadExperienceDetail: vi.fn().mockRejectedValue(new Error('NOT_CONFIGURED')),
    listCommunityReadExperienceFeed: vi.fn().mockRejectedValue(new Error('NOT_CONFIGURED')),
    listCommunityReadExperienceChat: vi.fn().mockRejectedValue(new Error('NOT_CONFIGURED')),
    getCommunityReadExperienceRating: vi.fn().mockRejectedValue(new Error('NOT_CONFIGURED')),
    issueRealtimeTicket: vi.fn().mockResolvedValue({
      ticket: 'one-time-realtime-ticket-that-is-long-enough',
      expiresAt: '2026-08-04T10:00:30.000Z',
    }),
    discoverCommunities: vi.fn().mockResolvedValue({ items: [] }),
    getCommunityDetail: vi.fn().mockRejectedValue(new Error('COMMUNITY_NOT_FOUND')),
    getMyCommunityMembershipState: vi.fn().mockResolvedValue({
      communityId: '11111111-1111-4111-8111-111111111111',
      membershipStatus: 'NONE',
      role: null,
      membershipRevision: 0,
      joinRequest: null,
      joinAction: 'REQUEST_TO_JOIN',
      updatedAt: null,
    }),
    joinOrRequestCommunityMembership: vi
      .fn()
      .mockRejectedValue(new Error('COMMUNITY_COMMAND_UNAVAILABLE')),
    cancelMyCommunityJoinRequest: vi
      .fn()
      .mockRejectedValue(new Error('COMMUNITY_COMMAND_UNAVAILABLE')),
    leaveCommunity: vi.fn().mockRejectedValue(new Error('COMMUNITY_COMMAND_UNAVAILABLE')),
    listCommunityFeed: vi.fn().mockResolvedValue({
      items: [],
      watermark: '2026-08-04T10:00:00.000Z',
    }),
    recoverCommunityEvents: vi.fn().mockResolvedValue({
      items: [],
      afterSequence: 0,
      latestSequence: 0,
      retainedFromSequence: 1,
      hasMore: false,
    }),
    createCommunityPost: vi.fn().mockRejectedValue(new Error('COMMUNITY_COMMAND_UNAVAILABLE')),
    issueCommunityMediaUpload: vi.fn().mockRejectedValue(new Error('COMMUNITY_MEDIA_UNAVAILABLE')),
    finalizeCommunityMediaUpload: vi
      .fn()
      .mockRejectedValue(new Error('COMMUNITY_MEDIA_UNAVAILABLE')),
    getCommunityMediaStatus: vi.fn().mockRejectedValue(new Error('COMMUNITY_MEDIA_UNAVAILABLE')),
    downloadCommunityMediaVariant: vi
      .fn()
      .mockRejectedValue(new Error('COMMUNITY_MEDIA_UNAVAILABLE')),
    previewCommunityDirectInvite: vi
      .fn()
      .mockRejectedValue(new Error('COMMUNITY_DIRECT_INVITE_NOT_FOUND')),
    redeemCommunityDirectInvite: vi
      .fn()
      .mockRejectedValue(new Error('COMMUNITY_DIRECT_INVITE_NOT_FOUND')),
    listCommunityDirectInvites: vi.fn().mockResolvedValue({ items: [] }),
    createCommunityDirectInvite: vi
      .fn()
      .mockRejectedValue(new Error('COMMUNITY_COMMAND_UNAVAILABLE')),
    revokeCommunityDirectInvite: vi
      .fn()
      .mockRejectedValue(new Error('COMMUNITY_COMMAND_UNAVAILABLE')),
    getProfileLevelChanges: vi.fn().mockResolvedValue({
      userId: session.context.user.id,
      items: [
        {
          changedAt: '2026-07-20T12:00:00.000Z',
          levelLabel: 'C',
          levelValue: 3.1,
        },
      ],
    }),
    listConversations: vi.fn().mockResolvedValue({ items: [] }),
    listStationSupportStations: vi.fn().mockResolvedValue([]),
    listStationSupportDialogs: vi.fn().mockResolvedValue([]),
    listStationSupportMessages: vi.fn().mockResolvedValue([]),
    sendStationSupportMessage: vi.fn().mockRejectedValue(new Error('SUPPORT_PROVIDER_UNAVAILABLE')),
    uploadStationSupportAttachment: vi
      .fn()
      .mockRejectedValue(new Error('SUPPORT_ATTACHMENTS_UNAVAILABLE')),
    loadStationSupportAttachment: vi
      .fn()
      .mockRejectedValue(new Error('SUPPORT_ATTACHMENT_NOT_FOUND')),
    createRealtimeTicket: vi.fn().mockRejectedValue(new Error('REALTIME_MESSAGING_DISABLED')),
    createDirectConversation: vi.fn().mockRejectedValue(new Error('MESSAGING_HTTP_DISABLED')),
    getOrCreateGameConversation: vi
      .fn()
      .mockRejectedValue(new Error('CONTEXTUAL_MESSAGING_DISABLED')),
    listConversationMessages: vi.fn().mockResolvedValue({ messages: [] }),
    sendConversationMessage: vi.fn().mockRejectedValue(new Error('MESSAGING_HTTP_DISABLED')),
    issueConversationMediaUpload: vi.fn().mockRejectedValue(new Error('MESSAGING_MEDIA_DISABLED')),
    finalizeConversationMediaUpload: vi
      .fn()
      .mockRejectedValue(new Error('MESSAGING_MEDIA_DISABLED')),
    getConversationMedia: vi.fn().mockRejectedValue(new Error('MESSAGING_MEDIA_DISABLED')),
    loadConversationMedia: vi.fn().mockResolvedValue(new Blob(['attachment-bytes'])),
    markConversationRead: vi.fn().mockResolvedValue({
      outcome: 'ok',
      readThroughSequence: 0,
      changed: false,
      replayed: false,
    }),
    setConversationNotificationPolicy: vi.fn().mockResolvedValue({
      outcome: 'ok',
      policy: { level: 'ALL', muted: false },
      changed: true,
    }),
    listNotifications: vi.fn().mockResolvedValue(notificationInbox),
    markNotificationsRead: vi.fn().mockResolvedValue(undefined),
    getNotificationPreferences: vi.fn().mockResolvedValue(notificationPreferences),
    updateNotificationPreferences: vi.fn().mockResolvedValue(notificationPreferences),
    getWebPushConfiguration: vi.fn().mockResolvedValue({
      enabled: false,
      reason: 'GLOBAL_GATE_DISABLED',
    }),
    registerWebPushEndpoint: vi.fn().mockResolvedValue({
      outcome: 'updated',
      endpointId: 'c3889c99-b0e3-4a3d-b3e8-a5c99af730ea',
      installationId: 'cb728115-fe62-4917-bf8f-dc8d4aa67545',
      status: 'ACTIVE',
      replayed: false,
    }),
    revokeWebPushEndpoint: vi.fn().mockResolvedValue({
      outcome: 'updated',
      endpointId: 'c3889c99-b0e3-4a3d-b3e8-a5c99af730ea',
      installationId: 'cb728115-fe62-4917-bf8f-dc8d4aa67545',
      status: 'REVOKED',
      replayed: false,
    }),
    logout: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  };
}

function createMemoryStorage(): Storage {
  const values = new Map<string, string>();
  return {
    get length() {
      return values.size;
    },
    clear: () => values.clear(),
    getItem: (key) => (values.has(key) ? (values.get(key) as string) : null),
    key: (index) => [...values.keys()][index] ?? null,
    removeItem: (key) => {
      values.delete(key);
    },
    setItem: (key, value) => {
      values.set(key, String(value));
    },
  };
}

interface FakeXhrEvent {
  readonly lengthComputable?: boolean;
  readonly loaded?: number;
  readonly total?: number;
}

type FakeXhrListener = (event: FakeXhrEvent) => void;

class FakeXhrTarget {
  private readonly listeners = new Map<string, FakeXhrListener[]>();

  addEventListener(type: string, listener: FakeXhrListener): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }

  emit(type: string, event: FakeXhrEvent = {}): void {
    for (const listener of this.listeners.get(type) ?? []) listener(event);
  }
}

/**
 * Minimal canvas double for the photo re-encode: jsdom offers drawing and encoding primitives that
 * answer with a fixed WebP payload, while the decoder itself is stubbed separately.
 */
class FakeOffscreenCanvas {
  constructor(
    readonly width: number,
    readonly height: number,
  ) {}

  getContext(): { drawImage: () => void } {
    return { drawImage: () => undefined };
  }

  convertToBlob(input: { readonly type: string }): Promise<Blob> {
    return Promise.resolve(new Blob([new Uint8Array(128)], { type: input.type }));
  }
}

/** Minimal XMLHttpRequest double so the upload progress path is exercised in jsdom. */
class FakeXmlHttpRequest {
  static readonly instances: FakeXmlHttpRequest[] = [];

  method = '';
  url = '';
  status = 0;
  sentBody: Document | XMLHttpRequestBodyInit | null = null;
  readonly requestHeaders = new Map<string, string>();
  readonly upload = new FakeXhrTarget();
  private readonly listeners = new Map<string, FakeXhrListener[]>();

  open(method: string, url: string): void {
    this.method = method;
    this.url = url;
  }

  setRequestHeader(name: string, value: string): void {
    this.requestHeaders.set(name, value);
  }

  addEventListener(type: string, listener: FakeXhrListener): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }

  send(body: Document | XMLHttpRequestBodyInit | null): void {
    this.sentBody = body;
    FakeXmlHttpRequest.instances.push(this);
  }

  abort(): void {
    this.emit('abort');
  }

  emitProgress(loaded: number, total: number): void {
    this.upload.emit('progress', { lengthComputable: true, loaded, total });
  }

  finish(status: number): void {
    this.status = status;
    this.emit('load');
  }

  private emit(type: string, event: FakeXhrEvent = {}): void {
    for (const listener of this.listeners.get(type) ?? []) listener(event);
  }
}

beforeEach(() => {
  FakeXmlHttpRequest.instances.length = 0;
  // Node 26 shadows jsdom's `localStorage` with a getter that stays undefined
  // unless an explicit --localstorage-file is passed, and jsdom reports the
  // property as undefined rather than missing. Install a browser-equivalent
  // in-memory Storage so the recovery-draft tests exercise real behavior.
  if (window.localStorage) return;
  try {
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      value: createMemoryStorage(),
    });
  } catch {
    // A non-configurable host property would keep the limitation visible.
  }
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  realtimeMocks.connect.mockClear();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  // Node 26 exposes a `localStorage` getter that stays undefined without an
  // explicit storage file, so jsdom's implementation can be shadowed here.
  window.localStorage?.clear();
  window.sessionStorage.clear();
  window.history.replaceState({}, '', '/');
});

async function openPhoneLogin(user: ReturnType<typeof userEvent.setup>): Promise<void> {
  await user.click(await screen.findByRole('button', { name: 'Войти по номеру телефона' }));
  await user.click(screen.getByRole('checkbox', { name: /публичной оферты/i }));
  await user.click(screen.getByRole('checkbox', { name: /обработку персональных данных/i }));
}

describe('PadlHub web authentication', () => {
  it('requires consent and a valid phone, clears stale proof on phone edit', async () => {
    const expiresAt = new Date(Date.now() + 300000).toISOString();
    const startBotAuth = vi.fn().mockResolvedValue({
      attemptId: 'attempt',
      botUrl: 'https://t.me/test',
      presenceCode: '345678',
      expiresAt,
    });
    const cancelBotAuth = vi.fn().mockResolvedValue(undefined);
    const gateway = createGateway({
      startBotAuth,
      cancelBotAuth,
      getBotAuthAttempt: vi.fn().mockResolvedValue({ state: 'CREATED', expiresAt }),
      completeBotAuth: vi.fn().mockRejectedValue({ code: 'AUTH_CODE_INVALID' }),
    });
    const user = userEvent.setup();
    render(<App gateway={gateway} tenantKey="padlhub" />);
    await user.click(await screen.findByRole('button', { name: 'Войти через Telegram или MAX' }));
    const request = screen.getByRole('button', { name: 'Получить код' });
    await user.click(request);
    expect(screen.getByRole('alert')).toHaveTextContent('Проверьте номер');
    await user.type(screen.getByLabelText('Номер телефона'), '9990000001');
    await user.click(request);
    expect(screen.getByRole('alert')).toHaveTextContent('Подтвердите публичную');
    expect(startBotAuth).not.toHaveBeenCalled();
    await user.click(screen.getByRole('checkbox', { name: /публичной оферты/i }));
    await user.click(screen.getByRole('checkbox', { name: /обработку персональных данных/i }));
    await user.click(request);
    await user.type(screen.getByLabelText('Код из сообщения'), '000012');
    await user.click(screen.getByRole('button', { name: 'Войти по коду' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Код не подошёл');
    await user.click(screen.getByRole('button', { name: 'Изменить' }));
    expect(cancelBotAuth).toHaveBeenCalledWith('attempt');
    expect(screen.getByLabelText('Код из сообщения')).toHaveValue('');
    expect(screen.getByLabelText('Номер телефона')).toHaveFocus();
    expect(screen.queryByRole('link', { name: 'Авторизоваться в боте' })).not.toBeInTheDocument();
  });

  it('never completes from polling alone', async () => {
    const attemptId = 'ed120c5d-0a4f-45f7-8b1d-7f6a1e2d3c4b';
    const expiresAt = new Date(Date.now() + 600_000).toISOString();
    const startBotAuth = vi.fn().mockResolvedValue({
      attemptId,
      botUrl: 'https://t.me/synthetic_padelhub_bot?start=auth_' + attemptId,
      presenceCode: '123456',
      expiresAt,
    });
    const getBotAuthAttempt = vi.fn().mockResolvedValue({ state: 'APPROVED', expiresAt });
    const completeBotAuth = vi.fn().mockResolvedValue(session);
    const gateway = createGateway({
      startBotAuth,
      getBotAuthAttempt,
      completeBotAuth,
      cancelBotAuth: vi.fn().mockResolvedValue(undefined),
    });
    const user = userEvent.setup();
    render(<App gateway={gateway} tenantKey="padlhub" />);
    expect(
      await screen.findByRole('button', { name: 'Войти через Telegram или MAX' }),
    ).toBeVisible();
    await user.click(screen.getByRole('checkbox', { name: /публичной оферты/i }));
    await user.click(screen.getByRole('checkbox', { name: /обработку персональных данных/i }));
    await user.click(screen.getByRole('button', { name: 'Войти через Telegram или MAX' }));
    expect(startBotAuth).not.toHaveBeenCalled();
    const number = screen.getByLabelText('Номер телефона');
    expect(number).toHaveFocus();
    expect(screen.getByLabelText('Код из сообщения')).toBeDisabled();
    await user.type(number, '9990000001');
    await user.click(screen.getByRole('button', { name: 'Получить код' }));
    expect(startBotAuth).toHaveBeenCalledWith({
      phoneE164: '+79990000001',
      provider: 'TELEGRAM',
      acceptance: { publicOfferAccepted: true, personalDataPolicyAccepted: true },
    });
    expect(await screen.findByText(/Телефон подтверждён/)).toBeVisible();
    expect(completeBotAuth).not.toHaveBeenCalled();
  });

  it('scrubs the fragment and exchanges it exactly once before restoring any other session', async () => {
    const attemptId = 'ed120c5d-0a4f-45f7-8b1d-7f6a1e2d3c4b';
    const returnToken = 't'.repeat(43);
    window.history.replaceState(null, '', '/#bot-return=' + attemptId + '.' + returnToken);
    const proof = takeBotReturn(window);
    expect(window.location.hash).toBe('');
    if (!proof) throw new Error('Missing return proof');
    const completeBotAuth = vi.fn().mockResolvedValue(session);
    const restoreSession = vi.fn();
    render(
      <StrictMode>
        <App
          gateway={createGateway({ completeBotAuth, restoreSession })}
          tenantKey="padlhub"
          botReturn={proof}
        />
      </StrictMode>,
    );
    expect(await screen.findByRole('heading', { name: 'Анна Петрова' })).toBeVisible();
    expect(completeBotAuth).toHaveBeenCalledTimes(1);
    expect(completeBotAuth).toHaveBeenCalledWith({ attemptId, returnToken });
    expect(restoreSession).not.toHaveBeenCalled();
  });

  it('guides a messenger browser without the initiating cookie back to the computer', async () => {
    const gateway = createGateway({
      completeBotAuth: vi.fn().mockRejectedValue({ status: 410, code: 'AUTH_CODE_EXPIRED' }),
    });
    render(
      <App
        gateway={gateway}
        tenantKey="padlhub"
        botReturn={{ attemptId: 'test', returnToken: 't'.repeat(43) }}
      />,
    );
    expect(
      await screen.findByText(/внутри мессенджера или начали вход на компьютере/),
    ).toBeVisible();
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  });

  it('retries a transient failure with the same proof in memory', async () => {
    const completeBotAuth = vi
      .fn()
      .mockRejectedValueOnce({ status: 503 })
      .mockResolvedValueOnce(session);
    const gateway = createGateway({ completeBotAuth });
    const proof = { attemptId: 'test', returnToken: 'a'.repeat(43) };
    render(<App gateway={gateway} tenantKey="padlhub" botReturn={proof} />);
    await userEvent.click(await screen.findByRole('button', { name: 'Повторить вход' }));
    expect(await screen.findByRole('heading', { name: 'Анна Петрова' })).toBeVisible();
    expect(completeBotAuth.mock.calls).toEqual([[proof], [proof]]);
  });

  it('passes the presence code inside the bot link and completes the manual completion-code path', async () => {
    const attemptId = 'ed120c5d-0a4f-45f7-8b1d-7f6a1e2d3c4b';
    const expiresAt = new Date(Date.now() + 600_000).toISOString();
    const startBotAuth = vi.fn().mockResolvedValue({
      attemptId,
      botUrl: 'https://t.me/synthetic_padelhub_bot?start=auth_' + attemptId + '_123456',
      presenceCode: '123456',
      expiresAt,
    });
    const getBotAuthAttempt = vi.fn().mockResolvedValue({ state: 'CREATED', expiresAt });
    const completeBotAuth = vi.fn().mockResolvedValue(session);
    const gateway = createGateway({
      startBotAuth,
      getBotAuthAttempt,
      completeBotAuth,
      cancelBotAuth: vi.fn().mockResolvedValue(undefined),
    });
    const user = userEvent.setup();
    render(<App gateway={gateway} tenantKey="padlhub" />);
    expect(
      await screen.findByRole('button', { name: 'Войти через Telegram или MAX' }),
    ).toBeVisible();
    await user.click(screen.getByRole('checkbox', { name: /публичной оферты/i }));
    await user.click(screen.getByRole('checkbox', { name: /обработку персональных данных/i }));
    await user.click(screen.getByRole('button', { name: 'Войти через Telegram или MAX' }));
    expect(await screen.findByRole('heading', { name: 'Вход по коду' })).toBeVisible();
    await user.paste('8 (999) 000-00-01');
    expect(screen.getByLabelText('Номер телефона')).toHaveValue('+79990000001');
    await user.click(screen.getByRole('button', { name: 'Получить код' }));
    expect(screen.getByLabelText('Код из сообщения')).toHaveFocus();
    expect(screen.queryByText('123456')).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Авторизоваться в боте' })).toHaveAttribute(
      'href',
      'https://t.me/synthetic_padelhub_bot?start=auth_' + attemptId + '_123456',
    );
    await user.click(screen.getByText('Открыть бота на телефоне по QR-коду'));
    expect(screen.getByRole('img', { name: 'QR-код для перехода в бота' })).toBeVisible();
    await user.click(screen.getByLabelText('Код из сообщения'));
    await user.paste('654 321');
    await user.click(screen.getByRole('button', { name: 'Войти по коду' }));
    expect(completeBotAuth).toHaveBeenCalledWith({ attemptId, completionCode: '654321' });
    expect(await screen.findByRole('heading', { name: 'Анна Петрова' })).toBeVisible();
  });

  it.each([false, true])(
    'uses phone verification in local preview without OAuth (iPhone=%s)',
    async (iphone) => {
      if (iphone) vi.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue('iPhone');
      vi.stubEnv('DEV', true);
      vi.stubEnv('VITE_LK2_LOCAL_PREVIEW', '1');
      const gateway = createGateway();
      const user = userEvent.setup();
      render(<App gateway={gateway} tenantKey="padlhub" />);

      const phone = await screen.findByRole('textbox', { name: 'Номер телефона' });
      expect(screen.queryByRole('button', { name: /Viva|Yandex/ })).not.toBeInTheDocument();
      expect(screen.getByText('Локальный тестовый вход. СМС не отправляется.')).toBeVisible();
      expect(screen.queryByRole('note')).not.toBeInTheDocument();
      await user.clear(phone);
      await user.type(phone, '+79990000001');
      await user.click(screen.getByRole('checkbox', { name: /публичной оферты/i }));
      await user.click(screen.getByRole('checkbox', { name: /обработку персональных данных/i }));
      await user.click(screen.getByRole('button', { name: 'Получить код' }));
      expect(gateway.requestCode).toHaveBeenCalledWith('+79990000001');
      await user.type(await screen.findByRole('textbox', { name: 'Тестовый код' }), '0000');
      expect(screen.queryByText(/Код отправлен на номер/)).not.toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Войти' }));
      expect(gateway.verifyCode).toHaveBeenCalledWith({
        challengeId: 'challenge-1',
        code: '0000',
        acceptance: { publicOfferAccepted: true, personalDataPolicyAccepted: true },
      });
      expect(await screen.findByRole('heading', { name: 'Анна Петрова' })).toBeVisible();
    },
  );

  it.each([
    [false, '1'],
    [true, '0'],
    [true, undefined],
  ])(
    'preserves OAuth entry outside the explicit dev preview (DEV=%s, flag=%s)',
    async (dev, flag) => {
      vi.stubEnv('DEV', dev);
      vi.stubEnv('VITE_LK2_LOCAL_PREVIEW', flag);
      render(<App gateway={createGateway()} tenantKey="padlhub" />);
      expect(await screen.findByRole('button', { name: 'Yandex' })).toBeVisible();
      expect(
        screen.queryByText('Локальный тестовый вход. СМС не отправляется.'),
      ).not.toBeInTheDocument();
    },
  );

  it('uses real SMS login in the explicit dev account preview without OAuth or mock guidance', async () => {
    vi.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue('iPhone');
    vi.stubEnv('DEV', true);
    vi.stubEnv('VITE_LK2_REAL_ACCOUNT', '1');
    const gateway = createGateway();
    const user = userEvent.setup();
    render(<App gateway={gateway} tenantKey="padlhub" />);

    const phone = await screen.findByRole('textbox', { name: 'Номер телефона' });
    expect(screen.queryByRole('button', { name: /Viva|Yandex/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Войти через Viva/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('note')).not.toBeInTheDocument();
    expect(screen.queryByText(/Тестовый вход|СМС не отправляется|0000/)).not.toBeInTheDocument();

    await user.clear(phone);
    await user.type(phone, '+79990000001');
    await user.click(screen.getByRole('checkbox', { name: /публичной оферты/i }));
    await user.click(screen.getByRole('checkbox', { name: /обработку персональных данных/i }));
    await user.click(screen.getByRole('button', { name: 'Получить код' }));

    expect(gateway.requestCode).toHaveBeenCalledWith('+79990000001');
    const code = await screen.findByRole('textbox', { name: 'Код из СМС' });
    await user.type(code, '1234');
    await user.click(screen.getByRole('button', { name: 'Войти' }));
    expect(gateway.verifyCode).toHaveBeenCalledWith({
      challengeId: 'challenge-1',
      code: '1234',
      acceptance: { publicOfferAccepted: true, personalDataPolicyAccepted: true },
    });
  });

  it('ignores the real account flag outside development', async () => {
    vi.stubEnv('DEV', false);
    vi.stubEnv('VITE_LK2_REAL_ACCOUNT', '1');
    render(<App gateway={createGateway()} tenantKey="padlhub" />);

    expect(await screen.findByRole('button', { name: 'Yandex' })).toBeVisible();
    expect(screen.queryByRole('textbox', { name: 'Номер телефона' })).not.toBeInTheDocument();
  });

  it('opens the read-only schedule from the usual game creation entry in the real account preview', async () => {
    window.history.replaceState({}, '', '/games/new?new=1');
    vi.stubEnv('DEV', true);
    vi.stubEnv('VITE_LK2_REAL_ACCOUNT', '1');
    const stationId = 'a8df730b-6a67-41a5-8772-48bca84f73bc';
    const gateway = createGateway({
      restoreSession: vi.fn().mockResolvedValue(session),
      listLocations: vi.fn().mockResolvedValue({
        items: [
          {
            id: stationId,
            title: 'Селигерская',
            city: 'Москва',
            courtCount: 3,
            coverImageUrl: null,
            route: `/locations/${stationId}`,
          },
        ],
      }),
      listGameCreateSlots: vi.fn().mockResolvedValue({ slots: [] }),
      getGameCreateScheduleQuote: vi.fn(),
      createGame: vi.fn(),
    });
    render(<App gateway={gateway} tenantKey="padlhub" />);

    expect(await screen.findByRole('heading', { name: 'Выберите клуб' })).toBeVisible();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Селигерская' }));
    expect(await screen.findByRole('heading', { name: 'Дата и время' })).toBeVisible();
    expect(gateway.listGameCreateSlots).toHaveBeenCalledWith(
      expect.objectContaining({ stationId }),
    );
    expect(gateway.createGame).not.toHaveBeenCalled();
  });

  it('disables profile save commands in the real account preview', async () => {
    window.history.replaceState({}, '', '/profile');
    vi.stubEnv('DEV', true);
    vi.stubEnv('VITE_LK2_REAL_ACCOUNT', '1');
    const updateProfilePrivacy = vi.fn<AuthGateway['updateProfilePrivacy']>();
    const gateway = createGateway({
      restoreSession: vi.fn().mockResolvedValue(session),
      updateProfilePrivacy,
    });
    const user = userEvent.setup();
    render(<App gateway={gateway} tenantKey="padlhub" />);

    await user.click(await screen.findByRole('button', { name: /^Видимость профиля/ }));
    const privacyRegion = await screen.findByRole('region', { name: 'Кто может связаться' });
    expect(within(privacyRegion).getByRole('button', { name: 'Сохранить' })).toBeDisabled();
    expect(updateProfilePrivacy).not.toHaveBeenCalled();
  });

  it('captures a DIRECT invite from the fragment and immediately removes it from the URL', () => {
    const replaceState = vi.fn();
    const token = 'z'.repeat(43);

    expect(
      consumeCommunityInviteToken(
        { pathname: '/community-invite', search: '?source=share', hash: `#${token}` },
        { state: { test: true }, replaceState },
      ),
    ).toBe(token);
    expect(replaceState).toHaveBeenCalledWith({ test: true }, '', '/community-invite?source=share');
  });

  it('retries an initial Home projection read before showing the unavailable screen', async () => {
    const getHomeBase = vi
      .fn<AuthGateway['getHomeBase']>()
      .mockRejectedValueOnce(new Error('HOME_PROJECTION_NOT_READY'))
      .mockResolvedValueOnce(homeBase);
    const gateway = createGateway({
      restoreSession: vi.fn().mockResolvedValue(session),
      getHomeBase,
    });

    render(<App gateway={gateway} tenantKey="padlhub" />);

    await waitFor(() => {
      expect(document.getElementById('home-loading-title')).toHaveTextContent('Открываем кабинет');
    });
    expect(screen.queryByRole('heading', { name: 'Главная недоступна' })).not.toBeInTheDocument();

    expect(
      await screen.findByRole('heading', { name: 'Анна Петрова' }, { timeout: 3_000 }),
    ).toBeVisible();
    expect(getHomeBase).toHaveBeenCalledTimes(2);
  });

  it('keeps one backed-off Home retry chain while the projection stays unavailable', async () => {
    vi.useFakeTimers();
    const getHomeBase = vi
      .fn<AuthGateway['getHomeBase']>()
      .mockRejectedValue(new Error('HOME_BASE_PROJECTION_NOT_READY'));
    const gateway = createGateway({
      restoreSession: vi.fn().mockResolvedValue(session),
      getHomeBase,
    });

    render(<App gateway={gateway} tenantKey="padlhub" />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(getHomeBase).toHaveBeenCalledOnce();
    // Focus and the 30 s refresh must not start parallel chains while a retry is scheduled.
    for (let second = 0; second < 60; second += 1) {
      act(() => {
        window.dispatchEvent(new Event('focus'));
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1_000);
      });
    }

    // One chain: 0, 0.4, 1.4, 3.4, 8.4, 18.4, 38.4 s.
    expect(getHomeBase).toHaveBeenCalledTimes(7);
  });

  it('offers device push after authenticated Home loads, without enabling it automatically', async () => {
    Object.defineProperties(HTMLDialogElement.prototype, {
      showModal: {
        configurable: true,
        value: function (this: HTMLDialogElement) {
          this.setAttribute('open', '');
        },
      },
      close: {
        configurable: true,
        value: function (this: HTMLDialogElement) {
          this.removeAttribute('open');
        },
      },
    });
    const gateway = createGateway({ restoreSession: vi.fn().mockResolvedValue(session) });
    const enable = vi.fn();
    render(
      <App
        gateway={gateway}
        tenantKey="padlhub"
        clientPlatform="android"
        devicePush={{ enabled: true, state: 'ready', busy: false, enable, disable: vi.fn() }}
      />,
    );
    expect(await screen.findByRole('dialog', { name: 'Включите уведомления' })).toBeVisible();
    expect(await screen.findByRole('heading', { name: 'Анна Петрова' })).toBeInTheDocument();
    expect(enable).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Включить уведомления' }));
    expect(enable).toHaveBeenCalledOnce();
  });

  it('restores an HttpOnly-cookie-backed session before showing protected home', async () => {
    const gateway = createGateway({ restoreSession: vi.fn().mockResolvedValue(session) });

    render(<App gateway={gateway} tenantKey="padlhub" />);

    expect(screen.getByRole('status')).toHaveTextContent('Открываем кабинет');
    expect(await screen.findByRole('heading', { name: 'Анна Петрова' })).toBeVisible();
    expect(screen.getAllByText('ПадлхАБ').length).toBeGreaterThan(0);
    expect(screen.getByRole('region', { name: 'Сообщества' })).toBeVisible();
    expect(screen.queryByRole('heading', { name: 'Сообщества' })).not.toBeInTheDocument();
    const homeActions = screen.getByRole('navigation', { name: 'Разделы клуба' });
    expect(within(homeActions).getAllByRole('link')).toHaveLength(2);
    expect(within(homeActions).getByRole('link', { name: 'Играть' })).toHaveAttribute(
      'href',
      '/games',
    );
    expect(within(homeActions).queryByRole('link', { name: 'Турниры' })).not.toBeInTheDocument();
    expect(within(homeActions).getByRole('link', { name: 'Тренироваться' })).toHaveAttribute(
      'href',
      '/trainings',
    );
    expect(screen.getByRole('tab', { name: 'Мои записи' })).toHaveAttribute(
      'aria-selected',
      'false',
    );
    expect(screen.getByRole('tab', { name: 'Для меня' })).toHaveAttribute('aria-selected', 'true');
    const bottomNavigation = screen.getByRole('navigation', { name: 'Основная навигация' });
    const bottomNavigationLinks = within(bottomNavigation).getAllByRole('link');
    expect(bottomNavigationLinks).toHaveLength(5);
    expect(bottomNavigationLinks[2]).toHaveAccessibleName('Создать игру');
    expect(bottomNavigationLinks[2]).toHaveAttribute('href', '/games/new?new=1');
    expect(bottomNavigationLinks[2]?.querySelector('.fh-create-button svg')).toHaveAttribute(
      'viewBox',
      '0 0 88 72',
    );
    expect(bottomNavigationLinks[2]?.querySelector('.fh-create-button rect')).toHaveAttribute(
      'width',
      '56',
    );
    const chatsLink = within(bottomNavigation).getByRole('link', { name: 'Чаты' });
    expect(chatsLink).toHaveAttribute('href', '/chats');
    expect(
      within(bottomNavigation).queryByRole('link', { name: 'Уведомления' }),
    ).not.toBeInTheDocument();
    const communityCard = screen.getByRole('group', {
      name: 'Padel Friends, непрочитанных сообщений: 2',
    });
    expect(within(communityCard).getByText('Padel Friends')).toBeVisible();
    const communitySearchLink = screen.getByRole('link', { name: 'Все сообщества' });
    expect(communitySearchLink).toHaveAttribute('href', '/communities');
    expect(communitySearchLink.querySelector('small')).not.toBeInTheDocument();
    const levelAvatar = screen.getByRole('img', {
      name: 'Анна Петрова, уровень C+, прогресс 80%',
    });
    expect(levelAvatar).toBeVisible();
    const levelSegments = levelAvatar.querySelectorAll('[data-player-level-segment]');
    expect(levelSegments).toHaveLength(4);
    expect(levelSegments[0]).toHaveAttribute('data-segment-progress', '1');
    expect(levelSegments[1]).toHaveAttribute('data-segment-progress', '1');
    expect(levelSegments[2]).toHaveAttribute('data-segment-progress', '1');
    expect(Number(levelSegments[3]?.getAttribute('data-segment-progress'))).toBeCloseTo(0.2);
    expect(levelSegments[0]?.querySelector('path')?.getAttribute('d')).toContain('A 24 24');
    expect(levelSegments[0]?.querySelector('path')?.getAttribute('d')).toContain('A 22 22');
    expect(levelAvatar.querySelector('[data-player-level-photo]')).toHaveAttribute(
      'data-player-level-photo',
      'fallback',
    );
    expect(levelAvatar.querySelector('[data-player-level-badge]')).toHaveTextContent('C+');
    const notificationsLink = await screen.findByRole('link', {
      name: 'Уведомления, непрочитанных: 1',
    });
    expect(notificationsLink).toHaveAttribute('href', '/notifications');
    expect(notificationsLink).toHaveClass('is-unread');
    expect(notificationsLink.querySelector('.fh-bell-dot')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'VK ID или Mail.ru' })).not.toBeInTheDocument();
    expect(gateway.restoreSession).toHaveBeenCalledOnce();
    expect(gateway.getHomeBase).toHaveBeenCalledOnce();
    expect(gateway.getSelfProfile).toHaveBeenCalledOnce();
    expect(gateway.getUpcomingBookings).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('tab', { name: 'Мои записи' }));
    await vi.waitFor(() => expect(gateway.getUpcomingBookings).toHaveBeenCalledOnce());
    expect(gateway.getHomeDashboard).not.toHaveBeenCalled();
    expect(gateway.listNotifications).toHaveBeenCalledOnce();
  });

  it('replaces the club loader with an accessible error and a working way home', async () => {
    window.history.replaceState({}, '', '/locations');
    let fail!: (reason: Error) => void;
    const gateway = createGateway({
      restoreSession: vi.fn().mockResolvedValue(session),
      listLocations: vi.fn<AuthGateway['listLocations']>(
        () =>
          new Promise((_, reject) => {
            fail = reject;
          }),
      ),
    });
    render(<App gateway={gateway} tenantKey="padlhub" />);

    const main = await screen.findByRole('main', { name: 'Загружаем клубы' });
    expect(within(main).getByRole('status')).toHaveTextContent('Загружаем клубы');
    expect(main.querySelector('svg.rally-court')).toHaveAttribute('aria-hidden', 'true');
    await waitFor(() => expect(gateway.listLocations).toHaveBeenCalled());
    act(() => fail(new Error('offline')));
    expect(await screen.findByRole('alert')).toHaveTextContent('Не удалось загрузить локации');
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'На Главную' })).toHaveAttribute('href', '/');
  });

  it('opens the real free-game form from the protected /games/new route', async () => {
    window.history.replaceState({}, '', '/games/new');
    const listLocations = vi.fn<AuthGateway['listLocations']>().mockResolvedValue({
      items: [
        {
          id: 'a8df730b-6a67-41a5-8772-48bca84f73bc',
          title: 'Селигерская',
          city: 'Москва',
          courtCount: 3,
          coverImageUrl: null,
          route: '/locations/a8df730b-6a67-41a5-8772-48bca84f73bc',
        },
      ],
    });
    const gateway = createGateway({
      restoreSession: vi.fn().mockResolvedValue(session),
      listLocations,
    });

    render(<App gateway={gateway} tenantKey="padlhub" />);

    expect(await screen.findByRole('heading', { name: 'Создать игру' })).toBeVisible();
    expect(screen.getByText('Стоимость: бесплатно')).toBeVisible();
    await waitFor(() =>
      expect(screen.getByRole('combobox', { name: 'Станция' })).toHaveValue(
        'a8df730b-6a67-41a5-8772-48bca84f73bc',
      ),
    );
    expect(listLocations).toHaveBeenCalledOnce();
  });

  it('opens the schedule from the default Web entry and displays the catalog counts', async () => {
    window.history.replaceState({}, '', '/games/new?new=1');
    const stationId = 'a8df730b-6a67-41a5-8772-48bca84f73bc';
    const gateway = createGateway({
      restoreSession: vi.fn().mockResolvedValue(session),
      listLocations: vi.fn().mockResolvedValue({
        items: [
          {
            id: stationId,
            title: 'Селигерская',
            city: 'Москва',
            address: 'г. Москва, ул Ивана Сусанина, д 1',
            courtCount: 8,
            panoramicCourtsCount: 4,
            singleCourtsCount: 2,
            outdoorCourtsCount: 2,
            coverImageUrl: null,
            route: `/locations/${stationId}`,
          },
          {
            id: '0676be2f-3581-4f80-8cdf-65cd82701945',
            title: 'Клуб без опубликованного числа',
            city: 'Москва',
            courtCount: 0,
            coverImageUrl: null,
            route: '/locations/0676be2f-3581-4f80-8cdf-65cd82701945',
          },
        ],
      }),
      listGameCreateSlots: vi.fn(),
      getGameCreateScheduleQuote: vi.fn(),
    });

    render(<App gateway={gateway} tenantKey="padlhub" />);

    expect(await screen.findByRole('heading', { name: 'Выберите клуб' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Селигерская' })).toHaveAccessibleDescription(
      'ул Ивана Сусанина, д 1 панорамик: 4 · сингл: 2 · открытый: 2',
    );
    expect(
      screen.getByRole('button', { name: 'Клуб без опубликованного числа' }),
    ).not.toHaveAccessibleDescription();
    expect(screen.getByRole('link', { name: 'Создать игру без бронирования' })).toHaveAttribute(
      'href',
      '/games/new?view=legacy&new=1',
    );
    expect(gateway.listGameCreateSlots).not.toHaveBeenCalled();
    expect(gateway.createGame).not.toHaveBeenCalled();
  });

  it.each(['/games/new?view=legacy', '/games/new?view=schedule&paymentReturn=foreign'])(
    'preserves the existing creation flow for %s',
    async (route) => {
      window.history.replaceState({}, '', route);
      const gateway = createGateway({
        restoreSession: vi.fn().mockResolvedValue(session),
        listGameCreateSlots: vi.fn(),
        getGameCreateScheduleQuote: vi.fn(),
      });

      render(<App gateway={gateway} tenantKey="padlhub" />);

      expect(await screen.findByText('Стоимость: бесплатно')).toBeVisible();
      expect(gateway.listGameCreateSlots).not.toHaveBeenCalled();
      expect(gateway.createGame).not.toHaveBeenCalled();
    },
  );

  it('scopes the create recovery form to the restored tenant and actor', async () => {
    window.history.replaceState({}, '', '/games/new');
    const stationId = 'a8df730b-6a67-41a5-8772-48bca84f73bc';
    await prepareCreateGameAttempt(
      { tenantId: session.context.tenant.id, userId: session.context.user.id },
      {
        title: 'Черновик только Анны',
        kind: 'FRIENDLY',
        visibility: 'PRIVATE',
        stationId,
        startsAt: '2027-08-15T15:00:00.000Z',
        endsAt: '2027-08-15T16:30:00.000Z',
        timezone: 'Europe/Moscow',
        capacity: 4,
        levelRange: null,
        paymentMode: 'NO_PAYMENT',
        waitlistEnabled: true,
      },
      window.localStorage,
      { request: (_name, _options, callback) => Promise.resolve().then(callback) },
      { createIdempotencyKey: () => 'create-logical-attempt-key-0001' },
    );
    const listLocations = vi.fn<AuthGateway['listLocations']>().mockResolvedValue({
      items: [
        {
          id: stationId,
          title: 'Селигерская',
          city: 'Москва',
          courtCount: 3,
          coverImageUrl: null,
          route: `/locations/${stationId}`,
        },
      ],
    });
    const otherSession: AuthenticatedSession = {
      context: {
        ...session.context,
        user: { ...session.context.user, id: '99999999-9999-4999-8999-999999999999' },
      },
    };
    const otherView = render(
      <App
        gateway={createGateway({
          restoreSession: vi.fn().mockResolvedValue(otherSession),
          listLocations,
        })}
        tenantKey="padlhub"
      />,
    );

    expect(await screen.findByDisplayValue('Открытая игра')).toBeVisible();
    expect(screen.queryByDisplayValue('Черновик только Анны')).not.toBeInTheDocument();
    otherView.unmount();

    render(
      <App
        gateway={createGateway({
          restoreSession: vi.fn().mockResolvedValue(session),
          listLocations,
          listGameCreateSlots: vi.fn(),
          getGameCreateScheduleQuote: vi.fn(),
        })}
        tenantKey="padlhub"
      />,
    );
    expect(await screen.findByDisplayValue('Черновик только Анны')).toBeVisible();
    expect(screen.getByText(/Найдена незавершённая попытка/)).toBeVisible();
  });

  it('keeps local Home Base visible when profile and upcoming reads are unavailable', async () => {
    const getSelfProfile = vi
      .fn<AuthGateway['getSelfProfile']>()
      .mockRejectedValue(new Error('PROFILE_SOURCE_UNAVAILABLE'));
    const getUpcomingBookings = vi
      .fn<AuthGateway['getUpcomingBookings']>()
      .mockRejectedValue(new Error('BOOKINGS_SOURCE_UNAVAILABLE'));
    const gateway = createGateway({
      restoreSession: vi.fn().mockResolvedValue(session),
      getSelfProfile,
      getUpcomingBookings,
    });
    const user = userEvent.setup();

    render(<App gateway={gateway} tenantKey="padlhub" />);

    expect(
      await screen.findByRole('heading', { name: session.context.user.displayName }),
    ).toBeVisible();
    expect(screen.getByRole('navigation', { name: 'Разделы клуба' })).toBeVisible();
    expect(screen.queryByRole('heading', { name: 'Главная недоступна' })).not.toBeInTheDocument();
    expect(screen.getByText('Профиль временно недоступен')).toBeVisible();

    await user.click(screen.getByRole('tab', { name: 'Мои записи' }));
    expect(screen.getByText('Мои записи временно недоступны')).toBeVisible();
    expect(screen.queryByText('Ближайших записей нет')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Повторить загрузку профиля' }));
    await vi.waitFor(() => expect(getSelfProfile).toHaveBeenCalledTimes(2));
    await user.click(
      within(screen.getByRole('region', { name: 'Мои записи' })).getByRole('button', {
        name: 'Повторить',
      }),
    );
    await vi.waitFor(() => expect(getUpcomingBookings).toHaveBeenCalledTimes(2));
    expect(gateway.getHomeBase).toHaveBeenCalledOnce();
  });

  it('treats an explicit UNAVAILABLE bookings answer as a load failure, not an empty list', async () => {
    const getUpcomingBookings = vi
      .fn<AuthGateway['getUpcomingBookings']>()
      .mockResolvedValue({ ...upcomingBookings, state: 'UNAVAILABLE', items: [] });
    const gateway = createGateway({
      restoreSession: vi.fn().mockResolvedValue(session),
      getUpcomingBookings,
    });
    const user = userEvent.setup();

    render(<App gateway={gateway} tenantKey="padlhub" />);

    await screen.findByRole('heading', { name: session.context.user.displayName });
    await user.click(screen.getByRole('tab', { name: 'Мои записи' }));
    await vi.waitFor(() =>
      expect(screen.getByText('Мои записи временно недоступны')).toBeVisible(),
    );
    expect(screen.queryByText('Ближайших записей нет')).not.toBeInTheDocument();
  });

  it('shows the distinct unavailable treatment on the bookings route', async () => {
    window.history.replaceState({}, '', '/bookings');
    const gateway = createGateway({
      restoreSession: vi.fn().mockResolvedValue(session),
      getUpcomingBookings: vi
        .fn()
        .mockResolvedValue({ ...upcomingBookings, state: 'UNAVAILABLE', items: [] }),
    });

    render(<App gateway={gateway} tenantKey="padlhub" />);

    expect(await screen.findByRole('heading', { name: 'Записи' })).toBeVisible();
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Не удалось загрузить предстоящие записи',
    );
    expect(screen.queryByText('Пока нет предстоящих записей')).not.toBeInTheDocument();
  });

  it('opens unified activity history over Home without navigating to the fallback route', async () => {
    const getActivityHistory = vi.fn<AuthGateway['getActivityHistory']>().mockResolvedValue({
      items: [],
      nextCursor: null,
      freshness: 'FRESH',
      coverage: 'COMPLETE',
      generatedAt: '2026-07-21T09:00:00.000Z',
    });
    const gateway = createGateway({
      restoreSession: vi.fn().mockResolvedValue(session),
      getActivityHistory,
    });

    render(<App gateway={gateway} tenantKey="padlhub" />);

    await screen.findByRole('heading', { name: 'Анна Петрова' });
    fireEvent.click(screen.getByRole('tab', { name: 'Мои записи' }));
    const historyButton = await screen.findByRole('button', { name: 'История посещений' });
    fireEvent.click(historyButton);

    expect(await screen.findByRole('dialog', { name: 'История' })).toBeVisible();
    expect(window.location.pathname).toBe('/');
    await vi.waitFor(() =>
      expect(getActivityHistory).toHaveBeenCalledWith({ status: 'COMPLETED', limit: 20 }),
    );
  });

  it('revalidates local Home Base on focus without refetching the direct profile', async () => {
    const refreshedHomeBase: HomeBase = {
      ...homeBase,
      snapshot: { ...homeBase.snapshot, version: 'home-base-v1-refreshed' },
      locations: [
        ...homeBase.locations,
        {
          id: '90c31493-c42f-4b9d-b627-8ab8928e89d2',
          title: 'Терехово',
          courtCount: 12,
          imageUrl: null,
          route: '/locations/90c31493-c42f-4b9d-b627-8ab8928e89d2',
        },
      ],
    };
    const getHomeBase = vi
      .fn<AuthGateway['getHomeBase']>()
      .mockResolvedValueOnce(homeBase)
      .mockResolvedValueOnce(refreshedHomeBase);
    const gateway = createGateway({
      restoreSession: vi.fn().mockResolvedValue(session),
      getHomeBase,
    });

    render(<App gateway={gateway} tenantKey="padlhub" />);

    expect(
      await screen.findByRole('img', {
        name: 'Анна Петрова, уровень C+, прогресс 80%',
      }),
    ).toBeVisible();
    fireEvent.click(screen.getByRole('tab', { name: 'Мои записи' }));
    expect(screen.queryByRole('link', { name: /Терехово/ })).not.toBeInTheDocument();

    window.dispatchEvent(new Event('focus'));

    expect(await screen.findByRole('link', { name: /Терехово/ })).toBeVisible();
    expect(
      screen.getByRole('img', {
        name: 'Анна Петрова, уровень C+, прогресс 80%',
      }),
    ).toBeVisible();
    expect(getHomeBase).toHaveBeenCalledTimes(2);
    expect(gateway.getSelfProfile).toHaveBeenCalledOnce();
  });

  it('renders ten Home communities immediately and continues the directory near scroll end', async () => {
    const initialCommunities: CommunityMembershipPage['items'] = [
      ...homeDashboard.communities,
      ...Array.from({ length: 8 }, (_, index) => {
        const suffix = String(index + 3).padStart(12, '0');
        const id = `20000000-0000-4000-8000-${suffix}`;
        return {
          id,
          title: `Сообщество ${index + 3}`,
          logoUrl: null,
          isVerified: false,
          unreadChatCount: 0,
          route: `/communities/${id}`,
        };
      }),
    ];
    const continuedCommunity: CommunityMembershipPage['items'][number] = {
      id: 'f8a797f8-0796-4b83-810a-0b1d2c81e251',
      title: 'После прокрутки',
      logoUrl: null,
      isVerified: false,
      unreadChatCount: 0,
      route: '/communities/f8a797f8-0796-4b83-810a-0b1d2c81e251',
    };
    const initialHomeBase: HomeBase = {
      ...homeBase,
      communities: {
        status: 'READY',
        revision: '2',
        observedAt: '2026-07-15T09:00:00.000Z',
        staleAt: '2026-07-15T09:05:00.000Z',
        value: initialCommunities,
      },
    };
    const listMyCommunities = vi
      .fn<AuthGateway['listMyCommunities']>()
      .mockResolvedValueOnce({
        items: initialCommunities,
        nextCursor: 'opaque-community-cursor',
      })
      .mockResolvedValueOnce({ items: [continuedCommunity] });
    const gateway = createGateway({
      restoreSession: vi.fn().mockResolvedValue(session),
      getHomeBase: vi.fn().mockResolvedValue(initialHomeBase),
      listMyCommunities,
    });

    render(<App gateway={gateway} tenantKey="padlhub" />);

    expect(await screen.findByRole('group', { name: /Padel Friends/ })).toBeVisible();
    expect(screen.getByRole('group', { name: 'Тест' })).toBeVisible();
    await waitFor(() => expect(listMyCommunities).toHaveBeenCalledWith(undefined, 10));

    const carousel = screen.getByRole('region', { name: 'Мои сообщества' });
    expect(carousel).toHaveAttribute('tabindex', '0');
    expect(within(carousel).getAllByRole('group')).toHaveLength(10);
    Object.defineProperties(carousel, {
      scrollWidth: { configurable: true, value: 1_100 },
      clientWidth: { configurable: true, value: 355 },
      scrollLeft: { configurable: true, value: 650, writable: true },
    });

    fireEvent.scroll(carousel);
    expect(await screen.findByRole('group', { name: 'После прокрутки' })).toBeVisible();
    expect(listMyCommunities).toHaveBeenNthCalledWith(2, 'opaque-community-cursor', 10);

    carousel.scrollLeft = 0;
    fireEvent.mouseDown(carousel, { button: 0, clientX: 300 });
    fireEvent.mouseMove(carousel, { buttons: 1, clientX: 180 });
    expect(carousel.scrollLeft).toBe(120);
    expect(carousel).toHaveClass('is-dragging');
    fireEvent.mouseUp(carousel, { button: 0, clientX: 180 });
    expect(carousel).not.toHaveClass('is-dragging');
  });

  it('hydrates communities from the directory when the Home snapshot is unavailable', async () => {
    const unavailableHomeBase: HomeBase = {
      ...homeBase,
      communities: { status: 'UNAVAILABLE' },
    };
    const listMyCommunities = vi.fn<AuthGateway['listMyCommunities']>().mockResolvedValue({
      items: communityMemberships.items,
    });
    const gateway = createGateway({
      restoreSession: vi.fn().mockResolvedValue(session),
      getHomeBase: vi.fn().mockResolvedValue(unavailableHomeBase),
      listMyCommunities,
    });

    render(<App gateway={gateway} tenantKey="padlhub" />);

    expect(
      await screen.findByRole('group', {
        name: 'Padel Friends, непрочитанных сообщений: 2',
      }),
    ).toBeVisible();
    expect(listMyCommunities).toHaveBeenCalledWith(undefined, 10);
    expect(
      screen.queryByRole('alert', { name: 'Сообщества временно недоступны.' }),
    ).not.toBeInTheDocument();
  });

  it.each(['web', 'android'] as const)(
    'opens the standalone support route on %s',
    async (clientPlatform) => {
      window.history.replaceState({}, '', '/support');
      const listSupportTickets = vi.fn().mockResolvedValue({ items: [] });
      const gateway = createGateway({
        restoreSession: vi.fn().mockResolvedValue(session),
        listSupportTickets,
        getSupportTicket: vi.fn(),
        createSupportTicket: vi.fn(),
        sendSupportTicketMessage: vi.fn(),
      });
      render(<App clientPlatform={clientPlatform} gateway={gateway} tenantKey="padlhub" />);
      expect(await screen.findByRole('heading', { name: 'Техническая поддержка' })).toBeVisible();
      await waitFor(() => expect(listSupportTickets).toHaveBeenCalledOnce());
      expect(screen.getByRole('button', { name: 'Новое обращение' })).toBeEnabled();
    },
  );

  it.each(['web', 'android'] as const)(
    'renders only the separate CUP level in the %s self-profile and keeps the account balance',
    async (clientPlatform) => {
      window.history.replaceState({}, '', '/profile');
      const pending = pendingPlayerLevel();
      const getOwnPlayerLevel = vi.fn(() => pending.promise);
      const gateway = createGateway({
        restoreSession: vi.fn().mockResolvedValue(session),
        getOwnPlayerLevel,
      });

      render(<App gateway={gateway} clientPlatform={clientPlatform} tenantKey="padlhub" />);

      expect(await screen.findByRole('heading', { name: 'Анна Петрова' })).toBeVisible();
      expect(screen.getByText('540 ₽')).toBeVisible();
      expect(screen.queryByRole('img', { name: /Анна Петрова, уровень C\+/ })).toBeNull();
      expect(getOwnPlayerLevel).toHaveBeenCalledWith('PADEL');

      pending.resolve(cupProjectedLevel);
      expect(await screen.findByRole('img', { name: /Анна Петрова, уровень B\+/ })).toBeVisible();
    },
  );

  it('uses the CUP level on the web Home avatar without changing the profile balance', async () => {
    window.history.replaceState({}, '', '/');
    const getOwnPlayerLevel = vi.fn().mockResolvedValue(cupProjectedLevel);
    const gateway = createGateway({
      restoreSession: vi.fn().mockResolvedValue(session),
      getOwnPlayerLevel,
    });

    render(<App gateway={gateway} tenantKey="padlhub" />);

    expect(await screen.findByRole('img', { name: /Анна Петрова, уровень B\+/ })).toBeVisible();
    expect(screen.queryByRole('img', { name: /Анна Петрова, уровень C\+/ })).toBeNull();
    expect(screen.getByText('540 ₽')).toBeVisible();
    expect(getOwnPlayerLevel).toHaveBeenCalledWith('PADEL');
  });

  it('discards a delayed CUP response when a different session opens the profile', async () => {
    window.history.replaceState({}, '', '/profile');
    const pending = pendingPlayerLevel();
    const originalGateway = createGateway({
      restoreSession: vi.fn().mockResolvedValue(session),
      getOwnPlayerLevel: vi.fn(() => pending.promise),
    });
    const { rerender } = render(<App gateway={originalGateway} tenantKey="padlhub" />);
    expect(await screen.findByRole('heading', { name: 'Анна Петрова' })).toBeVisible();

    const nextUser = {
      ...session.context.user,
      id: '6a81e965-c508-4321-812c-4be323606a70',
      displayName: 'Другой игрок',
    };
    const nextGateway = createGateway({
      restoreSession: vi
        .fn()
        .mockResolvedValue({ context: { ...session.context, user: nextUser } }),
      getPlayerProfile: vi.fn().mockResolvedValue({
        ...userProfile,
        profile: { ...userProfile.profile, userId: nextUser.id, displayName: nextUser.displayName },
      }),
      getOwnPlayerLevel: vi.fn().mockResolvedValue({
        ...cupProjectedLevel,
        projectionStatus: 'PENDING',
        currentLevel: null,
      }),
    });
    rerender(<App gateway={nextGateway} tenantKey="padlhub" />);
    expect(await screen.findByRole('heading', { name: 'Другой игрок' })).toBeVisible();
    await act(async () => {
      pending.resolve(cupProjectedLevel);
      await pending.promise;
    });
    expect(screen.getByRole('img', { name: 'Другой игрок, уровень —, прогресс 0%' })).toBeVisible();
    expect(screen.queryByRole('img', { name: /уровень B\+/ })).toBeNull();
  });

  it.each(['pending', 'unavailable'])(
    'keeps the web self-profile level empty when CUP is %s',
    async (outcome) => {
      window.history.replaceState({}, '', '/profile');
      const getOwnPlayerLevel =
        outcome === 'pending'
          ? vi.fn().mockResolvedValue({
              sportCode: 'PADEL',
              scaleVersion: 1,
              levels: [],
              projectionStatus: 'PENDING',
              currentLevel: null,
            })
          : vi.fn().mockRejectedValue(new Error('PROFILE_LEVEL_UNAVAILABLE'));
      const gateway = createGateway({
        restoreSession: vi.fn().mockResolvedValue(session),
        getOwnPlayerLevel,
      });

      render(<App gateway={gateway} tenantKey="padlhub" />);

      expect(
        await screen.findByRole('img', { name: 'Анна Петрова, уровень —, прогресс 0%' }),
      ).toBeVisible();
      expect(getOwnPlayerLevel).toHaveBeenCalledWith('PADEL');
      expect(screen.getByText('540 ₽')).toBeVisible();
    },
  );

  it('refreshes a pending CUP level and shows partial activity from the profile', async () => {
    window.history.replaceState({}, '', '/profile');
    const getOwnPlayerLevel = vi
      .fn()
      .mockResolvedValueOnce({
        ...cupProjectedLevel,
        projectionStatus: 'PENDING',
        currentLevel: null,
      })
      .mockResolvedValue(cupProjectedLevel);
    const gateway = createGateway({
      restoreSession: vi.fn().mockResolvedValue(session),
      getOwnPlayerLevel,
      getPlayerProfile: vi.fn().mockResolvedValue({
        ...userProfile,
        counters: {
          games: 1,
          tournaments: null,
          historyComplete: false,
          friends: 2,
          communities: 0,
        },
      }),
    });
    render(<App gateway={gateway} tenantKey="padlhub" />);
    expect(await screen.findByText('Уровень ещё не получен')).toBeVisible();
    expect(
      await screen.findByRole('link', { name: 'Игры: история пока неполная' }),
    ).toHaveAttribute('href', '/profile/games');
    expect(screen.getByRole('button', { name: 'Лиги: история пока неполная' })).toBeVisible();
    expect(gateway.getActivityHistory).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Обновить уровень' }));
    expect(await screen.findByRole('img', { name: /Анна Петрова, уровень B\+/ })).toBeVisible();
    expect(getOwnPlayerLevel).toHaveBeenCalledTimes(2);
    expect(screen.queryByText('Уровень ещё не получен')).toBeNull();
  });

  it('renders all four totals in the owner profile response without reading lists', async () => {
    window.history.replaceState({}, '', '/profile');
    const gateway = createGateway({
      restoreSession: vi.fn().mockResolvedValue(session),
      getPlayerProfile: vi.fn().mockResolvedValue({
        ...userProfile,
        counters: {
          games: 84,
          tournaments: 7,
          friends: 13,
          communities: 28,
          historyComplete: true,
        },
      }),
      listMyCommunities: vi.fn().mockResolvedValue({
        ...communityMemberships,
        totalCount: 28,
        leagueCount: 2,
        nextCursor: 'more',
      }),
    });
    render(<App gateway={gateway} tenantKey="padlhub" />);
    expect(await screen.findByRole('link', { name: 'Игры: 84' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Открыть друзей: 13' })).toHaveTextContent('13');
    expect(screen.getByRole('button', { name: 'Открыть мои сообщества: 28' })).toHaveTextContent(
      '28',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Лиги: 7' }));
    expect(screen.getByText('Участий в турнирах: 7')).toBeVisible();
    expect(gateway.getPlayerProfile).toHaveBeenCalledOnce();
    expect(gateway.listMyGames).not.toHaveBeenCalled();
    expect(gateway.listPublicGames).not.toHaveBeenCalled();
    expect(gateway.getActivityHistory).not.toHaveBeenCalled();
    expect(gateway.listProfileFriends).not.toHaveBeenCalled();
    expect(gateway.listMyCommunities).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Закрыть: Лиги' }));
    fireEvent.click(screen.getByRole('button', { name: 'Открыть мои сообщества: 28' }));
    expect(await screen.findByRole('link', { name: 'Padel Friends' })).toBeVisible();
    expect(gateway.listMyCommunities).toHaveBeenCalledOnce();
    expect(screen.getByRole('button', { name: 'Лиги: 7' })).toBeVisible();
  });

  it('replaces partial counts with exact totals while open without reading game lists', async () => {
    window.history.replaceState({}, '', '/profile');
    const refreshOwnCounters = vi.fn().mockResolvedValue({
      games: 31,
      tournaments: 8,
      historyComplete: true,
      friends: 4,
      communities: 2,
    });
    const gateway = createGateway({
      restoreSession: vi.fn().mockResolvedValue(session),
      refreshOwnCounters,
      getPlayerProfile: vi.fn().mockResolvedValue({
        ...userProfile,
        counters: {
          games: 7,
          tournaments: 1,
          historyComplete: false,
          friends: 4,
          communities: 2,
        },
      }),
    });
    render(<App gateway={gateway} tenantKey="padlhub" />);
    const metrics = await screen.findByRole('region', { name: 'Показатели игрока' });
    expect(
      within(metrics).getByRole('link', { name: 'Игры: история пока неполная' }),
    ).toHaveTextContent('—');
    expect(refreshOwnCounters).not.toHaveBeenCalled();
    fireEvent(document, new Event('visibilitychange'));
    expect(await within(metrics).findByRole('link', { name: 'Игры: 31' })).toBeVisible();
    expect(within(metrics).getByRole('button', { name: 'Лиги: 8' })).toBeVisible();
    expect(metrics.textContent).not.toContain('+');
    fireEvent(document, new Event('visibilitychange'));
    expect(refreshOwnCounters).toHaveBeenCalledOnce();
    expect(gateway.listMyGames).not.toHaveBeenCalled();
    expect(gateway.getActivityHistory).not.toHaveBeenCalled();
  });

  it('supports older profiles without requesting list fallbacks', async () => {
    window.history.replaceState({}, '', '/profile');
    const gateway = createGateway({
      restoreSession: vi.fn().mockResolvedValue(session),
      listProfileFriends: vi.fn().mockRejectedValue(new Error('offline')),
    });
    render(<App gateway={gateway} tenantKey="padlhub" />);
    expect(
      within(await screen.findByRole('region', { name: 'Показатели игрока' })).getAllByText('—'),
    ).toHaveLength(4);
    expect(gateway.getActivityHistory).not.toHaveBeenCalled();
    expect(gateway.listMyGames).not.toHaveBeenCalled();
    expect(gateway.listProfileFriends).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /Открыть друзей/ }));
    expect(await screen.findByText('Не удалось загрузить друзей.')).toBeVisible();
  });

  it('keeps the existing Android friends sheet when the native bridge lacks directory routes', async () => {
    window.history.replaceState({}, '', '/profile');
    const gateway = createGateway({
      restoreSession: vi.fn().mockResolvedValue(session),
      getFriendDirectory: vi.fn(),
      listProfileFriends: vi.fn().mockResolvedValue({ items: [], totalCount: 0 }),
    });
    render(<App gateway={gateway} tenantKey="padlhub" clientPlatform="android" />);
    fireEvent.click(await screen.findByRole('button', { name: /Открыть друзей/ }));
    await waitFor(() => expect(gateway.listProfileFriends).toHaveBeenCalledOnce());
    expect(gateway.getFriendDirectory).not.toHaveBeenCalled();
    expect(window.location.pathname).toBe('/profile');
  });

  it('links the authenticated own profile to the lazy friends route and restores it directly', async () => {
    window.history.replaceState({}, '', '/profile');
    const getFriendDirectory = vi.fn().mockResolvedValue({
      friends: 0,
      total: 0,
      incoming: 0,
      items: [],
      pair: [],
      vs: [],
      history: [],
      partial: false,
      moreArchive: false,
      next: null,
    });
    const gateway = createGateway({
      restoreSession: vi.fn().mockResolvedValue(session),
      getFriendDirectory,
    });
    const first = render(<App gateway={gateway} tenantKey="padlhub" />);
    const link = await screen.findByRole('link', { name: /Открыть друзей/ });
    expect(link).toHaveAttribute('href', '/profile/friends');
    expect(getFriendDirectory).not.toHaveBeenCalled();
    first.unmount();
    window.history.replaceState({}, '', '/profile/friends');
    render(<App gateway={gateway} tenantKey="padlhub" />);
    expect(await screen.findByText('Добавьте первого друга')).toBeVisible();
    expect(screen.getByRole('link', { name: 'Назад в профиль' })).toHaveAttribute(
      'href',
      '/profile',
    );
  });

  it('refreshes the confirmed count when an incoming friend request is accepted', async () => {
    window.history.replaceState({}, '', '/profile');
    const friend = {
      userId: '6a81e965-c508-4321-812c-4be323606a70',
      displayName: 'Игрок',
      avatarUrl: null,
      levelLabel: null,
      route: '/profile/6a81e965-c508-4321-812c-4be323606a70',
    };
    const gateway = createGateway({
      restoreSession: vi.fn().mockResolvedValue(session),
      getPlayerProfile: vi.fn().mockResolvedValue({
        ...userProfile,
        counters: { games: 0, tournaments: 0, friends: 0, communities: 0, historyComplete: true },
      }),
      listProfileFriends: vi
        .fn()
        .mockResolvedValueOnce({ items: [], totalCount: 0 })
        .mockResolvedValue({ items: [friend], totalCount: 1 }),
      listProfileFriendRequests: vi
        .fn()
        .mockResolvedValueOnce({ items: [{ ...friend, requestId: 'request' }] })
        .mockResolvedValue({ items: [] }),
    });
    render(<App gateway={gateway} tenantKey="padlhub" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Открыть друзей: 0' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Добавить' }));
    await waitFor(() => expect(gateway.listProfileFriends).toHaveBeenCalledTimes(2));
    fireEvent.click(screen.getByRole('button', { name: 'Закрыть: Друзья' }));
    expect(await screen.findByRole('button', { name: 'Открыть друзей: 1' })).toBeVisible();
  });

  it('distinguishes confirmed zeroes from unavailable data', async () => {
    window.history.replaceState({}, '', '/profile');
    const gateway = createGateway({
      restoreSession: vi.fn().mockResolvedValue(session),
      getPlayerProfile: vi.fn().mockResolvedValue({
        ...userProfile,
        counters: { games: 0, tournaments: 0, friends: 0, communities: 0, historyComplete: true },
      }),
      listMyCommunities: vi.fn().mockResolvedValue({ items: [], totalCount: 0, leagueCount: 0 }),
    });
    render(<App gateway={gateway} tenantKey="padlhub" />);
    expect(await screen.findByRole('link', { name: 'Игры: 0' })).toBeVisible();
    expect(
      within(screen.getByRole('region', { name: 'Показатели игрока' })).getAllByText('0'),
    ).toHaveLength(4);
    expect(gateway.listMyGames).not.toHaveBeenCalled();
  });

  it('loads the profile route with profile details and active subscriptions', async () => {
    window.history.replaceState({}, '', '/profile');
    const gateway = createGateway({ restoreSession: vi.fn().mockResolvedValue(session) });
    const user = userEvent.setup();

    render(<App gateway={gateway} tenantKey="padlhub" />);

    expect(await screen.findByRole('heading', { name: 'Анна Петрова' })).toBeVisible();
    expect(screen.getByText('540 ₽')).toBeVisible();
    expect(screen.queryByRole('group', { name: 'Рейтинг 3,8' })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: /редактировать профиль/ })).toBeVisible();
    expect(
      screen.queryByText('Фон профиля зависит от вашего текущего уровня'),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole('img', { name: 'Анна Петрова, уровень C+, прогресс 80%' }),
    ).toBeVisible();
    expect(screen.getByRole('region', { name: 'Город и вид спорта' })).toBeVisible();
    expect(screen.getByText('Москва')).toBeVisible();
    expect(screen.getByText('Падел')).toBeVisible();
    await user.click(screen.getByRole('button', { name: /^Подписки/ }));
    expect(await screen.findByRole('heading', { name: 'Подписки и абонементы' })).toBeVisible();
    expect(
      await screen.findByRole('link', { name: 'Открыть подписку: Лето · Падел · Спорт' }),
    ).toBeVisible();
    expect(
      within(screen.getByRole('region', { name: 'Подписки и абонементы' })).queryByRole('alert'),
    ).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Мои абонементы' })).toHaveAttribute(
      'href',
      '/subscriptions',
    );
    expect(screen.queryByText('Действующих подписок пока нет.')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Закрыть: Подписки' }));
    await user.click(screen.getByRole('button', { name: /^Открыть мои сообщества/ }));
    expect(
      within(screen.getByRole('region', { name: 'Сообщества' })).getByRole('heading', {
        name: 'Сообщества',
      }),
    ).toBeVisible();
    expect(await screen.findByRole('link', { name: 'Padel Friends' })).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Закрыть: Сообщества' }));
    expect(
      screen.queryByRole('heading', { name: 'Когда и где мне удобно' }),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Кто может связаться' })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /^Игровые предпочтения/ }));
    expect(screen.getByRole('dialog', { name: 'Предпочтения' })).toBeVisible();
    expect(await screen.findByRole('heading', { name: 'Когда и где мне удобно' })).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Закрыть настройки' }));

    await user.click(screen.getByRole('button', { name: /^Видимость профиля/ }));
    expect(screen.getByRole('dialog', { name: 'Видимость профиля' })).toBeVisible();
    expect(await screen.findByRole('heading', { name: 'Кто может связаться' })).toBeVisible();
    expect(screen.getByRole('checkbox', { name: /Запрос на связь/ })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: /Личный чат/ })).toBeChecked();
    expect(gateway.getPlayerProfile).toHaveBeenCalledWith(session.context.user.id);
    expect(gateway.getProfilePrivacy).toHaveBeenCalledOnce();
    expect(gateway.listMyCommunities).toHaveBeenCalledOnce();
    expect(gateway.getHomeDashboard).toHaveBeenCalledOnce();
    expect(gateway.getHomeBase).not.toHaveBeenCalled();
  });

  it('opens personal games independently of bookings and requests only own completed games', async () => {
    window.history.replaceState({}, '', '/profile/games');
    const gateway = createGateway({ restoreSession: vi.fn().mockResolvedValue(session) });
    render(<App gateway={gateway} tenantKey="padlhub" />);
    expect(await screen.findByRole('heading', { name: 'Игры' })).toBeVisible();
    await waitFor(() =>
      expect(gateway.getActivityHistory).toHaveBeenCalledWith({
        kind: 'GAME',
        status: 'COMPLETED',
        limit: 50,
      }),
    );
    expect(screen.queryByText('Предстоящие')).toBeNull();
    expect(gateway.getPlayerProfile).not.toHaveBeenCalled();
  });

  it('opens profile level history as a separate protected page', async () => {
    window.history.replaceState({}, '', '/profile/level-history');
    const getProfileLevelChanges = vi.fn().mockResolvedValue({
      status: 'READY',
      nextCursor: null,
      userId: session.context.user.id,
      items: [
        {
          changedAt: '2026-07-20T12:00:00.000Z',
          levelLabel: 'C',
          levelValue: 3.1,
          previousValue: 3,
          kind: 'GAME',
        },
      ],
    });
    const gateway = createGateway({
      restoreSession: vi.fn().mockResolvedValue(session),
      getProfileLevelChanges,
    });

    render(<App gateway={gateway} tenantKey="padlhub" />);

    expect(await screen.findByRole('heading', { name: 'История уровня' })).toBeVisible();
    expect(
      await screen.findByRole('img', {
        name: 'График изменения уровня: дата по горизонтали, уровень по вертикали',
      }),
    ).toBeVisible();
    expect(getProfileLevelChanges).toHaveBeenCalledOnce();
    expect(gateway.getPlayerProfile).not.toHaveBeenCalled();
  });

  it('saves an optimistic owner privacy command from the profile', async () => {
    window.history.replaceState({}, '', '/profile');
    const updatedPrivacy = {
      ...profilePrivacy,
      chatPolicy: 'NOBODY' as const,
      version: 2,
      updatedAt: '2026-07-17T12:01:00.000Z',
    };
    const updateProfilePrivacy = vi.fn().mockResolvedValue(updatedPrivacy);
    const gateway = createGateway({
      restoreSession: vi.fn().mockResolvedValue(session),
      updateProfilePrivacy,
    });
    const user = userEvent.setup();

    render(<App gateway={gateway} tenantKey="padlhub" />);

    await user.click(await screen.findByRole('button', { name: /^Видимость профиля/ }));
    const chatToggle = await screen.findByRole('checkbox', { name: /Личный чат/ });
    await user.click(chatToggle);
    await user.click(
      within(screen.getByRole('region', { name: 'Кто может связаться' })).getByRole('button', {
        name: 'Сохранить',
      }),
    );

    await waitFor(() =>
      expect(updateProfilePrivacy).toHaveBeenCalledWith({
        expectedVersion: 1,
        contactPolicy: 'AUTHORIZED',
        chatPolicy: 'NOBODY',
      }),
    );
    expect(await screen.findByText('Настройки сохранены')).toBeVisible();
  });

  it('saves the Home V3 presentation, baseline time, and friend recommendation preference', async () => {
    window.history.replaceState({}, '', '/profile');
    const updateBookingPreferences = vi.fn().mockResolvedValue({
      ...bookingPreferences,
      recommendFriends: false,
      recommendationDisplay: 'ROWS' as const,
      version: 1,
      updatedAt: '2026-07-30T12:00:00.000Z',
    });
    const gateway = createGateway({
      restoreSession: vi.fn().mockResolvedValue(session),
      updateBookingPreferences,
    });
    const user = userEvent.setup();

    render(<App gateway={gateway} tenantKey="padlhub" />);

    await user.click(await screen.findByRole('button', { name: /^Игровые предпочтения/ }));
    expect(screen.getByRole('radio', { name: /Карточками/ })).toBeChecked();
    expect(screen.getByRole('radio', { name: /Строками/ })).not.toBeChecked();
    expect(screen.getByRole('combobox', { name: 'День для интервала 1' })).toHaveValue('ANY');
    expect(screen.getByLabelText('Начало интервала 1')).toHaveValue('09:00');
    expect(screen.getByLabelText('Конец интервала 1')).toHaveValue('22:00');
    expect(
      screen.getByRole('checkbox', { name: /Рекомендовать события с друзьями/ }),
    ).toBeChecked();

    await user.click(screen.getByRole('radio', { name: /Строками/ }));
    await user.click(screen.getByRole('checkbox', { name: /Рекомендовать события с друзьями/ }));
    await user.click(screen.getByRole('button', { name: 'Сохранить' }));

    await waitFor(() =>
      expect(updateBookingPreferences).toHaveBeenCalledWith({
        expectedVersion: 0,
        favoriteStationIds: [],
        preferredTimeWindows: [{ weekday: 'ANY', startsAt: '09:00', endsAt: '22:00' }],
        useHistory: true,
        recommendFriends: false,
        recommendationDisplay: 'ROWS',
      }),
    );
  });

  it('loads another player through the viewer-filtered profile route', async () => {
    const targetUserId = '6a81e965-c508-4321-812c-4be323606a70';
    window.history.replaceState({}, '', `/profile/${targetUserId}`);
    const otherProfile: PlayerProfileView = {
      profile: {
        userId: targetUserId,
        displayName: 'Мария Соколова',
        avatarUrl: null,
        level: { label: 'C', assessmentRequired: false },
      },
      reachable: true,
      access: {
        audience: 'OTHER',
        tier: 'BASIC',
        visibleSections: ['BASIC', 'PLAYER_LEVEL'],
        contact: { status: 'LOCKED', reason: 'ACCESS_REQUIRED' },
        chat: { status: 'LOCKED', reason: 'ACCESS_REQUIRED' },
      },
    };
    const gateway = createGateway({
      restoreSession: vi.fn().mockResolvedValue(session),
      getPlayerProfile: vi.fn().mockResolvedValue(otherProfile),
      getOwnPlayerLevel: vi.fn(),
    });

    render(<App gateway={gateway} tenantKey="padlhub" />);

    expect(await screen.findByRole('heading', { name: 'Мария Соколова' })).toBeVisible();
    expect(screen.getByText('Базовый')).toBeVisible();
    expect(screen.getAllByText('Для этого действия пока нет доступа.')).toHaveLength(2);
    expect(screen.queryByText('540 ₽')).not.toBeInTheDocument();
    expect(screen.queryByText('•••• 0001')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Выйти из аккаунта' })).not.toBeInTheDocument();
    expect(gateway.getPlayerProfile).toHaveBeenCalledWith(targetUserId);
    expect(gateway.getProfilePrivacy).not.toHaveBeenCalled();
    expect(gateway.getOwnPlayerLevel).not.toHaveBeenCalled();
    expect(gateway.getActivityHistory).not.toHaveBeenCalled();
    expect(gateway.getHomeBase).not.toHaveBeenCalled();
    expect(gateway.getProfileFriendship).toHaveBeenCalledWith(targetUserId);
  });

  it('opens the shared profile link after the recipient logs in', async () => {
    const targetUserId = '6a81e965-c508-4321-812c-4be323606a70';
    window.history.replaceState({}, '', `/profile/${targetUserId}`);
    const sharedProfile: PlayerProfileView = {
      profile: {
        userId: targetUserId,
        displayName: 'Мария Соколова',
        avatarUrl: null,
        level: { label: 'C', assessmentRequired: false },
      },
      reachable: true,
      access: {
        audience: 'OTHER',
        tier: 'INTERACTION',
        visibleSections: ['BASIC', 'PLAYER_LEVEL'],
        contact: { status: 'AVAILABLE', route: `/chats/new?recipientUserId=${targetUserId}` },
        chat: { status: 'AVAILABLE', route: `/chats/new?recipientUserId=${targetUserId}&open=1` },
      },
    };
    const gateway = createGateway({
      getPlayerProfile: vi.fn().mockResolvedValue(sharedProfile),
    });
    const user = userEvent.setup();

    render(<App gateway={gateway} tenantKey="padlhub" />);

    expect(screen.queryByRole('heading', { name: 'Мария Соколова' })).not.toBeInTheDocument();
    await openPhoneLogin(user);
    const phone = await screen.findByRole('textbox', { name: 'Номер телефона' });
    await user.clear(phone);
    await user.type(phone, '+79990000001');
    await user.click(screen.getByRole('button', { name: 'Получить код' }));
    const code = await screen.findByRole('textbox', { name: 'Код из СМС' });
    await user.type(code, '0000');
    await user.click(screen.getByRole('button', { name: 'Войти' }));

    expect(await screen.findByRole('heading', { name: 'Мария Соколова' })).toBeVisible();
    expect(gateway.getPlayerProfile).toHaveBeenCalledWith(targetUserId);
    expect(window.location.pathname).toBe(`/profile/${targetUserId}`);
    window.history.replaceState({}, '', '/');
  });

  function playerSession() {
    const userId = session.context.user.id;
    const status = { userId, displayName: 'Игрок', city: null, preliminaryLevel: null };
    const onboarding = {
      getProfileOnboarding: vi.fn().mockResolvedValue({ ...status, missing: ['phone'] }),
      saveProfileOnboarding: vi.fn(),
      getOwnLevelAssessment: vi.fn(),
    };
    const gateway = createGateway({
      onboarding,
      restoreSession: vi.fn().mockResolvedValue({
        ...session,
        context: {
          ...session.context,
          user: { id: userId, displayName: 'Игрок' },
          runtimeCapabilities: { profileOnboarding: true, playerIdentityLink: true },
        },
      }),
    });
    return { gateway, onboarding, status };
  }
  it('recognizes the verified player automatically on OAuth return without sending an SMS', async () => {
    const { gateway, onboarding, status } = playerSession();
    rememberAuthContinuation('https://lk2.padlhub.su/profile/level-history');
    onboarding.getProfileOnboarding.mockResolvedValue({ ...status, missing: [] });
    render(<App gateway={gateway} tenantKey="padlhub" />);
    await waitFor(() => expect(gateway.getProfileLevelChanges).toHaveBeenCalled());
    expect(gateway.startIdentitySubjectLink).not.toHaveBeenCalled();
    expect(screen.queryByLabelText('Телефон игрока')).toBeNull();
  });
  it.each([true, false])(
    'rechecks pending levels and only asks again on lost proof (revoked=%s)',
    async (revoked) => {
      const { gateway, onboarding, status } = playerSession();
      window.history.replaceState({}, '', '/profile');
      onboarding.getProfileOnboarding.mockResolvedValueOnce({ ...status, missing: [] });
      if (!revoked) onboarding.getProfileOnboarding.mockResolvedValue({ ...status, missing: [] });
      const getOwnPlayerLevel = vi.fn().mockResolvedValue({
        ...cupProjectedLevel,
        projectionStatus: 'PENDING',
        currentLevel: null,
      });
      render(<App gateway={{ ...gateway, getOwnPlayerLevel }} tenantKey="padlhub" />);
      await waitFor(() =>
        expect(onboarding.getProfileOnboarding.mock.calls.length).toBeGreaterThan(1),
      );
      if (revoked) expect(await screen.findByLabelText('Телефон игрока')).toBeVisible();
      else {
        expect(await screen.findByText('Уровень ещё не получен')).toBeVisible();
        expect(screen.queryByLabelText('Телефон игрока')).toBeNull();
        expect(screen.queryByText('Связать ID игрока')).toBeNull();
      }
      expect(gateway.startIdentitySubjectLink).not.toHaveBeenCalled();
    },
  );
  it('offers SMS immediately in a restored session and checks the server before continuing', async () => {
    const { gateway, onboarding, status } = playerSession();
    window.history.replaceState({}, '', '/profile/level-history');
    const user = userEvent.setup();
    render(<App gateway={gateway} tenantKey="padlhub" />);
    const phone = await screen.findByLabelText('Телефон игрока');
    expect(gateway.startIdentitySubjectLink).not.toHaveBeenCalled();
    expect(gateway.getProfileLevelChanges).not.toHaveBeenCalled();
    await user.type(phone, '89990000001');
    await user.click(screen.getByRole('button', { name: 'Получить код' }));
    expect(gateway.startIdentitySubjectLink).toHaveBeenCalledWith('+79990000001', 'PLAYER_ID');
    const code = await screen.findByLabelText('Код из СМС');
    await waitFor(() => expect(code).toHaveFocus());
    await user.type(code, '1234');
    vi.mocked(gateway.verifyIdentitySubjectLink).mockRejectedValueOnce(new Error());
    await user.click(screen.getByRole('button', { name: 'Подтвердить номер' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Не удалось подтвердить');
    expect(code).toHaveValue('');
    expect(gateway.getProfileLevelChanges).not.toHaveBeenCalled();
    onboarding.getProfileOnboarding.mockResolvedValue({ ...status, missing: [] });
    await user.type(code, '5678');
    await user.click(screen.getByRole('button', { name: 'Подтвердить номер' }));
    expect(gateway.verifyIdentitySubjectLink).toHaveBeenLastCalledWith({
      playerPhone: '+79990000001',
      challengeId: 'subject-link-challenge-1',
      code: '5678',
    });
    await waitFor(() => expect(gateway.getProfileLevelChanges).toHaveBeenCalled());
    expect(gateway.logout).not.toHaveBeenCalled();
    expect(gateway.startIdentitySubjectLink).toHaveBeenCalledTimes(1);
  });
  it('keeps input on a failed or foreign check and picks up a verified link when the tab returns', async () => {
    const { gateway, onboarding, status } = playerSession();
    window.history.replaceState({}, '', '/profile/level-history');
    render(<App gateway={gateway} tenantKey="padlhub" />);
    const phone = await screen.findByLabelText('Телефон игрока');
    fireEvent.change(phone, { target: { value: '8999' } });
    onboarding.getProfileOnboarding
      .mockRejectedValueOnce(new Error())
      .mockResolvedValueOnce({ ...status, userId: 'another', missing: [] })
      .mockResolvedValueOnce({ ...status, missing: [] });
    for (let i = 0; i < 2; i++) {
      await act(async () => {
        document.dispatchEvent(new Event('visibilitychange'));
        await Promise.resolve();
      });
      expect(phone).toHaveValue('8999');
      expect(gateway.getProfileLevelChanges).not.toHaveBeenCalled();
    }
    fireEvent(document, new Event('visibilitychange'));
    await waitFor(() => expect(gateway.getProfileLevelChanges).toHaveBeenCalled());
    expect(gateway.startIdentitySubjectLink).not.toHaveBeenCalled();
  });

  it('returns from OAuth to a friend only after missing profile fields are saved', async () => {
    const target = '6a81e965-c508-4321-812c-4be323606a70';
    rememberAuthContinuation('https://lk2.padlhub.su/profile/' + target);
    window.history.replaceState({}, '', '/');
    const userId = session.context.user.id;
    const status = { userId, city: 'Москва', displayName: 'Игрок ПадлхАБ' };
    const onboarding = {
      getProfileOnboarding: vi
        .fn()
        .mockResolvedValue({ ...status, missing: ['lastName', 'email'] }),
      saveProfileOnboarding: vi
        .fn()
        .mockResolvedValueOnce({ ...status, missing: ['email'] })
        .mockResolvedValueOnce({ ...status, missing: [] }),
      getOwnLevelAssessment: vi.fn(),
    };
    const gateway = createGateway({
      onboarding,
      restoreSession: vi.fn().mockResolvedValue({
        ...session,
        context: { ...session.context, runtimeCapabilities: { profileOnboarding: true } },
      }),
    });
    const user = userEvent.setup();
    render(<App gateway={gateway} tenantKey="padlhub" />);
    const lastName = await screen.findByLabelText('Фамилия');
    expect(window.location.pathname).toBe('/profile/' + target);
    expect(screen.queryByLabelText('Имя')).toBeNull();
    expect(screen.queryByLabelText('Пол')).toBeNull();
    expect(gateway.getPlayerProfile).not.toHaveBeenCalled();
    await user.type(lastName, 'Петрова');
    await user.click(screen.getByRole('button', { name: 'Продолжить' }));
    expect(onboarding.saveProfileOnboarding).toHaveBeenCalledWith({ userId, lastName: 'Петрова' });
    const email = await screen.findByRole('textbox', { name: /Электронная почта/ });
    expect(screen.queryByLabelText('Город')).toBeNull();
    await user.type(email, 'example@example.test');
    await user.click(screen.getByRole('button', { name: 'Сохранить и продолжить' }));
    expect(onboarding.saveProfileOnboarding).toHaveBeenLastCalledWith({
      userId,
      email: 'example@example.test',
    });
    await waitFor(() => expect(gateway.getPlayerProfile).toHaveBeenCalledWith(target));
    expect(gateway.addProfileFriend).not.toHaveBeenCalled();
    expect(onboarding.getOwnLevelAssessment).not.toHaveBeenCalled();
  });
  it('clears the incomplete assessment warning on correction and submits only the selected branch', async () => {
    const userId = session.context.user.id;
    const onboarding = {
      getProfileOnboarding: vi.fn().mockResolvedValue({
        userId,
        missing: ['level'],
        city: 'Москва',
        displayName: 'Анна Петрова',
      }),
      saveProfileOnboarding: vi
        .fn()
        .mockResolvedValue({ userId, missing: [], city: 'Москва', displayName: 'Анна Петрова' }),
      getOwnLevelAssessment: vi.fn().mockResolvedValue({
        version: 'padel-self-assessment-v1',
        baseQuestionId: 'experience',
        branches: { new: ['goal'] },
        questions: [
          {
            id: 'experience',
            type: 'single',
            text: 'Опыт',
            options: [{ id: 'new', label: 'Новичок' }],
          },
          {
            id: 'goal',
            type: 'multi',
            text: 'Цель',
            options: [{ id: 'fitness', label: 'Фитнес' }],
          },
        ],
      }),
    };
    const gateway = createGateway({
      onboarding,
      restoreSession: vi.fn().mockResolvedValue({
        ...session,
        context: { ...session.context, runtimeCapabilities: { profileOnboarding: true } },
      }),
    });
    const user = userEvent.setup();
    render(<App gateway={gateway} tenantKey="padlhub" />);
    await user.click(await screen.findByRole('button', { name: 'Пройти анкету' }));
    await user.click(await screen.findByLabelText('Новичок'));
    await user.click(screen.getByRole('button', { name: 'Сохранить и продолжить' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Ответьте на все вопросы');
    expect(onboarding.saveProfileOnboarding).not.toHaveBeenCalled();
    await user.click(screen.getByLabelText('Фитнес'));
    expect(screen.queryByRole('alert')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Сохранить и продолжить' }));
    expect(onboarding.saveProfileOnboarding).toHaveBeenCalledWith({
      userId,
      assessment: {
        version: 'padel-self-assessment-v1',
        answers: { experience: ['new'], goal: ['fitness'] },
      },
    });
  });
  it('keeps the gate closed on failure and restores a completed profile on retry', async () => {
    const target = '6a81e965-c508-4321-812c-4be323606a70';
    window.history.replaceState({}, '', '/profile/' + target);
    const onboarding = {
      getProfileOnboarding: vi.fn().mockRejectedValueOnce(new Error()).mockResolvedValue({
        userId: session.context.user.id,
        missing: [],
        city: 'Москва',
        displayName: 'Анна Петрова',
      }),
      saveProfileOnboarding: vi.fn(),
      getOwnLevelAssessment: vi.fn(),
    };
    const gateway = createGateway({
      onboarding,
      restoreSession: vi.fn().mockResolvedValue({
        ...session,
        context: { ...session.context, runtimeCapabilities: { profileOnboarding: true } },
      }),
    });
    render(<App gateway={gateway} tenantKey="padlhub" />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Не удалось проверить');
    expect(gateway.getPlayerProfile).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Проверить профиль' }));
    await waitFor(() => expect(gateway.getPlayerProfile).toHaveBeenCalledWith(target));
    expect(onboarding.saveProfileOnboarding).not.toHaveBeenCalled();
  });
  it('sends a friend request from the viewer-filtered profile', async () => {
    const targetUserId = '6a81e965-c508-4321-812c-4be323606a70';
    window.history.replaceState({}, '', `/profile/${targetUserId}`);
    const gateway = createGateway({
      restoreSession: vi.fn().mockResolvedValue(session),
      getPlayerProfile: vi.fn().mockResolvedValue({
        profile: {
          userId: targetUserId,
          displayName: 'Мария Соколова',
          avatarUrl: null,
          level: { label: 'C', assessmentRequired: false },
        },
        reachable: true,
        access: {
          audience: 'OTHER',
          tier: 'BASIC',
          visibleSections: ['BASIC', 'PLAYER_LEVEL'],
          contact: { status: 'LOCKED', reason: 'ACCESS_REQUIRED' },
          chat: { status: 'LOCKED', reason: 'ACCESS_REQUIRED' },
        },
      }),
    });

    render(<App gateway={gateway} tenantKey="padlhub" />);

    const addButton = await screen.findByRole('button', { name: 'Добавить' });
    await userEvent.click(addButton);

    await waitFor(() => expect(gateway.addProfileFriend).toHaveBeenCalledWith(targetUserId));
    expect(await screen.findByRole('button', { name: 'Ожидает ответа' })).toBeDisabled();
    expect(screen.getByText('Заявка отправлена')).toBeVisible();
    expect(screen.getByText('Игрок увидит заявку в уведомлениях')).toBeVisible();
  });

  it.each([false, true])('confirms friendship removal and handles failure=%s', async (fails) => {
    const targetUserId = '6a81e965-c508-4321-812c-4be323606a70';
    const createdAt = '2026-09-17T10:00:00.000Z';
    window.history.replaceState({}, '', `/profile/${targetUserId}`);
    const gateway = createGateway({
      restoreSession: vi.fn().mockResolvedValue(session),
      getPlayerProfile: vi.fn().mockResolvedValue({
        profile: {
          userId: targetUserId,
          displayName: 'Мария Соколова',
          avatarUrl: null,
          level: { label: 'C', assessmentRequired: false },
        },
        reachable: true,
        access: {
          audience: 'OTHER',
          tier: 'BASIC',
          visibleSections: ['BASIC'],
          contact: { status: 'HIDDEN', reason: 'ACCESS_REQUIRED' },
          chat: { status: 'HIDDEN', reason: 'ACCESS_REQUIRED' },
        },
      }),
      getProfileFriendship: vi
        .fn()
        .mockResolvedValue({ userId: targetUserId, status: 'FRIEND', createdAt, requestId: null }),
      ...(fails
        ? { removeProfileFriend: vi.fn().mockRejectedValue(new Error('network failure')) }
        : {}),
    });
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    try {
      render(<App gateway={gateway} tenantKey="padlhub" />);
      const button = await screen.findByRole('button', { name: 'Удалить из друзей' });
      await userEvent.click(button);
      expect(gateway.removeProfileFriend).not.toHaveBeenCalled();
      confirm.mockReturnValue(true);
      await userEvent.click(button);
      expect(gateway.removeProfileFriend).toHaveBeenCalledWith(targetUserId, createdAt);
      if (fails) {
        expect(
          await screen.findByText(
            'Не удалось удалить игрока из друзей. Обновите профиль и повторите попытку.',
          ),
        ).toBeVisible();
        expect(screen.getByRole('button', { name: 'Удалить из друзей' })).toBeEnabled();
      } else {
        expect(await screen.findByRole('button', { name: 'Добавить' })).toBeEnabled();
        expect(screen.queryByText('Уже в друзьях')).not.toBeInTheDocument();
      }
    } finally {
      confirm.mockRestore();
    }
  });

  it('opens completed games even if upcoming bookings fail', async () => {
    window.history.replaceState({}, '', '/bookings?scope=history&kind=GAME');
    const gateway = createGateway({
      restoreSession: vi.fn().mockResolvedValue(session),
      getUpcomingBookings: vi.fn().mockRejectedValue(new Error('offline')),
    });
    render(<App gateway={gateway} tenantKey="padlhub" />);
    expect(await screen.findByText('История пока пуста')).toBeVisible();
    expect(gateway.getActivityHistory).toHaveBeenCalledWith({
      status: 'COMPLETED',
      kind: 'GAME',
      limit: 20,
    });
    fireEvent.click(screen.getByRole('tab', { name: 'Предстоящие' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Не удалось загрузить предстоящие записи');
  });

  it('loads the bookings route as a separate PadlHub aggregate without requesting Home', async () => {
    window.history.replaceState({}, '', '/bookings');
    const gateway = createGateway({ restoreSession: vi.fn().mockResolvedValue(session) });

    render(<App gateway={gateway} tenantKey="padlhub" />);

    expect(await screen.findByRole('heading', { name: 'Записи' })).toBeVisible();
    expect(await screen.findByText('Американо · уровень C')).toBeVisible();
    expect(screen.getByText('Подтверждено')).toBeVisible();
    expect(gateway.getUpcomingBookings).toHaveBeenCalledOnce();
    expect(gateway.getHomeBase).not.toHaveBeenCalled();
    expect(gateway.getPlayerProfile).not.toHaveBeenCalled();
  });

  it.each(['link', 'direct'])('opens the read-only LK1 detail via %s', async (entry) => {
    const id = 'a'.repeat(64);
    window.history.replaceState({}, '', entry === 'link' ? '/games' : `/games/discovery/${id}`);
    const scroll = vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined);
    const scrollY = vi.spyOn(window, 'scrollY', 'get').mockReturnValue(360);
    const observedAt = new Date().toISOString();
    const gateway = createGateway({
      restoreSession: vi.fn().mockResolvedValue(session),
      listLegacyGameDiscovery: vi.fn().mockResolvedValue({
        state: 'READY',
        observedAt,
        lastSuccessfulAt: observedAt,
        errorCode: null,
        canonicalProjectionGaps: 0,
        items: [
          {
            id,
            title: 'Игра из расписания ЛК1',
            station: 'Тестовая станция',
            stationId: '4b2fe49a-1503-4107-8bee-39420abc0001',
            timeZone: 'Europe/Moscow',
            startsAt: '2027-01-21T16:00:00Z',
            endsAt: '2027-01-21T17:00:00Z',
            court: 'Корт 1',
            kind: 'FRIENDLY',
            status: 'SCHEDULED',
            capacity: 4,
            participants: [],
            result: null,
            price: { amountMinor: 125000, currency: 'RUB', unit: 'PER_PARTICIPANT' },
            freePlaces: 1,
          },
        ],
      }),
    });

    render(<App gateway={gateway} tenantKey="padlhub" />);

    if (entry === 'link') {
      fireEvent.click(await screen.findByText('даты'));
      const link = await screen.findByRole('link', { name: /Подробнее об игре/ });
      expect(fireEvent.click(link)).toBe(false);
      expect(window.location.pathname).toBe(`/games/discovery/${id}`);
    }
    expect(
      await screen.findByRole('heading', { name: 'Игра из расписания ЛК1', level: 1 }),
    ).toBeVisible();
    expect(screen.getByText('Свободных мест 1 из 4')).toBeVisible();
    expect(screen.getByRole('link', { name: 'К событиям' })).toHaveAttribute('href', '/games');
    expect(scroll).toHaveBeenCalledWith({ top: 0, behavior: 'instant' });
    scroll.mockRestore();
    scrollY.mockRestore();
    expect(gateway.restoreSession).toHaveBeenCalledOnce();
    if (entry === 'direct') {
      expect(gateway.listLegacyGameDiscovery).toHaveBeenCalledOnce();
      expect(gateway.listEventCatalog).not.toHaveBeenCalled();
    } else {
      fireEvent.click(screen.getByRole('link', { name: 'К событиям' }));
      await waitFor(() => expect(window.location.pathname).toBe('/games'));
      expect(await screen.findByRole('link', { name: /Подробнее об игре/ })).toBeVisible();
    }
    expect(gateway.getGame).not.toHaveBeenCalled();
  });

  it('opens a game booking deep-link as a game card instead of the discovery catalog', async () => {
    const eventId = '8a830ad0-a8c7-479b-a239-5b434c42148f';
    window.history.replaceState({}, '', `/games?event=${eventId}`);
    const gateway = createGateway({
      restoreSession: vi.fn().mockResolvedValue(session),
      getUpcomingBookings: vi.fn().mockResolvedValue({
        ...upcomingBookings,
        items: [
          {
            ...upcomingBookings.items[0]!,
            title: 'Открытая игра',
            route: `/games?event=${eventId}`,
          },
        ],
      }),
    });

    render(<App gateway={gateway} tenantKey="padlhub" />);

    expect(await screen.findByRole('heading', { name: 'Детали матча' })).toBeVisible();
    const card = await screen.findByRole('region', { name: 'Карточка игры' });
    expect(within(card).getByRole('heading', { name: 'Открытая игра' })).toBeVisible();
    expect(within(card).getByRole('region', { name: 'Участники игры' })).toBeVisible();
    expect(gateway.listEventCatalog).not.toHaveBeenCalled();
  });

  it.each(['web', 'android'] as const)(
    'replaces a linked legacy booking URL with the canonical card in %s without a game command',
    async (clientPlatform) => {
      const { game } = await import('../../mobile/src/ios/testing/cabinet-fixtures.js');
      const eventId = '8a830ad0-a8c7-479b-a239-5b434c42148f';
      window.history.replaceState({ fromMyBookings: true }, '', `/games?event=${eventId}`);
      const gateway = createGateway({
        restoreSession: vi.fn().mockResolvedValue(session),
        quarterCreatePrincipal: () => `${session.context.tenant.id}:${session.context.user.id}:1`,
        getUpcomingBookings: vi.fn().mockResolvedValue({
          ...upcomingBookings,
          items: [
            { ...upcomingBookings.items[0]!, gameId: game.id, route: `/games?event=${eventId}` },
          ],
        }),
        getGame: vi.fn().mockResolvedValue({ ...game, resultSummary: null, conversation: null }),
      });
      render(<App gateway={gateway} tenantKey="padlhub" clientPlatform={clientPlatform} />);
      expect(await screen.findByRole('heading', { name: 'Стартовый состав' })).toBeVisible();
      expect(gateway.getGame).toHaveBeenCalledWith(game.id);
      expect(window.location.pathname).toBe(`/games/${game.id}`);
      expect(window.history.state).toEqual({ fromMyBookings: true });
      expect(gateway.listEventCatalog).not.toHaveBeenCalled();
      expect(gateway.joinGame).not.toHaveBeenCalled();
      expect(gateway.leaveGame).not.toHaveBeenCalled();
    },
  );

  it('loads and continues the communities directory without requesting Home', async () => {
    window.history.replaceState({}, '', '/communities');
    const listMyCommunities = vi
      .fn<AuthGateway['listMyCommunities']>()
      .mockResolvedValueOnce({
        items: homeDashboard.communities,
        nextCursor: 'opaque-community-cursor',
      })
      .mockResolvedValueOnce({
        items: [
          {
            id: 'c522103f-05aa-4ef1-a3a4-645d9a78b397',
            title: 'Команда Север',
            logoUrl: null,
            isVerified: false,
            unreadChatCount: 0,
            route: '/communities/c522103f-05aa-4ef1-a3a4-645d9a78b397',
          },
        ],
      });
    const gateway = createGateway({
      restoreSession: vi.fn().mockResolvedValue({
        ...session,
        context: {
          ...session.context,
          runtimeCapabilities: {
            communityDirectory: true,
            communityReadDetail: true,
            communityReadFeed: false,
            communityReadChat: false,
            communityReadRating: false,
            communityCanonical: false,
            communityDirectInvites: false,
            communityRealtime: false,
          },
        },
      }),
      listMyCommunities,
    });
    const user = userEvent.setup();

    render(<App gateway={gateway} tenantKey="padlhub" />);

    expect(await screen.findByRole('heading', { name: 'Мои сообщества' })).toBeVisible();
    expect(await screen.findByText('Padel Friends')).toBeVisible();
    expect(screen.getByRole('link', { name: /Padel Friends/ })).toHaveAttribute(
      'href',
      '/communities/42c05c91-da23-4dc5-bf97-3d136a2d12bd',
    );
    await user.click(screen.getByRole('button', { name: 'Показать ещё' }));
    expect(await screen.findByText('Команда Север')).toBeVisible();
    expect(listMyCommunities).toHaveBeenNthCalledWith(1);
    expect(listMyCommunities).toHaveBeenNthCalledWith(2, 'opaque-community-cursor');
    expect(gateway.getHomeBase).not.toHaveBeenCalled();
  });

  it('opens the default-denied legacy read-only community route when detail is enabled', async () => {
    const communityId = '11111111-1111-4111-8111-111111111111';
    window.history.replaceState({}, '', `/communities/${communityId}`);
    const getCommunityReadExperienceDetail = vi
      .fn<AuthGateway['getCommunityReadExperienceDetail']>()
      .mockResolvedValue({
        id: communityId,
        title: 'Padel Friends',
        logoUrl: null,
        isVerified: true,
        description: 'Сообщество для просмотра',
        memberCount: 42,
        readOnly: true,
      });
    const gateway = createGateway({
      restoreSession: vi.fn().mockResolvedValue({
        ...session,
        context: {
          ...session.context,
          runtimeCapabilities: {
            communityDirectory: true,
            communityReadDetail: true,
            communityReadFeed: false,
            communityReadChat: false,
            communityReadRating: false,
            communityCanonical: false,
            communityDirectInvites: false,
            communityRealtime: false,
          },
        },
      }),
      getCommunityReadExperienceDetail,
    });

    render(<App gateway={gateway} tenantKey="padlhub" />);

    expect(await screen.findByRole('heading', { name: 'Padel Friends' })).toBeVisible();
    expect(screen.getByText('42 участника')).toBeVisible();
    expect(screen.getByLabelText('Сообщество доступно только для просмотра')).toBeVisible();
    expect(getCommunityReadExperienceDetail).toHaveBeenCalledWith(communityId);
  });

  it('searches the canonical catalog and keeps LISTED_PRIVATE metadata minimal', async () => {
    window.history.replaceState({}, '', '/communities');
    const discoverCommunities = vi.fn<AuthGateway['discoverCommunities']>().mockResolvedValue({
      items: [
        {
          id: '11111111-1111-4111-8111-111111111111',
          title: 'Private Padel',
          logoUrl: null,
          isVerified: true,
          visibility: 'LISTED_PRIVATE',
          joinAction: 'REQUEST_TO_JOIN',
        },
      ],
    });
    const gateway = createGateway({
      restoreSession: vi.fn().mockResolvedValue({
        ...session,
        context: {
          ...session.context,
          runtimeCapabilities: {
            communityDirectory: true,
            communityReadDetail: false,
            communityReadFeed: false,
            communityReadChat: false,
            communityReadRating: false,
            communityCanonical: true,
            communityDirectInvites: false,
            communityRealtime: false,
          },
        },
      }),
      discoverCommunities,
    });
    const user = userEvent.setup();

    render(<App gateway={gateway} tenantKey="padlhub" />);
    await user.type(await screen.findByRole('textbox', { name: 'Название сообщества' }), 'Private');
    await user.click(screen.getByRole('button', { name: 'Найти' }));

    const result = await screen.findByRole('link', { name: /Private Padel/ });
    expect(result).toHaveAttribute('href', '/communities/11111111-1111-4111-8111-111111111111');
    expect(within(result).getByText('Закрытое сообщество')).toBeVisible();
    expect(result).not.toHaveTextContent('участников');
    expect(discoverCommunities).toHaveBeenCalledWith('Private');
  });

  it('opens the canonical viewer-filtered community detail route', async () => {
    const communityId = '11111111-1111-4111-8111-111111111111';
    window.history.replaceState({}, '', `/communities/${communityId}`);
    const getCommunityDetail = vi.fn<AuthGateway['getCommunityDetail']>().mockResolvedValue({
      id: communityId,
      title: 'Padel Friends',
      logoUrl: null,
      isVerified: true,
      visibility: 'PUBLIC',
      joinAction: 'REQUEST_TO_JOIN',
      description: 'Открытое падел-сообщество',
      memberCount: 42,
      joinPolicy: 'MODERATED',
      createdAt: '2026-08-03T10:00:00.000Z',
    });
    const getMyCommunityMembershipState = vi
      .fn<AuthGateway['getMyCommunityMembershipState']>()
      .mockResolvedValue({
        communityId,
        membershipStatus: 'NONE',
        role: null,
        membershipRevision: 0,
        joinRequest: null,
        joinAction: 'REQUEST_TO_JOIN',
        updatedAt: null,
      });
    const gateway = createGateway({
      restoreSession: vi.fn().mockResolvedValue({
        ...session,
        context: {
          ...session.context,
          runtimeCapabilities: {
            communityDirectory: true,
            communityReadDetail: false,
            communityReadFeed: false,
            communityReadChat: false,
            communityReadRating: false,
            communityCanonical: true,
            communityDirectInvites: false,
            communityRealtime: false,
          },
        },
      }),
      getCommunityDetail,
      getMyCommunityMembershipState,
    });

    render(<App gateway={gateway} tenantKey="padlhub" />);

    expect(await screen.findByRole('heading', { name: 'Padel Friends' })).toBeVisible();
    expect(screen.getByText('Открытое падел-сообщество')).toBeVisible();
    expect(screen.getByText('42')).toBeVisible();
    expect(getCommunityDetail).toHaveBeenCalledWith(communityId);
    expect(getMyCommunityMembershipState).toHaveBeenCalledWith(communityId);
    expect(await screen.findByRole('button', { name: 'Подать заявку' })).toBeEnabled();
  });

  it('loads the notification inbox and exposes the tenant Web Push state', async () => {
    window.history.replaceState({}, '', '/notifications');
    const gateway = createGateway({ restoreSession: vi.fn().mockResolvedValue(session) });

    render(<App gateway={gateway} tenantKey="padlhub" />);

    expect(await screen.findByRole('heading', { name: 'Уведомления' })).toBeVisible();
    expect(screen.getByText('Игра уже скоро')).toBeVisible();
    expect(screen.getByText('Push пока не включён для этой организации.')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Включить push' })).toBeDisabled();
    expect(gateway.listNotifications).toHaveBeenCalledOnce();
    expect(gateway.getWebPushConfiguration).toHaveBeenCalledOnce();
    expect(gateway.getHomeBase).not.toHaveBeenCalled();
  });

  it('collapses every message of one chat into one inbox row', async () => {
    window.history.replaceState({}, '', '/notifications');
    const conversationId = '22222222-2222-4222-8222-222222222222';
    const listConversations = vi.fn().mockResolvedValue({
      items: [
        {
          id: conversationId,
          kind: 'DIRECT' as const,
          participant: {
            userId: '11111111-1111-4111-8111-111111111111',
            displayName: 'Мария Соколова',
          },
          unreadCount: 4,
          updatedAt: '2026-07-16T15:05:00.000Z',
          lastMessage: {
            sequence: 9,
            body: 'Кто идёт на выходных?',
            createdAt: '2026-07-16T15:05:00.000Z',
          },
        },
      ],
    });
    const listNotifications = vi.fn().mockResolvedValue({
      unreadCount: 2,
      items: [
        {
          id: '11111111-1111-4111-8111-111111111111',
          category: 'MESSAGING',
          title: 'Новое сообщение',
          body: 'Откройте чат в ПадлхАБ, чтобы прочитать сообщение.',
          deepLink: `/chats/${conversationId}`,
          createdAt: '2026-07-16T15:00:00.000Z',
        },
        {
          id: '33333333-3333-4333-8333-333333333333',
          category: 'MESSAGING',
          title: 'Новое сообщение',
          body: 'Откройте чат в ПадлхАБ, чтобы прочитать сообщение.',
          deepLink: `/chats/${conversationId}`,
          createdAt: '2026-07-16T14:00:00.000Z',
        },
      ],
    });
    const gateway = createGateway({
      restoreSession: vi.fn().mockResolvedValue(session),
      listConversations,
      listNotifications,
    });

    render(<App gateway={gateway} tenantKey="padlhub" />);

    const chatRow = await screen.findByRole('link', { name: /^Мария Соколова/u });
    expect(chatRow).toHaveAttribute('href', `/chats/${conversationId}`);
    expect(chatRow).toHaveTextContent('4 новых сообщения');
    expect(chatRow).toHaveTextContent('Кто идёт на выходных?');
    // The row link and the profile-bound picture link are the only two mentions of the peer.
    expect(screen.getAllByRole('link', { name: /Мария Соколова/u })).toHaveLength(2);
  });

  it('marks an unread GAME notification before following its deep link', async () => {
    window.history.replaceState({}, '', '/notifications');
    const markNotificationsRead = vi.fn().mockResolvedValue({
      outcome: 'updated',
      readThrough: {
        id: notificationInbox.items[0]?.id,
        createdAt: notificationInbox.items[0]?.createdAt,
      },
      changedCount: 1,
      replayed: false,
    });
    const gateway = createGateway({
      restoreSession: vi.fn().mockResolvedValue(session),
      markNotificationsRead,
    });

    render(<App gateway={gateway} tenantKey="padlhub" />);

    fireEvent.click(await screen.findByRole('link', { name: /Игра уже скоро/u }));
    await waitFor(() =>
      expect(window.location.pathname).toBe('/games/751fe6a8-b0b1-4b2b-873d-a2d785c4e191'),
    );
    expect(markNotificationsRead).toHaveBeenCalledWith('3e0ea679-e151-41ab-8c82-4b5da38a0fd4');
  });

  it('reacts to browser history navigation after following a notification', async () => {
    window.history.replaceState({}, '', '/notifications');
    const gateway = createGateway({ restoreSession: vi.fn().mockResolvedValue(session) });
    render(<App gateway={gateway} tenantKey="padlhub" />);

    fireEvent.click(await screen.findByRole('link', { name: /Игра уже скоро/u }));
    await waitFor(() => expect(window.location.pathname).toMatch(/^\/games\//u));
    window.history.replaceState({}, '', '/notifications');
    window.dispatchEvent(new PopStateEvent('popstate'));
    expect(await screen.findByRole('heading', { name: 'Уведомления' })).toBeVisible();
  });

  it('acknowledges a modified-click notification without navigating the current tab', async () => {
    window.history.replaceState({}, '', '/notifications');
    const markNotificationsRead = vi.fn().mockResolvedValue({ outcome: 'updated' });
    const gateway = createGateway({
      restoreSession: vi.fn().mockResolvedValue(session),
      markNotificationsRead,
    });
    render(<App gateway={gateway} tenantKey="padlhub" />);

    const link = await screen.findByRole('link', { name: /Игра уже скоро/u });
    link.addEventListener('click', (clickEvent) => clickEvent.preventDefault(), { once: true });
    fireEvent.click(link, { metaKey: true });
    await waitFor(() => expect(markNotificationsRead).toHaveBeenCalledOnce());
    expect(window.location.pathname).toBe('/notifications');
  });

  it('keeps the notification visible when read persistence fails', async () => {
    window.history.replaceState({}, '', '/notifications');
    const gateway = createGateway({
      restoreSession: vi.fn().mockResolvedValue(session),
      markNotificationsRead: vi.fn().mockRejectedValue(new Error('read failed')),
    });

    render(<App gateway={gateway} tenantKey="padlhub" />);

    fireEvent.click(await screen.findByRole('link', { name: /Игра уже скоро/u }));
    expect(
      await screen.findByText('Не удалось отметить оповещение прочитанным. Повторите переход.'),
    ).toBeVisible();
    expect(window.location.pathname).toBe('/notifications');
  });

  it('refreshes the notification inbox when the browser regains focus', async () => {
    window.history.replaceState({}, '', '/notifications');
    const updatedInbox: NotificationInboxPage = {
      unreadCount: 2,
      items: [
        {
          id: '12859d51-a808-4cd5-b1e8-ad18887b15a3',
          category: 'ADMIN_MESSAGE',
          title: 'Новое сообщение',
          body: 'Появилось без перезагрузки страницы.',
          deepLink: '/notifications',
          createdAt: '2026-07-16T16:30:00.000Z',
        },
        ...notificationInbox.items,
      ],
    };
    const listNotifications = vi
      .fn()
      .mockResolvedValueOnce(notificationInbox)
      .mockResolvedValue(updatedInbox);
    const gateway = createGateway({
      restoreSession: vi.fn().mockResolvedValue(session),
      listNotifications,
    });

    render(<App gateway={gateway} tenantKey="padlhub" />);

    expect(await screen.findByText('Игра уже скоро')).toBeVisible();
    window.dispatchEvent(new Event('focus'));

    expect(await screen.findByText('Новое сообщение')).toBeVisible();
    expect(listNotifications).toHaveBeenCalledTimes(2);
  });

  it('keeps Web Push controls visible when the inbox read is unavailable', async () => {
    window.history.replaceState({}, '', '/notifications');
    const gateway = createGateway({
      restoreSession: vi.fn().mockResolvedValue(session),
      listNotifications: vi.fn().mockRejectedValue(new Error('inbox unavailable')),
      getWebPushConfiguration: vi.fn().mockResolvedValue({
        enabled: true,
        publicKey: 'public-vapid-key-value',
      }),
    });

    render(<App gateway={gateway} tenantKey="padlhub" />);

    expect(await screen.findByRole('heading', { name: 'Уведомления' })).toBeVisible();
    expect(screen.getByText('Лента оповещений временно недоступна.')).toBeVisible();
    expect(screen.getByText('Лента недоступна')).toBeVisible();
    expect(screen.queryByText('Пока тихо')).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Уведомления на устройстве' })).toBeVisible();
  });

  it('loads and applies notification preferences from the settings screen', async () => {
    window.history.replaceState({}, '', '/notifications');
    const updateNotificationPreferences = vi.fn().mockResolvedValue(notificationPreferences);
    const gateway = createGateway({
      restoreSession: vi.fn().mockResolvedValue(session),
      updateNotificationPreferences,
    });

    render(<App gateway={gateway} tenantKey="padlhub" />);

    expect(await screen.findByRole('heading', { name: 'Уведомления' })).toBeVisible();
    expect(gateway.getNotificationPreferences).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Настройки уведомлений' }));
    // A switch applies immediately through the replace-preferences command.
    fireEvent.click(screen.getByRole('switch', { name: 'Чаты: показывать в приложении' }));

    await waitFor(() => expect(updateNotificationPreferences).toHaveBeenCalledTimes(1));
    const update = updateNotificationPreferences.mock.calls[0]?.[0] as {
      readonly categories: readonly {
        readonly category: string;
        readonly channels: readonly {
          readonly channel: string;
          readonly enabled: boolean;
        }[];
      }[];
    };
    expect(
      update.categories
        .find((category) => category.category === 'MESSAGING')
        ?.channels.find((channel) => channel.channel === 'IN_APP'),
    ).toMatchObject({ enabled: false });
  });

  it('fails closed for an unknown section route instead of showing a placeholder', async () => {
    window.history.replaceState({}, '', '/unpublished-section');
    const gateway = createGateway({ restoreSession: vi.fn().mockResolvedValue(session) });

    render(<App gateway={gateway} tenantKey="padlhub" />);

    expect(await screen.findByRole('heading', { name: 'Страница не найдена' })).toBeVisible();
    expect(screen.queryByText('Раздел подключается к API ПадлхАБ.')).not.toBeInTheDocument();
    expect(gateway.getHomeBase).not.toHaveBeenCalled();
    expect(gateway.getUpcomingBookings).not.toHaveBeenCalled();
    expect(gateway.getPlayerProfile).not.toHaveBeenCalled();
  });

  it('opens subscription list, canonical details and browser back from the current Home selection', async () => {
    vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined);
    window.history.replaceState({}, '', '/profile');
    window.history.pushState({}, '', '/subscriptions');
    const gateway = createGateway({ restoreSession: vi.fn().mockResolvedValue(session) });
    render(<App gateway={gateway} tenantKey="padlhub" />);
    const link = await screen.findByRole('link', {
      name: 'Открыть абонемент Лето · Падел · Спорт',
    });
    fireEvent.click(link);
    expect(window.location.pathname).toBe('/subscriptions/24793a5a-0931-4a76-8600-267015be0ac9');
    expect(screen.getByRole('heading', { name: 'Лето · Падел · Спорт' })).toBeVisible();
    fireEvent.click(screen.getByRole('link', { name: 'Назад к абонементам' }));
    expect(await screen.findByRole('heading', { name: 'Мои абонементы' })).toBeVisible();
    expect(gateway.getHomeDashboard).toHaveBeenCalledTimes(1);
    window.history.back();
    await waitFor(() => expect(window.location.pathname).toBe('/profile'));
    expect(gateway.getHomeBase).not.toHaveBeenCalled();
  });

  it('loads a subscription deep link using only the existing Home selection', async () => {
    vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined);
    window.history.replaceState({}, '', '/profile');
    window.history.pushState({}, '', '/subscriptions/24793a5a-0931-4a76-8600-267015be0ac9');
    const gateway = createGateway({ restoreSession: vi.fn().mockResolvedValue(session) });
    render(<App gateway={gateway} tenantKey="padlhub" />);
    expect(await screen.findByRole('heading', { name: 'Лето · Падел · Спорт' })).toBeVisible();
    expect(gateway.getHomeDashboard).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('link', { name: 'Назад к абонементам' }));
    expect(await screen.findByRole('heading', { name: 'Мои абонементы' })).toBeVisible();
    window.history.back();
    await waitFor(() => expect(window.location.pathname).toBe('/profile'));
  });

  it.each([
    '/subscriptions/not-a-uuid',
    '/subscriptions/24793a5a-0931-4a76-8600-267015be0ac9/extra',
  ])('rejects malformed subscription route %s without loading a selection', async (path) => {
    window.history.replaceState({}, '', path);
    const gateway = createGateway({ restoreSession: vi.fn().mockResolvedValue(session) });
    render(<App gateway={gateway} tenantKey="padlhub" />);
    expect(await screen.findByRole('heading', { name: 'Страница не найдена' })).toBeVisible();
    expect(gateway.getHomeDashboard).not.toHaveBeenCalled();
  });

  it.each(['web', 'android'] as const)(
    'loads the trainings route on %s without requesting Home',
    async (clientPlatform) => {
      window.history.replaceState({}, '', '/trainings');
      const gateway = createGateway({ restoreSession: vi.fn().mockResolvedValue(session) });

      render(<App clientPlatform={clientPlatform} gateway={gateway} tenantKey="padlhub" />);

      expect(await screen.findByRole('heading', { name: 'Тренировки' })).toBeVisible();
      expect(screen.getByRole('heading', { name: 'Групповые тренировки' })).toBeVisible();
      expect(screen.getByRole('link', { name: 'Индивидуальные тренировки' })).toHaveAttribute(
        'href',
        '/coaches',
      );
      expect(screen.queryByText('Раздел подключается к API ПадлхАБ.')).not.toBeInTheDocument();
      await waitFor(() => expect(gateway.listEventCatalog).toHaveBeenCalledTimes(1));
      expect(gateway.getHomeBase).not.toHaveBeenCalled();
    },
  );

  it('keeps the second Home variant available on its own route', async () => {
    window.history.replaceState({}, '', '/home-v2');
    const gateway = createGateway({ restoreSession: vi.fn().mockResolvedValue(session) });
    const { container } = render(<App gateway={gateway} tenantKey="padlhub" />);

    expect(await screen.findByRole('heading', { name: 'Анна Петрова' })).toBeVisible();
    expect(container.querySelector('.fh-hero--v2')).toBeInTheDocument();
    const track = screen.getByRole('region', { name: 'Мои сообщества' });
    expect(track.firstElementChild).toBe(
      within(track).getByRole('link', { name: 'Найти сообщество' }),
    );
    expect(gateway.getHomeBase).toHaveBeenCalledOnce();
  });

  it('keeps the original Home on the primary route', async () => {
    window.history.replaceState({}, '', '/');
    const gateway = createGateway({
      restoreSession: vi.fn().mockResolvedValue(session),
      listLegacyGameDiscovery: vi.fn().mockRejectedValue(new Error('Unexpected LK1 feed request')),
    });
    const { container } = render(<App gateway={gateway} tenantKey="padlhub" />);

    expect(await screen.findByRole('heading', { name: 'Анна Петрова' })).toBeVisible();
    expect(container.querySelector('.figma-home-shell')).not.toHaveClass(
      'is-home-v3',
      'is-home-v3-rows',
    );
    expect(container.querySelector('.fh-hero--v3')).not.toBeInTheDocument();
    expect(gateway.getHomeBase).toHaveBeenCalledOnce();
    await waitFor(() =>
      expect(gateway.listBookingRecommendations).toHaveBeenCalledWith({ limit: 6 }),
    );
    expect(gateway.listLegacyGameDiscovery).not.toHaveBeenCalled();
  });

  it('opens communities first and switches to Home clubs on the primary route', async () => {
    window.history.replaceState({}, '', '/');
    const gateway = createGateway({ restoreSession: vi.fn().mockResolvedValue(session) });
    render(<App gateway={gateway} tenantKey="padlhub" />);

    const track = await screen.findByRole('region', { name: 'Мои сообщества' });
    const communities = screen.getByRole('button', { name: 'Сообщества', pressed: true });
    expect(screen.getByRole('link', { name: 'Все сообщества' })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Клубы', pressed: false }));
    expect(within(track).getByRole('link', { name: 'Открыть клуб «Селигерская»' })).toHaveAttribute(
      'href',
      homeDashboard.locations[0]?.route,
    );
    fireEvent.click(communities);
    expect(screen.getByRole('link', { name: 'Все сообщества' })).toBeVisible();
    expect(gateway.getHomeBase).toHaveBeenCalledOnce();
  });

  it('keeps the new photo-grid Home V3 available on its own route', async () => {
    window.history.replaceState({}, '', '/home-v3');
    const gateway = createGateway({ restoreSession: vi.fn().mockResolvedValue(session) });
    const { container } = render(<App gateway={gateway} tenantKey="padlhub" />);

    expect(await screen.findByRole('heading', { name: 'Анна Петрова' })).toBeVisible();
    expect(container.querySelector('.figma-home-shell')).toHaveClass('is-home-v3');
    expect(container.querySelector('.fh-hero--v3')).toHaveClass('fh-hero--v2');
    const track = screen.getByRole('region', { name: 'Мои сообщества' });
    expect(track.firstElementChild).toBe(
      within(track).getByRole('link', { name: 'Найти сообщество' }),
    );
    await waitFor(() =>
      expect(gateway.listBookingRecommendations).toHaveBeenCalledWith({ limit: 14 }),
    );
  });

  it('applies the saved row presentation to Home V3 without changing its data request', async () => {
    window.history.replaceState({}, '', '/home-v3');
    const gateway = createGateway({
      restoreSession: vi.fn().mockResolvedValue(session),
      getBookingPreferences: vi.fn().mockResolvedValue({
        ...bookingPreferences,
        recommendationDisplay: 'ROWS',
      }),
    });
    const { container } = render(<App gateway={gateway} tenantKey="padlhub" />);

    await screen.findByRole('heading', { name: 'Анна Петрова' });
    await waitFor(() =>
      expect(container.querySelector('.figma-home-shell')).toHaveClass('is-home-v3-rows'),
    );
    await waitFor(() =>
      expect(gateway.listBookingRecommendations).toHaveBeenCalledWith({ limit: 14 }),
    );
  });

  it('shows device events after admission before base, preferences and refresh, preserving focus', async () => {
    let finish!: (value: BookingRecommendationPage & { homeComplete: true }) => void;
    let admit!: (value: AuthenticatedSession) => void;
    const activity = {
      id: '55555555-5555-4555-8555-555555555555',
      kind: 'TRAINING' as const,
      title: 'На устройстве',
      startsAt: '2099-07-20T09:00:00Z',
      endsAt: '2099-07-20T10:00:00Z',
      timezone: 'Europe/Moscow',
      station: { id: '60000000-0000-4000-8000-000000000001', name: 'Станция' },
      levelRange: null,
      capacity: { total: null, open: null },
      host: null,
      route: '/trainings?event=55555555-5555-4555-8555-555555555555',
    };
    const cache = {
      snapshot: {
        cards: [{ kind: 'TRAINING' as const, reasons: [], activity }],
        preferencesVersion: 0,
        display: 'CARDS' as const,
        expires: Date.now() + 60000,
      },
      current: () => true,
      save: vi.fn(),
    };
    const gateway = createGateway({
      restoreSession: vi.fn().mockReturnValue(
        new Promise<AuthenticatedSession>((resolve) => {
          admit = resolve;
        }),
      ),
      openHomeEventCache: vi.fn().mockResolvedValue(cache),
      listHomeBookingRecommendations: vi.fn().mockReturnValue(
        new Promise<BookingRecommendationPage & { homeComplete: true }>((resolve) => {
          finish = resolve;
        }),
      ),
      getHomeBase: vi.fn().mockReturnValue(new Promise(() => undefined)),
      getBookingPreferences: vi.fn().mockReturnValue(new Promise(() => undefined)),
    });
    render(<App gateway={gateway} tenantKey="padlhub" />);
    expect(gateway.openHomeEventCache).not.toHaveBeenCalled();
    act(() => admit(session));
    const first = await screen.findByRole('link', { name: 'На устройстве' });
    expect(screen.queryByRole('main', { name: 'Открываем кабинет' })).not.toBeInTheDocument();
    first.focus();
    expect(gateway.listHomeBookingRecommendations).toHaveBeenCalledTimes(1);
    expect(screen.queryByLabelText('Подбираем игры')).not.toBeInTheDocument();
    act(() =>
      finish({
        ...bookingRecommendations,
        homeComplete: true,
        items: [
          { kind: 'TRAINING', reasons: [], activity: { ...activity, title: 'Актуальное событие' } },
        ],
      }),
    );
    expect(await screen.findByRole('link', { name: 'Актуальное событие' })).toHaveFocus();
    expect(screen.queryByText('На устройстве')).not.toBeInTheDocument();
  });

  it('starts both Home reads before saved settings resolve and keeps the preview during rerenders', async () => {
    window.history.replaceState({}, '', '/home-v3');
    let ready!: (value: BookingPreferences) => void;
    let finish!: (value: BookingRecommendationPage) => void;
    let expand!: (value: BookingRecommendationPage) => void;
    const pending = new Promise<BookingRecommendationPage>((resolve) => {
      finish = resolve;
    });
    const expansion = new Promise<BookingRecommendationPage>((resolve) => {
      expand = resolve;
    });
    const card = (title: string): BookingRecommendationPage => ({
      ...bookingRecommendations,
      items: [
        {
          kind: 'TRAINING',
          reasons: [],
          activity: {
            id: '55555555-5555-4555-8555-555555555555',
            kind: 'TRAINING',
            title,
            startsAt: '2099-07-20T09:00:00Z',
            endsAt: '2099-07-20T10:00:00Z',
            timezone: 'Europe/Moscow',
            station: {
              id: '60000000-0000-4000-8000-000000000001',
              name: 'Станция',
              shortAddress: null,
            },
            levelRange: null,
            capacity: { total: 4, open: 2 },
            host: null,
            route: '/trainings/test',
          },
        },
      ],
    });
    const load = vi.fn<NonNullable<AuthGateway['listHomeBookingRecommendations']>>((input) =>
      input?.preview
        ? Promise.resolve(card('Событие из кэша'))
        : input?.phase
          ? expansion
          : pending,
    );
    const gateway = createGateway({
      restoreSession: vi.fn().mockResolvedValue(session),
      getBookingPreferences: vi.fn().mockReturnValue(
        new Promise<BookingPreferences>((resolve) => {
          ready = resolve;
        }),
      ),
      listHomeBookingRecommendations: load,
    });
    const { rerender } = render(<App gateway={gateway} tenantKey="padlhub" />);
    await waitFor(() => expect(load).toHaveBeenCalledWith({ limit: 14, preview: true }));
    expect(load).toHaveBeenCalledWith({ limit: 14 });
    act(() => ready(bookingPreferences));
    expect(await screen.findByText('Событие из кэша')).toBeVisible();
    expect(screen.queryByLabelText('Подбираем игры')).not.toBeInTheDocument();
    act(() => finish(card('Промежуточный ответ')));
    expect(screen.queryByText('Промежуточный ответ')).not.toBeInTheDocument();
    expect(screen.getByText('Событие из кэша')).toBeVisible();
    await waitFor(() => expect(load).toHaveBeenLastCalledWith({ limit: 14, phase: 'EXPANDED' }));
    rerender(<App gateway={gateway} tenantKey="padlhub" />);
    act(() => expand(card('Обновлённое событие')));
    expect(await screen.findByText('Обновлённое событие')).toBeVisible();
    expect(screen.queryByText('Событие из кэша')).not.toBeInTheDocument();
    expect(load).toHaveBeenCalledTimes(3);
    act(() => {
      window.history.pushState({}, '', '/offers');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await screen.findByRole('heading', { name: 'Предложения' });
    load.mockImplementation((input) => {
      if (input?.preview) return Promise.resolve(card('Событие после возврата'));
      if (input?.phase) return Promise.reject(new Error('offline'));
      return Promise.resolve(card('Промежуточный ответ'));
    });
    act(() => {
      window.history.pushState({}, '', '/home-v3');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await waitFor(() => expect(load).toHaveBeenCalledTimes(6));
    expect(screen.getByText('Событие после возврата')).toBeVisible();
    expect(screen.queryByText('Промежуточный ответ')).not.toBeInTheDocument();
  });

  it('waits for saved preferences before opening Home V3', async () => {
    window.history.replaceState({}, '', '/home-v3');
    let resolvePreferences: ((settings: BookingPreferences) => void) | undefined;
    const preferencesPromise = new Promise<BookingPreferences>((resolve) => {
      resolvePreferences = resolve;
    });
    const gateway = createGateway({
      restoreSession: vi.fn().mockResolvedValue(session),
      getBookingPreferences: vi.fn().mockReturnValue(preferencesPromise),
    });
    const { container } = render(<App gateway={gateway} tenantKey="padlhub" />);

    await waitFor(() => expect(gateway.getHomeBase).toHaveBeenCalledOnce());
    expect(screen.queryByRole('heading', { name: 'Анна Петрова' })).not.toBeInTheDocument();

    await act(async () => {
      resolvePreferences?.({ ...bookingPreferences, recommendationDisplay: 'ROWS' });
      await preferencesPromise;
    });

    expect(await screen.findByRole('heading', { name: 'Анна Петрова' })).toBeVisible();
    expect(container.querySelector('.figma-home-shell')).toHaveClass('is-home-v3-rows');
  });

  it('shows an honest work-in-progress shell for a restored staged section', async () => {
    window.history.replaceState({}, '', '/promotions');
    const gateway = createGateway({ restoreSession: vi.fn().mockResolvedValue(session) });

    render(<App gateway={gateway} tenantKey="padlhub" />);

    expect(await screen.findByRole('heading', { name: 'Акции' })).toBeVisible();
    expect(screen.getByText('Раздел подключается к API ПадлхАБ.')).toBeVisible();
    expect(gateway.getHomeBase).not.toHaveBeenCalled();
  });

  it('shows a not-found screen for an unknown protected route without requesting Home', async () => {
    window.history.replaceState({}, '', '/unknown');
    const gateway = createGateway({ restoreSession: vi.fn().mockResolvedValue(session) });

    render(<App gateway={gateway} tenantKey="padlhub" />);

    expect(await screen.findByRole('heading', { name: 'Страница не найдена' })).toBeVisible();
    expect(gateway.getHomeBase).not.toHaveBeenCalled();
    expect(gateway.getUpcomingBookings).not.toHaveBeenCalled();
    expect(gateway.getPlayerProfile).not.toHaveBeenCalled();
  });

  it('logs in with a normalized phone and a four-digit code', async () => {
    const gateway = createGateway();
    const user = userEvent.setup();

    render(<App gateway={gateway} tenantKey="padlhub" />);

    await openPhoneLogin(user);
    const phone = await screen.findByRole('textbox', { name: 'Номер телефона' });
    await user.clear(phone);
    await user.type(phone, '+7 999 000-00-01');
    await user.click(screen.getByRole('button', { name: 'Получить код' }));

    expect(gateway.requestCode).toHaveBeenCalledWith('+79990000001');
    const code = await screen.findByRole('textbox', { name: 'Код из СМС' });
    expect(code).toHaveFocus();
    await user.type(code, '0000');
    await user.click(screen.getByRole('button', { name: 'Войти' }));

    expect(gateway.verifyCode).toHaveBeenCalledWith({
      challengeId: 'challenge-1',
      code: '0000',
      acceptance: {
        publicOfferAccepted: true,
        personalDataPolicyAccepted: true,
      },
    });
    expect(await screen.findByRole('heading', { name: 'Анна Петрова' })).toBeVisible();
  });

  it('clears protected UI after logout', async () => {
    const gateway = createGateway({ restoreSession: vi.fn().mockResolvedValue(session) });
    const user = userEvent.setup();
    rememberGameChatNavigation(
      { tenantKey: 'padlhub', userId: session.context.user.id },
      {
        id: '22222222-2222-4222-8222-222222222222',
        contextId: '11111111-1111-4111-8111-111111111111',
        title: 'Игра предыдущей сессии',
        updatedAt: '2026-08-30T08:00:00.000Z',
      },
    );

    render(<App gateway={gateway} tenantKey="padlhub" />);

    await screen.findByRole('heading', { name: 'Анна Петрова' });
    await user.click(screen.getByRole('button', { name: 'Выйти' }));

    expect(gateway.logout).toHaveBeenCalledOnce();
    expect(await screen.findByRole('heading', { name: 'Войти в личный кабинет' })).toBeVisible();
    expect(screen.queryByText('Анна Петрова')).not.toBeInTheDocument();
    expect(window.sessionStorage.getItem('phub.game-chat-navigation.v1')).toBeNull();
  });

  it('keeps protected UI when server logout fails', async () => {
    const gateway = createGateway({
      restoreSession: vi.fn().mockResolvedValue(session),
      logout: vi.fn().mockRejectedValue(new Error('network unavailable')),
    });
    const user = userEvent.setup();
    rememberGameChatNavigation(
      { tenantKey: 'padlhub', userId: session.context.user.id },
      {
        id: '22222222-2222-4222-8222-222222222222',
        contextId: '11111111-1111-4111-8111-111111111111',
        title: 'Игра активной сессии',
        updatedAt: '2026-08-30T08:00:00.000Z',
      },
    );

    render(<App gateway={gateway} tenantKey="padlhub" />);
    await screen.findByRole('heading', { name: 'Анна Петрова' });
    await user.click(screen.getByRole('button', { name: 'Выйти' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('сессия осталась активной');
    expect(screen.getByRole('heading', { name: 'Анна Петрова' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Выйти' })).toBeEnabled();
    expect(window.sessionStorage.getItem('phub.game-chat-navigation.v1')).not.toBeNull();
  });

  it('keeps the OTP screen accessible and explains a rejected code', async () => {
    const gateway = createGateway({
      verifyCode: vi.fn().mockRejectedValue({ code: 'AUTH_CODE_INVALID' }),
    });
    const user = userEvent.setup();

    render(<App gateway={gateway} tenantKey="padlhub" />);

    await openPhoneLogin(user);
    const phone = await screen.findByRole('textbox', { name: 'Номер телефона' });
    await user.clear(phone);
    await user.type(phone, '+79990000001');
    await user.click(screen.getByRole('button', { name: 'Получить код' }));
    const code = await screen.findByRole('textbox', { name: 'Код из СМС' });
    await user.type(code, '1111');
    await user.click(screen.getByRole('button', { name: 'Войти' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Код не подошёл');
    expect(screen.getByRole('heading', { name: 'Введите код' })).toBeVisible();
    expect(code).toHaveValue('');
    expect(code).toHaveAttribute('aria-invalid', 'true');
  });

  it('exposes an explicit direct-chat deep link only when another profile capability is available', async () => {
    const recipientUserId = '11111111-1111-4111-8111-111111111111';
    window.history.replaceState({}, '', `/profile/${recipientUserId}`);
    const otherProfile: PlayerProfileView = {
      profile: {
        userId: recipientUserId,
        displayName: 'Борис',
        firstName: 'Борис',
        avatarUrl: null,
        level: { label: 'C', value: 3.1, assessmentRequired: false },
      },
      reachable: true,
      access: {
        audience: 'OTHER',
        tier: 'INTERACTION',
        visibleSections: ['BASIC', 'PLAYER_LEVEL'],
        contact: { status: 'LOCKED', reason: 'ACCESS_REQUIRED' },
        chat: {
          status: 'AVAILABLE',
          route: `/chats/new?recipientUserId=${recipientUserId}&open=1`,
        },
      },
    };
    const gateway = createGateway({
      restoreSession: vi.fn().mockResolvedValue(session),
      getPlayerProfile: vi.fn().mockResolvedValue(otherProfile),
    });

    render(<App gateway={gateway} tenantKey="padlhub" />);

    expect(await screen.findByRole('link', { name: /Открыть чат/ })).toHaveAttribute(
      'href',
      `/chats/new?recipientUserId=${recipientUserId}&open=1`,
    );
  });

  it('creates or reuses a direct conversation from the profile deep link and opens its thread', async () => {
    const recipientUserId = '11111111-1111-4111-8111-111111111111';
    const conversationId = '22222222-2222-4222-8222-222222222222';
    window.history.replaceState({}, '', `/chats/new?recipientUserId=${recipientUserId}`);
    const createDirectConversation = vi
      .fn<AuthGateway['createDirectConversation']>()
      .mockResolvedValue({
        outcome: 'ok',
        conversation: {
          id: conversationId,
          kind: 'DIRECT',
          participant: { userId: recipientUserId, displayName: 'Борис' },
          unreadCount: 0,
          updatedAt: '2026-08-03T10:00:00.000Z',
        },
        created: false,
        replayed: false,
      });
    const listConversationMessages = vi
      .fn<AuthGateway['listConversationMessages']>()
      .mockResolvedValue({ messages: [] });
    const gateway = createGateway({
      restoreSession: vi.fn().mockResolvedValue(session),
      createDirectConversation,
      listConversationMessages,
    });
    const user = userEvent.setup();

    render(<App gateway={gateway} tenantKey="padlhub" />);
    expect(await screen.findByRole('button', { name: 'Начать диалог' })).toBeVisible();
    expect(screen.queryByText(recipientUserId)).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Начать диалог' }));

    await waitFor(() => expect(window.location.pathname).toBe(`/chats/${conversationId}`));
    expect(createDirectConversation).toHaveBeenCalledWith(recipientUserId, expect.any(String));
    await waitFor(() => expect(listConversationMessages).toHaveBeenCalledWith(conversationId, 0));
  });

  it.each(['success', 'failure'] as const)(
    'ignores a late direct-create %s after leaving and returning to the route',
    async (outcome) => {
      const recipient = '11111111-1111-4111-8111-111111111111',
        conversation = '22222222-2222-4222-8222-222222222222';
      const route = `/chats/new?recipientUserId=${recipient}`;
      window.history.replaceState({}, '', route);
      let finish!: (v: Awaited<ReturnType<AuthGateway['createDirectConversation']>>) => void,
        fail!: (e: Error) => void;
      const createDirectConversation = vi.fn<AuthGateway['createDirectConversation']>(
        () =>
          new Promise((resolve, reject) => {
            finish = resolve;
            fail = reject;
          }),
      );
      const gateway = createGateway({
        restoreSession: vi.fn().mockResolvedValue(session),
        createDirectConversation,
      });
      render(<App gateway={gateway} tenantKey="padlhub" />);
      fireEvent.click(await screen.findByRole('button', { name: 'Начать диалог' }));
      await waitFor(() => expect(createDirectConversation).toHaveBeenCalledOnce());
      act(() => {
        window.history.pushState({}, '', '/profile');
        window.dispatchEvent(new PopStateEvent('popstate'));
      });
      act(() => {
        window.history.pushState({}, '', route);
        window.dispatchEvent(new PopStateEvent('popstate'));
      });
      await act(async () => {
        if (outcome === 'success')
          finish({
            outcome: 'ok',
            conversation: {
              id: conversation,
              kind: 'DIRECT',
              participant: { userId: recipient, displayName: 'Synthetic' },
              unreadCount: 0,
              updatedAt: '2026-11-01T00:00:00.000Z',
            },
            created: false,
            replayed: false,
          });
        else fail(new Error('late synthetic failure'));
        await Promise.resolve();
      });
      expect(window.location.pathname + window.location.search).toBe(route);
      expect(screen.queryByRole('alert')).toBeNull();
      expect(createDirectConversation).toHaveBeenCalledOnce();
      expect(screen.getByRole('button', { name: 'Начать диалог' })).toBeEnabled();
      fireEvent.click(screen.getByRole('button', { name: 'Начать диалог' }));
      expect(createDirectConversation).toHaveBeenCalledTimes(2);
      expect(createDirectConversation.mock.calls[1]).toEqual(
        createDirectConversation.mock.calls[0],
      );
    },
  );

  it('opens the conversation immediately when the profile link asks for it', async () => {
    const recipientUserId = '11111111-1111-4111-8111-111111111111';
    const conversationId = '22222222-2222-4222-8222-222222222222';
    window.history.replaceState({}, '', `/chats/new?recipientUserId=${recipientUserId}&open=1`);
    // The command is held open so the intermediate screen is observable instead of racing the
    // route change it triggers.
    let settleCreate: ((value: unknown) => void) | undefined;
    const createDirectConversation = vi.fn<AuthGateway['createDirectConversation']>(
      () => new Promise((resolve) => (settleCreate = resolve)) as never,
    );
    const listConversationMessages = vi
      .fn<AuthGateway['listConversationMessages']>()
      .mockResolvedValue({ messages: [] });
    const gateway = createGateway({
      restoreSession: vi.fn().mockResolvedValue(session),
      createDirectConversation,
      listConversationMessages,
    });

    render(<App gateway={gateway} tenantKey="padlhub" />);

    // No second confirmation: the create command runs on arrival and the screen never offers
    // "Начать диалог" for this deep link.
    expect(await screen.findByText('Открываем диалог…')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Начать диалог' })).not.toBeInTheDocument();
    await waitFor(() => expect(createDirectConversation).toHaveBeenCalledTimes(1));
    expect(createDirectConversation).toHaveBeenCalledWith(recipientUserId, expect.any(String));

    settleCreate?.({
      outcome: 'ok',
      conversation: {
        id: conversationId,
        kind: 'DIRECT',
        participant: { userId: recipientUserId, displayName: 'Борис' },
        unreadCount: 0,
        updatedAt: '2026-08-03T10:00:00.000Z',
      },
      created: true,
      replayed: false,
    });
    await waitFor(() => expect(window.location.pathname).toBe(`/chats/${conversationId}`));
  });

  it('mutes the open conversation through the thread header and keeps the stored policy', async () => {
    const conversationId = '22222222-2222-4222-8222-222222222222';
    const setConversationNotificationPolicy = vi
      .fn<AuthGateway['setConversationNotificationPolicy']>()
      .mockResolvedValue({
        outcome: 'ok',
        policy: { level: 'NONE', muted: true, mutedUntil: '2026-08-04T02:00:00.000Z' },
        changed: true,
      });
    window.history.replaceState({}, '', `/chats/${conversationId}`);
    const gateway = createGateway({
      restoreSession: vi.fn().mockResolvedValue(session),
      listConversations: vi.fn().mockResolvedValue({
        items: [
          {
            id: conversationId,
            kind: 'DIRECT' as const,
            participant: { userId: '11111111-1111-4111-8111-111111111111', displayName: 'Борис' },
            unreadCount: 0,
            updatedAt: '2026-08-03T10:00:00.000Z',
            notificationPolicy: { level: 'ALL' as const, muted: false },
          },
        ],
      }),
      listConversationMessages: vi.fn().mockResolvedValue({ messages: [] }),
      setConversationNotificationPolicy,
    });

    render(<App gateway={gateway} tenantKey="padlhub" />);

    const bell = await screen.findByRole('button', { name: 'Уведомления включены' });
    fireEvent.click(bell);
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Выключить' }));

    await waitFor(() => expect(setConversationNotificationPolicy).toHaveBeenCalledTimes(1));
    expect(setConversationNotificationPolicy.mock.calls[0]?.[0]).toBe(conversationId);
    expect(setConversationNotificationPolicy.mock.calls[0]?.[1]).toEqual({ level: 'NONE' });
    // The server answer is reflected without a full conversation reload.
    expect(await screen.findByText(/уведомления выключены/)).toBeVisible();
  });

  it('opens the existing recoverable realtime path for a loaded GAME conversation', async () => {
    const gameConversation = {
      id: '22222222-2222-4222-8222-222222222222',
      kind: 'GAME' as const,
      contextId: '11111111-1111-4111-8111-111111111111',
      title: 'Игра',
      unreadCount: 0,
      updatedAt: '2026-08-03T10:00:00.000Z',
    };
    window.history.replaceState({}, '', `/chats/${gameConversation.id}`);
    const gateway = createGateway({
      restoreSession: vi.fn().mockResolvedValue(session),
      listConversations: vi.fn().mockResolvedValue({ items: [gameConversation] }),
      listConversationMessages: vi.fn().mockResolvedValue({ messages: [] }),
    });

    render(<App gateway={gateway} tenantKey="padlhub" realtimeBaseUrl="wss://realtime.example" />);

    await waitFor(() =>
      expect(realtimeMocks.connect).toHaveBeenCalledWith(
        expect.objectContaining({ conversationId: gameConversation.id }),
      ),
    );
  });

  it('uses the server-returned GAME navigation hint when the selected chat is outside list limit', async () => {
    const conversationId = '22222222-2222-4222-8222-222222222222';
    const gameConversation = {
      id: conversationId,
      kind: 'GAME' as const,
      contextId: '11111111-1111-4111-8111-111111111111',
      title: 'Игра вне первых 50 диалогов',
      unreadCount: 0,
      updatedAt: '2026-08-26T09:00:00.000Z',
      lastMessage: {
        sequence: 2_501,
        body: 'Последнее сообщение',
        createdAt: '2026-08-26T09:00:00.000Z',
      },
    };
    const latestMessage = {
      id: '33333333-3333-4333-8333-333333333333',
      conversationId,
      sequence: 2_501,
      sender: { userId: '11111111-1111-4111-8111-111111111111', displayName: 'Борис' },
      messageType: 'TEXT' as const,
      body: 'Последнее сообщение',
      createdAt: '2026-08-26T09:00:00.000Z',
    };
    rememberGameChatNavigation(
      { tenantKey: 'padlhub', userId: session.context.user.id },
      gameConversation,
    );
    window.history.replaceState({}, '', `/chats/${conversationId}`);
    const listConversationMessages = vi
      .fn<AuthGateway['listConversationMessages']>()
      .mockResolvedValue({ messages: [latestMessage] });
    const gateway = createGateway({
      restoreSession: vi.fn().mockResolvedValue(session),
      listConversations: vi.fn().mockResolvedValue({ items: [] }),
      listConversationMessages,
    });
    const user = userEvent.setup();

    render(<App gateway={gateway} tenantKey="padlhub" realtimeBaseUrl="wss://realtime.example" />);

    expect(await screen.findByRole('heading', { name: gameConversation.title })).toBeVisible();
    expect(listConversationMessages).toHaveBeenCalledWith(conversationId, 2_401);
    await waitFor(() =>
      expect(realtimeMocks.connect).toHaveBeenCalledWith(
        expect.objectContaining({ conversationId }),
      ),
    );
    await user.click(screen.getByRole('button', { name: 'Обновить' }));
    await waitFor(() => expect(listConversationMessages).toHaveBeenCalledTimes(2));
    expect(listConversationMessages.mock.calls).toEqual([
      [conversationId, 2_401],
      [conversationId, 2_401],
    ]);
  });

  it('does not render a GAME navigation hint before current HTTP authorization succeeds', async () => {
    const conversationId = '22222222-2222-4222-8222-222222222222';
    const gameConversation = {
      id: conversationId,
      kind: 'GAME' as const,
      contextId: '11111111-1111-4111-8111-111111111111',
      title: 'Приватная игра предыдущей сессии',
      unreadCount: 0,
      updatedAt: '2026-08-26T09:00:00.000Z',
      lastMessage: {
        sequence: 2_501,
        body: 'Приватный текст',
        createdAt: '2026-08-26T09:00:00.000Z',
      },
    };
    rememberGameChatNavigation(
      { tenantKey: 'padlhub', userId: session.context.user.id },
      gameConversation,
    );
    window.history.replaceState({}, '', `/chats/${conversationId}`);
    const gateway = createGateway({
      restoreSession: vi.fn().mockResolvedValue(session),
      listConversations: vi.fn().mockResolvedValue({ items: [] }),
      listConversationMessages: vi.fn().mockRejectedValue(new Error('not authorized')),
    });

    render(<App gateway={gateway} tenantKey="padlhub" />);

    expect(await screen.findByText('Проверьте соединение и повторите запрос.')).toBeVisible();
    expect(screen.queryByText(gameConversation.title)).toBeNull();
    expect(screen.queryByText(gameConversation.lastMessage.body)).toBeNull();
    expect(window.sessionStorage.getItem('phub.game-chat-navigation.v1')).toBeNull();
  });

  it('keeps HTTP polling as a GAME fallback while realtime is connected', async () => {
    vi.useFakeTimers();
    const gameConversation = {
      id: '22222222-2222-4222-8222-222222222222',
      kind: 'GAME' as const,
      contextId: '11111111-1111-4111-8111-111111111111',
      title: 'Игра',
      unreadCount: 0,
      updatedAt: '2026-08-03T10:00:00.000Z',
    };
    window.history.replaceState({}, '', `/chats/${gameConversation.id}`);
    const listConversationMessages = vi.fn().mockResolvedValue({ messages: [] });
    const gateway = createGateway({
      restoreSession: vi.fn().mockResolvedValue(session),
      listConversations: vi.fn().mockResolvedValue({ items: [gameConversation] }),
      listConversationMessages,
    });

    render(<App gateway={gateway} tenantKey="padlhub" realtimeBaseUrl="wss://realtime.example" />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(listConversationMessages).toHaveBeenCalledOnce();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });

    expect(listConversationMessages.mock.calls.length).toBeGreaterThan(1);
    expect(realtimeMocks.connect).toHaveBeenCalledOnce();
  });

  it('waits for the initial DIRECT history before opening realtime', async () => {
    const directConversation = {
      id: '22222222-2222-4222-8222-222222222222',
      kind: 'DIRECT' as const,
      participant: { userId: '11111111-1111-4111-8111-111111111111', displayName: 'Борис' },
      unreadCount: 0,
      updatedAt: '2026-08-03T10:00:00.000Z',
    };
    let resolveHistory: ((page: { readonly messages: readonly [] }) => void) | undefined;
    const history = new Promise<{ readonly messages: readonly [] }>((resolve) => {
      resolveHistory = resolve;
    });
    window.history.replaceState({}, '', `/chats/${directConversation.id}`);
    const gateway = createGateway({
      restoreSession: vi.fn().mockResolvedValue(session),
      listConversations: vi.fn().mockResolvedValue({ items: [directConversation] }),
      listConversationMessages: vi.fn().mockReturnValue(history),
    });

    render(<App gateway={gateway} tenantKey="padlhub" realtimeBaseUrl="wss://realtime.example" />);

    await waitFor(() =>
      expect(gateway.listConversationMessages).toHaveBeenCalledWith(directConversation.id, 0),
    );
    expect(realtimeMocks.connect).not.toHaveBeenCalled();
    act(() => resolveHistory?.({ messages: [] }));
    await waitFor(() =>
      expect(realtimeMocks.connect).toHaveBeenCalledWith(
        expect.objectContaining({ conversationId: directConversation.id }),
      ),
    );
  });

  it('keeps realtime closed when the initial DIRECT history fails', async () => {
    const directConversation = {
      id: '22222222-2222-4222-8222-222222222222',
      kind: 'DIRECT' as const,
      participant: { userId: '11111111-1111-4111-8111-111111111111', displayName: 'Борис' },
      unreadCount: 0,
      updatedAt: '2026-08-03T10:00:00.000Z',
    };
    window.history.replaceState({}, '', `/chats/${directConversation.id}`);
    const gateway = createGateway({
      restoreSession: vi.fn().mockResolvedValue(session),
      listConversations: vi.fn().mockResolvedValue({ items: [directConversation] }),
      listConversationMessages: vi.fn().mockRejectedValue(new Error('history unavailable')),
    });

    render(<App gateway={gateway} tenantKey="padlhub" realtimeBaseUrl="wss://realtime.example" />);

    expect(await screen.findByText('Проверьте соединение и повторите запрос.')).toBeVisible();
    expect(realtimeMocks.connect).not.toHaveBeenCalled();
  });

  it('explains an unavailable dialog as an account access problem, not a lost chat', async () => {
    const directConversation = {
      id: '22222222-2222-4222-8222-222222222222',
      kind: 'DIRECT' as const,
      participant: { userId: '11111111-1111-4111-8111-111111111111', displayName: 'Борис' },
      unreadCount: 0,
      updatedAt: '2026-08-03T10:00:00.000Z',
    };
    window.history.replaceState({}, '', `/chats/${directConversation.id}`);
    const gateway = createGateway({
      restoreSession: vi.fn().mockResolvedValue(session),
      listConversations: vi.fn().mockResolvedValue({ items: [directConversation] }),
      listConversationMessages: vi
        .fn()
        .mockRejectedValue(
          new ApiClientError(
            'Диалог не найден.',
            404,
            'CONVERSATION_NOT_FOUND',
            'correlation-history-404',
          ),
        ),
    });

    render(<App gateway={gateway} tenantKey="padlhub" />);

    expect(await screen.findByText('Чат недоступен')).toBeVisible();
    expect(
      screen.getByText(
        'Чат недоступен для этой учётной записи. Если список диалогов пуст, доступ к личным чатам ещё не открыт.',
      ),
    ).toBeVisible();
  });

  it('reports a switched-off direct contour instead of an unreachable recipient', async () => {
    const recipientUserId = '11111111-1111-4111-8111-111111111111';
    window.history.replaceState({}, '', `/chats/new?recipientUserId=${recipientUserId}`);
    const gateway = createGateway({
      restoreSession: vi.fn().mockResolvedValue(session),
      listConversations: vi.fn().mockResolvedValue({ items: [] }),
      createDirectConversation: vi
        .fn()
        .mockRejectedValue(
          new ApiClientError(
            'Личные диалоги не включены.',
            404,
            'DIRECT_MESSAGING_DISABLED',
            'correlation-create-404',
          ),
        ),
    });

    render(<App gateway={gateway} tenantKey="padlhub" />);

    await userEvent.click(await screen.findByRole('button', { name: 'Начать диалог' }));

    expect(await screen.findByText('Чаты пока недоступны')).toBeVisible();
    expect(
      screen.getByText(
        'Контур чатов ещё не включён для этой организации. Остальные разделы работают.',
      ),
    ).toBeVisible();
  });

  it('names the refused peer instead of asking to retry a terminal chat refusal', async () => {
    const recipientUserId = '11111111-1111-4111-8111-111111111111';
    window.history.replaceState({}, '', `/chats/new?recipientUserId=${recipientUserId}`);
    const gateway = createGateway({
      restoreSession: vi.fn().mockResolvedValue(session),
      listConversations: vi.fn().mockResolvedValue({ items: [] }),
      createDirectConversation: vi
        .fn()
        .mockRejectedValue(
          new ApiClientError(
            'У игрока ещё не открыт доступ к личным чатам: он не увидит этот диалог.',
            409,
            'CHAT_PARTICIPANT_CHAT_ACCESS_REQUIRED',
            'correlation-create-409',
          ),
        ),
    });

    render(<App gateway={gateway} tenantKey="padlhub" />);

    await userEvent.click(await screen.findByRole('button', { name: 'Начать диалог' }));

    expect(await screen.findByText('Получатель недоступен')).toBeVisible();
    expect(
      screen.getByText('У игрока ещё не открыт доступ к личным чатам: он не увидит этот диалог.'),
    ).toBeVisible();
  });

  it('opens realtime only after the selected DIRECT conversation is loaded', async () => {
    const directConversation = {
      id: '22222222-2222-4222-8222-222222222222',
      kind: 'DIRECT' as const,
      participant: { userId: '11111111-1111-4111-8111-111111111111', displayName: 'Борис' },
      unreadCount: 0,
      updatedAt: '2026-08-03T10:00:00.000Z',
    };
    window.history.replaceState({}, '', `/chats/${directConversation.id}`);
    const gateway = createGateway({
      restoreSession: vi.fn().mockResolvedValue(session),
      listConversations: vi.fn().mockResolvedValue({ items: [directConversation] }),
      listConversationMessages: vi.fn().mockResolvedValue({ messages: [] }),
    });

    render(<App gateway={gateway} tenantKey="padlhub" realtimeBaseUrl="wss://realtime.example" />);

    await waitFor(() =>
      expect(realtimeMocks.connect).toHaveBeenCalledWith(
        expect.objectContaining({ conversationId: directConversation.id }),
      ),
    );
  });

  it('keeps an opened DIRECT realtime connection through a later history polling failure', async () => {
    const directConversation = {
      id: '22222222-2222-4222-8222-222222222222',
      kind: 'DIRECT' as const,
      participant: { userId: '11111111-1111-4111-8111-111111111111', displayName: 'Борис' },
      unreadCount: 0,
      updatedAt: '2026-08-03T10:00:00.000Z',
    };
    window.history.replaceState({}, '', `/chats/${directConversation.id}`);
    const gateway = createGateway({
      restoreSession: vi.fn().mockResolvedValue(session),
      listConversations: vi.fn().mockResolvedValue({ items: [directConversation] }),
      listConversationMessages: vi
        .fn()
        .mockResolvedValueOnce({ messages: [] })
        .mockRejectedValueOnce(new Error('history polling unavailable')),
    });

    render(<App gateway={gateway} tenantKey="padlhub" realtimeBaseUrl="wss://realtime.example" />);
    await waitFor(() => expect(realtimeMocks.connect).toHaveBeenCalledOnce());
    const connection = (
      realtimeMocks.connect.mock.calls as unknown as readonly [
        { readonly onRecoveryRequired: (afterSequence: number) => void },
      ][]
    )[0]?.[0];
    expect(connection).toBeDefined();
    act(() => connection?.onRecoveryRequired(0));

    expect(await screen.findByText('Проверьте соединение и повторите запрос.')).toBeVisible();
    expect(realtimeMocks.connect).toHaveBeenCalledOnce();
  });

  it('recovers a GAME sequence gap over paged HTTP without duplicate rendering', async () => {
    const conversationId = '22222222-2222-4222-8222-222222222222';
    const otherParticipant = {
      userId: '11111111-1111-4111-8111-111111111111',
      displayName: 'Борис',
    };
    const gameConversation = {
      id: conversationId,
      kind: 'GAME' as const,
      contextId: '11111111-1111-4111-8111-111111111112',
      title: 'Игра в среду',
      unreadCount: 0,
      updatedAt: '2026-08-03T10:00:00.000Z',
    };
    const messages = [
      {
        id: '33333333-3333-4333-8333-333333333331',
        conversationId,
        sequence: 1,
        sender: otherParticipant,
        messageType: 'TEXT' as const,
        body: 'Первое',
        createdAt: '2026-08-03T10:01:00.000Z',
      },
      {
        id: '33333333-3333-4333-8333-333333333332',
        conversationId,
        sequence: 2,
        sender: otherParticipant,
        messageType: 'TEXT' as const,
        body: 'Второе',
        createdAt: '2026-08-03T10:02:00.000Z',
      },
      {
        id: '33333333-3333-4333-8333-333333333333',
        conversationId,
        sequence: 3,
        sender: otherParticipant,
        messageType: 'TEXT' as const,
        body: 'Третье',
        createdAt: '2026-08-03T10:03:00.000Z',
      },
    ];
    window.history.replaceState({}, '', `/chats/${conversationId}`);
    const listConversationMessages = vi
      .fn<AuthGateway['listConversationMessages']>()
      .mockResolvedValueOnce({ messages: [messages[0]!] })
      .mockResolvedValueOnce({ messages: [messages[0]!, messages[1]!], nextAfterSequence: 2 })
      .mockResolvedValueOnce({ messages: [messages[2]!] });
    const markConversationRead = vi.fn<AuthGateway['markConversationRead']>().mockResolvedValue({
      outcome: 'ok',
      readThroughSequence: 3,
      changed: true,
      replayed: false,
    });
    const gateway = createGateway({
      restoreSession: vi.fn().mockResolvedValue(session),
      listConversations: vi.fn().mockResolvedValue({ items: [gameConversation] }),
      listConversationMessages,
      markConversationRead,
    });

    render(<App gateway={gateway} tenantKey="padlhub" realtimeBaseUrl="wss://realtime.example" />);
    await waitFor(() => expect(realtimeMocks.connect).toHaveBeenCalledOnce());
    expect(await screen.findAllByText('Первое')).toHaveLength(1);
    const connection = (
      realtimeMocks.connect.mock.calls as unknown as readonly [
        { readonly onRecoveryRequired: (afterSequence: number) => void },
      ][]
    )[0]?.[0];

    act(() => connection?.onRecoveryRequired(0));

    await waitFor(() => expect(listConversationMessages).toHaveBeenCalledTimes(3));
    expect(listConversationMessages.mock.calls).toEqual([
      [conversationId, 0],
      [conversationId, 0],
      [conversationId, 2],
    ]);
    expect(screen.getAllByText('Первое')).toHaveLength(1);
    expect(screen.getAllByText('Второе')).toHaveLength(1);
    expect(screen.getAllByText('Третье')).toHaveLength(1);
    const thread = screen.getByRole('region', { name: 'История сообщений' });
    expect(
      within(thread)
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual([
      expect.stringContaining('Первое'),
      expect.stringContaining('Второе'),
      expect.stringContaining('Третье'),
    ]);
    await waitFor(() =>
      expect(markConversationRead).toHaveBeenCalledWith(conversationId, 3, expect.any(String)),
    );
  });

  it('reconciles a GAME optimistic send with an early realtime echo by clientMessageId', async () => {
    const conversationId = '22222222-2222-4222-8222-222222222222';
    const clientMessageId = 'client-message-echo-0001';
    const gameConversation = {
      id: conversationId,
      kind: 'GAME' as const,
      contextId: '11111111-1111-4111-8111-111111111112',
      title: 'Игра в среду',
      unreadCount: 0,
      updatedAt: '2026-08-03T10:00:00.000Z',
    };
    const durableMessage = {
      id: '33333333-3333-4333-8333-333333333333',
      conversationId,
      sequence: 1,
      clientMessageId,
      sender: { userId: session.context.user.id, displayName: 'Анна' },
      messageType: 'TEXT' as const,
      body: 'Буду через пять минут',
      createdAt: '2026-08-03T10:01:00.000Z',
    };
    let resolveSend:
      ((value: Awaited<ReturnType<AuthGateway['sendConversationMessage']>>) => void) | undefined;
    const sendResult = new Promise<Awaited<ReturnType<AuthGateway['sendConversationMessage']>>>(
      (resolve) => {
        resolveSend = resolve;
      },
    );
    const listConversationMessages = vi
      .fn<AuthGateway['listConversationMessages']>()
      .mockResolvedValueOnce({ messages: [] })
      .mockResolvedValueOnce({ messages: [] })
      .mockResolvedValue({ messages: [durableMessage] });
    const sendConversationMessage = vi
      .fn<AuthGateway['sendConversationMessage']>()
      .mockReturnValue(sendResult);
    window.history.replaceState({}, '', `/chats/${conversationId}`);
    const gateway = createGateway({
      restoreSession: vi.fn().mockResolvedValue(session),
      listConversations: vi.fn().mockResolvedValue({ items: [gameConversation] }),
      listConversationMessages,
      sendConversationMessage,
    });
    const user = userEvent.setup();

    render(<App gateway={gateway} tenantKey="padlhub" realtimeBaseUrl="wss://realtime.example" />);
    await waitFor(() => expect(realtimeMocks.connect).toHaveBeenCalledOnce());
    await user.type(screen.getByLabelText('Сообщение'), durableMessage.body);
    await user.click(screen.getByRole('button', { name: 'Отправить' }));
    expect(screen.getByText('Отправляется…')).toBeVisible();
    const command = sendConversationMessage.mock.calls[0]?.[1];
    durableMessage.clientMessageId = command?.clientMessageId ?? clientMessageId;

    const connection = (
      realtimeMocks.connect.mock.calls as unknown as readonly [
        { readonly onRecoveryRequired: (afterSequence: number) => void },
      ][]
    )[0]?.[0];
    act(() => connection?.onRecoveryRequired(0));

    await waitFor(() => expect(listConversationMessages).toHaveBeenCalledTimes(2));
    expect(screen.getByLabelText('Сообщение')).toBeDisabled();
    act(() => connection?.onRecoveryRequired(0));

    await waitFor(() => expect(screen.getByLabelText('Отправлено')).toBeVisible());
    expect(screen.getByLabelText('Сообщение')).toBeEnabled();
    expect(screen.getAllByText(durableMessage.body)).toHaveLength(1);
    act(() => resolveSend?.({ outcome: 'ok', message: durableMessage, replayed: false }));
    await waitFor(() => expect(sendConversationMessage).toHaveBeenCalledOnce());
    expect(screen.getAllByText(durableMessage.body)).toHaveLength(1);
  });

  it('uploads an image through issue, PUT, finalize and READY polling, then sends its attachmentIds', async () => {
    const conversationId = '22222222-2222-4222-8222-222222222222';
    const mediaId = '55555555-5555-4555-8555-555555555555';
    const directConversation = {
      id: conversationId,
      kind: 'DIRECT' as const,
      participant: { userId: '11111111-1111-4111-8111-111111111111', displayName: 'Борис' },
      unreadCount: 0,
      updatedAt: '2026-08-03T10:00:00.000Z',
    };
    const scanningAsset = {
      id: mediaId,
      conversationId,
      mediaType: 'IMAGE' as const,
      state: 'SCANNING' as const,
      fileName: 'photo.png',
      contentType: 'image/png',
      byteSize: 3,
      sha256: 'a'.repeat(64),
      revision: 1,
    };
    const uploadResult = {
      media: scanningAsset,
      upload: {
        method: 'PUT' as const,
        url: 'https://storage.example/quarantine/photo',
        requiredHeaders: { 'x-ms-blob-type': 'BlockBlob' },
        expiresAt: '2026-09-20T12:05:00.000Z',
      },
    };
    const issueConversationMediaUpload = vi
      .fn<AuthGateway['issueConversationMediaUpload']>()
      .mockResolvedValue(uploadResult);
    const finalizeConversationMediaUpload = vi
      .fn<AuthGateway['finalizeConversationMediaUpload']>()
      .mockResolvedValue(scanningAsset);
    const getConversationMedia = vi
      .fn<AuthGateway['getConversationMedia']>()
      .mockResolvedValue({ ...scanningAsset, state: 'READY' });
    const sendConversationMessage = vi
      .fn<AuthGateway['sendConversationMessage']>()
      .mockResolvedValue({
        outcome: 'ok',
        replayed: false,
        message: {
          id: '33333333-3333-4333-8333-333333333333',
          conversationId,
          sequence: 1,
          sender: { userId: session.context.user.id, displayName: 'Анна' },
          messageType: 'IMAGE',
          body: '',
          attachments: [
            {
              mediaId,
              position: 1,
              mediaType: 'IMAGE',
              fileName: 'photo.png',
              contentType: 'image/png',
              byteSize: 3,
            },
          ],
          createdAt: '2026-08-03T10:00:00.000Z',
        },
      });
    window.history.replaceState({}, '', `/chats/${conversationId}`);
    const gateway = createGateway({
      restoreSession: vi.fn().mockResolvedValue(session),
      listConversations: vi.fn().mockResolvedValue({ items: [directConversation] }),
      listConversationMessages: vi.fn().mockResolvedValue({ messages: [] }),
      issueConversationMediaUpload,
      finalizeConversationMediaUpload,
      getConversationMedia,
      sendConversationMessage,
    });
    vi.stubGlobal('XMLHttpRequest', FakeXmlHttpRequest);

    render(<App gateway={gateway} tenantKey="padlhub" />);
    await waitFor(() => expect(screen.getByLabelText('Сообщение')).toBeEnabled());

    const file = new File([new Uint8Array([1, 2, 3])], 'photo.png', { type: 'image/png' });
    fireEvent.change(screen.getByLabelText('Выбрать файлы для прикрепления'), {
      target: { files: [file] },
    });

    await waitFor(() => expect(issueConversationMediaUpload).toHaveBeenCalledOnce());
    expect(issueConversationMediaUpload.mock.calls[0]?.[1]).toMatchObject({
      fileName: 'photo.png',
      contentType: 'image/png',
      byteSize: 3,
    });

    await waitFor(() => expect(FakeXmlHttpRequest.instances).toHaveLength(1));
    const transfer = FakeXmlHttpRequest.instances[0]!;
    expect(transfer.method).toBe('PUT');
    expect(transfer.url).toBe(uploadResult.upload.url);
    expect(transfer.requestHeaders.get('x-ms-blob-type')).toBe('BlockBlob');
    act(() => transfer.emitProgress(1, 2));
    expect(await screen.findByText(/50%/u)).toBeVisible();

    act(() => transfer.finish(201));
    await waitFor(() => expect(finalizeConversationMediaUpload).toHaveBeenCalledOnce());
    expect(finalizeConversationMediaUpload.mock.calls[0]?.[2]).toBe(3);
    await waitFor(() => expect(getConversationMedia).toHaveBeenCalledWith(conversationId, mediaId));
    expect(await screen.findByText(/готово/u)).toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: 'Отправить' }));
    await waitFor(() =>
      expect(sendConversationMessage).toHaveBeenCalledWith(
        conversationId,
        expect.objectContaining({ body: '', attachmentIds: [mediaId] }),
      ),
    );
  });

  it('re-encodes a photo to WebP before issuing the upload, so the stored picture is smaller', async () => {
    const conversationId = '22222222-2222-4222-8222-222222222222';
    const mediaId = '66666666-6666-4666-8666-666666666666';
    const directConversation = {
      id: conversationId,
      kind: 'DIRECT' as const,
      participant: { userId: '11111111-1111-4111-8111-111111111111', displayName: 'Борис' },
      unreadCount: 0,
      updatedAt: '2026-08-03T10:00:00.000Z',
    };
    const convertedAsset = {
      id: mediaId,
      conversationId,
      mediaType: 'IMAGE' as const,
      state: 'SCANNING' as const,
      fileName: 'IMG_1234.webp',
      contentType: 'image/webp',
      byteSize: 128,
      sha256: 'b'.repeat(64),
      revision: 1,
    };
    const issueConversationMediaUpload = vi
      .fn<AuthGateway['issueConversationMediaUpload']>()
      .mockResolvedValue({
        media: convertedAsset,
        upload: {
          method: 'PUT' as const,
          url: 'https://storage.example/quarantine/photo',
          requiredHeaders: { 'Content-Type': 'image/webp' },
          expiresAt: '2026-09-20T12:05:00.000Z',
        },
      });
    const finalizeConversationMediaUpload = vi
      .fn<AuthGateway['finalizeConversationMediaUpload']>()
      .mockResolvedValue(convertedAsset);
    const getConversationMedia = vi
      .fn<AuthGateway['getConversationMedia']>()
      .mockResolvedValue({ ...convertedAsset, state: 'READY' });
    window.history.replaceState({}, '', `/chats/${conversationId}`);
    const gateway = createGateway({
      restoreSession: vi.fn().mockResolvedValue(session),
      listConversations: vi.fn().mockResolvedValue({ items: [directConversation] }),
      listConversationMessages: vi.fn().mockResolvedValue({ messages: [] }),
      issueConversationMediaUpload,
      finalizeConversationMediaUpload,
      getConversationMedia,
    });
    // 2000x1500 JPEG. jsdom has neither a decoder nor a canvas, so the two browser primitives the
    // re-encode uses are stubbed: the codec answers with a picture well under the source size.
    const photo = new Uint8Array(4096);
    photo.set(
      [
        0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00,
        0x01, 0x00, 0x01, 0x00, 0x00, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x05, 0xdc, 0x07, 0xd0, 0x03,
        0x01, 0x11, 0x00,
      ],
      0,
    );
    vi.stubGlobal('XMLHttpRequest', FakeXmlHttpRequest);
    vi.stubGlobal('OffscreenCanvas', FakeOffscreenCanvas);
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn().mockResolvedValue({ width: 2000, height: 1500, close: () => undefined }),
    );

    render(<App gateway={gateway} tenantKey="padlhub" />);
    await waitFor(() => expect(screen.getByLabelText('Сообщение')).toBeEnabled());
    fireEvent.change(screen.getByLabelText('Выбрать файлы для прикрепления'), {
      target: { files: [new File([photo], 'IMG_1234.jpg', { type: 'image/jpeg' })] },
    });

    await waitFor(() => expect(issueConversationMediaUpload).toHaveBeenCalledOnce());
    expect(issueConversationMediaUpload.mock.calls[0]?.[1]).toMatchObject({
      fileName: 'IMG_1234.webp',
      contentType: 'image/webp',
      byteSize: 128,
    });

    await waitFor(() => expect(FakeXmlHttpRequest.instances).toHaveLength(1));
    const sent = FakeXmlHttpRequest.instances[0]?.sentBody as Blob;
    expect(sent.type).toBe('image/webp');
    expect(sent.size).toBe(128);

    act(() => FakeXmlHttpRequest.instances[0]?.finish(201));
    await waitFor(() => expect(finalizeConversationMediaUpload).toHaveBeenCalledOnce());
    expect(finalizeConversationMediaUpload.mock.calls[0]?.[2]).toBe(128);
  });

  it('opens a GAME thread on its newest page and loads older history without boundary duplicates', async () => {
    const conversationId = '22222222-2222-4222-8222-222222222222';
    const message = (sequence: number) => ({
      id: `33333333-3333-4333-8333-${String(sequence).padStart(12, '0')}`,
      conversationId,
      sequence,
      sender: { userId: '11111111-1111-4111-8111-111111111111', displayName: 'Борис' },
      messageType: 'TEXT' as const,
      body: `Сообщение ${sequence}`,
      createdAt: '2026-08-03T10:01:00.000Z',
    });
    const gameConversation = {
      id: conversationId,
      kind: 'GAME' as const,
      contextId: '11111111-1111-4111-8111-111111111112',
      title: 'Длинная история',
      unreadCount: 0,
      updatedAt: '2026-08-03T10:00:00.000Z',
      lastMessage: {
        sequence: 250,
        body: 'Сообщение 250',
        createdAt: '2026-08-03T10:01:00.000Z',
      },
    };
    const listConversationMessages = vi
      .fn<AuthGateway['listConversationMessages']>()
      .mockResolvedValueOnce({ messages: [message(151), message(250)] })
      .mockResolvedValueOnce({ messages: [message(51), message(150)] });
    window.history.replaceState({}, '', `/chats/${conversationId}`);
    const gateway = createGateway({
      restoreSession: vi.fn().mockResolvedValue(session),
      listConversations: vi.fn().mockResolvedValue({ items: [gameConversation] }),
      listConversationMessages,
    });
    const user = userEvent.setup();

    render(<App gateway={gateway} tenantKey="padlhub" />);
    await waitFor(() => expect(listConversationMessages).toHaveBeenCalledWith(conversationId, 150));
    await user.click(screen.getByRole('button', { name: 'Показать предыдущие сообщения' }));
    await waitFor(() => expect(listConversationMessages).toHaveBeenCalledWith(conversationId, 50));
    expect(screen.getAllByText('Сообщение 150')).toHaveLength(1);
    expect(screen.getAllByText('Сообщение 151')).toHaveLength(1);
  });

  it('advances older-history probing across a fully deleted sequence window', async () => {
    const conversationId = '22222222-2222-4222-8222-222222222222';
    const message = (sequence: number) => ({
      id: `33333333-3333-4333-8333-${String(sequence).padStart(12, '0')}`,
      conversationId,
      sequence,
      sender: { userId: '11111111-1111-4111-8111-111111111111', displayName: 'Борис' },
      messageType: 'TEXT' as const,
      body: `Сообщение ${sequence}`,
      createdAt: '2026-08-03T10:01:00.000Z',
    });
    const gameConversation = {
      id: conversationId,
      kind: 'GAME' as const,
      contextId: '11111111-1111-4111-8111-111111111112',
      title: 'История с удалённым окном',
      unreadCount: 0,
      updatedAt: '2026-08-03T10:00:00.000Z',
      lastMessage: {
        sequence: 250,
        body: 'Сообщение 250',
        createdAt: '2026-08-03T10:01:00.000Z',
      },
    };
    const listConversationMessages = vi
      .fn<AuthGateway['listConversationMessages']>()
      .mockResolvedValueOnce({ messages: [message(151), message(250)] })
      .mockResolvedValueOnce({ messages: [message(151), message(250)] })
      .mockResolvedValueOnce({ messages: [message(1), message(50)] });
    window.history.replaceState({}, '', `/chats/${conversationId}`);
    const gateway = createGateway({
      restoreSession: vi.fn().mockResolvedValue(session),
      listConversations: vi.fn().mockResolvedValue({ items: [gameConversation] }),
      listConversationMessages,
    });
    const user = userEvent.setup();

    render(<App gateway={gateway} tenantKey="padlhub" />);
    await user.click(await screen.findByRole('button', { name: 'Показать предыдущие сообщения' }));
    await waitFor(() => expect(listConversationMessages).toHaveBeenCalledWith(conversationId, 50));
    await user.click(screen.getByRole('button', { name: 'Показать предыдущие сообщения' }));

    await waitFor(() => expect(listConversationMessages).toHaveBeenCalledWith(conversationId, 0));
    expect(screen.getByText('Сообщение 1')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Показать предыдущие сообщения' })).toBeNull();
  });

  it('runs one pending recovery after a realtime hint arrives during an HTTP refresh', async () => {
    const conversationId = '22222222-2222-4222-8222-222222222222';
    const directConversation = {
      id: conversationId,
      kind: 'DIRECT' as const,
      participant: { userId: '11111111-1111-4111-8111-111111111111', displayName: 'Борис' },
      unreadCount: 0,
      updatedAt: '2026-08-03T10:00:00.000Z',
    };
    const message = (sequence: number) => ({
      id: `33333333-3333-4333-8333-${String(sequence).padStart(12, '0')}`,
      conversationId,
      sequence,
      sender: directConversation.participant,
      messageType: 'TEXT' as const,
      body: `Сообщение ${sequence}`,
      createdAt: `2026-08-03T10:0${sequence}:00.000Z`,
    });
    let finishPendingHistory:
      ((value: { messages: readonly [ReturnType<typeof message>] }) => void) | undefined;
    const pendingHistory = new Promise<{ messages: readonly [ReturnType<typeof message>] }>(
      (resolve) => {
        finishPendingHistory = resolve;
      },
    );
    const listConversationMessages = vi
      .fn<AuthGateway['listConversationMessages']>()
      .mockResolvedValueOnce({ messages: [message(1)] })
      .mockReturnValueOnce(pendingHistory)
      .mockResolvedValueOnce({ messages: [message(3)] });
    window.history.replaceState({}, '', `/chats/${conversationId}`);
    const gateway = createGateway({
      restoreSession: vi.fn().mockResolvedValue(session),
      listConversations: vi.fn().mockResolvedValue({ items: [directConversation] }),
      listConversationMessages,
    });

    render(<App gateway={gateway} tenantKey="padlhub" realtimeBaseUrl="wss://realtime.example" />);
    await waitFor(() => expect(realtimeMocks.connect).toHaveBeenCalledOnce());
    const connection = (
      realtimeMocks.connect.mock.calls as unknown as readonly [
        { readonly onRecoveryRequired: (afterSequence: number) => void },
      ][]
    )[0]?.[0];

    act(() => connection?.onRecoveryRequired(1));
    await waitFor(() => expect(listConversationMessages).toHaveBeenCalledTimes(2));
    act(() => connection?.onRecoveryRequired(1));
    expect(listConversationMessages).toHaveBeenCalledTimes(2);
    act(() => finishPendingHistory?.({ messages: [message(2)] }));

    await waitFor(() => expect(listConversationMessages).toHaveBeenCalledTimes(3));
    expect(listConversationMessages.mock.calls).toEqual([
      [conversationId, 0],
      [conversationId, 1],
      [conversationId, 2],
    ]);
    expect(screen.getAllByText('Сообщение 1')).toHaveLength(1);
    expect(screen.getAllByText('Сообщение 2')).toHaveLength(1);
    expect(screen.getAllByText('Сообщение 3')).toHaveLength(1);
  });

  it('stops realtime when a loaded DIRECT chat unmounts', async () => {
    const directConversation = {
      id: '22222222-2222-4222-8222-222222222222',
      kind: 'DIRECT' as const,
      participant: { userId: '11111111-1111-4111-8111-111111111111', displayName: 'Борис' },
      unreadCount: 0,
      updatedAt: '2026-08-03T10:00:00.000Z',
    };
    const stop = vi.fn();
    realtimeMocks.connect.mockReturnValueOnce({ stop });
    window.history.replaceState({}, '', `/chats/${directConversation.id}`);
    const gateway = createGateway({
      restoreSession: vi.fn().mockResolvedValue(session),
      listConversations: vi.fn().mockResolvedValue({ items: [directConversation] }),
      listConversationMessages: vi.fn().mockResolvedValue({ messages: [] }),
    });

    const rendered = render(
      <App gateway={gateway} tenantKey="padlhub" realtimeBaseUrl="wss://realtime.example" />,
    );
    await waitFor(() => expect(realtimeMocks.connect).toHaveBeenCalledOnce());
    rendered.unmount();

    expect(stop).toHaveBeenCalledOnce();
  });

  it('retries an unconfirmed message with the same stable clientMessageId', async () => {
    const recipientUserId = '11111111-1111-4111-8111-111111111111';
    const conversationId = '22222222-2222-4222-8222-222222222222';
    window.history.replaceState({}, '', `/chats/${conversationId}`);
    const conversation = {
      id: conversationId,
      kind: 'DIRECT' as const,
      participant: { userId: recipientUserId, displayName: 'Борис' },
      unreadCount: 0,
      updatedAt: '2026-08-03T10:00:00.000Z',
    };
    const sendConversationMessage = vi
      .fn<AuthGateway['sendConversationMessage']>()
      .mockRejectedValueOnce(new TypeError('network interrupted'))
      .mockImplementation((_selectedConversationId, command) =>
        Promise.resolve({
          outcome: 'ok',
          message: {
            id: '33333333-3333-4333-8333-333333333333',
            conversationId,
            sequence: 1,
            sender: { userId: session.context.user.id, displayName: 'Анна' },
            messageType: 'TEXT',
            body: command.body,
            createdAt: '2026-08-03T10:01:00.000Z',
          },
          replayed: true,
        }),
      );
    const listConversationMessages = vi.fn().mockResolvedValue({ messages: [] });
    const gateway = createGateway({
      restoreSession: vi.fn().mockResolvedValue(session),
      listConversations: vi.fn().mockResolvedValue({ items: [conversation] }),
      listConversationMessages,
      sendConversationMessage,
    });
    const user = userEvent.setup();

    render(<App gateway={gateway} tenantKey="padlhub" />);
    await user.type(await screen.findByLabelText('Сообщение'), 'Привет');
    await user.click(screen.getByRole('button', { name: 'Отправить' }));
    await user.click(await screen.findByRole('button', { name: 'Обновить' }));
    await waitFor(() => expect(listConversationMessages.mock.calls.length).toBeGreaterThan(1));
    expect(screen.getByRole('button', { name: 'Повторить отправку' })).toBeVisible();
    expect(screen.getAllByText('Привет')).toHaveLength(1);
    await user.click(await screen.findByRole('button', { name: 'Повторить отправку' }));

    await waitFor(() => expect(sendConversationMessage).toHaveBeenCalledTimes(2));
    const firstCommand = sendConversationMessage.mock.calls[0]?.[1];
    const retryCommand = sendConversationMessage.mock.calls[1]?.[1];
    expect(firstCommand?.clientMessageId).toEqual(retryCommand?.clientMessageId);
    expect(firstCommand?.body).toBe('Привет');
    expect(retryCommand?.body).toBe('Привет');
  });

  it('falls back to phone login when session restoration is unavailable', async () => {
    const gateway = createGateway({
      restoreSession: vi.fn().mockRejectedValue(new Error('network unavailable')),
    });

    render(<App gateway={gateway} tenantKey="padlhub" />);

    expect(await screen.findByRole('alert')).toHaveTextContent('Не удалось проверить сессию');
    expect(screen.getByRole('heading', { name: 'Войти в личный кабинет' })).toBeVisible();
  });

  it('offers SMS alongside Yandex on iPhone and requires both consents before sending a code', async () => {
    vi.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue(
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 Version/26.5 Mobile/23F77 Safari/604.1',
    );
    const gateway = createGateway();
    render(<App gateway={gateway} tenantKey="padlhub" />);

    expect(await screen.findByRole('heading', { name: 'Войти в личный кабинет' })).toBeVisible();
    const user = userEvent.setup();
    expect(screen.getByRole('note')).toHaveTextContent('Для входа через Яндекс');
    expect(screen.getByRole('button', { name: 'Yandex' })).toHaveAttribute(
      'aria-describedby',
      'ios-oauth-guidance',
    );

    await user.click(screen.getByRole('checkbox', { name: /публичной оферты/i }));
    await user.click(screen.getByRole('button', { name: 'Войти по СМС' }));
    const phone = screen.getByRole('textbox', { name: 'Номер телефона' });
    expect(phone).toHaveFocus();
    expect(gateway.requestCode).not.toHaveBeenCalled();
    await user.clear(phone);
    await user.type(phone, '+7 999 000-00-01');
    await user.click(screen.getByRole('button', { name: 'Получить код' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Подтвердите публичную оферту');
    expect(gateway.requestCode).not.toHaveBeenCalled();

    await user.click(screen.getByRole('checkbox', { name: /обработку персональных данных/i }));
    await user.click(screen.getByRole('button', { name: 'Получить код' }));
    expect(gateway.requestCode).toHaveBeenCalledTimes(1);
    expect(gateway.requestCode).toHaveBeenCalledWith('+79990000001');
    expect(await screen.findByRole('textbox', { name: 'Код из СМС' })).toHaveFocus();
    expect(gateway.startVivaOAuth).not.toHaveBeenCalled();
    expect(gateway.startYandexOAuth).not.toHaveBeenCalled();
  });

  it('requires both legal acceptances before beginning direct Yandex OAuth', async () => {
    const gateway = createGateway();
    const user = userEvent.setup();
    render(<App gateway={gateway} tenantKey="padlhub" />);

    const yandexButton = await screen.findByRole('button', { name: 'Yandex' });
    await user.click(yandexButton);
    expect(await screen.findByRole('alert')).toHaveTextContent('Подтвердите публичную оферту');
    expect(gateway.startYandexOAuth).not.toHaveBeenCalled();

    await user.click(screen.getByRole('checkbox', { name: /публичной оферты/i }));
    await user.click(screen.getByRole('checkbox', { name: /обработку персональных данных/i }));
    await user.click(yandexButton);
    expect(gateway.startYandexOAuth).toHaveBeenCalledWith({
      acceptance: { publicOfferAccepted: true, personalDataPolicyAccepted: true },
    });
  });

  it('opens /giftcard through the anonymous sale boundary without restoring a session', async () => {
    window.history.replaceState({}, '', '/giftcard');
    const gateway = createGateway({
      getPublicGiftCertificateCatalog: vi.fn().mockResolvedValue(giftCertificateCatalog),
    });

    render(<App gateway={gateway} tenantKey="padlhub" />);

    expect(
      await screen.findByRole('heading', { name: 'Идеальный подарок без хлопот' }),
    ).toBeVisible();
    expect(gateway.restoreSession).not.toHaveBeenCalled();
    expect(
      screen.queryByRole('heading', { name: 'Войти в личный кабинет' }),
    ).not.toBeInTheDocument();
  });

  it('opens /gift-certificates in LK after restoring the buyer session', async () => {
    window.history.replaceState({}, '', '/gift-certificates');
    const gateway = createGateway({
      restoreSession: vi.fn().mockResolvedValue(session),
      getPublicGiftCertificateCatalog: vi.fn().mockResolvedValue(giftCertificateCatalog),
    });

    render(<App gateway={gateway} tenantKey="padlhub" />);

    expect(await screen.findByRole('heading', { name: 'Подарочная карта' })).toBeVisible();
    expect(gateway.restoreSession).toHaveBeenCalledTimes(1);
  });

  it('opens the communities tab of the chats block on the member chats the runtime publishes', async () => {
    window.history.replaceState({}, '', '/chats');
    const communityId = '55555555-5555-4555-8555-555555555555';
    const listMyCommunities = vi.fn<AuthGateway['listMyCommunities']>().mockResolvedValue({
      items: [
        {
          id: communityId,
          title: 'Клуб на Соколе',
          logoUrl: null,
          isVerified: false,
          unreadChatCount: 2,
          route: `/communities/${communityId}`,
        },
      ],
    });
    const listCommunityReadExperienceChat = vi
      .fn<AuthGateway['listCommunityReadExperienceChat']>()
      .mockResolvedValue({
        items: [
          {
            body: 'Корт свободен в 19:00',
            sentAt: '2026-09-27T12:00:00.000Z',
            author: { displayName: 'Анна' },
            isViewer: false,
          },
        ],
      });
    const gateway = createGateway({
      restoreSession: vi.fn().mockResolvedValue({
        ...session,
        context: {
          ...session.context,
          runtimeCapabilities: {
            communityDirectory: true,
            communityReadDetail: true,
            communityReadFeed: false,
            communityReadChat: true,
            communityReadRating: false,
            communityCanonical: false,
            communityDirectInvites: false,
            communityRealtime: false,
          },
        },
      }),
      listMyCommunities,
      listCommunityReadExperienceChat,
    });
    const user = userEvent.setup();

    render(<App gateway={gateway} tenantKey="padlhub" />);

    await user.click(await screen.findByRole('button', { name: 'Сообщества' }));
    const list = await screen.findByRole('list', { name: 'Чаты сообществ' });
    expect(within(list).getByText('Клуб на Соколе')).toBeVisible();
    // The tab reads the member directory in its largest published page size.
    expect(listMyCommunities).toHaveBeenCalledWith(undefined, 50);

    await user.click(within(list).getByRole('button', { name: /Клуб на Соколе/ }));

    expect(await screen.findByText('Корт свободен в 19:00')).toBeVisible();
    expect(listCommunityReadExperienceChat).toHaveBeenCalledWith(communityId, undefined);
  });

  it('keeps the communities tab unconnected when the runtime publishes no community directory', async () => {
    window.history.replaceState({}, '', '/chats');
    const listCommunityReadExperienceChat = vi.fn<AuthGateway['listCommunityReadExperienceChat']>();
    const gateway = createGateway({
      restoreSession: vi.fn().mockResolvedValue({
        ...session,
        context: {
          ...session.context,
          runtimeCapabilities: {
            communityDirectory: false,
            communityReadDetail: false,
            communityReadFeed: false,
            communityReadChat: false,
            communityReadRating: false,
            communityCanonical: false,
            communityDirectInvites: false,
            communityRealtime: false,
          },
        },
      }),
      listCommunityReadExperienceChat,
    });
    const user = userEvent.setup();

    render(<App gateway={gateway} tenantKey="padlhub" />);

    await user.click(await screen.findByRole('button', { name: 'Сообщества' }));

    expect(screen.getByRole('status')).toHaveTextContent('Чаты сообществ');
    expect(screen.getByRole('status')).toHaveTextContent('ещё не подключён');
    expect(screen.queryByRole('list', { name: 'Чаты сообществ' })).toBeNull();
    expect(listCommunityReadExperienceChat).not.toHaveBeenCalled();
  });
});

it('native quarter entry mounts only the bounded subscription form, not legacy CREATE', async () => {
  window.history.replaceState(null, '', '/games/new?commercialCreate=1');
  const gateway = createGateway({
    restoreSession: vi.fn().mockResolvedValue(session),
    quarterCreatePrincipal: () => `${session.context.tenant.id}:${session.context.user.id}:1`,
    getQuarterCreateCapability: vi.fn().mockResolvedValue({ contractVersion: 1, available: false }),
  });
  render(<App gateway={gateway} tenantKey="padlhub" clientPlatform="android" />);
  await screen.findByRole('heading', { name: 'Игра по подписке' });
  expect(await screen.findByText(/Создание сейчас недоступно/)).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Создать игру' })).not.toBeInTheDocument();
  expect(gateway.createGame).not.toHaveBeenCalled();
});
it('native game detail exposes only reviewed participation controls', async () => {
  const { game } = await import('../../mobile/src/ios/testing/cabinet-fixtures.js');
  window.history.replaceState(null, '', '/games/' + game.id);
  const gateway = createGateway({
    restoreSession: vi.fn().mockResolvedValue(session),
    quarterCreatePrincipal: () => `${session.context.tenant.id}:${session.context.user.id}:1`,
    getGame: vi.fn().mockResolvedValue({
      ...game,
      participants: game.participants.map((participant, index) => ({
        ...participant,
        userId: `00000000-0000-4000-8000-00000000000${index + 1}`,
      })),
      resultSummary: null,
      conversation: null,
    }),
  });
  render(<App gateway={gateway} tenantKey="padlhub" clientPlatform="android" />);
  await waitFor(() => expect(gateway.getGame).toHaveBeenCalledWith(game.id));
  expect(await screen.findByRole('link', { name: 'Назад' })).toHaveAttribute('href', '/');
  expect(screen.queryByRole('button', { name: /Вступить|Отменить игру/ })).not.toBeInTheDocument();
  expect(gateway.joinGame).not.toHaveBeenCalled();
});
it('opens the dated tournament directory on Web without an event in the URL', async () => {
  window.history.replaceState({}, '', '/tournaments');
  const tournament = {
    id: '11111111-1111-4111-8111-111111111111',
    title: 'Тестовый турнир',
    format: 'Мексикано',
    startsAt: '2035-04-02T12:00:00Z',
    endsAt: '2035-04-02T14:00:00Z',
    venue: 'Тестовый корт',
    trainerName: null,
    levelRange: null,
    organizer: null,
    capacity: { total: 8, registered: 0, open: 8, waitlist: 0 },
    status: 'REGISTRATION' as const,
    route: '/tournaments',
  };
  const listPublicTournamentSummaries = vi
    .fn<NonNullable<AuthGateway['listPublicTournamentSummaries']>>()
    .mockResolvedValue({ items: [tournament] });
  const gateway = createGateway({
    restoreSession: vi.fn().mockResolvedValue(session),
    listPublicTournamentSummaries,
    getPublicTournamentSummary: vi.fn(),
    commandTournament: vi.fn(),
  });
  render(<App gateway={gateway} tenantKey="padlhub" clientPlatform="web" />);

  expect(await screen.findByRole('heading', { name: 'Турниры' })).toBeVisible();
  expect(await screen.findByRole('link', { name: tournament.title })).toHaveAttribute(
    'href',
    `/tournaments?event=${tournament.id}`,
  );
  expect(listPublicTournamentSummaries).toHaveBeenCalledWith(
    expect.objectContaining({ availability: 'INCLUDE_FULL' }),
  );
  expect(gateway.getPublicTournamentSummary).not.toHaveBeenCalled();
  expect(gateway.commandTournament).not.toHaveBeenCalled();
});

describe('Android concrete tournament navigation and custody', () => {
  it('reachable dated directory → detail → UNKNOWN → reload → original retry → LEAVE', async () => {
    const id = '11111111-1111-4111-8111-111111111111',
      op = '22222222-2222-4222-8222-222222222222';
    Object.defineProperty(navigator, 'locks', {
      configurable: true,
      value: {
        request: async (_n: string, _o: unknown, callback: () => unknown) => await callback(),
      },
    });
    const tournament = {
      id,
      title: 'Synthetic Android tournament',
      format: 'Мексикано',
      startsAt: new Date(Date.now() + 3_600_000).toISOString(),
      endsAt: new Date(Date.now() + 7200000).toISOString(),
      venue: 'Synthetic court',
      trainerName: null,
      levelRange: null,
      organizer: null,
      capacity: { total: 8, registered: 0, open: 8, waitlist: 0 },
      status: 'REGISTRATION' as const,
      route: '/tournaments?event=' + id,
    };
    let current: TournamentLocalResult | null = null;
    const command = vi.fn<NonNullable<AuthGateway['commandTournament']>>((_id, input) => {
      current = {
        tournamentId: id,
        operation:
          input.action === 'JOIN'
            ? { id: op, action: 'JOIN', status: 'UNKNOWN', reason: null, generation: null }
            : { id, action: 'LEAVE', status: 'LEFT', reason: 'LEFT', generation: op },
        registration: {
          status: input.action === 'JOIN' ? 'UNKNOWN' : 'NOT_REGISTERED_BY_OPERATION',
          asOf: null,
        },
        retryAfterSeconds: 15,
      };
      return Promise.resolve(current);
    });
    const gateway = createGateway({
      restoreSession: vi.fn().mockResolvedValue(session),
      tournamentPrincipal: () => `${session.context.tenant.id}:${session.context.user.id}:0:0`,
      listPublicTournamentSummaries: vi.fn().mockResolvedValue({ items: [tournament] }),
      getPublicTournamentSummary: vi.fn().mockResolvedValue(tournament),
      getTournamentParticipants: vi
        .fn()
        .mockResolvedValue({ items: [], refreshedAt: new Date().toISOString() }),
      commandTournament: command,
      getTournamentRegistration: vi.fn(() =>
        Promise.resolve({ commandsEnabled: true, result: current }),
      ),
      retryTournament: vi.fn(() => {
        current = {
          tournamentId: id,
          operation: {
            id: op,
            action: 'JOIN',
            status: 'REGISTERED',
            reason: 'REGISTERED',
            generation: op,
          },
          registration: { status: 'REGISTERED', asOf: new Date().toISOString() },
          retryAfterSeconds: null,
        };
        return Promise.resolve(current);
      }),
    });
    const stop = installMobileNavigation(document, window);
    window.history.replaceState({}, '', '/tournaments');
    const user = userEvent.setup();
    try {
      let mounted = render(<App gateway={gateway} tenantKey="padlhub" clientPlatform="android" />);
      const card = await screen.findByRole('link', { name: tournament.title });
      await user.click(card);
      expect(await screen.findByRole('heading', { name: tournament.title })).toBeVisible();
      await waitFor(() =>
        expect(screen.getByRole('button', { name: 'Записаться на турнир' })).toBeEnabled(),
      );
      await user.click(screen.getByRole('button', { name: 'Записаться на турнир' }));
      expect(
        await screen.findByText('Операция ожидает подтверждения. Сохранён исходный запрос.'),
      ).toBeVisible();
      mounted.unmount();
      mounted = render(<App gateway={gateway} tenantKey="padlhub" clientPlatform="android" />);
      await waitFor(() =>
        expect(screen.getByRole('button', { name: 'Повторить исходную операцию' })).toBeEnabled(),
      );
      expect(command).toHaveBeenCalledTimes(1);
      await user.click(screen.getByRole('button', { name: 'Повторить исходную операцию' }));
      expect(await screen.findByText('Запись подтверждена.')).toBeVisible();
      await user.click(screen.getByRole('button', { name: 'Выйти из турнира' }));
      expect(await screen.findByText('Вы вышли из исходной регистрации.')).toBeVisible();
      expect(command).toHaveBeenLastCalledWith(
        id,
        { action: 'LEAVE', originalJoinOperationId: op } satisfies TournamentLocalInput,
        expect.any(String),
      );
      mounted.unmount();
    } finally {
      stop();
    }
  });
});

describe('Exhibition push opt-in', () => {
  const communityReturn = 'https://padlhub.ru/lk_new?authMode=viva&openCommunity=community_1';

  it('opens the push opt-in page with the validated community return link', async () => {
    window.history.replaceState({}, '', '/push?returnTo=' + encodeURIComponent(communityReturn));
    const gateway = createGateway({
      restoreSession: vi.fn().mockResolvedValue(session),
      getWebPushConfiguration: vi.fn().mockResolvedValue({
        enabled: true,
        publicKey: 'public-vapid-key-value',
      }),
    });

    render(<App gateway={gateway} tenantKey="padlhub" />);

    expect(await screen.findByRole('heading', { name: 'Уведомления о результатах' })).toBeVisible();
    expect(screen.getByRole('link', { name: 'Вернуться в сообщество' })).toHaveAttribute(
      'href',
      communityReturn,
    );
    expect(gateway.getWebPushConfiguration).toHaveBeenCalledOnce();
  });

  it('rejects an outside return URL and keeps a safe in-app destination', async () => {
    window.history.replaceState(
      {},
      '',
      '/push?returnTo=' + encodeURIComponent('https://evil.example/community'),
    );
    const gateway = createGateway({
      restoreSession: vi.fn().mockResolvedValue(session),
      getWebPushConfiguration: vi.fn().mockResolvedValue({
        enabled: true,
        publicKey: 'public-vapid-key-value',
      }),
    });

    render(<App gateway={gateway} tenantKey="padlhub" />);

    expect(await screen.findByRole('heading', { name: 'Уведомления о результатах' })).toBeVisible();
    expect(screen.queryByRole('link', { name: 'Вернуться в сообщество' })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Перейти к уведомлениям' })).toHaveAttribute(
      'href',
      '/notifications',
    );
  });

  it('restores the push opt-in deep link after the Viva OAuth root redirect', async () => {
    rememberAuthContinuation(
      'https://lk2.padlhub.su/push?returnTo=' + encodeURIComponent(communityReturn),
      window.sessionStorage,
    );
    window.history.replaceState({}, '', '/');
    const gateway = createGateway({
      restoreSession: vi.fn().mockResolvedValue(session),
      getWebPushConfiguration: vi.fn().mockResolvedValue({
        enabled: true,
        publicKey: 'public-vapid-key-value',
      }),
    });

    render(<App gateway={gateway} tenantKey="padlhub" />);

    expect(await screen.findByRole('heading', { name: 'Уведомления о результатах' })).toBeVisible();
    expect(window.location.pathname).toBe('/push');
    expect(screen.getByRole('link', { name: 'Вернуться в сообщество' })).toHaveAttribute(
      'href',
      communityReturn,
    );
  });
});
