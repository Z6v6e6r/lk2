import { clearHomeEvents, openHomeEvents, type HomeEventCache } from './home-event-cache.js';
import { monthlyDisplayReporter, type MonthlyPurchaseGateway } from './monthly-purchase-attempt.js';
import type { CupReplyPage, CupReplySource } from './chats-ui/CupSupportChat.js';
import {
  profileSettingsCommand,
  profileSettingsIdentity,
  profileSettingsPath,
  profileSettingsResult,
  type NativeProfileSettingsRequest,
  type ProfileSettingsResource,
  type ProfileSettingsInputs,
  type ProfileSettingsResults,
} from './native-profile-settings.js';
import { nativeJoinTarget } from './native-game-join-wire.js';
import type { NativeJoinRequest } from './native-game-join-attempt.js';
import type {
  StationStreamPage,
  StationStreamSummaries,
  StationReadRequest,
  StationReadReceipt,
} from '@phub/api-sdk';
import type { StationMessageReceipt, StationMessageRequest } from '@phub/api-sdk';
export type { StationMessageReceipt, StationMessageRequest } from '@phub/api-sdk';
import { ApiClientError, PadlHubApiClient } from '@phub/api-sdk';
import type {
  AuthenticatedSession as ApiAuthenticatedSession,
  ActivityHistoryFilters,
  ActivityHistoryPage,
  BookingPreferences,
  BookingPreferencesUpdateRequest,
  BookingRecommendationFilters,
  BookingRecommendationPage,
  BookingScreenReadJob,
  BookingScreenActivityHistoryReadCommand,
  BookingScreenScheduleReadCommand,
  EventCatalogPage,
  EventCatalogQuery,
  StationSupportAttachment,
  TrainingSchedulePage,
  ClientRoutingPlan,
  CommunityMembershipPage,
  CommunityReadExperienceDetail,
  CommunityReadExperienceFeedPage,
  CommunityReadExperienceChatPage,
  CommunityReadExperienceRating,
  CommunityDiscoveryPage,
  CommunityDetailView,
  CommunityFeedPage,
  CommunityRealtimeEventPage,
  CommunityPost,
  CommunityPostCreateRequest,
  CommunityMediaUploadIssueRequest,
  CommunityMediaUploadIssued,
  CommunityMediaStatus,
  CommunityMediaVariantName,
  CommunityDirectInvitePreview,
  CommunityDirectInviteCreated,
  CommunityDirectInvitePage,
  CommunityDirectInviteState,
  CommunityOwnMembershipState,
  CreateGameRequest,
  CancelGameRequest,
  GameCard,
  GameCardPage,
  LegacyGameDiscoveryPage,
  GameCommandResult,
  GetOrCreateGameConversationResult,
  SubmitGameResultRequest,
  DisputeGameResultRequest,
  HomeBase,
  HomeDashboard,
  GiftCertificateOrderCommandResult,
  GiftCertificateOrder,
  GiftCertificatePaymentIntent,
  LocationDetail,
  LocationList,
  GameTestCourtList,
  NotificationInboxPage,
  NotificationPreferencesUpdateRequest,
  BotNotificationsView,
  BotNotificationsUpdateRequest,
  NotificationPreferencesView,
  MessagingRealtimeTicket,
  RealtimeTicket,
  PlayerProfileView,
  PublicGameCardPage,
  PublicGameFilters,
  PublicTournamentFilters,
  PublicTournamentSummary,
  PublicTournamentSummaryRange,
  PublicTournamentSummaryPage,
  TournamentParticipantRoster,
  PublicGiftCertificateCatalog,
  CreateGiftCertificateOrderRequest,
  ProfilePrivacySettings,
  ProfilePrivacyUpdateRequest,
  ProfileLevelChanges,
  PlayerLevelState,
  PlayerSportLevel,
  LevelAssessmentDefinition,
  CompleteLevelAssessmentResponse,
  ProfileFriendPage,
  ProfileFriendRequestPage,
  ProfileFriendship,
  UserProfile,
  UserUpcomingBookings,
  UserContext as ApiUserContext,
  WebPushConfiguration,
  AndroidPushConfiguration,
  AndroidPushEndpointRegistration,
  WebPushEndpointCommandResult,
  WebPushEndpointRegistration,
} from '@phub/api-sdk';
export type {
  ActivityHistoryFilters,
  ActivityHistoryPage,
  BookingPreferences,
  BookingPreferencesUpdateRequest,
  BookingRecommendationFilters,
  BookingRecommendationPage,
  EventCatalogItem,
  EventCatalogPage,
  EventCatalogQuery,
  TrainingSchedulePage,
  ClientRoutingPlan,
  CommunityMembershipPage,
  CommunityReadExperienceDetail,
  CommunityReadExperienceFeedPage,
  CommunityReadExperienceChatPage,
  CommunityReadExperienceRating,
  CommunityDiscoveryPage,
  CommunityDetailView,
  CommunityFeedPage,
  CommunityRealtimeEventPage,
  CommunityPost,
  CommunityPostCreateRequest,
  CommunityMediaUploadIssueRequest,
  CommunityMediaUploadIssued,
  CommunityMediaStatus,
  CommunityMediaVariantName,
  CommunityDirectInvitePreview,
  CommunityDirectInviteCreated,
  CommunityDirectInvitePage,
  CommunityDirectInviteState,
  CommunityOwnMembershipState,
  CreateGameRequest,
  CancelGameRequest,
  GameCard,
  GameCardPage,
  GameCommandResult,
  GetOrCreateGameConversationResult,
  SubmitGameResultRequest,
  DisputeGameResultRequest,
  HomeBase,
  HomeDashboard,
  GiftCertificateOrderCommandResult,
  GiftCertificateOrder,
  GiftCertificatePaymentIntent,
  LocationDetail,
  LocationList,
  NotificationInboxPage,
  NotificationPreferencesUpdateRequest,
  BotNotificationsView,
  BotNotificationsUpdateRequest,
  NotificationPreferencesView,
  RealtimeTicket,
  PlayerProfileView,
  PublicGameCard,
  PublicGameCardPage,
  PublicGameFilters,
  PublicTournamentFilters,
  PublicTournamentSummaryRange,
  PublicTournamentSummary,
  PublicTournamentSummaryPage,
  TournamentParticipantRoster,
  PublicGiftCertificateCatalog,
  CreateGiftCertificateOrderRequest,
  ProfilePrivacySettings,
  ProfilePrivacyUpdateRequest,
  ProfileLevelChanges,
  PlayerLevelState,
  PlayerSportLevel,
  LevelAssessmentDefinition,
  CompleteLevelAssessmentResponse,
  ProfileFriendPage,
  ProfileFriendRequestPage,
  ProfileFriendRequestSummary,
  ProfileFriendship,
  UserProfile,
  UserUpcomingBookings,
  WebPushConfiguration,
  WebPushEndpointCommandResult,
  WebPushEndpointRegistration,
} from '@phub/api-sdk';
export type {
  ActivityHistoryItem,
  ActivityHistoryKind,
  ActivityHistoryStatus,
} from '@phub/api-sdk';
import { maskPhone } from '@phub/auth';
import {
  ClientTransportError,
  createClientTransportExecutor,
  fetchClientAssistedVivaProfilePhoto,
  vivaProfileViewerPhone,
  normalizePadlHubUserProfile,
  normalizeVivaUserProfile,
  vivaProfilePhotoObservation,
} from '@phub/viva-client-adapter';

export interface NormalizedUser {
  readonly id: string;
  readonly displayName: string;
  readonly phoneMasked?: string;
}

export interface NormalizedTenant {
  readonly id: string;
  readonly key: string;
  readonly name: string;
}

export interface UserContext {
  readonly user: NormalizedUser;
  readonly tenant: NormalizedTenant;
  readonly roles: readonly string[];
  readonly permissions: readonly string[];
  readonly runtimeCapabilities?: {
    readonly cupSupport?: boolean;
    readonly phoneSubjectLink: boolean;
    readonly playerIdentityLink?: boolean;
    readonly profileEditor?: boolean;
    readonly profileOnboarding?: boolean;
    readonly communityDirectory: boolean;
    readonly communityReadDetail: boolean;
    readonly communityReadFeed: boolean;
    readonly communityReadChat: boolean;
    readonly communityReadRating: boolean;
    readonly communityCanonical: boolean;
    readonly communityDirectInvites: boolean;
    readonly communityRealtime: boolean;
  };
}

export interface AuthenticatedSession {
  readonly context: UserContext;
}

export interface MessagingParticipant {
  readonly userId: string;
  readonly displayName: string;
  /** Stable first-party photo URL; absent when the participant has no stored photo. */
  readonly avatarUrl?: string | null;
  /** Current PadlHub level label used by the circular player avatar. */
  readonly level?: string | null;
  /** Fractional level value used to draw the level progress ring. */
  readonly levelValue?: number | null;
}

export interface ConversationLastMessage {
  readonly sequence: number;
  readonly body: string;
  readonly createdAt: string;
}

export interface ConversationNotificationPolicy {
  readonly level: 'ALL' | 'MENTIONS' | 'NONE';
  readonly muted: boolean;
  readonly mutedUntil?: string;
}

export interface DirectConversationSummary {
  readonly id: string;
  readonly kind: 'DIRECT';
  readonly participant: MessagingParticipant;
  readonly unreadCount: number;
  readonly updatedAt: string;
  /** Absent only on the local one-shot navigation hint, never on an HTTP summary. */
  readonly notificationPolicy?: ConversationNotificationPolicy;
  readonly lastMessage?: ConversationLastMessage;
}

export interface GameConversationParticipant {
  readonly userId: string;
  readonly displayName: string;
  readonly role: 'ORGANIZER' | 'PLAYER';
  /** Stable first-party photo URL; absent when the participant has no stored photo. */
  readonly avatarUrl?: string;
  readonly level?: string;
  readonly levelValue?: number;
}

export interface GameConversationSummary {
  readonly id: string;
  readonly kind: 'GAME';
  readonly contextId: string;
  readonly title: string;
  readonly unreadCount: number;
  readonly updatedAt: string;
  /** Absent only on the local one-shot navigation hint, never on an HTTP summary. */
  readonly notificationPolicy?: ConversationNotificationPolicy;
  readonly lastMessage?: ConversationLastMessage;
  /** Game place and time of the thread, rendered like the game card metadata. */
  readonly stationName?: string;
  readonly startsAt?: string;
  readonly timezone?: string;
  /** Active roster with photos, organizer first; absent when the roster is empty. */
  readonly participants?: readonly GameConversationParticipant[];
}

export type ConversationSummary = DirectConversationSummary | GameConversationSummary;

export interface ConversationPage {
  readonly items: readonly ConversationSummary[];
}

export interface ConversationMessageAttachment {
  readonly mediaId: string;
  readonly position: number;
  readonly mediaType: 'IMAGE' | 'FILE';
  readonly fileName: string;
  readonly contentType: string;
  readonly byteSize: number;
  readonly width?: number;
  readonly height?: number;
}

export interface ConversationMessage {
  readonly id: string;
  readonly conversationId: string;
  readonly sequence: number;
  readonly clientMessageId?: string;
  readonly sender: MessagingParticipant;
  readonly messageType: 'TEXT' | 'IMAGE' | 'FILE';
  readonly body: string;
  readonly attachments?: readonly ConversationMessageAttachment[];
  readonly createdAt: string;
}

export type MessagingMediaState =
  'UPLOADING' | 'SCANNING' | 'READY' | 'REJECTED' | 'EXPIRED' | 'PURGED';

export interface MessagingMediaAsset {
  readonly id: string;
  readonly conversationId: string;
  readonly mediaType: 'IMAGE' | 'FILE';
  readonly state: MessagingMediaState;
  readonly fileName: string;
  readonly contentType: string;
  readonly byteSize: number;
  readonly sha256: string;
  readonly revision: number;
  readonly readyAt?: string;
  readonly rejectionCode?: string;
  readonly createdAt?: string;
  readonly updatedAt?: string;
}

export interface MessagingMediaUploadRequest {
  readonly fileName: string;
  readonly contentType: string;
  readonly byteSize: number;
  readonly sha256: string;
}

export interface MessagingMediaUploadGrant {
  readonly method: 'PUT';
  readonly url: string;
  /** Send every entry verbatim; the storage origin rejects a modified or missing header. */
  readonly requiredHeaders: Readonly<Record<string, string>>;
  readonly expiresAt: string;
}

export interface MessagingMediaUploadResult {
  readonly media: MessagingMediaAsset;
  readonly upload: MessagingMediaUploadGrant;
}

export interface ConversationMessagePage {
  readonly messages: readonly ConversationMessage[];
  readonly nextAfterSequence?: number;
}

export interface CreateDirectConversationResult {
  readonly outcome: 'ok';
  readonly conversation: DirectConversationSummary;
  readonly created: boolean;
  readonly replayed: boolean;
}

export interface SendConversationMessageResult {
  readonly outcome: 'ok';
  readonly message: ConversationMessage;
  readonly replayed: boolean;
}

export interface ConversationReadCursorResult {
  readonly outcome: 'ok';
  readonly readThroughSequence: number;
  readonly changed: boolean;
  readonly replayed: boolean;
}

export interface ConversationNotificationPolicyUpdate {
  readonly level: 'ALL' | 'MENTIONS' | 'NONE';
  readonly mutedUntil?: string;
}

export interface ConversationNotificationPolicyResult {
  readonly outcome: 'ok';
  readonly policy: ConversationNotificationPolicy;
  readonly changed: boolean;
}

export interface SendConversationMessageCommand {
  readonly clientMessageId: string;
  /** Empty is allowed when `attachmentIds` is present. */
  readonly body: string;
  readonly attachmentIds?: readonly string[];
}

/**
 * Station support dialogs are provider-backed, so they stay a separate wire contract from PadlHub
 * conversations: the ids are PadlHub-derived, the provider's own dialog and message identifiers
 * never reach the browser, and the LK2 chat refresh cadence does not apply to them.
 */
export type { StationSupportAttachment };

export interface StationSupportStation {
  readonly id: string;
  readonly name: string;
}

export interface StationSupportDialogLastMessage {
  readonly preview: string;
  readonly author: 'ME' | 'STATION' | 'SYSTEM';
  readonly createdAt: string | null;
}

export interface StationSupportDialog {
  readonly id: string;
  readonly stationId: string | null;
  readonly stationName: string;
  readonly status: string;
  readonly updatedAt: string | null;
  readonly lastMessage: StationSupportDialogLastMessage | null;
}

export interface StationSupportMessage {
  readonly id: string;
  readonly body: string;
  readonly author: 'ME' | 'STATION' | 'SYSTEM';
  /** The operator name the provider stored, so the viewer can see who is answering. */
  readonly authorName: string | null;
  readonly createdAt: string | null;
  readonly attachments: readonly StationSupportAttachment[];
}

/**
 * One chronological page of a station thread. `hasMore` is the server's answer about older
 * messages, so the client never guesses from the page size, and `nextBefore` is the cursor that asks
 * for the page before this one — the server's own ordering instant, not a display timestamp.
 */
export interface StationSupportMessagePage {
  readonly items: readonly StationSupportMessage[];
  readonly hasMore: boolean;
  readonly nextBefore?: string | undefined;
}

export interface StationSupportSendCommand {
  readonly clientMessageId: string;
  readonly text: string;
  readonly stationId?: string;
  readonly dialogId?: string;
  /** Ids of pictures uploaded through `uploadStationSupportAttachment` first. */
  readonly attachmentIds?: readonly string[];
}

export interface StationSupportSendResult {
  readonly dialogId: string;
  readonly message: StationSupportMessage | null;
  readonly replayed: boolean;
}

export type ActivityHistoryQuery = ActivityHistoryFilters;

export type HomeBookingRecommendationPage = BookingRecommendationPage & {
  /** No client-assisted expansion remains for this weekly snapshot. */
  readonly homeComplete?: boolean;
  readonly incomplete?: boolean;
};

export interface HomeBookingRecommendationFilters extends BookingRecommendationFilters {
  readonly phase?: 'INITIAL' | 'TOURNAMENTS' | 'EXPANDED';
  readonly localDate?: string;
}

export interface PhoneChallenge {
  readonly challengeId: string;
  readonly maskedPhone: string;
  readonly expiresAt: string;
  readonly resendAt: string;
}

export type VivaOAuthProvider = 'vkid' | 'yandex';

export interface LegalAcceptance {
  readonly publicOfferAccepted: boolean;
  readonly personalDataPolicyAccepted: boolean;
}

export interface AuthGateway {
  readonly profileEditor?: Pick<
    PadlHubApiClient,
    'getProfileEditor' | 'updateProfileEditor' | 'uploadProfileAvatar'
  >;
  readonly onboarding?: Pick<
    PadlHubApiClient,
    'getProfileOnboarding' | 'saveProfileOnboarding' | 'getOwnLevelAssessment'
  >;
  readonly listSupportTickets?: PadlHubApiClient['listSupportTickets'];
  readonly getSupportTicket?: PadlHubApiClient['getSupportTicket'];
  readonly createSupportTicket?: PadlHubApiClient['createSupportTicket'];
  readonly sendSupportTicketMessage?: PadlHubApiClient['sendSupportTicketMessage'];
  readonly restoreSession: () => Promise<AuthenticatedSession | null>;
  readonly requestCode: (phoneE164: string) => Promise<PhoneChallenge>;
  readonly verifyCode: (input: {
    readonly challengeId: string;
    readonly code: string;
    readonly acceptance: LegalAcceptance;
  }) => Promise<AuthenticatedSession>;
  readonly startIdentitySubjectLink: (
    phoneE164: string,
    purpose?: 'PLAYER_ID',
  ) => Promise<PhoneChallenge>;
  readonly verifyIdentitySubjectLink: (input: {
    readonly playerPhone?: string;
    readonly challengeId: string;
    readonly code: string;
  }) => Promise<{ readonly status: 'linked' | 'unchanged' }>;
  /**
   * Starts a server-owned OAuth Authorization Code + PKCE flow. The redirect
   * URL is deliberately obtained from PadlHub rather than constructed in the
   * browser: state, PKCE verifier and legal-acceptance intent are server-side.
   */
  readonly startVivaOAuth: (input: {
    readonly provider: VivaOAuthProvider;
    readonly acceptance: LegalAcceptance;
  }) => Promise<void>;
  readonly startYandexOAuth: (input: { readonly acceptance: LegalAcceptance }) => Promise<void>;
  readonly startBotAuth?: (input: {
    readonly phoneE164: string;
    readonly provider: 'MAX' | 'TELEGRAM';
    readonly acceptance: LegalAcceptance;
  }) => Promise<{
    readonly attemptId: string;
    readonly botUrl: string;
    readonly maxBotUrl?: string;
    readonly presenceCode: string;
    readonly expiresAt: string;
  }>;
  readonly getBotAuthAttempt?: (attemptId: string) => Promise<{
    readonly state:
      | 'CREATED'
      | 'PRESENCE_VERIFIED'
      | 'APPROVED'
      | 'CONSUMED'
      | 'CANCELLED'
      | 'FAILED'
      | 'EXPIRED';
    readonly expiresAt: string;
  }>;
  readonly completeBotAuth?: (
    input: {
      readonly attemptId: string;
    } & ({ readonly completionCode: string } | { readonly returnToken: string }),
  ) => Promise<AuthenticatedSession>;
  readonly cancelBotAuth?: (attemptId: string) => Promise<void>;
  readonly getVivaAccessToken: () => string | undefined;
  readonly refreshVivaAccessToken: () => Promise<string>;
  readonly issueCupSupportStagingHandoff?: (draft: string) => Promise<{ readonly proof: string }>;
  readonly loadCupSupportReplies?: CupReplySource['load'];
  readonly sendCupSupportMessage?: CupReplySource['send'];
  readonly issueRealtimeTicket: () => Promise<RealtimeTicket>;
  readonly getRoutingPlan: (forceRefresh?: boolean) => Promise<ClientRoutingPlan>;
  readonly getHomeViewerProfile?: () => Promise<UserProfile>;
  readonly getSelfProfile: () => Promise<UserProfile>;
  readonly getUserProfile: (userId: string) => Promise<UserProfile>;
  readonly getPlayerProfile: (userId: string) => Promise<PlayerProfileView>;
  readonly refreshOwnCounters?: (userId: string) => Promise<PlayerProfileView['counters']>;
  readonly getProfilePrivacy: () => Promise<ProfilePrivacySettings>;
  readonly updateProfilePrivacy: (
    input: ProfilePrivacyUpdateRequest,
  ) => Promise<ProfilePrivacySettings>;
  readonly getFriendDirectory?: PadlHubApiClient['getFriendDirectory'];
  readonly getFriendGames?: PadlHubApiClient['getFriendGames'];
  readonly actOnFriend?: PadlHubApiClient['actOnFriend'];
  readonly listProfileFriends: (limit?: number) => Promise<ProfileFriendPage>;
  readonly getProfileFriendship: (userId: string) => Promise<ProfileFriendship>;
  readonly removeProfileFriend: (
    userId: string,
    expectedCreatedAt: string,
  ) => Promise<ProfileFriendship>;
  readonly addProfileFriend: (userId: string) => Promise<ProfileFriendship>;
  readonly listProfileFriendRequests: (
    limit?: number,
    direction?: 'incoming' | 'outgoing',
  ) => Promise<ProfileFriendRequestPage>;
  readonly acceptProfileFriendRequest: (requestId: string) => Promise<ProfileFriendship>;
  readonly declineProfileFriendRequest: (requestId: string) => Promise<ProfileFriendship>;
  readonly getBookingPreferences: () => Promise<BookingPreferences>;
  readonly updateBookingPreferences: (
    input: BookingPreferencesUpdateRequest,
  ) => Promise<BookingPreferences>;
  readonly getUpcomingBookings: () => Promise<UserUpcomingBookings>;
  readonly listBookingRecommendations: (
    input?: BookingRecommendationFilters,
  ) => Promise<BookingRecommendationPage>;
  readonly openHomeEventCache?: (
    session: AuthenticatedSession,
    limit: number,
  ) => Promise<HomeEventCache | null>;
  readonly listHomeBookingRecommendations?: (
    input?: HomeBookingRecommendationFilters,
  ) => Promise<HomeBookingRecommendationPage>;
  readonly recordPromotionEngagement: (
    promotionId: string,
    kind: 'IMPRESSION' | 'CLICK',
  ) => Promise<{ readonly accepted: boolean }>;
  readonly listTrainingSchedule: () => Promise<TrainingSchedulePage>;
  readonly listEventCatalog: (
    query: EventCatalogQuery,
    signal?: AbortSignal,
  ) => Promise<EventCatalogPage>;
  readonly continueEventCatalog: (
    cursor: string,
    limit?: number,
    surface?: EventCatalogQuery['surface'],
  ) => Promise<EventCatalogPage>;
  readonly getHomeBase: () => Promise<HomeBase>;
  readonly getHomeDashboard: () => Promise<HomeDashboard>;
  readonly recordGiftCertificateOpening?: (designId: string, openingId: string) => Promise<void>;
  readonly getPublicGiftCertificateCatalog: () => Promise<PublicGiftCertificateCatalog>;
  readonly createPublicGiftCertificateOrder: (
    input: CreateGiftCertificateOrderRequest,
    analyticsOpeningId?: string,
  ) => Promise<GiftCertificateOrderCommandResult>;
  readonly createPublicGiftCertificatePaymentIntent: (
    orderId: string,
  ) => Promise<GiftCertificatePaymentIntent>;
  readonly getPublicGiftCertificateOrder: (orderId: string) => Promise<GiftCertificateOrder>;
  readonly downloadPublicGiftCertificate: (orderId: string) => Promise<Blob>;
  readonly createGiftCertificateOrder: (
    input: CreateGiftCertificateOrderRequest,
    analyticsOpeningId?: string,
  ) => Promise<GiftCertificateOrderCommandResult>;
  readonly createGiftCertificatePaymentIntent: (
    orderId: string,
  ) => Promise<GiftCertificatePaymentIntent>;
  readonly getGiftCertificateOrder: (orderId: string) => Promise<GiftCertificateOrder>;
  readonly downloadGiftCertificate: (orderId: string) => Promise<Blob>;
  readonly listPublicGames: (input?: PublicGameFilters) => Promise<PublicGameCardPage>;
  readonly listLegacyGameDiscovery?: () => Promise<LegacyGameDiscoveryPage>;
  readonly listPublicTournamentSummaries?: (
    input: PublicTournamentFilters,
  ) => Promise<PublicTournamentSummaryPage>;
  readonly getPublicTournamentSummary?: (
    summaryId: string,
    input: PublicTournamentSummaryRange,
  ) => Promise<PublicTournamentSummary>;
  readonly getTournamentParticipants?: (
    tournamentId: string,
  ) => Promise<TournamentParticipantRoster>;
  readonly listMyGames: (input?: {
    readonly scope?: 'UPCOMING' | 'HISTORY';
    readonly limit?: number;
    readonly cursor?: string;
  }) => Promise<GameCardPage>;
  readonly getActivityHistory: (input?: ActivityHistoryQuery) => Promise<ActivityHistoryPage>;
  readonly getGame: (gameId: string) => Promise<GameCard>;
  readonly getGameJoinConditions?: PadlHubApiClient['getGameJoinConditions'];
  readonly listJoinableSubscriptions?: PadlHubApiClient['listJoinableSubscriptions'];
  readonly createGame: (
    input: CreateGameRequest,
    options?: { readonly idempotencyKey?: string },
  ) => Promise<GameCommandResult>;
  /**
   * Managed commercial CREATE (WARN contour). The caller owns the idempotency key: a lost response
   * is recovered by reading the same operation, never by a new POST. Optional capability: a gateway
   * without it keeps the untouched free-create behavior.
   */
  readonly createPaidGame?: PadlHubApiClient['createPaidGame'];
  readonly getWholeCourtCheckoutOffer?: PadlHubApiClient['getWholeCourtCheckoutOffer'];
  readonly listGameCreateSlots?: PadlHubApiClient['listGameCreateSlots'];
  readonly getGameCreateScheduleQuote?: PadlHubApiClient['getGameCreateScheduleQuote'];
  readonly advanceWholeCourtCheckout?: PadlHubApiClient['advanceWholeCourtCheckout'];
  readonly monthlyPurchase?: MonthlyPurchaseGateway;
  readonly quarterCreatePrincipal?: () => string | null;
  /** Close the quarter command before native async cleanup. */
  readonly closeQuarterCreate?: () => void;
  readonly getQuarterCreateLocations?: PadlHubApiClient['getQuarterCreateLocations'];
  readonly getQuarterCreateCapability?: PadlHubApiClient['getQuarterCreateCapability'];
  readonly createQuarterGame?: PadlHubApiClient['createQuarterGame'];
  readonly getQuarterCreateOperation?: PadlHubApiClient['getQuarterCreateOperation'];
  readonly reconcileQuarterCreateOperation?: PadlHubApiClient['reconcileQuarterCreateOperation'];
  readonly gameCancelPrincipal?: () => string | null;
  readonly cancelGame: (gameId: string, input: CancelGameRequest) => Promise<GameCommandResult>;
  readonly joinGame: (
    gameId: string,
    expectedRevision?: number,
    invitationId?: string,
  ) => Promise<GameCommandResult>;
  /**
   * Paid JOIN through the existing owner of booking/entitlement (HANDOFF-C1 §2.2/§2.5). The caller
   * owns the idempotency key: a lost response is recovered by `getPaidJoinOperation`, never by a new
   * POST. Optional capability: a gateway without it keeps the fail-closed free-join path.
   */
  readonly nativeGameJoin?: (request: NativeJoinRequest) => Promise<unknown>;
  readonly joinPaidGame?: PadlHubApiClient['joinPaidGame'];
  /** Readback of the same commercial operation by its original idempotency key. */
  readonly getPaidJoinOperation?: PadlHubApiClient['getPaidJoinOperation'];
  readonly reconcilePaidJoinOperation?: PadlHubApiClient['reconcilePaidJoinOperation'];
  readonly leaveGame: PadlHubApiClient['leaveGame'];
  readonly reconcileManagedLeaveOperation?: PadlHubApiClient['reconcileManagedLeaveOperation'];
  readonly tournamentPrincipal?: () => string | null;
  readonly getTournamentChatReadPosition?: PadlHubApiClient['getTournamentChatReadPosition'];
  readonly advanceTournamentChatRead?: PadlHubApiClient['advanceTournamentChatRead'];
  readonly getTournamentChatReadRequest?: PadlHubApiClient['getTournamentChatReadRequest'];
  readonly tournamentChatPrincipal?: () => string | null;
  readonly sendTournamentChatMessage?: PadlHubApiClient['sendTournamentChatMessage'];
  readonly getTournamentChatRequest?: PadlHubApiClient['getTournamentChatRequest'];
  readonly getTournamentChatHistory?: PadlHubApiClient['getTournamentChatHistory'];
  readonly commandTournament?: PadlHubApiClient['commandTournament'];
  readonly retryTournament?: PadlHubApiClient['retryTournament'];
  readonly getTournamentRegistration?: PadlHubApiClient['getTournamentRegistration'];
  readonly registerTraining?: PadlHubApiClient['registerTraining'];
  readonly getTrainingRegistration?: PadlHubApiClient['getTrainingRegistration'];
  readonly getManagedLeaveOperation?: PadlHubApiClient['getManagedLeaveOperation'];
  readonly joinGameWaitlist: (gameId: string, invitationId?: string) => Promise<GameCommandResult>;
  readonly leaveGameWaitlist: (gameId: string) => Promise<GameCommandResult>;
  readonly submitGameResult: (
    gameId: string,
    input: SubmitGameResultRequest,
  ) => Promise<GameCommandResult>;
  readonly confirmGameResult: (gameId: string, submissionId: string) => Promise<GameCommandResult>;
  readonly disputeGameResult: (
    gameId: string,
    submissionId: string,
    input: DisputeGameResultRequest,
  ) => Promise<GameCommandResult>;
  readonly getGameOperation: (operationId: string) => Promise<GameCommandResult>;
  readonly listLocations: () => Promise<LocationList>;
  readonly listGameTestCourts?: () => Promise<GameTestCourtList>;
  readonly getLocation: (locationId: string) => Promise<LocationDetail>;
  readonly listMyCommunities: (cursor?: string, limit?: number) => Promise<CommunityMembershipPage>;
  readonly getCommunityReadExperienceDetail: (
    communityId: string,
  ) => Promise<CommunityReadExperienceDetail>;
  readonly listCommunityReadExperienceFeed: (
    communityId: string,
    cursor?: string,
  ) => Promise<CommunityReadExperienceFeedPage>;
  readonly listStationStreamSummaries?: (ids: readonly string[]) => Promise<StationStreamSummaries>;
  readonly getStationCommunityStream?: (id: string, cursor?: string) => Promise<StationStreamPage>;
  readonly requestStationCommunityRead?: (
    id: string,
    input: StationReadRequest,
  ) => Promise<StationReadReceipt>;
  readonly getStationCommunityReadRequest?: (
    id: string,
    requestId: string,
  ) => Promise<StationReadReceipt>;
  readonly stationMessagePrincipal?: () => string | null;
  readonly sendStationCommunityMessage?: (
    communityId: string,
    input: StationMessageRequest,
  ) => Promise<StationMessageReceipt>;
  readonly getStationCommunityMessageRequest?: (
    communityId: string,
    requestId: string,
  ) => Promise<StationMessageReceipt>;
  readonly listCommunityReadExperienceChat: (
    communityId: string,
    cursor?: string,
  ) => Promise<CommunityReadExperienceChatPage>;
  readonly getCommunityReadExperienceRating: (
    communityId: string,
    period?: 'all' | '30d',
    tab?: 'overall' | 'dynamics' | 'games' | 'tournaments',
  ) => Promise<CommunityReadExperienceRating>;
  readonly discoverCommunities: (
    query?: string,
    cursor?: string,
    limit?: number,
  ) => Promise<CommunityDiscoveryPage>;
  readonly getCommunityDetail: (communityId: string) => Promise<CommunityDetailView>;
  readonly getMyCommunityMembershipState: (
    communityId: string,
  ) => Promise<CommunityOwnMembershipState>;
  readonly joinOrRequestCommunityMembership: (
    communityId: string,
    expectedMembershipRevision: number,
  ) => Promise<CommunityOwnMembershipState>;
  readonly cancelMyCommunityJoinRequest: (
    communityId: string,
    requestId: string,
    expectedMembershipRevision: number,
    expectedRequestRevision: number,
  ) => Promise<CommunityOwnMembershipState>;
  readonly leaveCommunity: (
    communityId: string,
    expectedMembershipRevision: number,
  ) => Promise<CommunityOwnMembershipState>;
  readonly listCommunityFeed: (communityId: string, cursor?: string) => Promise<CommunityFeedPage>;
  readonly recoverCommunityEvents: (
    communityId: string,
    input: { readonly afterSequence: number; readonly limit: number },
  ) => Promise<CommunityRealtimeEventPage>;
  readonly createCommunityPost: (
    communityId: string,
    input: CommunityPostCreateRequest,
  ) => Promise<CommunityPost>;
  readonly issueCommunityMediaUpload: (
    communityId: string,
    input: CommunityMediaUploadIssueRequest,
  ) => Promise<CommunityMediaUploadIssued>;
  readonly finalizeCommunityMediaUpload: (
    communityId: string,
    mediaId: string,
    expectedRevision: number,
  ) => Promise<CommunityMediaStatus>;
  readonly getCommunityMediaStatus: (
    communityId: string,
    mediaId: string,
  ) => Promise<CommunityMediaStatus>;
  readonly downloadCommunityMediaVariant: (
    communityId: string,
    mediaId: string,
    variant: CommunityMediaVariantName,
  ) => Promise<Blob>;
  readonly previewCommunityDirectInvite: (token: string) => Promise<CommunityDirectInvitePreview>;
  readonly redeemCommunityDirectInvite: (
    token: string,
    expectedInviteRevision: number,
    expectedMembershipRevision: number,
  ) => Promise<CommunityOwnMembershipState>;
  readonly listCommunityDirectInvites: (
    communityId: string,
    cursor?: string,
  ) => Promise<CommunityDirectInvitePage>;
  readonly createCommunityDirectInvite: (
    communityId: string,
    expectedIssuerMembershipRevision: number,
  ) => Promise<CommunityDirectInviteCreated>;
  readonly revokeCommunityDirectInvite: (
    inviteId: string,
    expectedInviteRevision: number,
  ) => Promise<CommunityDirectInviteState>;
  readonly getProfileLevelChanges: (cursor?: string) => Promise<ProfileLevelChanges>;
  readonly getOwnPlayerLevel?: (sportCode?: string) => Promise<PlayerLevelState>;
  readonly setOwnPlayerLevel?: (levelId: string, sportCode?: string) => Promise<PlayerSportLevel>;
  readonly getOwnLevelAssessment?: () => Promise<LevelAssessmentDefinition>;
  readonly completeOwnLevelAssessment?: (
    assessmentVersion: LevelAssessmentDefinition['version'],
    answers: Readonly<Record<string, readonly string[]>>,
  ) => Promise<CompleteLevelAssessmentResponse>;
  readonly listConversations: () => Promise<ConversationPage>;
  readonly createRealtimeTicket: () => Promise<MessagingRealtimeTicket>;
  readonly listStationSupportStations: () => Promise<readonly StationSupportStation[]>;
  readonly listStationSupportDialogs: () => Promise<readonly StationSupportDialog[]>;
  readonly listStationSupportMessages: (
    dialogId: string,
    before?: string,
  ) => Promise<StationSupportMessagePage>;
  readonly sendStationSupportMessage: (
    command: StationSupportSendCommand,
  ) => Promise<StationSupportSendResult>;
  readonly uploadStationSupportAttachment: (input: {
    readonly fileName: string;
    readonly contentType: string;
    readonly data: string;
  }) => Promise<StationSupportAttachment>;
  readonly loadStationSupportAttachment: (attachmentId: string) => Promise<Blob>;
  readonly createDirectConversation: (
    otherUserId: string,
    idempotencyKey: string,
  ) => Promise<CreateDirectConversationResult>;
  readonly getOrCreateGameConversation: (
    gameId: string,
  ) => Promise<GetOrCreateGameConversationResult>;
  readonly listConversationMessages: (
    conversationId: string,
    afterSequence?: number,
  ) => Promise<ConversationMessagePage>;
  readonly sendConversationMessage: (
    conversationId: string,
    command: SendConversationMessageCommand,
  ) => Promise<SendConversationMessageResult>;
  readonly issueConversationMediaUpload: (
    conversationId: string,
    input: MessagingMediaUploadRequest,
    idempotencyKey: string,
  ) => Promise<MessagingMediaUploadResult>;
  readonly uploadConversationMediaBytes?: (
    conversationId: string,
    mediaId: string,
    bytes: Blob,
    idempotencyKey: string,
    signal?: AbortSignal,
  ) => Promise<void>;
  readonly finalizeConversationMediaUpload: (
    conversationId: string,
    mediaId: string,
    declaredByteSize: number,
    idempotencyKey: string,
  ) => Promise<MessagingMediaAsset>;
  readonly getConversationMedia: (
    conversationId: string,
    mediaId: string,
  ) => Promise<MessagingMediaAsset>;
  /**
   * Attachment bytes for the active session. The API answers 302 to a short-lived signed URL, and a
   * browser cannot attach the bearer token to an `<img src>`, so readers receive a blob they turn
   * into an object URL and revoke again.
   */
  readonly loadConversationMedia: (conversationId: string, mediaId: string) => Promise<Blob>;
  readonly markConversationRead: (
    conversationId: string,
    throughSequence: number,
    idempotencyKey: string,
  ) => Promise<ConversationReadCursorResult>;
  readonly setConversationNotificationPolicy: (
    conversationId: string,
    update: ConversationNotificationPolicyUpdate,
    idempotencyKey: string,
  ) => Promise<ConversationNotificationPolicyResult>;
  readonly listNotifications: () => Promise<NotificationInboxPage>;
  readonly markNotificationsRead: (throughId: string) => Promise<void>;
  readonly getBotNotifications?: () => Promise<BotNotificationsView>;
  readonly updateBotNotifications?: (
    input: BotNotificationsUpdateRequest,
  ) => Promise<BotNotificationsView>;
  readonly getNotificationPreferences: () => Promise<NotificationPreferencesView>;
  readonly updateNotificationPreferences: (
    input: NotificationPreferencesUpdateRequest,
  ) => Promise<NotificationPreferencesView>;
  readonly getWebPushConfiguration: () => Promise<WebPushConfiguration>;
  readonly getAndroidPushConfiguration?: () => Promise<AndroidPushConfiguration>;
  readonly registerAndroidPushEndpoint?: (
    input: AndroidPushEndpointRegistration,
    idempotencyKey: string,
  ) => Promise<WebPushEndpointCommandResult>;
  readonly revokeAndroidPushEndpoint?: (
    installationId: string,
    idempotencyKey: string,
  ) => Promise<WebPushEndpointCommandResult>;
  readonly registerWebPushEndpoint: (
    input: WebPushEndpointRegistration,
  ) => Promise<WebPushEndpointCommandResult>;
  readonly revokeWebPushEndpoint: (installationId: string) => Promise<WebPushEndpointCommandResult>;
  readonly logout: () => Promise<void>;
}

interface BrowserAuthGatewayOptions {
  /** Native callers must explicitly provide the reviewed persistent session transport. */
  readonly platform?: 'web' | 'android';
  readonly nativeSessionTransport?: boolean;
  readonly openSubscriptionPayment?: MonthlyPurchaseGateway['openSubscriptionPayment'];
  readonly onSessionExpired?: () => void;
  readonly baseUrl: string;
  readonly tenantKey: string;
  readonly appVersion: string;
  readonly appBuild?: string;
  readonly fetchImplementation?: typeof fetch;
  /**
   * Android-only ADR 0023 capability: one bounded device-side provider `profile.read` whose
   * normalized observation the API stores for the local-slice `GET /profile`. It resolves with a
   * closed acknowledgement only, so the caller rereads the canonical profile. Absent on web and on
   * installations without the bridge; any failure leaves the already-loaded local slice in place.
   */
  readonly refreshProfileObservation?: () => Promise<void>;
  /** Test seam; production always navigates to the server-provided OAuth URL. */
  readonly onVivaRecoveryRedirect?: (redirectUrl: string) => void;
}

const NOTIFICATION_CACHE_TTL_MS = 2_000;
const VIVA_REAUTH_RETURN_PATH_STORAGE_KEY = 'phub.viva-reauth-return-path.v1';
const VIVA_REAUTH_ATTEMPT_STORAGE_KEY = 'phub.viva-reauth-attempt.v1';
const VIVA_REAUTH_ATTEMPT_TTL_MS = 10 * 60 * 1_000;
const SELF_PROFILE_CACHE_TTL_MS = 60 * 1_000;
/** One Android provider profile observation per principal per interval; never a retry loop. */
const NATIVE_PROFILE_OBSERVATION_INTERVAL_MS = 60 * 1_000;
const PROFILE_PHOTO_SYNC_RETRY_MAX_MS = 30 * 60 * 1_000;
const PROFILE_PHOTO_REVALIDATE_MS = 24 * 60 * 60 * 1_000;
const PROFILE_PHOTO_GRANT_REUSE_MS = 4 * 60 * 1_000;
const PROFILE_PHOTO_DELIVERY_PATH_PATTERN =
  /^\/public\/api\/v1\/media\/profile-photos\/([0-9a-f-]{36})\/[0-9a-f-]{36}$/;

export function createMessagingCommandId(): string {
  const webCrypto = typeof globalThis === 'object' ? globalThis.crypto : undefined;
  if (typeof webCrypto?.randomUUID === 'function') return webCrypto.randomUUID();
  const bytes = new Uint8Array(16);
  if (typeof webCrypto?.getRandomValues === 'function') webCrypto.getRandomValues(bytes);
  else for (let index = 0; index < bytes.length; index += 1) bytes[index] = Math.random() * 256;
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = [...bytes].map((value) => value.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function normalizeContext(payload: ApiUserContext, tenantKey: string): UserContext {
  return {
    user: {
      id: payload.userId,
      displayName: payload.displayName,
      phoneMasked: `•••• ${payload.phoneLast4}`,
    },
    tenant: {
      id: payload.tenantId,
      key: tenantKey,
      name: tenantKey === 'local-padel' ? 'ПадлхАБ' : tenantKey,
    },
    roles: payload.roles,
    permissions: payload.permissions,
    runtimeCapabilities: {
      ...(payload.runtimeCapabilities?.profileEditor === true ? { profileEditor: true } : {}),
      ...(payload.runtimeCapabilities?.profileOnboarding === true
        ? { profileOnboarding: true }
        : {}),
      ...(payload.runtimeCapabilities?.cupSupport === true ? { cupSupport: true } : {}),
      phoneSubjectLink: payload.runtimeCapabilities?.phoneSubjectLink === true,
      ...(payload.runtimeCapabilities?.playerIdentityLink === true
        ? { playerIdentityLink: true }
        : {}),
      communityDirectory: payload.runtimeCapabilities?.communityDirectory !== false,
      communityReadDetail: payload.runtimeCapabilities?.communityReadDetail === true,
      communityReadFeed: payload.runtimeCapabilities?.communityReadFeed === true,
      communityReadChat: payload.runtimeCapabilities?.communityReadChat === true,
      communityReadRating: payload.runtimeCapabilities?.communityReadRating === true,
      communityCanonical: payload.runtimeCapabilities?.communityCanonical === true,
      communityDirectInvites: payload.runtimeCapabilities?.communityDirectInvites === true,
      communityRealtime: payload.runtimeCapabilities?.communityRealtime === true,
    },
  };
}

function isUnauthorized(error: unknown): boolean {
  return error instanceof ApiClientError && error.status === 401;
}

function requiresFreshProfilePhotoGrant(error: unknown): boolean {
  return (
    error instanceof ApiClientError &&
    (error.code === 'PROFILE_PHOTO_GRANT_REQUIRED' ||
      error.code === 'PROFILE_PHOTO_GRANT_STALE' ||
      error.code === 'PROFILE_PHOTO_IDEMPOTENCY_CONFLICT')
  );
}

function isStaleProfilePhotoGrant(error: unknown): boolean {
  return error instanceof ApiClientError && error.code === 'PROFILE_PHOTO_GRANT_STALE';
}

function buildSelfPlayerProfileView(profile: UserProfile): PlayerProfileView {
  return {
    ...(profile.counters ? { counters: profile.counters } : {}),
    profile: {
      userId: profile.userId,
      displayName: profile.displayName,
      ...(profile.firstName !== undefined ? { firstName: profile.firstName } : {}),
      ...(profile.lastName !== undefined ? { lastName: profile.lastName } : {}),
      ...(profile.avatarUrl !== undefined ? { avatarUrl: profile.avatarUrl } : {}),
      ...(profile.level === undefined
        ? {}
        : {
            level: {
              label: profile.level.label,
              value: profile.level.value,
              assessmentRequired: profile.level.assessmentRequired,
            },
          }),
    },
    reachable: true,
    privateAccount: {
      ...(profile.phoneLast4 ? { phoneLast4: profile.phoneLast4 } : {}),
      ...(profile.balanceMinor === undefined ? {} : { balanceMinor: profile.balanceMinor }),
      ...(profile.currency === undefined ? {} : { currency: profile.currency }),
    },
    access: {
      audience: 'SELF',
      tier: 'SELF',
      visibleSections: ['BASIC', 'PLAYER_LEVEL', 'PLAYER_RATING', 'PRIVATE_ACCOUNT'],
      contact: { status: 'HIDDEN', reason: 'SELF_PROFILE' },
      chat: { status: 'HIDDEN', reason: 'SELF_PROFILE' },
    },
  };
}

/**
 * Browser auth talks only to the public PadlHub API. The refresh credential is
 * an HttpOnly cookie; only the short-lived PadlHub access token reaches JS and
 * it remains in memory for the lifetime of this gateway instance.
 */
export function createBrowserAuthGateway(options: BrowserAuthGatewayOptions): AuthGateway {
  if (
    options.platform === 'android' &&
    options.nativeSessionTransport &&
    !options.fetchImplementation
  ) {
    throw new Error('NATIVE_TRANSPORT_REQUIRED');
  }
  const monthlyPending = new Set<{ principal: string; token: string }>();
  const monthlyDispatchAllowed = () =>
    [...monthlyPending].some(
      (x) => x.principal === quarterCreatePrincipal() && x.token === client.getAccessToken(),
    );
  async function monthlyCall<T>(load: () => Promise<T>): Promise<T> {
    const p = requireQuarterPrincipal(),
      token = client.getAccessToken();
    if (!token) throw new Error('AUTH_PRINCIPAL_CHANGED');
    const entry = { principal: p, token };
    monthlyPending.add(entry);
    try {
      const result = await load();
      requireQuarterPrincipal(p);
      if (client.getAccessToken() !== token) throw new Error('AUTH_PRINCIPAL_CHANGED');
      return result;
    } finally {
      monthlyPending.delete(entry);
    }
  }
  const clientOptions = {
    baseUrl: options.baseUrl.replace(/\/$/, ''),
    tenantKey: options.tenantKey,
    platform: options.platform ?? ('web' as const),
    sessionMode:
      options.platform === 'android' && !options.nativeSessionTransport
        ? ('memory' as const)
        : ('cookie' as const),
    ...(options.onSessionExpired ? { onSessionExpired: options.onSessionExpired } : {}),
    appVersion: options.appVersion,
    ...(options.appBuild ? { appBuild: options.appBuild } : {}),
    fetchImplementation: (async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const monthly = url.startsWith(
        `${options.baseUrl.replace(/\/$/, '')}/user/api/v1/${options.tenantKey}/subscription-purchase-operations`,
      );
      if (monthly && !monthlyDispatchAllowed()) throw new Error('AUTH_PRINCIPAL_CHANGED');
      const cancel =
        (init?.method ?? 'GET') === 'POST' &&
        url.startsWith(
          `${options.baseUrl.replace(/\/$/, '')}/user/api/v1/${options.tenantKey}/games/`,
        ) &&
        url.endsWith('/cancel');
      const cancelId = cancel ? url.slice(url.lastIndexOf('/games/') + 7, -'/cancel'.length) : null;
      const principal = cancelId === null ? undefined : cancellationPrincipals.get(cancelId);
      if (cancel && principal === undefined) throw new Error('AUTH_PRINCIPAL_CHANGED');
      if (principal !== undefined) {
        requireQuarterPrincipal(principal.principal);
        if (principal.token !== undefined && client.getAccessToken() !== principal.token)
          throw new Error('AUTH_PRINCIPAL_CHANGED');
      }
      const selfPath = url.slice(
        `${options.baseUrl.replace(/\/$/, '')}/user/api/v1/${options.tenantKey}`.length,
      );
      const selfKey = new Headers(init?.headers).get('idempotency-key') ?? '';
      const isResult =
        nativeClient &&
        (init?.method ?? 'GET') === 'POST' &&
        /^\/games\/[^/]+\/result-submissions(?:\/[^/]+\/(?:confirm|dispute))?$/.test(selfPath);
      if (isResult) {
        const custody = resultPrincipals.get(selfPath);
        if (!custody) throw new Error('AUTH_PRINCIPAL_CHANGED');
        requireQuarterPrincipal(custody.principal);
        if (client.getAccessToken() !== custody.token) throw new Error('AUTH_PRINCIPAL_CHANGED');
      }

      const isSelfLeave =
        options.platform === 'android' &&
        /^\/games\/[^/]+\/(?:participants\/me|leave-operation(?:\/reconcile)?)$/.test(selfPath);
      const leaveCustody = isSelfLeave
        ? selfLeavePrincipals.get(JSON.stringify([init?.method ?? 'GET', selfPath, selfKey]))
        : undefined;
      if (isSelfLeave) {
        if (!leaveCustody) throw new Error('AUTH_PRINCIPAL_CHANGED');
        requireQuarterPrincipal(leaveCustody.principal);
        if (client.getAccessToken() !== leaveCustody.token)
          throw new Error('AUTH_PRINCIPAL_CHANGED');
      }
      const isJoin =
        options.platform === 'android' &&
        (/^\/games\/[^/]+\/join(?:-conditions|-operation)?(?:\?|$)/.test(selfPath) ||
          selfPath.startsWith('/game-operations/'));
      const joinIdentity = JSON.stringify([
        init?.method ?? 'GET',
        selfPath,
        selfKey,
        init?.body ?? null,
      ]);
      const joinCustody = isJoin ? nativeJoinPrincipals.get(joinIdentity) : undefined;
      if (isJoin) {
        if (!joinCustody) throw new Error('AUTH_PRINCIPAL_CHANGED');
        requireQuarterPrincipal(joinCustody.principal);
        if (client.getAccessToken() !== joinCustody.token)
          throw new Error('AUTH_PRINCIPAL_CHANGED');
      }
      const settingsResource =
        options.platform === 'android' && (init?.method ?? 'GET') === 'PUT'
          ? selfPath === '/profile/onboarding'
            ? 'onboarding'
            : selfPath === '/profile/privacy'
              ? 'privacy'
              : selfPath === '/profile/booking-preferences'
                ? 'preferences'
                : null
          : null;
      const settingsCustody = settingsResource
        ? profileSettingsRequests.get(settingsResource)
        : undefined;
      if (settingsResource) {
        if (
          !settingsCustody?.request ||
          typeof init?.body !== 'string' ||
          profileSettingsIdentity(settingsCustody.request) !==
            profileSettingsIdentity({ resource: settingsResource, key: selfKey, body: init.body })
        )
          throw new Error('AUTH_PRINCIPAL_CHANGED');
        requireQuarterPrincipal(settingsCustody.principal);
        if (client.getAccessToken() !== settingsCustody.token)
          throw new Error('AUTH_PRINCIPAL_CHANGED');
      }
      const result = await (options.fetchImplementation ?? globalThis.fetch)(input, init);
      if (settingsCustody) {
        requireQuarterPrincipal(settingsCustody.principal);
        if (client.getAccessToken() !== settingsCustody.token)
          throw new Error('AUTH_PRINCIPAL_CHANGED');
      }

      if (joinCustody) {
        requireQuarterPrincipal(joinCustody.principal);
        if (client.getAccessToken() !== joinCustody.token)
          throw new Error('AUTH_PRINCIPAL_CHANGED');
      }
      if (leaveCustody) {
        requireQuarterPrincipal(leaveCustody.principal);
        if (client.getAccessToken() !== leaveCustody.token)
          throw new Error('AUTH_PRINCIPAL_CHANGED');
      }
      if (principal !== undefined) {
        requireQuarterPrincipal(principal.principal);
        if (principal.token !== undefined && client.getAccessToken() !== principal.token)
          throw new Error('AUTH_PRINCIPAL_CHANGED');
      }
      return result;
    }) as typeof fetch,
  };
  const client = new PadlHubApiClient(clientOptions);
  const nativeClient = clientOptions.platform === 'android';
  function nativeUnavailable(): Promise<never> {
    return Promise.reject(
      new ApiClientError(
        'Этот раздел пока недоступен в приложении.',
        409,
        'NATIVE_FLOW_UNAVAILABLE',
        'native',
      ),
    );
  }
  let vivaAccessToken: string | undefined;
  let vivaProfilePhotoGrant: string | undefined;
  let vivaProfilePhotoCommandIdempotencyKey: string | undefined;
  let vivaProfilePhotoGrantExpiresAt = 0;
  let vivaStableProfilePhoto:
    | { readonly avatarUrl: string; readonly syncedAt: number; readonly confirmedAt: number }
    | undefined;
  // The provider certifies only the browser transport for its end-user profile API, so the phone that
  // keys the viewer's legacy identity is handed to our API from here. One attempt per principal keeps
  // a repeated profile read from resending it.
  let providerPhoneLinkAttemptedFor: string | undefined;
  let profilePhotoSyncRetryAfter = 0;
  let profilePhotoSyncFailureCount = 0;
  let profilePhotoSyncFailureSourceUrl: string | undefined;
  let vivaAccessExpiresAt = 0;
  let homeBasePromise: Promise<HomeBase> | undefined;
  let homeDashboardPromise: Promise<HomeDashboard> | undefined;
  let locationsPromise: Promise<LocationList> | undefined;
  const communityMembershipPagePromises = new Map<number, Promise<CommunityMembershipPage>>();
  let routingPlan: ClientRoutingPlan | undefined;
  let routingPlanPromise: Promise<ClientRoutingPlan> | undefined;
  let selfProfilePromise: Promise<UserProfile> | undefined;
  let selfProfileExpiresAt = 0;
  let nativeProfileObservation:
    | {
        generation: number;
        userId: string;
        pending: Promise<void> | undefined;
        attemptedAt: number;
      }
    | undefined;
  let currentUserId: string | undefined;
  let currentTenantId: string | undefined;
  const subjectLinkStartKeys = new Map<string, string>();
  const subjectLinkVerifyKeys = new Map<string, string>();
  const botCompletionKeys = new Map<string, string>();
  const resultPrincipals = new Map<string, { principal: string; token: string }>();
  const cancellationPrincipals = new Map<
    string,
    { principal: string; token: string | undefined }
  >();
  const nativeJoinPrincipals = new Map<
    string,
    { principal: string; token: string; count: number }
  >();
  const selfLeavePrincipals = new Map<
    string,
    { principal: string; count: number; token: string }
  >();
  let principalGeneration = 0;
  let tournamentLogoutStarted = false;
  let quarterClosed = false;
  let quarterClosing = false;
  let tournamentLogoutPending = 0;
  let tournamentSessionEpoch = 0;
  const profileSettingsRequests = new Map<
    ProfileSettingsResource,
    { principal: string; token: string; request?: NativeProfileSettingsRequest }
  >();
  async function nativeProfileSettings<R extends ProfileSettingsResource>(
    resource: R,
    input: ProfileSettingsInputs[R],
  ): Promise<ProfileSettingsResults[R]> {
    if (!options.nativeSessionTransport) return nativeUnavailable();
    const principal = requireQuarterPrincipal(),
      token = client.getAccessToken();
    const existing = profileSettingsRequests.get(resource);
    if (!token || (existing?.principal === principal && existing.token === token))
      throw new Error('PROFILE_SETTINGS_IN_PROGRESS');
    const custody: { principal: string; token: string; request?: NativeProfileSettingsRequest } = {
      principal,
      token,
    };
    profileSettingsRequests.set(resource, custody);
    try {
      const request = await profileSettingsCommand(resource, input);
      requireQuarterPrincipal(principal);
      if (client.getAccessToken() !== token) throw new Error('AUTH_PRINCIPAL_CHANGED');
      custody.request = request;
      const result = await client.request<ProfileSettingsResults[R]>(
        profileSettingsPath(resource),
        {
          method: 'PUT',
          idempotencyKey: request.key,
          body: request.body,
          retryOnUnauthorized: false,
          cache: 'no-store',
        },
      );
      requireQuarterPrincipal(principal);
      if (client.getAccessToken() !== token) throw new Error('AUTH_PRINCIPAL_CHANGED');
      return profileSettingsResult(resource, result);
    } finally {
      if (profileSettingsRequests.get(resource) === custody)
        profileSettingsRequests.delete(resource);
    }
  }
  async function nativeResultCommand(
    path: string,
    command: () => Promise<GameCommandResult>,
  ): Promise<GameCommandResult> {
    if (!options.nativeSessionTransport) return nativeUnavailable();
    const original = requireQuarterPrincipal();
    const token = client.getAccessToken();
    if (!token) throw new Error('AUTH_PRINCIPAL_CHANGED');
    if (resultPrincipals.has(path)) throw new Error('GAME_RESULT_IN_PROGRESS');
    const custody = { principal: original, token };
    resultPrincipals.set(path, custody);
    const requireCurrent = (): void => {
      requireQuarterPrincipal(original);
      if (client.getAccessToken() !== token) throw new Error('AUTH_PRINCIPAL_CHANGED');
    };
    try {
      const result = await command();
      requireCurrent();
      return result;
    } catch (error) {
      requireCurrent();
      throw error;
    } finally {
      if (resultPrincipals.get(path) === custody) resultPrincipals.delete(path);
    }
  }

  function quarterCreatePrincipal(): string | null {
    return !quarterClosed && !tournamentLogoutStarted && currentUserId && currentTenantId
      ? `${currentTenantId}:${currentUserId}:${principalGeneration}:${tournamentSessionEpoch}`
      : null;
  }
  function requireQuarterPrincipal(original?: string): string {
    const current = quarterCreatePrincipal();
    if (!current || (original !== undefined && original !== current))
      throw new Error('AUTH_PRINCIPAL_CHANGED');
    return current;
  }
  async function nativeSelfLeave(
    gameId: string,
    key: string,
    resource: 'leave' | 'status' | 'reconcile',
  ): Promise<GameCommandResult> {
    const principal = requireQuarterPrincipal(),
      token = client.getAccessToken(),
      method = resource === 'leave' ? 'DELETE' : resource === 'status' ? 'GET' : 'POST';
    const path = `/games/${encodeURIComponent(gameId)}/${resource === 'leave' ? 'participants/me' : resource === 'status' ? 'leave-operation' : 'leave-operation/reconcile'}`;
    const identity = JSON.stringify([method, path, key]),
      existing = selfLeavePrincipals.get(identity);
    if (
      !token ||
      (existing &&
        (existing.principal !== principal || existing.token !== token || resource !== 'status'))
    )
      throw new Error('AUTH_PRINCIPAL_CHANGED');
    const custody = existing ?? { principal, count: 0, token };
    custody.count++;
    selfLeavePrincipals.set(identity, custody);
    try {
      const result = await client.request<GameCommandResult>(path, {
        method,
        idempotencyKey: key,
        retryOnUnauthorized: false,
      });
      requireQuarterPrincipal(principal);
      if (client.getAccessToken() !== token) throw new Error('AUTH_PRINCIPAL_CHANGED');
      return result;
    } finally {
      custody.count--;
      if (custody.count === 0) selfLeavePrincipals.delete(identity);
    }
  }
  function stationMessagePrincipal(): string {
    if (quarterClosed || tournamentLogoutStarted || !currentUserId || !currentTenantId)
      throw new Error('AUTH_PRINCIPAL_CHANGED');
    return `${currentTenantId}:${currentUserId}:${principalGeneration}:${tournamentSessionEpoch}`;
  }
  const playerProfilePromises = new Map<string, Promise<PlayerProfileView>>();
  let profilePrivacyPromise: Promise<ProfilePrivacySettings> | undefined;
  let bookingPreferencesPromise: Promise<BookingPreferences> | undefined;
  let upcomingBookingsPromise: Promise<UserUpcomingBookings> | undefined;
  let vivaAccessPromise: Promise<string> | undefined;
  const bookingRecommendationPromises = new Map<number, Promise<BookingRecommendationPage>>();
  const bookingRecommendationCache = new Map<
    number,
    { readonly page: BookingRecommendationPage; readonly expiresAt: number }
  >();
  const homeBookingRecommendationPromises = new Map<
    string,
    Promise<HomeBookingRecommendationPage>
  >();
  const homeBookingRecommendationCache = new Map<
    number,
    { readonly page: HomeBookingRecommendationPage; readonly expiresAt: number }
  >();
  let recommendationRevision = 0;
  function invalidateRecommendations(): void {
    recommendationRevision += 1;
    bookingRecommendationPromises.clear();
    bookingRecommendationCache.clear();
    homeBookingRecommendationPromises.clear();
    homeBookingRecommendationCache.clear();
  }

  function requireCurrentRecommendations(revision: number): void {
    if (revision !== recommendationRevision) throw new Error('AUTH_PRINCIPAL_CHANGED');
  }

  let trainingSchedulePromise: Promise<TrainingSchedulePage> | undefined;
  let trainingScheduleCache:
    { readonly page: TrainingSchedulePage; readonly expiresAt: number } | undefined;
  let notificationsPromise: Promise<NotificationInboxPage> | undefined;
  let notificationsCache:
    { readonly page: NotificationInboxPage; readonly expiresAt: number } | undefined;
  let notificationsCacheRevision = 0;
  const publicTournamentSummaryPromises = new Map<string, Promise<PublicTournamentSummary>>();
  let vivaReauthorizationStarted = false;

  function vivaRecoveryPrincipal(): string | undefined {
    return currentUserId ? `${options.tenantKey}:${currentUserId}` : undefined;
  }

  function startAutomaticVivaReauthorization(): Promise<void> {
    if (nativeClient || typeof window === 'undefined' || vivaReauthorizationStarted)
      return Promise.resolve();
    const recoveryPrincipal = vivaRecoveryPrincipal();
    if (!recoveryPrincipal) return Promise.resolve();
    try {
      const storedAttempt = window.sessionStorage.getItem(VIVA_REAUTH_ATTEMPT_STORAGE_KEY);
      if (storedAttempt) {
        try {
          const attempt = JSON.parse(storedAttempt) as { principal?: unknown; startedAt?: unknown };
          if (
            attempt.principal === recoveryPrincipal &&
            typeof attempt.startedAt === 'number' &&
            attempt.startedAt > Date.now() - VIVA_REAUTH_ATTEMPT_TTL_MS
          ) {
            return Promise.resolve();
          }
        } catch {
          // Replace malformed or legacy attempt state below.
        }
      }
      window.sessionStorage.setItem(
        VIVA_REAUTH_ATTEMPT_STORAGE_KEY,
        JSON.stringify({ principal: recoveryPrincipal, startedAt: Date.now() }),
      );
    } catch {
      // The in-memory latch still prevents duplicate starts in this gateway instance.
    }
    vivaReauthorizationStarted = true;
    const generation = principalGeneration;
    try {
      window.sessionStorage.setItem(
        VIVA_REAUTH_RETURN_PATH_STORAGE_KEY,
        `${window.location.pathname}${window.location.search}${window.location.hash}`,
      );
    } catch {
      // Return-path storage is optional; recovery authorization remains server-owned.
    }
    return client
      .createVivaOAuthRecovery()
      .then((response) => {
        if (generation !== principalGeneration) throw new Error('AUTH_PRINCIPAL_CHANGED');
        if (!response.redirectUrl) throw new Error('Viva OAuth redirect is unavailable');
        if (options.onVivaRecoveryRedirect) options.onVivaRecoveryRedirect(response.redirectUrl);
        else window.location.assign(response.redirectUrl);
      })
      .catch((error: unknown) => {
        if (generation !== principalGeneration || vivaRecoveryPrincipal() !== recoveryPrincipal) {
          throw error;
        }
        vivaReauthorizationStarted = false;
        try {
          window.sessionStorage.removeItem(VIVA_REAUTH_RETURN_PATH_STORAGE_KEY);
          const storedAttempt = window.sessionStorage.getItem(VIVA_REAUTH_ATTEMPT_STORAGE_KEY);
          if (storedAttempt) {
            try {
              const attempt = JSON.parse(storedAttempt) as { principal?: unknown };
              if (attempt.principal === recoveryPrincipal) {
                window.sessionStorage.removeItem(VIVA_REAUTH_ATTEMPT_STORAGE_KEY);
              }
            } catch {
              window.sessionStorage.removeItem(VIVA_REAUTH_ATTEMPT_STORAGE_KEY);
            }
          }
        } catch {
          // A failed recovery must not leave an old route for a later regular login.
        }
        throw error;
      });
  }

  function restoreVivaReauthorizationReturnPath(): void {
    if (typeof window === 'undefined') return;
    try {
      const path = window.sessionStorage.getItem(VIVA_REAUTH_RETURN_PATH_STORAGE_KEY);
      window.sessionStorage.removeItem(VIVA_REAUTH_RETURN_PATH_STORAGE_KEY);
      if (path?.startsWith('/') && !path.startsWith('//'))
        window.history.replaceState({}, '', path);
    } catch {
      // Storage availability must not block a completed OAuth callback.
    }
  }

  function resolvePaymentIntent(
    intent: GiftCertificatePaymentIntent,
  ): GiftCertificatePaymentIntent {
    return {
      ...intent,
      nextAction: {
        ...intent.nextAction,
        url: new URL(intent.nextAction.url, `${clientOptions.baseUrl}/`).toString(),
      },
    };
  }

  async function issueVivaAccessWithBusyRetry(
    generation: number,
    handoffCode?: string,
  ): Promise<{
    readonly accessToken: string;
    readonly expiresAt: string;
    readonly profilePhotoGrant: string;
    readonly profilePhoto?: { readonly avatarUrl: string; readonly syncedAt: string } | null;
  }> {
    const delays = handoffCode ? [] : [150, 450, 900];
    for (let attempt = 0; ; attempt += 1) {
      if (generation !== principalGeneration) throw new Error('AUTH_PRINCIPAL_CHANGED');
      try {
        return await client.issueVivaAccessToken(handoffCode ? { handoffCode } : {});
      } catch (error) {
        if (
          !(error instanceof ApiClientError) ||
          error.code !== 'VIVA_DELEGATION_BUSY' ||
          attempt >= delays.length
        ) {
          throw error;
        }
        const delay = delays[attempt] ?? 0;
        await new Promise((resolve) => setTimeout(resolve, delay));
        if (generation !== principalGeneration) {
          throw new Error('AUTH_PRINCIPAL_CHANGED', { cause: error });
        }
      }
    }
  }

  function applyVivaAccess(handoffCode?: string): Promise<string> {
    if (nativeClient) return Promise.reject(new Error('DIRECT_VIVA_DISABLED'));
    if (!handoffCode && vivaAccessPromise) return vivaAccessPromise;
    const generation = principalGeneration;
    const request = issueVivaAccessWithBusyRetry(generation, handoffCode)
      .then((access) => {
        if (generation !== principalGeneration) throw new Error('AUTH_PRINCIPAL_CHANGED');
        vivaAccessToken = access.accessToken;
        if (vivaProfilePhotoGrant !== access.profilePhotoGrant) {
          vivaProfilePhotoCommandIdempotencyKey = createMessagingCommandId();
          vivaProfilePhotoGrantExpiresAt = Date.now() + PROFILE_PHOTO_GRANT_REUSE_MS;
        }
        vivaProfilePhotoGrant = access.profilePhotoGrant;
        if (access.profilePhoto === null) {
          if (vivaStableProfilePhoto) {
            profilePhotoSyncRetryAfter = 0;
            profilePhotoSyncFailureCount = 0;
            profilePhotoSyncFailureSourceUrl = undefined;
          }
          vivaStableProfilePhoto = undefined;
        } else if (access.profilePhoto) {
          const pathMatch = PROFILE_PHOTO_DELIVERY_PATH_PATTERN.exec(access.profilePhoto.avatarUrl);
          const syncedAt = Date.parse(access.profilePhoto.syncedAt);
          if (pathMatch?.[1] === currentTenantId && Number.isFinite(syncedAt)) {
            const avatarUrl = new URL(
              access.profilePhoto.avatarUrl,
              `${clientOptions.baseUrl}/`,
            ).toString();
            if (
              vivaStableProfilePhoto?.avatarUrl !== avatarUrl ||
              vivaStableProfilePhoto.syncedAt !== syncedAt
            ) {
              profilePhotoSyncRetryAfter = 0;
              profilePhotoSyncFailureCount = 0;
              profilePhotoSyncFailureSourceUrl = undefined;
            }
            vivaStableProfilePhoto = { avatarUrl, syncedAt, confirmedAt: Date.now() };
          }
        }
        vivaAccessExpiresAt = Date.parse(access.expiresAt);
        return access.accessToken;
      })
      .catch((error: unknown) => {
        if (
          !handoffCode &&
          error instanceof ApiClientError &&
          error.code === 'VIVA_REAUTH_REQUIRED'
        ) {
          void startAutomaticVivaReauthorization().catch(() => undefined);
        }
        throw error;
      });
    if (handoffCode) return request;
    const coalesced = request.finally(() => {
      if (vivaAccessPromise === coalesced) vivaAccessPromise = undefined;
    });
    vivaAccessPromise = coalesced;
    return coalesced;
  }

  async function consumeVivaHandoff(): Promise<'recovery' | 'normal' | false> {
    if (typeof window === 'undefined') return false;
    const currentUrl = new URL(window.location.href);
    const fragment = new URLSearchParams(currentUrl.hash.replace(/^#/, ''));
    const handoffCode = fragment.get('viva_handoff');
    if (!handoffCode) return false;
    const vivaRecovery = fragment.get('viva_recovery') === '1';
    try {
      await applyVivaAccess(handoffCode);
      selfProfilePromise = undefined;
      selfProfileExpiresAt = 0;
      routingPlan = undefined;
      routingPlanPromise = undefined;
      return vivaRecovery ? 'recovery' : 'normal';
    } finally {
      fragment.delete('viva_handoff');
      fragment.delete('viva_recovery');
      currentUrl.hash = fragment.toString();
      window.history.replaceState({}, '', currentUrl.toString());
    }
  }

  function normalizeSession(session: ApiAuthenticatedSession): AuthenticatedSession {
    if (
      currentUserId &&
      (currentUserId !== session.context.userId || currentTenantId !== session.context.tenantId)
    ) {
      vivaAccessToken = undefined;
      vivaProfilePhotoGrant = undefined;
      vivaProfilePhotoCommandIdempotencyKey = undefined;
      vivaProfilePhotoGrantExpiresAt = 0;
      vivaStableProfilePhoto = undefined;
      profilePhotoSyncRetryAfter = 0;
      profilePhotoSyncFailureCount = 0;
      profilePhotoSyncFailureSourceUrl = undefined;
      vivaAccessExpiresAt = 0;
      routingPlan = undefined;
      routingPlanPromise = undefined;
      selfProfilePromise = undefined;
      selfProfileExpiresAt = 0;
      nativeProfileObservation = undefined;
      playerProfilePromises.clear();
      subjectLinkStartKeys.clear();
      subjectLinkVerifyKeys.clear();
      botCompletionKeys.clear();
      vivaReauthorizationStarted = false;
      vivaAccessPromise = undefined;
      homeDashboardPromise = undefined;
      upcomingBookingsPromise = undefined;
      homeBasePromise = undefined;
      bookingPreferencesPromise = undefined;
      if (!nativeClient) clearHomeEvents();
      invalidateRecommendations();
      principalGeneration += 1;
    }
    currentUserId = session.context.userId;
    currentTenantId = session.context.tenantId;
    return { context: normalizeContext(session.context, options.tenantKey) };
  }

  function loadRoutingPlan(forceRefresh = false): Promise<ClientRoutingPlan> {
    if (!forceRefresh && routingPlan && Date.parse(routingPlan.expiresAt) > Date.now() + 5_000) {
      return Promise.resolve(routingPlan);
    }
    if (!forceRefresh && routingPlanPromise) return routingPlanPromise;
    const generation = principalGeneration;
    const request = client
      .getClientRoutingPlan()
      .then((result) => {
        if (generation !== principalGeneration) throw new Error('AUTH_PRINCIPAL_CHANGED');
        routingPlan = result;
        return result;
      })
      .finally(() => {
        if (routingPlanPromise === request) routingPlanPromise = undefined;
      });
    routingPlanPromise = request;
    return request;
  }

  async function clientAssistedVivaReadsAvailable(): Promise<boolean> {
    const plan = await loadRoutingPlan().catch(() => undefined);
    return plan?.mode === 'MIXED_END_USER_READS' && Boolean(plan.directViva);
  }

  function handleDirectVivaError(error: unknown, generation: number, userId: string): void {
    if (generation !== principalGeneration || currentUserId !== userId) return;
    if (error instanceof ClientTransportError && error.code === 'DIRECT_VIVA_REAUTH_REQUIRED') {
      vivaAccessToken = undefined;
      vivaProfilePhotoGrant = undefined;
      vivaProfilePhotoCommandIdempotencyKey = undefined;
      vivaProfilePhotoGrantExpiresAt = 0;
      vivaAccessExpiresAt = 0;
      void startAutomaticVivaReauthorization().catch(() => undefined);
    }
  }

  function acceptNativeProfile(
    generation: number,
    userId: string,
  ): (profile: UserProfile) => UserProfile {
    return (profile) => {
      if (generation !== principalGeneration || currentUserId !== userId) {
        throw new Error('AUTH_PRINCIPAL_CHANGED');
      }
      if (profile.userId !== userId) {
        throw new ApiClientError(
          'Account does not match',
          403,
          'NATIVE_ACCOUNT_MISMATCH',
          'native',
        );
      }
      return profile;
    };
  }

  /**
   * ADR 0023 Android exception: the local-slice `GET /profile` cannot observe the provider-owned
   * balance. Missing CUP levels never trigger a Viva read. One bounded device read per
   * principal per interval refreshes the balance through a
   * short-lived server job, and only the canonical PadlHub reread is returned. A missing routing
   * plan, a disabled capability, a provider denial or a bridge failure keeps the local slice, so
   * the profile screen never fails because of this optional step.
   */
  async function observeNativeProfileProviderFields(
    base: UserProfile,
    generation: number,
    userId: string,
  ): Promise<UserProfile> {
    const capability = options.refreshProfileObservation;
    if (!capability) return base;
    if (base.balanceMinor !== undefined) return base;
    const requirePrincipal = (): void => {
      if (generation !== principalGeneration || currentUserId !== userId) {
        throw new Error('AUTH_PRINCIPAL_CHANGED');
      }
    };
    // The reread never starts another refresh, so a stale or absent observation cannot loop.
    const reread = async (): Promise<UserProfile> => {
      let profile: UserProfile;
      try {
        profile = await client.getUserProfile();
      } catch {
        return base;
      }
      return acceptNativeProfile(generation, userId)(profile);
    };
    const currentObservation = (): typeof nativeProfileObservation =>
      nativeProfileObservation &&
      nativeProfileObservation.generation === generation &&
      nativeProfileObservation.userId === userId
        ? nativeProfileObservation
        : undefined;
    const previous = currentObservation();
    if (previous?.pending) {
      // One bridge call per principal: concurrent readers share it and reread the canonical value.
      try {
        await previous.pending;
      } catch {
        return base;
      }
      requirePrincipal();
      return reread();
    }
    if (previous && Date.now() - previous.attemptedAt < NATIVE_PROFILE_OBSERVATION_INTERVAL_MS) {
      return base;
    }
    let plan: ClientRoutingPlan;
    try {
      plan = await loadRoutingPlan();
    } catch {
      return base;
    }
    requirePrincipal();
    const profileOperation = plan.operations.find(
      (operation) => operation.operation === 'profile.read',
    );
    if (profileOperation?.transport !== 'DIRECT_VIVA') return base;
    // Re-check after the plan read: a concurrent profile load may have started the single attempt.
    const latest = currentObservation();
    if (latest?.pending) {
      try {
        await latest.pending;
      } catch {
        return base;
      }
      requirePrincipal();
      return reread();
    }
    if (latest && Date.now() - latest.attemptedAt < NATIVE_PROFILE_OBSERVATION_INTERVAL_MS) {
      return base;
    }
    let pending: Promise<void>;
    try {
      pending = capability();
    } catch {
      return base;
    }
    const attempt: NonNullable<typeof nativeProfileObservation> = {
      generation,
      userId,
      pending,
      attemptedAt: Date.now(),
    };
    nativeProfileObservation = attempt;
    try {
      await pending;
    } catch {
      // A disabled flag, an absent plan or a provider denial keeps the already-loaded local slice.
      return base;
    } finally {
      attempt.attemptedAt = Date.now();
      attempt.pending = undefined;
    }
    requirePrincipal();
    return reread();
  }

  // The direct transport supplies identity only. Keep its provenance in memory,
  // outside the profile DTO and strictly scoped to this gateway instance.
  const directProfiles = new WeakSet<UserProfile>();
  function loadSelfProfile(): Promise<UserProfile> {
    if (!currentUserId) return Promise.reject(new Error('AUTH_REQUIRED'));
    if (nativeClient) {
      const userId = currentUserId;
      const generation = principalGeneration;
      return client
        .getUserProfile()
        .then(acceptNativeProfile(generation, userId))
        .then((profile) => observeNativeProfileProviderFields(profile, generation, userId));
    }
    if (selfProfilePromise && selfProfileExpiresAt > Date.now()) return selfProfilePromise;
    const userId = currentUserId;
    const generation = principalGeneration;
    let directVivaRead = false;
    let directVivaPhotoObservation = { kind: 'UNAVAILABLE' } as ReturnType<
      typeof vivaProfilePhotoObservation
    >;
    let directVivaViewerPhone: string | undefined;
    selfProfileExpiresAt = Number.POSITIVE_INFINITY;
    const prepareDirectProfileObservation = async (): Promise<void> => {
      // Always let loadRoutingPlan decide whether the cached plan is still valid. A old-tab
      // DIRECT_VIVA plan must not outlive a server-side switch to PADLHUB-only reads.
      const plan = await loadRoutingPlan().catch(() => undefined);
      if (!plan) {
        // Preserve the executor's existing plan-failure/fallback behavior below.
        return;
      }
      const profileOperation = plan.operations.find(
        (operation) => operation.operation === 'profile.read',
      );
      if (vivaProfilePhotoGrant && vivaProfilePhotoGrantExpiresAt <= Date.now()) {
        vivaProfilePhotoGrant = undefined;
        vivaProfilePhotoCommandIdempotencyKey = undefined;
        vivaProfilePhotoGrantExpiresAt = 0;
      }
      if (profileOperation?.transport === 'DIRECT_VIVA' && !vivaProfilePhotoGrant) {
        await applyVivaAccess();
      }
      if (generation !== principalGeneration || currentUserId !== userId) {
        throw new Error('AUTH_PRINCIPAL_CHANGED');
      }
    };
    const executeProfileRead = (): Promise<UserProfile> =>
      clientTransport.executeRead({
        request: { operation: 'profile.read' },
        normalizePadlHub: normalizePadlHubUserProfile,
        normalizeViva: (payload) => {
          directVivaRead = true;
          directVivaPhotoObservation =
            routingPlan?.directViva?.providerPhotoSync === false
              ? { kind: 'UNAVAILABLE' }
              : vivaProfilePhotoObservation(payload);
          directVivaViewerPhone = vivaProfileViewerPhone(payload);
          return normalizeVivaUserProfile(payload, userId);
        },
      });
    const clearProfilePhotoGrant = (): void => {
      vivaProfilePhotoGrant = undefined;
      vivaProfilePhotoCommandIdempotencyKey = undefined;
      vivaProfilePhotoGrantExpiresAt = 0;
    };
    /**
     * A media grant authorizes exactly one tombstone or upload command: the server stores at most
     * one command per grant and resolves the replay by `idempotency_key` or `grant_id`. Reusing a
     * delivered grant for a second command — or retrying a command whose response was lost, with
     * different image bytes — is rejected as `PROFILE_PHOTO_IDEMPOTENCY_CONFLICT` and stores no
     * avatar. Release the pair as soon as the command may have reached the server so that the next
     * one always obtains a fresh grant and its own command key.
     */
    const releaseProfilePhotoGrant = (
      grant: string | undefined,
      idempotencyKey: string | undefined,
    ): void => {
      if (
        grant !== undefined &&
        vivaProfilePhotoGrant === grant &&
        vivaProfilePhotoCommandIdempotencyKey === idempotencyKey
      ) {
        clearProfilePhotoGrant();
      }
    };
    const request = (async (): Promise<UserProfile> => {
      try {
        await prepareDirectProfileObservation();
      } catch (error) {
        if (!(error instanceof ApiClientError) || error.code !== 'DIRECT_VIVA_DISABLED') {
          throw error;
        }
        // Another tab loaded a DIRECT_VIVA plan before the server disabled direct reads.
        // Re-read the plan once and retry through the server's PADLHUB API fallback.
        await loadRoutingPlan(true);
        await prepareDirectProfileObservation();
      }
      return executeProfileRead();
    })()
      .then(async (profile) => {
        if (generation !== principalGeneration || currentUserId !== userId) {
          throw new Error('AUTH_PRINCIPAL_CHANGED');
        }
        const applyStablePhoto = (candidate: UserProfile): UserProfile => {
          const stablePhotoIsFresh = Boolean(
            vivaStableProfilePhoto &&
            Number.isFinite(vivaStableProfilePhoto.syncedAt) &&
            Date.now() - vivaStableProfilePhoto.syncedAt < PROFILE_PHOTO_REVALIDATE_MS,
          );
          return directVivaRead &&
            vivaStableProfilePhoto &&
            directVivaPhotoObservation.kind !== 'ABSENT' &&
            (directVivaPhotoObservation.kind === 'PRESENT' ||
              stablePhotoIsFresh ||
              (routingPlan?.directViva?.providerPhotoSync === false &&
                Date.now() - vivaStableProfilePhoto.confirmedAt < PROFILE_PHOTO_GRANT_REUSE_MS))
            ? { ...candidate, avatarUrl: vivaStableProfilePhoto.avatarUrl }
            : candidate;
        };
        if (
          directVivaViewerPhone &&
          routingPlan?.directViva?.providerPhoneSync === true &&
          providerPhoneLinkAttemptedFor !== userId
        ) {
          providerPhoneLinkAttemptedFor = userId;
          const phoneE164 = directVivaViewerPhone;
          void client.linkProviderPhone({ phoneE164 }).catch(() => {
            // A later profile read retries; failing here must never affect the profile itself.
            if (providerPhoneLinkAttemptedFor === userId) providerPhoneLinkAttemptedFor = undefined;
          });
        }
        let resolvedProfile = applyStablePhoto(profile);
        const allowedMediaHosts = routingPlan?.directViva?.allowedMediaHosts;
        if (directVivaRead && directVivaPhotoObservation.kind === 'ABSENT') {
          vivaStableProfilePhoto = undefined;
          if (Date.now() >= profilePhotoSyncRetryAfter) {
            let tombstoneAttempts = 0;
            while (
              directVivaRead &&
              directVivaPhotoObservation.kind === 'ABSENT' &&
              tombstoneAttempts < 2
            ) {
              tombstoneAttempts += 1;
              try {
                if (!vivaProfilePhotoGrant) await applyVivaAccess();
                const grant = vivaProfilePhotoGrant;
                const idempotencyKey = vivaProfilePhotoCommandIdempotencyKey;
                if (!grant || !idempotencyKey) throw new Error('PROFILE_PHOTO_GRANT_UNAVAILABLE');
                await client.removeUserProfilePhoto({ grant, idempotencyKey }).finally(() => {
                  releaseProfilePhotoGrant(grant, idempotencyKey);
                });
                if (generation !== principalGeneration || currentUserId !== userId) {
                  throw new Error('AUTH_PRINCIPAL_CHANGED');
                }
                vivaStableProfilePhoto = undefined;
                profilePhotoSyncRetryAfter = 0;
                profilePhotoSyncFailureCount = 0;
                profilePhotoSyncFailureSourceUrl = undefined;
                break;
              } catch (caught) {
                if (generation !== principalGeneration || currentUserId !== userId) throw caught;
                vivaStableProfilePhoto = undefined;
                if (isStaleProfilePhotoGrant(caught) && tombstoneAttempts === 1) {
                  clearProfilePhotoGrant();
                  try {
                    await applyVivaAccess();
                    directVivaRead = false;
                    directVivaPhotoObservation = { kind: 'UNAVAILABLE' };
                    resolvedProfile = applyStablePhoto(await executeProfileRead());
                    if (generation !== principalGeneration || currentUserId !== userId) {
                      throw new Error('AUTH_PRINCIPAL_CHANGED', { cause: caught });
                    }
                    continue;
                  } catch (freshObservationError) {
                    if (generation !== principalGeneration || currentUserId !== userId) {
                      throw new Error('AUTH_PRINCIPAL_CHANGED', {
                        cause: freshObservationError,
                      });
                    }
                    clearProfilePhotoGrant();
                  }
                } else if (requiresFreshProfilePhotoGrant(caught)) {
                  clearProfilePhotoGrant();
                  profilePhotoSyncFailureCount = 0;
                  profilePhotoSyncRetryAfter = 0;
                  break;
                }
                profilePhotoSyncFailureCount += 1;
                profilePhotoSyncRetryAfter =
                  Date.now() +
                  Math.min(
                    PROFILE_PHOTO_SYNC_RETRY_MAX_MS,
                    SELF_PROFILE_CACHE_TTL_MS * 2 ** (profilePhotoSyncFailureCount - 1),
                  );
                break;
              }
            }
          }
        }
        const directVivaPhotoSourceUrl =
          directVivaPhotoObservation.kind === 'PRESENT'
            ? directVivaPhotoObservation.sourceUrl
            : undefined;
        if (
          directVivaPhotoSourceUrl &&
          profilePhotoSyncFailureSourceUrl !== directVivaPhotoSourceUrl
        ) {
          profilePhotoSyncFailureCount = 0;
          profilePhotoSyncRetryAfter = 0;
          profilePhotoSyncFailureSourceUrl = directVivaPhotoSourceUrl;
        }
        if (
          directVivaRead &&
          directVivaPhotoSourceUrl &&
          allowedMediaHosts?.length &&
          (!vivaStableProfilePhoto ||
            !Number.isFinite(vivaStableProfilePhoto.syncedAt) ||
            Date.now() - vivaStableProfilePhoto.syncedAt >= PROFILE_PHOTO_REVALIDATE_MS) &&
          Date.now() >= profilePhotoSyncRetryAfter
        ) {
          const startedAt = Date.now();
          try {
            if (!vivaProfilePhotoGrant) await applyVivaAccess();
            const grant = vivaProfilePhotoGrant;
            const idempotencyKey = vivaProfilePhotoCommandIdempotencyKey;
            if (!grant || !idempotencyKey) throw new Error('PROFILE_PHOTO_GRANT_UNAVAILABLE');
            const photo = await fetchClientAssistedVivaProfilePhoto({
              sourceUrl: directVivaPhotoSourceUrl,
              allowedHosts: allowedMediaHosts,
              ...(options.fetchImplementation
                ? { fetchImplementation: options.fetchImplementation }
                : {}),
            });
            if (generation !== principalGeneration || currentUserId !== userId) {
              throw new Error('AUTH_PRINCIPAL_CHANGED');
            }
            const synchronized = await client
              .syncUserProfilePhoto({
                ...photo,
                grant,
                idempotencyKey,
              })
              .finally(() => {
                releaseProfilePhotoGrant(grant, idempotencyKey);
              });
            if (generation !== principalGeneration || currentUserId !== userId) {
              throw new Error('AUTH_PRINCIPAL_CHANGED');
            }
            vivaStableProfilePhoto = {
              avatarUrl: synchronized.avatarUrl,
              syncedAt: Date.now(),
              confirmedAt: Date.now(),
            };
            profilePhotoSyncRetryAfter = 0;
            profilePhotoSyncFailureCount = 0;
            resolvedProfile = { ...profile, avatarUrl: synchronized.avatarUrl };
            if (routingPlan) {
              void client
                .recordDirectVivaReadMetric({
                  operation: 'profile.photo.sync',
                  routingRevision: routingPlan.revision,
                  outcome: 'SUCCESS',
                  statusClass: '2xx',
                  durationMs: Date.now() - startedAt,
                })
                .catch(() => undefined);
            }
          } catch (error) {
            if (error instanceof Error && error.message === 'AUTH_PRINCIPAL_CHANGED') throw error;
            if (generation !== principalGeneration || currentUserId !== userId) {
              throw new Error('AUTH_PRINCIPAL_CHANGED', { cause: error });
            }
            if (requiresFreshProfilePhotoGrant(error)) {
              vivaProfilePhotoGrant = undefined;
              vivaProfilePhotoCommandIdempotencyKey = undefined;
              vivaProfilePhotoGrantExpiresAt = 0;
            }
            profilePhotoSyncFailureCount += 1;
            profilePhotoSyncRetryAfter =
              Date.now() +
              Math.min(
                SELF_PROFILE_CACHE_TTL_MS * 2 ** (profilePhotoSyncFailureCount - 1),
                PROFILE_PHOTO_SYNC_RETRY_MAX_MS,
              );
            if (routingPlan) {
              void client
                .recordDirectVivaReadMetric({
                  operation: 'profile.photo.sync',
                  routingRevision: routingPlan.revision,
                  outcome: 'UNAVAILABLE',
                  durationMs: Date.now() - startedAt,
                })
                .catch(() => undefined);
            }
            // Profile identity remains usable when optional media synchronization fails.
          }
        }
        if (selfProfilePromise === request)
          selfProfileExpiresAt = Date.now() + SELF_PROFILE_CACHE_TTL_MS;
        if (directVivaRead) {
          try {
            window.sessionStorage.removeItem(VIVA_REAUTH_ATTEMPT_STORAGE_KEY);
          } catch {
            // A successful direct read is sufficient even when storage is unavailable.
          }
        }
        if (directVivaRead) directProfiles.add(resolvedProfile);
        return resolvedProfile;
      })
      .catch((error: unknown) => {
        if (selfProfilePromise === request) {
          selfProfilePromise = undefined;
          selfProfileExpiresAt = 0;
        }
        handleDirectVivaError(error, generation, userId);
        throw error;
      });
    selfProfilePromise = request;
    return selfProfilePromise;
  }

  const clientTransport = createClientTransportExecutor({
    getRoutingPlan: loadRoutingPlan,
    getVivaAccessToken: () =>
      vivaAccessToken && vivaAccessExpiresAt > Date.now() + 30_000 ? vivaAccessToken : undefined,
    refreshVivaAccessToken: applyVivaAccess,
    executePadlHub: (request) =>
      request.operation === 'profile.read'
        ? client.getUserProfile()
        : Promise.reject(new Error('CLIENT_ASSISTED_READ_HAS_NO_DIRECT_FALLBACK')),
    onMetric: (metric) => {
      void client.recordDirectVivaReadMetric(metric).catch(() => undefined);
    },
    ...(options.fetchImplementation ? { fetchImplementation: options.fetchImplementation } : {}),
  });

  async function executeScheduleCommands(
    job: BookingScreenReadJob,
    commands: readonly BookingScreenScheduleReadCommand[],
    signal?: AbortSignal,
  ): Promise<void> {
    const generation = principalGeneration;
    const userId = currentUserId;
    if (!userId) throw new Error('AUTH_REQUIRED');
    let nextIndex = 0;
    const worker = async (): Promise<void> => {
      while (nextIndex < commands.length) {
        const command = commands[nextIndex];
        nextIndex += 1;
        if (!command) return;
        try {
          if (signal?.aborted || generation !== principalGeneration || userId !== currentUserId)
            return;
          const payload = await clientTransport.executeClientAssistedScheduleRead({
            operation: command.operation,
            date: command.date,
            ...(command.directoryRegion ? { directoryRegion: command.directoryRegion } : {}),
          });
          if (signal?.aborted || generation !== principalGeneration || userId !== currentUserId)
            return;
          await client.submitBookingScreenReadResult(job.jobId, command.commandId, payload);
        } catch (error) {
          if (signal?.aborted) return;
          handleDirectVivaError(error, generation, userId);
          // Completion reports PARTIAL and still returns eligible local games.
        }
      }
    };
    await Promise.all(
      Array.from({ length: Math.max(1, Math.min(job.concurrency, commands.length)) }, () =>
        worker(),
      ),
    );
  }

  async function completeRecommendationJob(
    job: BookingScreenReadJob,
    limit: number,
    phase?: 'HOME_INITIAL' | 'HOME_TOURNAMENTS' | 'FULL',
  ): Promise<BookingRecommendationPage> {
    const completion = await client.completeBookingScreenReadJob(job.jobId, limit, phase);
    if (completion.screen !== 'FOR_ME') throw new Error('BOOKING_SCREEN_READ_JOB_MISMATCH');
    return completion.page;
  }

  async function loadClientAssistedRecommendations(
    input: HomeBookingRecommendationFilters,
  ): Promise<HomeBookingRecommendationPage> {
    const limit = input.limit ?? 6;
    if (input.cursor) return client.listBookingRecommendations(input);
    if (!(await clientAssistedVivaReadsAvailable())) {
      return client.listBookingRecommendations({
        limit,
        ...(input.localDate ? { localDate: input.localDate } : {}),
      });
    }

    const job = input.localDate
      ? await client.startBookingScreenReadJob('FOR_ME', input.localDate)
      : await client.startBookingScreenReadJob('FOR_ME');
    const commands = job.commands.filter(
      (command): command is BookingScreenScheduleReadCommand =>
        command.operation === 'schedule.read',
    );
    await executeScheduleCommands(job, commands);
    if (input.localDate) {
      const completion = await client.completeBookingScreenReadJob(job.jobId, limit, 'FULL');
      if (completion.screen !== 'FOR_ME') throw new Error('BOOKING_SCREEN_READ_JOB_MISMATCH');
      return { ...completion.page, incomplete: completion.state !== 'READY' };
    }
    return completeRecommendationJob(job, limit);
  }

  async function loadClientAssistedTrainingSchedule(): Promise<TrainingSchedulePage> {
    const job = await client.startBookingScreenReadJob('GROUP_TRAININGS');
    const commands = job.commands.filter(
      (command): command is BookingScreenScheduleReadCommand =>
        command.operation === 'schedule.read',
    );
    await executeScheduleCommands(job, commands);
    const completion = await client.completeBookingScreenReadJob(job.jobId, 500);
    if (completion.screen !== 'GROUP_TRAININGS') {
      throw new Error('BOOKING_SCREEN_READ_JOB_MISMATCH');
    }
    return completion.trainings;
  }

  async function loadClientAssistedEventCatalog(
    query: EventCatalogQuery,
    signal?: AbortSignal,
  ): Promise<EventCatalogPage> {
    const generation = principalGeneration;
    const directory =
      query.surface === 'TRAININGS' &&
      options.tenantKey === 'local-padel' &&
      query.localDates.length <= 7;
    if (directory) {
      const plan = await loadRoutingPlan();
      if (
        generation !== principalGeneration ||
        plan.mode !== 'MIXED_END_USER_READS' ||
        !plan.directViva
      )
        throw new Error('TRAINING_CATALOGUE_UNAVAILABLE');
    }
    signal?.throwIfAborted();
    const job = await client.startEventCatalogReadJob(query, directory ? 2 : undefined);
    if (generation !== principalGeneration) throw new Error('AUTH_PRINCIPAL_CHANGED');
    const commands = job.commands.filter(
      (command): command is BookingScreenScheduleReadCommand =>
        command.operation === 'schedule.read',
    );
    if (
      directory &&
      (commands.length !== query.localDates.length * 2 ||
        job.screen !== 'EVENT_CATALOG' ||
        job.commands.length !== commands.length ||
        !Number.isInteger(job.concurrency) ||
        job.concurrency < 1 ||
        job.concurrency > 3 ||
        !(Date.parse(job.expiresAt) > Date.now()) ||
        new Set(commands.map((c) => c.commandId)).size !== commands.length ||
        !query.localDates.every((date) =>
          ['default', 'spb'].every((region) =>
            commands.some((c) => c.date === date && c.directoryRegion === region),
          ),
        ))
    )
      throw new Error('BOOKING_SCREEN_READ_JOB_MISMATCH');
    await executeScheduleCommands(job, commands, signal);
    signal?.throwIfAborted();
    if (generation !== principalGeneration) throw new Error('AUTH_PRINCIPAL_CHANGED');
    const completion = await client.completeBookingScreenReadJob(job.jobId, query.limit);
    if (generation !== principalGeneration) throw new Error('AUTH_PRINCIPAL_CHANGED');
    if (directory && completion.completedCommands === 0)
      throw new Error('TRAINING_CATALOGUE_UNAVAILABLE');
    if (completion.screen !== 'EVENT_CATALOG') {
      throw new Error('BOOKING_SCREEN_READ_JOB_MISMATCH');
    }
    return completion.catalog;
  }

  function bookingReader() {
    const generation = principalGeneration;
    const userId = currentUserId;
    if (!userId) throw new Error('AUTH_REQUIRED');
    return {
      generation,
      userId,
      assertCurrent: () => {
        if (
          generation !== principalGeneration ||
          userId !== currentUserId ||
          tournamentLogoutStarted
        )
          throw new Error('AUTH_PRINCIPAL_CHANGED');
      },
    };
  }

  async function loadClientAssistedUpcomingBookings(): Promise<UserUpcomingBookings> {
    const { generation, userId, assertCurrent } = bookingReader();
    let staleProjection: UserUpcomingBookings | undefined;
    try {
      const current = await client.getUpcomingBookings();
      assertCurrent();
      if (Date.parse(current.staleAt) > Date.now()) return current;
      staleProjection = current;
    } catch {
      // An absent projection is prepared through the client-assisted job below.
    }
    try {
      assertCurrent();
      const job = await client.startBookingScreenReadJob('MY_BOOKINGS');
      assertCurrent();
      const command = job.commands.find((item) => item.operation === 'bookings.read');
      if (!command) throw new Error('BOOKING_SCREEN_READ_COMMAND_MISSING');
      try {
        const payload = await clientTransport.executeClientAssistedUpcomingBookingsRead({
          operation: command.operation,
          detailsOperation: command.detailsOperation,
          page: command.page,
          size: command.size,
        });
        assertCurrent();
        await client.submitBookingScreenReadResult(job.jobId, command.commandId, payload);
      } catch (error) {
        handleDirectVivaError(error, generation, userId);
        // Completion keeps an existing stale projection readable when Viva is unavailable.
      }
      assertCurrent();
      await client.completeBookingScreenReadJob(job.jobId, 50);
      assertCurrent();
      const refreshed = await client.getUpcomingBookings();
      assertCurrent();
      return refreshed;
    } catch (error) {
      assertCurrent();
      if (staleProjection) return staleProjection;
      throw error;
    }
  }

  async function loadClientAssistedActivityHistory(
    input: ActivityHistoryQuery,
  ): Promise<ActivityHistoryPage> {
    const { generation, userId, assertCurrent } = bookingReader();
    let staleProjection: ActivityHistoryPage | undefined;
    if (!input.cursor) {
      try {
        const current = await client.listActivityHistory(input);
        assertCurrent();
        if (current.freshness === 'FRESH') return current;
        staleProjection = current;
      } catch {
        // An uncovered projection must be prepared through the client-assisted job below.
      }
    }
    try {
      assertCurrent();
      const job = await client.startActivityHistoryReadJob(input);
      assertCurrent();
      const command = job.commands.find(
        (item): item is BookingScreenActivityHistoryReadCommand =>
          item.operation === 'bookings.history.read',
      );
      if (command) {
        try {
          const payload = await clientTransport.executeClientAssistedActivityHistoryRead({
            operation: command.operation,
            page: command.page,
            size: command.size,
          });
          assertCurrent();
          await client.submitActivityHistoryReadResult(job.jobId, command.commandId, payload);
        } catch (error) {
          handleDirectVivaError(error, generation, userId);
          // Completion records the missing provider page and keeps stale local data readable.
        }
      }
      assertCurrent();
      await client.completeActivityHistoryReadJob(job.jobId);
    } catch {
      assertCurrent();
      if (staleProjection) return staleProjection;
    }
    assertCurrent();
    const refreshed = await client.listActivityHistory(input);
    assertCurrent();
    return refreshed;
  }

  async function restore(): Promise<AuthenticatedSession | null> {
    if (nativeClient && !options.nativeSessionTransport) return null;
    try {
      const session = normalizeSession(await client.refreshSession());
      if (nativeClient) return session;
      const handoffKind = await consumeVivaHandoff().catch(() => false);
      if (handoffKind === 'recovery') restoreVivaReauthorizationReturnPath();
      else if (handoffKind === 'normal') {
        try {
          window.sessionStorage.removeItem(VIVA_REAUTH_RETURN_PATH_STORAGE_KEY);
        } catch {
          // A regular login must not leave an abandoned recovery route behind.
        }
      }
      return session;
    } catch (error) {
      // The SDK retires only the refresh generation that failed. A stale restore must
      // not clear credentials installed by a newer successful authentication.
      if (isUnauthorized(error)) {
        if (!nativeClient && !client.getAccessToken()) clearHomeEvents();
        return null;
      }
      throw error;
    }
  }

  const messagingCommandTimeoutMs = 15_000;

  async function runMessagingCommandAttempt<TResult>(
    operation: (signal: AbortSignal) => Promise<TResult>,
  ): Promise<TResult> {
    const controller = new AbortController();
    const timeout = globalThis.setTimeout(() => {
      controller.abort(new DOMException('Messaging command timed out', 'TimeoutError'));
    }, messagingCommandTimeoutMs);
    try {
      return await operation(controller.signal);
    } finally {
      globalThis.clearTimeout(timeout);
    }
  }

  function isRetryableMessagingFailure(error: unknown): boolean {
    return (
      error instanceof TypeError ||
      (error instanceof DOMException &&
        (error.name === 'AbortError' || error.name === 'TimeoutError'))
    );
  }

  async function retryMessagingCommand<TResult>(
    operation: (signal: AbortSignal) => Promise<TResult>,
  ): Promise<TResult> {
    const principal = requireQuarterPrincipal();
    const accessToken = client.getAccessToken();
    const current = () => {
      requireQuarterPrincipal(principal);
      if (!accessToken || client.getAccessToken() !== accessToken)
        throw new Error('AUTH_PRINCIPAL_CHANGED');
    };
    const attempt = async () => {
      current();
      try {
        const result = await runMessagingCommandAttempt(operation);
        current();
        return result;
      } catch (error) {
        current();
        throw error;
      }
    };
    try {
      return await attempt();
    } catch (error) {
      if (!isRetryableMessagingFailure(error)) throw error;
      return attempt();
    }
  }

  // React StrictMode may subscribe twice during development. Coalesce only pending
  // exchanges: a settled startup result must not pin an error or an obsolete session.
  let restorePromise: Promise<AuthenticatedSession | null> | undefined;

  return {
    restoreSession() {
      if (!restorePromise) {
        const pending = restore().finally(() => {
          if (restorePromise === pending) restorePromise = undefined;
        });
        restorePromise = pending;
      }
      return restorePromise;
    },

    async requestCode(phoneE164) {
      const challenge = await client.createAuthChallenge({ method: 'phone_otp', phone: phoneE164 });
      return {
        challengeId: challenge.challengeId,
        maskedPhone: maskPhone(phoneE164),
        expiresAt: challenge.expiresAt,
        resendAt: new Date(Date.now() + challenge.resendAfterSeconds * 1_000).toISOString(),
      };
    },

    async verifyCode(input) {
      const quarterAuthenticationOutsideClose = !quarterClosing;
      const tournamentAuthenticationEpoch = tournamentSessionEpoch;
      const tournamentAuthenticationOutsideLogout = tournamentLogoutPending === 0;
      if (!input.acceptance.publicOfferAccepted || !input.acceptance.personalDataPolicyAccepted) {
        throw new Error('Required legal acceptance is missing');
      }
      const session = await client.verifyAuthChallenge(input.challengeId, {
        code: input.code,
        acceptance: {
          publicOfferAccepted: true,
          personalDataPolicyAccepted: true,
        },
      });
      if (!nativeClient) clearHomeEvents();
      const normalized = normalizeSession(session);
      if (
        tournamentAuthenticationOutsideLogout &&
        tournamentAuthenticationEpoch === tournamentSessionEpoch &&
        tournamentLogoutPending === 0
      ) {
        tournamentLogoutStarted = false;
        if (quarterAuthenticationOutsideClose) quarterClosed = false;
      }
      return normalized;
    },

    async startIdentitySubjectLink(phoneE164, purpose) {
      const idempotencyKey = purpose
        ? createMessagingCommandId()
        : (subjectLinkStartKeys.get(phoneE164) ?? createMessagingCommandId());
      if (!purpose) subjectLinkStartKeys.set(phoneE164, idempotencyKey);
      const challenge = await client.createIdentitySubjectLinkChallenge(
        { phone: phoneE164, ...(purpose ? { purpose } : {}) },
        idempotencyKey,
      );
      return {
        challengeId: challenge.challengeId,
        maskedPhone: maskPhone(phoneE164),
        expiresAt: challenge.expiresAt,
        resendAt: new Date(Date.now() + challenge.resendAfterSeconds * 1_000).toISOString(),
      };
    },

    verifyIdentitySubjectLink(input) {
      const idempotencyKey =
        subjectLinkVerifyKeys.get(input.challengeId) ?? createMessagingCommandId();
      subjectLinkVerifyKeys.set(input.challengeId, idempotencyKey);
      return client.verifyIdentitySubjectLinkChallenge(
        input.challengeId,
        {
          code: input.code,
          ...(input.playerPhone ? { purpose: 'PLAYER_ID' as const, phone: input.playerPhone } : {}),
        },
        idempotencyKey,
      );
    },

    async startVivaOAuth(input) {
      if (nativeClient) return nativeUnavailable();
      if (!input.acceptance.publicOfferAccepted || !input.acceptance.personalDataPolicyAccepted) {
        throw new Error('Required legal acceptance is missing');
      }
      const response = await client.createVivaOAuthAuthorization({
        provider: input.provider,
        acceptance: { publicOfferAccepted: true, personalDataPolicyAccepted: true },
      });
      if (!response.redirectUrl) throw new Error('Viva OAuth redirect is unavailable');
      window.location.assign(response.redirectUrl);
    },

    async startYandexOAuth(input) {
      if (nativeClient) return nativeUnavailable();
      if (!input.acceptance.publicOfferAccepted || !input.acceptance.personalDataPolicyAccepted) {
        throw new Error('Required legal acceptance is missing');
      }
      const response = await client.createYandexOAuthAuthorization({
        acceptance: { publicOfferAccepted: true, personalDataPolicyAccepted: true },
      });
      if (!response.redirectUrl) throw new Error('Yandex OAuth redirect is unavailable');
      window.location.assign(response.redirectUrl);
    },

    async startBotAuth(input) {
      if (nativeClient) return nativeUnavailable();
      if (!input.acceptance.publicOfferAccepted || !input.acceptance.personalDataPolicyAccepted) {
        throw new Error('Required legal acceptance is missing');
      }
      const started = await client.createBotAuthAttempt({
        phoneE164: input.phoneE164,
        provider: input.provider,
        acceptance: { publicOfferAccepted: true, personalDataPolicyAccepted: true },
      });
      return {
        attemptId: started.attemptId,
        botUrl: started.botUrl,
        ...(started.maxBotUrl ? { maxBotUrl: started.maxBotUrl } : {}),
        presenceCode: started.presenceCode,
        expiresAt: started.expiresAt,
      };
    },

    getBotAuthAttempt(attemptId) {
      return client.getBotAuthAttempt(attemptId);
    },

    async completeBotAuth(input) {
      const idempotencyKey = botCompletionKeys.get(input.attemptId) ?? createMessagingCommandId();
      botCompletionKeys.set(input.attemptId, idempotencyKey);
      const quarterAuthenticationOutsideClose = !quarterClosing;
      const tournamentAuthenticationEpoch = tournamentSessionEpoch;
      const tournamentAuthenticationOutsideLogout = tournamentLogoutPending === 0;
      const session = await client.completeBotAuthAttempt(
        input.attemptId,
        'returnToken' in input
          ? { returnToken: input.returnToken }
          : { completionCode: input.completionCode },
        idempotencyKey,
      );
      if (!nativeClient) clearHomeEvents();
      const normalized = normalizeSession(session);
      if (
        tournamentAuthenticationOutsideLogout &&
        tournamentAuthenticationEpoch === tournamentSessionEpoch &&
        tournamentLogoutPending === 0
      ) {
        tournamentLogoutStarted = false;
        if (quarterAuthenticationOutsideClose) quarterClosed = false;
      }
      botCompletionKeys.delete(input.attemptId);
      return normalized;
    },

    async cancelBotAuth(attemptId) {
      await client.cancelBotAuthAttempt(attemptId);
      botCompletionKeys.delete(attemptId);
    },

    getVivaAccessToken() {
      return vivaAccessToken && vivaAccessExpiresAt > Date.now() + 30_000
        ? vivaAccessToken
        : undefined;
    },

    async refreshVivaAccessToken() {
      return applyVivaAccess();
    },

    loadCupSupportReplies(before, signal) {
      const query = before
        ? '?' + new URLSearchParams({ beforeAt: before.at, beforeId: before.id }).toString()
        : '';
      return client.request<CupReplyPage>(`/support/cup-replies${query}`, signal ? { signal } : {});
    },

    sendCupSupportMessage(ticketId, body, idempotencyKey) {
      return client.request<{ id: string }>('/support/cup-messages', {
        method: 'POST',
        body: JSON.stringify({ ticketId, body }),
        idempotencyKey,
      });
    },

    async issueCupSupportStagingHandoff(draft) {
      if (options.tenantKey !== 'local-padel' || !currentUserId || !client.getAccessToken()) {
        throw new Error('AUTH_PRINCIPAL_CHANGED');
      }
      const generation = principalGeneration;
      const result = await client.issueCupSupportStagingHandoff(draft);
      if (generation !== principalGeneration) throw new Error('AUTH_PRINCIPAL_CHANGED');
      return result;
    },

    issueRealtimeTicket() {
      return client.issueRealtimeTicket();
    },

    getRoutingPlan(forceRefresh = false) {
      return loadRoutingPlan(forceRefresh);
    },

    async getHomeViewerProfile() {
      const generation = principalGeneration;
      const userId = currentUserId;
      const profile = await client.getUserProfile();
      if (
        generation !== principalGeneration ||
        !userId ||
        currentUserId !== userId ||
        profile.userId !== userId
      )
        throw new Error('AUTH_PRINCIPAL_CHANGED');
      return profile;
    },

    getSelfProfile() {
      return loadSelfProfile();
    },

    getUserProfile(userId) {
      if (userId !== currentUserId) return Promise.reject(new Error('PROFILE_SELF_REQUIRED'));
      return loadSelfProfile();
    },

    async refreshOwnCounters(userId) {
      if (userId !== currentUserId) throw new Error('PROFILE_SELF_REQUIRED');
      const generation = principalGeneration;
      const profile = await client.getUserProfile(AbortSignal.timeout(2500));
      if (
        generation !== principalGeneration ||
        userId !== currentUserId ||
        userId !== profile.userId
      )
        throw new Error('AUTH_PRINCIPAL_CHANGED');
      return profile.counters;
    },

    getPlayerProfile(userId) {
      if (userId === currentUserId) {
        const generation = principalGeneration;
        return loadSelfProfile().then(async (profile) => {
          if (
            generation !== principalGeneration ||
            currentUserId !== userId ||
            profile.userId !== userId
          )
            throw new Error('AUTH_PRINCIPAL_CHANGED');
          const view = buildSelfPlayerProfileView(profile);
          if (!directProfiles.has(profile)) return view;
          // A delegated identity read cannot supply the private LK2 aggregate.
          // Preserve the routed identity wholesale. Only use the independent
          // counters from the authenticated PadlHub profile, never Viva totals.
          const local = await client
            .getUserProfile(AbortSignal.timeout(1500))
            .catch(() => undefined);
          if (generation !== principalGeneration || currentUserId !== userId)
            throw new Error('AUTH_PRINCIPAL_CHANGED');
          return local?.userId === userId && local.counters
            ? { ...view, counters: local.counters }
            : view;
        });
      }
      const cached = playerProfilePromises.get(userId);
      if (cached) return cached;
      const guardedRequest = client.getPlayerProfile(userId).finally(() => {
        if (playerProfilePromises.get(userId) === guardedRequest) {
          playerProfilePromises.delete(userId);
        }
      });
      playerProfilePromises.set(userId, guardedRequest);
      return guardedRequest;
    },

    ...(!nativeClient
      ? {
          profileEditor: {
            getProfileEditor: () => client.getProfileEditor(),
            updateProfileEditor: (input, key) => client.updateProfileEditor(input, key),
            uploadProfileAvatar: (user, file, key) => client.uploadProfileAvatar(user, file, key),
          },
        }
      : {}),
    onboarding: {
      getProfileOnboarding: () => client.getProfileOnboarding(),
      saveProfileOnboarding: (input) =>
        nativeClient
          ? nativeProfileSettings('onboarding', input)
          : client.saveProfileOnboarding(input),
      getOwnLevelAssessment: () => client.getOwnLevelAssessment(),
    },
    getProfilePrivacy() {
      if (nativeClient) return client.getProfilePrivacySettings();
      profilePrivacyPromise ??= client.getProfilePrivacySettings().catch((error: unknown) => {
        profilePrivacyPromise = undefined;
        throw error;
      });
      return profilePrivacyPromise;
    },

    async updateProfilePrivacy(input) {
      const original = nativeClient
        ? { principal: requireQuarterPrincipal(), token: client.getAccessToken() }
        : undefined;
      const settings = nativeClient
        ? await nativeProfileSettings('privacy', input)
        : await client.updateProfilePrivacySettings(input);
      if (original) {
        requireQuarterPrincipal(original.principal);
        if (client.getAccessToken() !== original.token) throw new Error('AUTH_PRINCIPAL_CHANGED');
      }
      profilePrivacyPromise = Promise.resolve(settings);
      return settings;
    },

    getFriendDirectory: (query) => client.getFriendDirectory(query),
    getFriendGames: (id) => client.getFriendGames(id),
    actOnFriend: (input) => client.actOnFriend(input),
    listProfileFriends(limit) {
      return client.listProfileFriends(limit);
    },

    getProfileFriendship(userId) {
      return client.getProfileFriendship(userId);
    },

    removeProfileFriend(userId, expectedCreatedAt) {
      return client.removeProfileFriend(userId, expectedCreatedAt);
    },

    addProfileFriend(userId) {
      return client.addProfileFriend(userId);
    },

    listProfileFriendRequests(limit, direction) {
      return client.listProfileFriendRequests(limit, direction);
    },

    acceptProfileFriendRequest(requestId) {
      return client.acceptProfileFriendRequest(requestId);
    },

    declineProfileFriendRequest(requestId) {
      return client.declineProfileFriendRequest(requestId);
    },

    getBookingPreferences() {
      if (nativeClient) return client.getBookingPreferences();
      bookingPreferencesPromise ??= client.getBookingPreferences().catch((error: unknown) => {
        bookingPreferencesPromise = undefined;
        throw error;
      });
      return bookingPreferencesPromise;
    },

    async updateBookingPreferences(input) {
      const generation = principalGeneration;
      const original = nativeClient
        ? { principal: requireQuarterPrincipal(), token: client.getAccessToken() }
        : undefined;
      const settings = nativeClient
        ? await nativeProfileSettings('preferences', input)
        : await client.updateBookingPreferences(input);
      if (original) {
        requireQuarterPrincipal(original.principal);
        if (client.getAccessToken() !== original.token) throw new Error('AUTH_PRINCIPAL_CHANGED');
      }
      if (generation !== principalGeneration) throw new Error('AUTH_PRINCIPAL_CHANGED');
      if (!nativeClient) clearHomeEvents();
      invalidateRecommendations();
      bookingPreferencesPromise = Promise.resolve(settings);
      return settings;
    },

    getUpcomingBookings() {
      if (nativeClient) return client.getUpcomingBookings();
      if (upcomingBookingsPromise) return upcomingBookingsPromise;
      const request = loadClientAssistedUpcomingBookings().finally(() => {
        if (upcomingBookingsPromise === request) upcomingBookingsPromise = undefined;
      });
      upcomingBookingsPromise = request;
      return request;
    },

    listBookingRecommendations(input = {}) {
      if (nativeClient || input.preview) return client.listBookingRecommendations(input);
      if (input.cursor) return loadClientAssistedRecommendations(input);
      const limit = input.limit ?? 6;
      const cached = bookingRecommendationCache.get(limit);
      if (cached && cached.expiresAt > Date.now()) return Promise.resolve(cached.page);
      const pending = bookingRecommendationPromises.get(limit);
      if (pending) return pending;
      const revision = recommendationRevision;
      const request = loadClientAssistedRecommendations({ ...input, limit })
        .then((page) => {
          requireCurrentRecommendations(revision);
          const staleAt = Date.parse(page.staleAt);
          if (Number.isFinite(staleAt) && staleAt > Date.now()) {
            bookingRecommendationCache.set(limit, {
              page,
              expiresAt: Math.min(staleAt, Date.now() + 60_000),
            });
          }
          return page;
        })
        .finally(() => {
          if (bookingRecommendationPromises.get(limit) === request) {
            bookingRecommendationPromises.delete(limit);
          }
        });
      bookingRecommendationPromises.set(limit, request);
      return request;
    },

    async openHomeEventCache(session, limit) {
      if (nativeClient || !currentTenantId || !currentUserId) return null;
      const revision = recommendationRevision;
      const admitted = () =>
        revision === recommendationRevision &&
        !!client.getAccessToken() &&
        currentUserId === session.context.user.id &&
        currentTenantId === session.context.tenant.id;
      if (!admitted()) return null;
      // A new visit always revalidates the feed. Keep in-flight deduplication for StrictMode.
      homeBookingRecommendationCache.delete(limit);
      return openHomeEvents(
        [clientOptions.baseUrl, options.tenantKey, currentTenantId, currentUserId],
        limit,
        admitted,
      );
    },

    listHomeBookingRecommendations(input = {}) {
      const filters = nativeClient ? input : { ...input, surface: 'HOME' as const };
      if (nativeClient || input.cursor || input.localDate) {
        if (nativeClient && (input.localDate || input.preview)) return nativeUnavailable();
        const generation = recommendationRevision;
        return client.listBookingRecommendations(filters).then((page) => {
          requireCurrentRecommendations(generation);
          return nativeClient ? { ...page, homeComplete: true } : page;
        });
      }
      const limit = input.limit ?? 6;
      const revision = recommendationRevision;
      const phase = input.preview ? 'PREVIEW' : 'INITIAL';
      const promiseKey = `${phase}:${limit}`;
      const cached = homeBookingRecommendationCache.get(limit);
      if (cached && cached.expiresAt > Date.now()) return Promise.resolve(cached.page);
      const pending = homeBookingRecommendationPromises.get(promiseKey);
      if (pending) return pending;
      const request = client
        .listBookingRecommendations(filters)
        .then((result) => {
          requireCurrentRecommendations(revision);
          if (phase === 'PREVIEW') return result;
          const page = { ...result, homeComplete: true };
          // Share a rapid partial response across shell remounts, but never
          // past the first scheduled recovery read.
          const reuseMs = result.incomplete ? 2000 : 60000;
          const staleAt = Date.parse(page.staleAt);
          if (Number.isFinite(staleAt) && staleAt > Date.now()) {
            homeBookingRecommendationCache.set(limit, {
              page,
              expiresAt: Math.min(staleAt, Date.now() + reuseMs),
            });
          }
          return page;
        })
        .finally(() => {
          if (homeBookingRecommendationPromises.get(promiseKey) !== request) return;
          // Suspense can remount Home after the quick response but before the full
          // request settles. Share that preview only for the lifetime of this read.
          if (phase === 'PREVIEW' && homeBookingRecommendationPromises.has(`INITIAL:${limit}`))
            return;
          homeBookingRecommendationPromises.delete(promiseKey);
          if (phase === 'INITIAL') homeBookingRecommendationPromises.delete(`PREVIEW:${limit}`);
        });
      homeBookingRecommendationPromises.set(promiseKey, request);
      return request;
    },

    recordPromotionEngagement(promotionId, kind) {
      return client.recordPromotionEngagement(promotionId, kind);
    },

    listTrainingSchedule() {
      if (nativeClient) return nativeUnavailable();
      if (trainingScheduleCache && trainingScheduleCache.expiresAt > Date.now()) {
        return Promise.resolve(trainingScheduleCache.page);
      }
      if (trainingSchedulePromise) return trainingSchedulePromise;
      const request = loadClientAssistedTrainingSchedule()
        .then((page) => {
          const staleAt = Date.parse(page.staleAt);
          if (Number.isFinite(staleAt) && staleAt > Date.now()) {
            trainingScheduleCache = {
              page,
              expiresAt: Math.min(staleAt, Date.now() + 60_000),
            };
          }
          return page;
        })
        .finally(() => {
          if (trainingSchedulePromise === request) trainingSchedulePromise = undefined;
        });
      trainingSchedulePromise = request;
      return request;
    },

    listEventCatalog(query, signal) {
      if (query.surface === 'TRAININGS') {
        if (
          nativeClient ||
          options.tenantKey !== 'local-padel' ||
          clientOptions.platform !== 'web'
        ) {
          return client.listTrainingCatalogue(query);
        }
        return clientAssistedVivaReadsAvailable().then((available) =>
          available
            ? loadClientAssistedEventCatalog(query, signal)
            : client.listTrainingCatalogue(query),
        );
      }
      if (nativeClient) return nativeUnavailable();
      return loadClientAssistedEventCatalog(query, signal);
    },

    continueEventCatalog(cursor, limit, surface) {
      if (surface === 'TRAININGS') {
        if (
          nativeClient ||
          options.tenantKey !== 'local-padel' ||
          clientOptions.platform !== 'web'
        ) {
          return client.continueTrainingCatalogue(cursor, limit);
        }
        return clientAssistedVivaReadsAvailable().then((available) =>
          available
            ? client.continueEventCatalog(cursor, limit)
            : client.continueTrainingCatalogue(cursor, limit),
        );
      }
      return client.continueEventCatalog(cursor, limit);
    },

    getHomeBase() {
      if (homeBasePromise) return homeBasePromise;
      const generation = principalGeneration;
      const request = client
        .getHomeBase()
        .then((homeBase) => {
          if (nativeClient && generation !== principalGeneration) {
            throw new Error('AUTH_PRINCIPAL_CHANGED');
          }
          if (!currentUserId || homeBase.viewerUserId !== currentUserId) {
            throw new Error('HOME_BASE_VIEWER_MISMATCH');
          }
          return homeBase;
        })
        .finally(() => {
          if (homeBasePromise === request) homeBasePromise = undefined;
        });
      homeBasePromise = request;
      return request;
    },

    getHomeDashboard() {
      if (homeDashboardPromise) return homeDashboardPromise;
      const generation = principalGeneration;
      const userId = currentUserId;
      const tenantId = currentTenantId;
      const request = client
        .getHomeDashboard()
        .then((dashboard) => {
          if (
            generation !== principalGeneration ||
            userId !== currentUserId ||
            tenantId !== currentTenantId
          ) {
            throw new Error('AUTH_PRINCIPAL_CHANGED');
          }
          if (nativeClient && dashboard.profile.userId !== userId) {
            throw new ApiClientError(
              'Account does not match',
              403,
              'NATIVE_ACCOUNT_MISMATCH',
              'native',
            );
          }
          return dashboard;
        })
        .finally(() => {
          if (homeDashboardPromise === request) homeDashboardPromise = undefined;
        });
      homeDashboardPromise = request;
      return request;
    },

    recordGiftCertificateOpening(designId, openingId) {
      return client.recordGiftCertificateOpening(designId, openingId);
    },

    getPublicGiftCertificateCatalog() {
      return client.getPublicGiftCertificateCatalog();
    },

    createPublicGiftCertificateOrder(input, analyticsOpeningId) {
      if (nativeClient) return nativeUnavailable();
      return client.createPublicGiftCertificateOrder(input, analyticsOpeningId);
    },

    async createPublicGiftCertificatePaymentIntent(orderId) {
      if (nativeClient) return nativeUnavailable();
      return resolvePaymentIntent(await client.createPublicGiftCertificatePaymentIntent(orderId));
    },

    getPublicGiftCertificateOrder(orderId) {
      return client.getPublicGiftCertificateOrder(orderId);
    },

    downloadPublicGiftCertificate(orderId) {
      return client.downloadPublicGiftCertificate(orderId);
    },

    createGiftCertificateOrder(input, analyticsOpeningId) {
      if (nativeClient) return nativeUnavailable();
      return client.createGiftCertificateOrder(input, analyticsOpeningId);
    },

    async createGiftCertificatePaymentIntent(orderId) {
      if (nativeClient) return nativeUnavailable();
      return resolvePaymentIntent(await client.createGiftCertificatePaymentIntent(orderId));
    },

    getGiftCertificateOrder(orderId) {
      return client.getGiftCertificateOrder(orderId);
    },

    downloadGiftCertificate(orderId) {
      return client.downloadGiftCertificate(orderId);
    },

    listPublicGames(input = {}) {
      return client.listPublicGames(input);
    },

    listLegacyGameDiscovery() {
      return client.listLegacyGameDiscovery();
    },

    listPublicTournamentSummaries(input) {
      return client.listPublicTournamentSummaries(input);
    },

    getPublicTournamentSummary(summaryId, input) {
      const promiseKey = `${summaryId}:${input.dateFrom}:${input.dateTo}`;
      const pending = publicTournamentSummaryPromises.get(promiseKey);
      if (pending) return pending;
      const request = client.getPublicTournamentSummary(summaryId, input).finally(() => {
        if (publicTournamentSummaryPromises.get(promiseKey) === request) {
          publicTournamentSummaryPromises.delete(promiseKey);
        }
      });
      publicTournamentSummaryPromises.set(promiseKey, request);
      return request;
    },

    getTournamentParticipants(tournamentId) {
      return client.getTournamentParticipants(tournamentId);
    },

    listMyGames(input = {}) {
      return client.listMyGames(input);
    },

    getActivityHistory(input = {}) {
      return nativeClient
        ? client.listActivityHistory(input)
        : loadClientAssistedActivityHistory(input);
    },

    getGame(gameId) {
      return client.getGame(gameId);
    },

    // The advisory capability stays absent until its API owner is deployed and explicitly enabled.
    // Synthetic/local gateways may supply the optional method to preview the panel.

    createGame(input, options) {
      return client.createGame(input, options);
    },

    ...(options.nativeSessionTransport && options.openSubscriptionPayment
      ? {
          monthlyPurchase: {
            monthlyPurchasePrincipal: quarterCreatePrincipal,
            reportPaidDisplay: monthlyDisplayReporter(client, quarterCreatePrincipal),
            getSubscriptionPurchaseCapability: () =>
              monthlyCall(() => client.getSubscriptionPurchaseCapability()),
            quoteSubscriptionPurchase: (offer, key) =>
              monthlyCall(() => client.quoteSubscriptionPurchase(offer, key)),
            purchaseSubscription: (input, key) =>
              monthlyCall(() => client.purchaseSubscription(input, key)),
            getSubscriptionPurchase: (key) =>
              monthlyCall(() => client.getSubscriptionPurchase(key)),
            reconcileSubscriptionPurchase: (id, key) =>
              monthlyCall(() => client.reconcileSubscriptionPurchase(id, key)),
            launchSubscriptionPayment: (id, key) =>
              monthlyCall(() => client.launchSubscriptionPayment(id, key)),
            openSubscriptionPayment: (input) =>
              monthlyCall(() => options.openSubscriptionPayment!(input)),
          } satisfies MonthlyPurchaseGateway,
        }
      : {}),
    quarterCreatePrincipal,
    closeQuarterCreate() {
      quarterClosed = true;
      quarterClosing = true;
      tournamentSessionEpoch += 1;
    },
    async getQuarterCreateLocations() {
      const principal = requireQuarterPrincipal(),
        result = await client.getQuarterCreateLocations();
      requireQuarterPrincipal(principal);
      return result;
    },
    async getQuarterCreateCapability() {
      const principal = requireQuarterPrincipal(),
        result = await client.getQuarterCreateCapability();
      requireQuarterPrincipal(principal);
      return result;
    },
    async createQuarterGame(input, key) {
      const principal = requireQuarterPrincipal(),
        result = await client.createQuarterGame(input, key);
      requireQuarterPrincipal(principal);
      return result;
    },
    async getQuarterCreateOperation(key) {
      const principal = requireQuarterPrincipal(),
        result = await client.getQuarterCreateOperation(key);
      requireQuarterPrincipal(principal);
      return result;
    },
    async reconcileQuarterCreateOperation(id, input, key) {
      const principal = requireQuarterPrincipal(),
        result = await client.reconcileQuarterCreateOperation(id, input, key);
      requireQuarterPrincipal(principal);
      return result;
    },
    createPaidGame(input, idempotencyKey) {
      return client.createPaidGame(input, idempotencyKey);
    },
    getWholeCourtCheckoutOffer() {
      return client.getWholeCourtCheckoutOffer();
    },
    listGameCreateSlots(input) {
      return client.listGameCreateSlots(input);
    },
    getGameCreateScheduleQuote(input) {
      return client.getGameCreateScheduleQuote(input);
    },
    advanceWholeCourtCheckout(operationId, key, mode) {
      return client.advanceWholeCourtCheckout(operationId, key, mode);
    },

    gameCancelPrincipal: quarterCreatePrincipal,
    async cancelGame(gameId, input) {
      const original = requireQuarterPrincipal();
      const id = encodeURIComponent(gameId);
      if (cancellationPrincipals.has(id)) throw new Error('GAME_CANCEL_IN_PROGRESS');
      const token = nativeClient ? client.getAccessToken() : undefined;
      if (nativeClient && !token) throw new Error('AUTH_PRINCIPAL_CHANGED');
      cancellationPrincipals.set(id, { principal: original, token });
      try {
        const result = nativeClient
          ? await client.request<GameCommandResult>(`/games/${id}/cancel`, {
              method: 'POST',
              idempotencyKey: crypto.randomUUID(),
              body: JSON.stringify(input),
              retryOnUnauthorized: false,
              cache: 'no-store',
            })
          : await client.cancelGame(gameId, input);
        requireQuarterPrincipal(original);
        if (nativeClient && client.getAccessToken() !== token)
          throw new Error('AUTH_PRINCIPAL_CHANGED');
        return result;
      } finally {
        cancellationPrincipals.delete(id);
      }
    },

    joinGame(gameId, expectedRevision, invitationId) {
      return client.joinGame(gameId, expectedRevision, invitationId);
    },

    async nativeGameJoin(request) {
      if (!nativeClient || !options.nativeSessionTransport) return nativeUnavailable();
      const principal = requireQuarterPrincipal(),
        token = client.getAccessToken(),
        target = nativeJoinTarget(request),
        identity = JSON.stringify([
          target.method,
          target.path,
          request.key ?? '',
          request.body ?? null,
        ]),
        existing = nativeJoinPrincipals.get(identity);
      if (
        !token ||
        (existing &&
          (existing.principal !== principal ||
            existing.token !== token ||
            target.method === 'POST'))
      )
        throw new Error('AUTH_PRINCIPAL_CHANGED');
      const custody = existing ?? { principal, token, count: 0 };
      custody.count++;
      nativeJoinPrincipals.set(identity, custody);
      try {
        const result = await client.request(target.path, {
          method: target.method,
          ...(request.key ? { idempotencyKey: request.key } : {}),
          ...(request.body !== undefined ? { body: request.body } : {}),
          retryOnUnauthorized: false,
          cache: 'no-store',
        });
        requireQuarterPrincipal(principal);
        if (client.getAccessToken() !== token) throw new Error('AUTH_PRINCIPAL_CHANGED');
        return result;
      } finally {
        custody.count--;
        if (custody.count === 0) nativeJoinPrincipals.delete(identity);
      }
    },
    joinPaidGame(gameId, input, idempotencyKey) {
      return client.joinPaidGame(gameId, input, idempotencyKey);
    },

    getPaidJoinOperation(gameId, idempotencyKey) {
      return client.getPaidJoinOperation(gameId, idempotencyKey);
    },

    leaveGame(gameId, options) {
      if (nativeClient) {
        if (!options?.idempotencyKey) return nativeUnavailable();
        return nativeSelfLeave(gameId, options.idempotencyKey, 'leave');
      }
      return client.leaveGame(gameId, options);
    },
    reconcileManagedLeaveOperation(gameId, key) {
      return nativeClient
        ? nativeSelfLeave(gameId, key, 'reconcile')
        : client.reconcileManagedLeaveOperation(gameId, key);
    },
    tournamentChatPrincipal() {
      return quarterCreatePrincipal();
    },
    async getTournamentChatReadPosition(id) {
      const p = requireQuarterPrincipal();
      const result = await client.getTournamentChatReadPosition(id);
      requireQuarterPrincipal(p);
      return result;
    },
    async advanceTournamentChatRead(id, input) {
      const p = requireQuarterPrincipal();
      const result = await client.advanceTournamentChatRead(id, input, () => {
        requireQuarterPrincipal(p);
      });
      requireQuarterPrincipal(p);
      return result;
    },
    async getTournamentChatReadRequest(id, requestId) {
      const p = requireQuarterPrincipal();
      const result = await client.getTournamentChatReadRequest(id, requestId);
      requireQuarterPrincipal(p);
      return result;
    },
    async sendTournamentChatMessage(id, input) {
      const p = requireQuarterPrincipal();
      const result = await client.sendTournamentChatMessage(id, input, () => {
        requireQuarterPrincipal(p);
      });
      requireQuarterPrincipal(p);
      return result;
    },
    async getTournamentChatRequest(id, requestId) {
      const p = requireQuarterPrincipal();
      const result = await client.getTournamentChatRequest(id, requestId);
      requireQuarterPrincipal(p);
      return result;
    },
    async getTournamentChatHistory(id, limit, cursor) {
      const p = requireQuarterPrincipal();
      const result = await client.getTournamentChatHistory(id, limit, cursor);
      requireQuarterPrincipal(p);
      return result;
    },
    tournamentPrincipal() {
      return (!nativeClient || options.nativeSessionTransport === true) &&
        !tournamentLogoutStarted &&
        currentUserId &&
        currentTenantId
        ? `${currentTenantId}:${currentUserId}:${principalGeneration}:${tournamentSessionEpoch}`
        : null;
    },
    commandTournament(id, input, key) {
      if (nativeClient && !options.nativeSessionTransport) return nativeUnavailable();
      return client.commandTournament(id, input, key);
    },
    retryTournament(id, operation, key) {
      if (nativeClient && !options.nativeSessionTransport) return nativeUnavailable();
      return client.retryTournament(id, operation, key);
    },
    getTournamentRegistration(id, selector) {
      if (nativeClient && !options.nativeSessionTransport) return nativeUnavailable();
      return client.getTournamentRegistration(id, selector);
    },
    registerTraining(trainingId, input, key) {
      return client.registerTraining(trainingId, input, key);
    },
    getTrainingRegistration(trainingId, key) {
      return client.getTrainingRegistration(trainingId, key);
    },
    getManagedLeaveOperation(gameId, key) {
      return nativeClient
        ? nativeSelfLeave(gameId, key, 'status')
        : client.getManagedLeaveOperation(gameId, key);
    },

    joinGameWaitlist(gameId, invitationId) {
      return client.joinGameWaitlist(gameId, invitationId);
    },

    leaveGameWaitlist(gameId) {
      return client.leaveGameWaitlist(gameId);
    },

    submitGameResult(gameId, input) {
      return nativeClient
        ? nativeResultCommand(`/games/${encodeURIComponent(gameId)}/result-submissions`, () =>
            client.submitGameResult(gameId, input),
          )
        : client.submitGameResult(gameId, input);
    },

    confirmGameResult(gameId, submissionId) {
      return nativeClient
        ? nativeResultCommand(
            `/games/${encodeURIComponent(gameId)}/result-submissions/${encodeURIComponent(submissionId)}/confirm`,
            () => client.confirmGameResult(gameId, submissionId),
          )
        : client.confirmGameResult(gameId, submissionId);
    },

    disputeGameResult(gameId, submissionId, input) {
      return nativeClient
        ? nativeResultCommand(
            `/games/${encodeURIComponent(gameId)}/result-submissions/${encodeURIComponent(submissionId)}/dispute`,
            () => client.disputeGameResult(gameId, submissionId, input),
          )
        : client.disputeGameResult(gameId, submissionId, input);
    },

    reconcilePaidJoinOperation(operationId) {
      return client.reconcilePaidJoinOperation(operationId);
    },

    getGameOperation(operationId) {
      return client.getGameOperation(operationId);
    },

    listLocations() {
      if (locationsPromise) return locationsPromise;
      const request = client.listLocations().finally(() => {
        if (locationsPromise === request) locationsPromise = undefined;
      });
      locationsPromise = request;
      return request;
    },

    listGameTestCourts() {
      return client.listGameTestCourts();
    },

    getLocation(locationId) {
      return client.getLocation(locationId);
    },

    listSupportTickets: (filters) => client.listSupportTickets(filters),
    getSupportTicket: (id, before) => client.getSupportTicket(id, before),
    createSupportTicket: (input, key) => client.createSupportTicket(input, key),
    sendSupportTicketMessage: (id, input, key) => client.sendSupportTicketMessage(id, input, key),
    listMyCommunities(cursor, limit = 20) {
      if (cursor) return client.listMyCommunities({ limit, cursor });
      const pending = communityMembershipPagePromises.get(limit);
      if (pending) return pending;
      const request = client.listMyCommunities({ limit }).finally(() => {
        if (communityMembershipPagePromises.get(limit) === request) {
          communityMembershipPagePromises.delete(limit);
        }
      });
      communityMembershipPagePromises.set(limit, request);
      return request;
    },

    getCommunityReadExperienceDetail(communityId) {
      return client.getCommunityReadExperienceDetail(communityId);
    },

    listCommunityReadExperienceFeed(communityId, cursor) {
      return client.listCommunityReadExperienceFeed(communityId, {
        limit: 20,
        ...(cursor ? { cursor } : {}),
      });
    },

    discoverCommunities(query, cursor, limit = 20) {
      return client.discoverCommunities({
        limit,
        ...(query ? { query } : {}),
        ...(cursor ? { cursor } : {}),
      });
    },

    getCommunityDetail(communityId) {
      return client.getCommunityDetail(communityId);
    },

    getMyCommunityMembershipState(communityId) {
      return client.getMyCommunityMembershipState(communityId);
    },

    joinOrRequestCommunityMembership(communityId, expectedMembershipRevision) {
      return client.joinOrRequestCommunityMembership(communityId, {
        expectedMembershipRevision,
      });
    },

    cancelMyCommunityJoinRequest(
      communityId,
      requestId,
      expectedMembershipRevision,
      expectedRequestRevision,
    ) {
      return client.cancelMyCommunityJoinRequest(communityId, requestId, {
        expectedMembershipRevision,
        expectedRequestRevision,
      });
    },

    leaveCommunity(communityId, expectedMembershipRevision) {
      return client.leaveCommunity(communityId, { expectedMembershipRevision });
    },

    listCommunityFeed(communityId, cursor) {
      return client.listCommunityFeed(communityId, {
        limit: 20,
        ...(cursor ? { cursor } : {}),
      });
    },

    async listStationStreamSummaries(ids) {
      const principal = stationMessagePrincipal();
      const result = await client.listStationStreamSummaries(ids, true).catch((error: unknown) => {
        if (
          principal === stationMessagePrincipal() &&
          error instanceof ApiClientError &&
          error.status === 400 &&
          error.code === 'STATION_STREAM_REQUEST_INVALID'
        )
          return client.listStationStreamSummaries(ids);
        throw error;
      });
      if (principal !== stationMessagePrincipal()) throw new Error('AUTH_PRINCIPAL_CHANGED');
      return result;
    },
    async getStationCommunityStream(id, cursor) {
      const principal = stationMessagePrincipal();
      const result = await client.getStationCommunityStream(id, {
        limit: 50,
        ...(cursor ? { cursor } : {}),
      });
      if (principal !== stationMessagePrincipal()) throw new Error('AUTH_PRINCIPAL_CHANGED');
      return result;
    },
    async requestStationCommunityRead(id, input) {
      const principal = stationMessagePrincipal();
      const result = await client.requestStationCommunityRead(id, input);
      if (principal !== stationMessagePrincipal()) throw new Error('AUTH_PRINCIPAL_CHANGED');
      return result;
    },
    async getStationCommunityReadRequest(id, requestId) {
      const principal = stationMessagePrincipal();
      const result = await client.getStationCommunityReadRequest(id, requestId);
      if (principal !== stationMessagePrincipal()) throw new Error('AUTH_PRINCIPAL_CHANGED');
      return result;
    },
    stationMessagePrincipal: () => quarterCreatePrincipal(),
    async sendStationCommunityMessage(communityId, input) {
      const principal = stationMessagePrincipal();
      const receipt = await client.sendStationCommunityMessage(communityId, input);
      if (principal !== stationMessagePrincipal()) throw new Error('AUTH_PRINCIPAL_CHANGED');
      return receipt;
    },
    async getStationCommunityMessageRequest(communityId, requestId) {
      const principal = stationMessagePrincipal();
      const receipt = await client.getStationCommunityMessageRequest(communityId, requestId);
      if (principal !== stationMessagePrincipal()) throw new Error('AUTH_PRINCIPAL_CHANGED');
      return receipt;
    },
    listCommunityReadExperienceChat(communityId, cursor) {
      return client.listCommunityReadExperienceChat(communityId, {
        limit: 50,
        ...(cursor ? { cursor } : {}),
      });
    },

    recoverCommunityEvents(communityId, input) {
      return client.recoverCommunityEvents(communityId, input);
    },

    createCommunityPost(communityId, input) {
      return client.createCommunityPost(communityId, input);
    },

    issueCommunityMediaUpload(communityId, input) {
      if (nativeClient) return nativeUnavailable();
      return client.issueCommunityMediaUpload(communityId, input);
    },

    finalizeCommunityMediaUpload(communityId, mediaId, expectedRevision) {
      if (nativeClient) return nativeUnavailable();
      return client.finalizeCommunityMediaUpload(communityId, mediaId, { expectedRevision });
    },

    getCommunityMediaStatus(communityId, mediaId) {
      if (nativeClient) return nativeUnavailable();
      return client.getCommunityMediaStatus(communityId, mediaId);
    },

    downloadCommunityMediaVariant(communityId, mediaId, variant) {
      if (nativeClient) return nativeUnavailable();
      return client.downloadCommunityMediaVariant(communityId, mediaId, variant);
    },

    previewCommunityDirectInvite(token) {
      return client.previewCommunityDirectInvite({ token });
    },

    redeemCommunityDirectInvite(token, expectedInviteRevision, expectedMembershipRevision) {
      return client.redeemCommunityDirectInvite({
        token,
        expectedInviteRevision,
        expectedMembershipRevision,
      });
    },

    listCommunityDirectInvites(communityId, cursor) {
      return client.listCommunityDirectInvites(communityId, {
        limit: 20,
        ...(cursor ? { cursor } : {}),
      });
    },

    getCommunityReadExperienceRating(communityId, period = '30d', tab = 'overall') {
      return client.getCommunityReadExperienceRating(communityId, { period, tab });
    },

    createCommunityDirectInvite(communityId, expectedIssuerMembershipRevision) {
      return client.createCommunityDirectInvite(communityId, {
        expectedIssuerMembershipRevision,
      });
    },

    revokeCommunityDirectInvite(inviteId, expectedInviteRevision) {
      return client.revokeCommunityDirectInvite(inviteId, { expectedInviteRevision });
    },

    getProfileLevelChanges(cursor) {
      return client.getProfileLevelChanges(cursor);
    },

    getOwnPlayerLevel(sportCode) {
      return client.getOwnPlayerLevel(sportCode);
    },

    listConversations() {
      return client.request<ConversationPage>('/conversations?limit=50');
    },

    listStationSupportStations() {
      return client
        .request<{ readonly items: readonly StationSupportStation[] }>('/support/stations')
        .then((page) => page.items);
    },

    listStationSupportDialogs() {
      return client
        .request<{ readonly items: readonly StationSupportDialog[] }>('/support/dialogs')
        .then((page) => page.items);
    },

    listStationSupportMessages(dialogId: string, before?: string) {
      const suffix = before ? `?before=${encodeURIComponent(before)}` : '';
      return client
        .request<{
          readonly items: readonly StationSupportMessage[];
          readonly hasMore?: boolean;
          readonly nextBefore?: string;
        }>(`/support/dialogs/${encodeURIComponent(dialogId)}/messages${suffix}`)
        .then((page) => ({
          items: page.items,
          hasMore: page.hasMore ?? false,
          ...(page.nextBefore ? { nextBefore: page.nextBefore } : {}),
        }));
    },

    sendStationSupportMessage(command: StationSupportSendCommand) {
      const payload: Record<string, unknown> = { text: command.text };
      if (command.stationId) payload.stationId = command.stationId;
      if (command.dialogId) payload.dialogId = command.dialogId;
      if (command.attachmentIds && command.attachmentIds.length > 0) {
        payload.attachmentIds = [...command.attachmentIds];
      }
      return retryMessagingCommand((signal) =>
        client.request<StationSupportSendResult>('/support/messages', {
          method: 'POST',
          idempotencyKey: command.clientMessageId,
          body: JSON.stringify(payload),
          retryOnUnauthorized: false,
          signal,
        }),
      );
    },

    uploadStationSupportAttachment(input) {
      return client.uploadStationSupportAttachment(input);
    },

    loadStationSupportAttachment(attachmentId) {
      return client.downloadStationSupportAttachment(attachmentId);
    },

    createRealtimeTicket() {
      return client.issueMessagingRealtimeTicket();
    },

    createDirectConversation(otherUserId, idempotencyKey) {
      return retryMessagingCommand((signal) =>
        client.request<CreateDirectConversationResult>('/conversations/direct', {
          method: 'POST',
          idempotencyKey,
          body: JSON.stringify({ otherUserId }),
          retryOnUnauthorized: false,
          signal,
        }),
      );
    },

    getOrCreateGameConversation(gameId) {
      const idempotencyKey = createMessagingCommandId();
      return retryMessagingCommand((signal) =>
        client.request<GetOrCreateGameConversationResult>('/conversations/game', {
          method: 'POST',
          idempotencyKey,
          body: JSON.stringify({ gameId }),
          retryOnUnauthorized: false,
          signal,
        }),
      );
    },

    listConversationMessages(conversationId, afterSequence = 0) {
      const query = new URLSearchParams({
        afterSequence: String(afterSequence),
        limit: '100',
      });
      return client.request<ConversationMessagePage>(
        `/conversations/${encodeURIComponent(conversationId)}/messages?${query.toString()}`,
      );
    },

    sendConversationMessage(conversationId, command) {
      const payload: Record<string, unknown> = {
        clientMessageId: command.clientMessageId,
        body: command.body,
      };
      if (command.attachmentIds && command.attachmentIds.length > 0) {
        payload.attachmentIds = command.attachmentIds;
      }
      return retryMessagingCommand((signal) =>
        client.request<SendConversationMessageResult>(
          `/conversations/${encodeURIComponent(conversationId)}/messages`,
          {
            method: 'POST',
            idempotencyKey: command.clientMessageId,
            body: JSON.stringify(payload),
            retryOnUnauthorized: false,
            signal,
          },
        ),
      );
    },

    issueConversationMediaUpload(conversationId, input, idempotencyKey) {
      return retryMessagingCommand((signal) =>
        client.request<MessagingMediaUploadResult>(
          `/conversations/${encodeURIComponent(conversationId)}/media/uploads`,
          {
            method: 'POST',
            idempotencyKey,
            body: JSON.stringify(input),
            retryOnUnauthorized: false,
            signal,
          },
        ),
      );
    },

    finalizeConversationMediaUpload(conversationId, mediaId, declaredByteSize, idempotencyKey) {
      return retryMessagingCommand((signal) =>
        client.request<MessagingMediaAsset>(
          `/conversations/${encodeURIComponent(conversationId)}/media/${encodeURIComponent(mediaId)}/finalize`,
          {
            method: 'POST',
            idempotencyKey,
            body: JSON.stringify({ declaredByteSize }),
            retryOnUnauthorized: false,
            signal,
          },
        ),
      );
    },

    getConversationMedia(conversationId, mediaId) {
      return client.request<MessagingMediaAsset>(
        `/conversations/${encodeURIComponent(conversationId)}/media/${encodeURIComponent(mediaId)}`,
      );
    },

    loadConversationMedia(conversationId, mediaId) {
      return client.downloadConversationMedia(conversationId, mediaId);
    },

    async uploadConversationMediaBytes(conversationId, mediaId, bytes, idempotencyKey, signal) {
      if (!nativeClient) return nativeUnavailable();
      await retryMessagingCommand((attemptSignal) =>
        client.uploadConversationMediaBytes(
          conversationId,
          mediaId,
          bytes,
          idempotencyKey,
          signal ? AbortSignal.any([signal, attemptSignal]) : attemptSignal,
        ),
      );
    },

    markConversationRead(conversationId, throughSequence, idempotencyKey) {
      return retryMessagingCommand((signal) =>
        client.request<ConversationReadCursorResult>(
          `/conversations/${encodeURIComponent(conversationId)}/read-cursor`,
          {
            method: 'PUT',
            idempotencyKey,
            body: JSON.stringify({ throughSequence }),
            retryOnUnauthorized: false,
            signal,
          },
        ),
      );
    },

    setConversationNotificationPolicy(conversationId, update, idempotencyKey) {
      return retryMessagingCommand((signal) =>
        client.request<ConversationNotificationPolicyResult>(
          `/conversations/${encodeURIComponent(conversationId)}/notification-policy`,
          {
            method: 'PUT',
            idempotencyKey,
            body: JSON.stringify(update),
            retryOnUnauthorized: false,
            signal,
          },
        ),
      );
    },

    listNotifications() {
      if (notificationsCache && notificationsCache.expiresAt > Date.now()) {
        return Promise.resolve(notificationsCache.page);
      }
      if (notificationsPromise) return notificationsPromise;
      const revision = notificationsCacheRevision;
      const request = client
        .listNotifications({ limit: 50 })
        .then((page) => {
          if (notificationsCacheRevision === revision) {
            notificationsCache = {
              page,
              expiresAt: Date.now() + NOTIFICATION_CACHE_TTL_MS,
            };
          }
          return page;
        })
        .finally(() => {
          if (notificationsPromise === request) notificationsPromise = undefined;
        });
      notificationsPromise = request;
      return request;
    },

    async markNotificationsRead(throughId) {
      await client.markNotificationsRead(throughId);
      notificationsCacheRevision += 1;
      notificationsCache = undefined;
      notificationsPromise = undefined;
    },

    getBotNotifications: () => client.getBotNotifications(),
    updateBotNotifications: (input) => client.updateBotNotifications(input),
    getNotificationPreferences() {
      return client.getNotificationPreferences();
    },

    updateNotificationPreferences(input) {
      return client.updateNotificationPreferences(input);
    },

    getWebPushConfiguration() {
      if (nativeClient) return Promise.resolve({ enabled: false });
      return client.getWebPushConfiguration();
    },

    getAndroidPushConfiguration() {
      if (!nativeClient) return nativeUnavailable();
      return client.getAndroidPushConfiguration();
    },
    registerAndroidPushEndpoint(input, idempotencyKey) {
      if (!nativeClient) return nativeUnavailable();
      return client.registerAndroidPushEndpoint(input, idempotencyKey);
    },
    revokeAndroidPushEndpoint(installationId, idempotencyKey) {
      if (!nativeClient) return nativeUnavailable();
      return client.revokeAndroidPushEndpoint(installationId, idempotencyKey);
    },

    registerWebPushEndpoint(input) {
      if (nativeClient) return nativeUnavailable();
      return client.registerWebPushEndpoint(input);
    },

    revokeWebPushEndpoint(installationId) {
      if (nativeClient) return nativeUnavailable();
      return client.revokeWebPushEndpoint(installationId);
    },

    async logout() {
      if (!nativeClient) clearHomeEvents();
      tournamentLogoutStarted = true;
      tournamentSessionEpoch += 1;
      tournamentLogoutPending += 1;
      try {
        if (nativeClient) {
          // Invalidate account reads before waiting for native revocation/recovery.
          principalGeneration += 1;
          currentUserId = undefined;
          currentTenantId = undefined;
          client.clearAccessToken();
          if (options.nativeSessionTransport) await client.revokeSession();
        } else await client.revokeSession();
      } finally {
        tournamentLogoutPending -= 1;
        if (tournamentLogoutPending === 0) quarterClosing = false;
      }
      vivaAccessToken = undefined;
      vivaProfilePhotoGrant = undefined;
      vivaProfilePhotoCommandIdempotencyKey = undefined;
      vivaProfilePhotoGrantExpiresAt = 0;
      vivaStableProfilePhoto = undefined;
      profilePhotoSyncRetryAfter = 0;
      profilePhotoSyncFailureCount = 0;
      profilePhotoSyncFailureSourceUrl = undefined;
      vivaAccessExpiresAt = 0;
      homeBasePromise = undefined;
      homeDashboardPromise = undefined;
      locationsPromise = undefined;
      communityMembershipPagePromises.clear();
      routingPlan = undefined;
      routingPlanPromise = undefined;
      selfProfilePromise = undefined;
      selfProfileExpiresAt = 0;
      nativeProfileObservation = undefined;
      currentUserId = undefined;
      currentTenantId = undefined;
      vivaReauthorizationStarted = false;
      vivaAccessPromise = undefined;
      if (!nativeClient) principalGeneration += 1;
      try {
        window.sessionStorage.removeItem(VIVA_REAUTH_RETURN_PATH_STORAGE_KEY);
        window.sessionStorage.removeItem(VIVA_REAUTH_ATTEMPT_STORAGE_KEY);
      } catch {
        // Logout remains valid when browser storage is unavailable.
      }
      playerProfilePromises.clear();
      profilePrivacyPromise = undefined;
      bookingPreferencesPromise = undefined;
      upcomingBookingsPromise = undefined;
      invalidateRecommendations();
      trainingSchedulePromise = undefined;
      trainingScheduleCache = undefined;
      notificationsCacheRevision += 1;
      notificationsPromise = undefined;
      notificationsCache = undefined;
    },
  };
}
