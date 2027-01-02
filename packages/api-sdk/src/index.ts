import type {
  SubscriptionPurchaseConsent,
  SubscriptionPurchaseQuote,
  SubscriptionPurchaseResult,
  SubscriptionPaymentLaunch,
} from '@phub/api-contracts';
export type {
  SubscriptionPurchaseConsent,
  SubscriptionPurchaseQuote,
  SubscriptionPurchaseResult,
  SubscriptionPaymentLaunch,
} from '@phub/api-contracts';
import {
  TournamentChatError,
  parseTournamentChatReadRequest,
  parseTournamentChatReadPosition,
  parseTournamentChatReadReceipt,
  tournamentChatReadHash,
  type TournamentChatReadPosition,
  type TournamentChatReadRequest,
  type TournamentChatReadReceipt,
  parseTournamentChatRequest,
  parseTournamentChatReceipt,
  parseTournamentChatPage,
  tournamentChatRequestHash,
  type TournamentChatRequest,
  type TournamentChatReceipt,
  type TournamentChatPage,
} from './tournament-chat.js';
export * from './tournament-chat.js';
import {
  parseStationReadReceipt,
  parseStationStreamPage,
  parseStationStreamSummaries,
  validateStationReadRequest,
} from './station-stream.js';
import type {
  StationStreamPage,
  StationStreamSummaries,
  StationReadRequest,
  StationReadReceipt,
} from './station-stream.js';
export * from './station-stream.js';
import { parseStationMessageReceipt } from './station-message.js';
export { parseStationMessageReceipt } from './station-message.js';
export type StationMessageRequest = components['schemas']['StationMessageRequest'];
export type StationMessageReceipt = components['schemas']['StationMessageReceipt'];
import type { QuarterCreateInput, QuarterCreateResult } from '@phub/api-contracts';
import type {
  TournamentLocalInput,
  TournamentLocalResult,
  TournamentLocalStatus,
} from '@phub/api-contracts';
import type { TrainingRegistrationResult } from '@phub/api-contracts';
export type { TrainingRegistrationResult } from '@phub/api-contracts';
import type { components, PublicApiComponents, UserApiV2Components } from '@phub/api-contracts';

export type AuthChallengeRequest = components['schemas']['AuthChallengeRequest'];
export type AuthChallenge = components['schemas']['AuthChallenge'];
export type VerifyAuthChallengeRequest = components['schemas']['VerifyAuthChallengeRequest'];
export type BotAuthAttemptStartRequest = components['schemas']['BotAuthAttemptStartRequest'];
export type BotAuthAttemptStart = components['schemas']['BotAuthAttemptStart'];
export type BotAuthAttemptStatus = components['schemas']['BotAuthAttemptStatus'];
export type BotAuthAttemptCompleteRequest = components['schemas']['BotAuthAttemptCompleteRequest'];
export type IdentitySubjectLinkChallengeRequest =
  components['schemas']['IdentitySubjectLinkChallengeRequest'];
export type IdentitySubjectLinkVerifyRequest =
  components['schemas']['IdentitySubjectLinkVerifyRequest'];
export type IdentitySubjectLinkResult = components['schemas']['IdentitySubjectLinkResult'];
export type PasswordLoginRequest = components['schemas']['PasswordLoginRequest'];
export type AuthenticatedSession = components['schemas']['AuthenticatedSession'];
export type AuthenticatedUser = components['schemas']['AuthenticatedUser'];
export type UserContext = components['schemas']['UserContext'];
export interface SupportTicketMessage {
  readonly id: string;
  readonly body: string;
  readonly authorRole: 'USER' | 'AGENT' | 'SYSTEM';
  readonly internal: boolean;
  readonly createdAt: string;
}
export interface SupportTicketEvent {
  readonly id: string;
  readonly kind: string;
  readonly createdAt: string;
  readonly description?: string;
}
export interface SupportTicketSummary {
  readonly closedAt?: string | null;
  readonly conversationPurgedAt?: string | null;
  readonly id: string;
  readonly subject: string;
  readonly category: 'TECHNICAL' | 'ACCOUNT' | 'BOOKING' | 'BILLING' | 'OTHER';
  readonly status: 'OPEN' | 'IN_PROGRESS' | 'WAITING_USER' | 'RESOLVED' | 'CLOSED';
  readonly priority: 'LOW' | 'NORMAL' | 'HIGH' | 'URGENT';
  readonly assignedTo: string | null;
  readonly tags: readonly string[];
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly resolvedAt: string | null;
  readonly autoCloseAt: string | null;
  readonly version: number;
}
export interface SupportTicket extends SupportTicketSummary {
  readonly messages: readonly SupportTicketMessage[];
  readonly history: readonly SupportTicketEvent[];
  readonly nextMessageCursor?: string;
}
export interface SupportTicketPage {
  readonly items: readonly SupportTicketSummary[];
  readonly nextCursor?: string;
}
export type BookedOperationReadOutcome = components['schemas']['BookedOperationReadOutcome'];
export type BookedOperationAdmissionRequest =
  components['schemas']['BookedOperationAdmissionRequest'];
export type UserRuntimeCapabilities = components['schemas']['UserRuntimeCapabilities'];
export type RealtimeTicket = components['schemas']['RealtimeTicket'];
export type HomeDashboard = components['schemas']['HomeDashboard'];
export type HomeBase = components['schemas']['HomeBase'];
export type LocationList = components['schemas']['LocationList'];
export type GameJoinConditions = components['schemas']['GameJoinConditions'];
export type GameCreateScheduleSlot = components['schemas']['GameCreateScheduleSlot'];
export type GameCreateScheduleQuote = components['schemas']['GameCreateScheduleQuote'];
export interface GameCreateScheduleSelection {
  readonly stationId: string;
  readonly day: string;
  readonly durationMinutes: 60 | 90 | 120;
  readonly signal?: AbortSignal;
}
export type JoinableSubscriptions = components['schemas']['JoinableSubscriptions'];
export type GameTestCourtList = components['schemas']['GameTestCourtList'];
export type LocationDetail = components['schemas']['LocationDetail'];
export type CommunityMembershipPage = components['schemas']['CommunityMembershipPage'];
export type CommunityReadExperienceDetail = components['schemas']['CommunityReadExperienceDetail'];
export type CommunityReadExperienceFeedPage =
  components['schemas']['CommunityReadExperienceFeedPage'];
export type CommunityReadExperienceChatPage =
  components['schemas']['CommunityReadExperienceChatPage'];
export type CommunityReadExperienceRating = components['schemas']['CommunityReadExperienceRating'];
export type CommunityCreateRequest = components['schemas']['CommunityCreateRequest'];
export type CommunityCreatedState = components['schemas']['CommunityCreatedState'];
export type CommunityDiscoveryPage = components['schemas']['CommunityDiscoveryPage'];
export type CommunityDiscoveryItem = components['schemas']['CommunityDiscoveryItem'];
export type CommunityDetailView = components['schemas']['CommunityDetailView'];
export type CommunityJoinAction = components['schemas']['CommunityJoinAction'];
export type CommunityJoinRequestState = components['schemas']['CommunityJoinRequestState'];
export type CommunityOwnMembershipState = components['schemas']['CommunityOwnMembershipState'];
export type CommunityMembershipRevisionRequest =
  components['schemas']['CommunityMembershipRevisionRequest'];
export type CommunityJoinRequestCancelRequest =
  components['schemas']['CommunityJoinRequestCancelRequest'];
export type CommunityDirectInviteCreateRequest =
  components['schemas']['CommunityDirectInviteCreateRequest'];
export type CommunityDirectInviteTokenRequest =
  components['schemas']['CommunityDirectInviteTokenRequest'];
export type CommunityDirectInviteRedeemRequest =
  components['schemas']['CommunityDirectInviteRedeemRequest'];
export type CommunityDirectInviteRevokeRequest =
  components['schemas']['CommunityDirectInviteRevokeRequest'];
export type CommunityDirectInviteCreated = components['schemas']['CommunityDirectInviteCreated'];
export type CommunityDirectInviteState = components['schemas']['CommunityDirectInviteState'];
export type CommunityDirectInvitePage = components['schemas']['CommunityDirectInvitePage'];
export type CommunityDirectInvitePreview = components['schemas']['CommunityDirectInvitePreview'];
export type CommunityMembershipPinRequest = components['schemas']['CommunityMembershipPinRequest'];
export type CommunityMembershipPinState = components['schemas']['CommunityMembershipPinState'];
export type CommunityOwnershipTransferRequest =
  components['schemas']['CommunityOwnershipTransferRequest'];
export type CommunityOwnershipTransferState =
  components['schemas']['CommunityOwnershipTransferState'];
export type CommunityPost = components['schemas']['CommunityPost'];
export type CommunityFeedPage = components['schemas']['CommunityFeedPage'];
export type CommunityRealtimeEvent = components['schemas']['CommunityRealtimeEvent'];
export type CommunityRealtimeEventPage = components['schemas']['CommunityRealtimeEventPage'];
export type CommunityPostCreateRequest = components['schemas']['CommunityPostCreateRequest'];
export type CommunityPostEditRequest = components['schemas']['CommunityPostEditRequest'];
export type CommunityContentRevisionRequest =
  components['schemas']['CommunityContentRevisionRequest'];
export type CommunityComment = components['schemas']['CommunityComment'];
export type CommunityCommentPage = components['schemas']['CommunityCommentPage'];
export type CommunityCommentCreateRequest = components['schemas']['CommunityCommentCreateRequest'];
export type CommunityCommentEditRequest = components['schemas']['CommunityCommentEditRequest'];
export type CommunityReactionRequest = components['schemas']['CommunityReactionRequest'];
export type CommunityReactionState = components['schemas']['CommunityReactionState'];
export type CommunityMediaContentType = components['schemas']['CommunityMediaContentType'];
export type CommunityMediaState = components['schemas']['CommunityMediaState'];
export type CommunityMediaVariantName = components['schemas']['CommunityMediaVariantName'];
export type CommunityMediaVariant = components['schemas']['CommunityMediaVariant'];
export type CommunityPostMedia = components['schemas']['CommunityPostMedia'];
export type CommunityMediaUploadIssueRequest =
  components['schemas']['CommunityMediaUploadIssueRequest'];
export type CommunityMediaUploadIssued = components['schemas']['CommunityMediaUploadIssued'];
export type CommunityMediaFinalizeRequest = components['schemas']['CommunityMediaFinalizeRequest'];
export type CommunityMediaStatus = components['schemas']['CommunityMediaStatus'];
export type ClientRoutingPlan = components['schemas']['ClientRoutingPlan'];
export type UserProfile = components['schemas']['UserProfile'];
export type ClientResidencyStatus = components['schemas']['ClientResidencyStatus'];
export type PlayerProfileView = components['schemas']['PlayerProfileView'];
export type ProfileActionCapability = components['schemas']['ProfileActionCapability'];
export type ProfileContacts = components['schemas']['ProfileContacts'];
export type ProfileContact = components['schemas']['ProfileContact'];
export type ProfileContactProvenance = components['schemas']['ProfileContactProvenance'];
export type ProfileEditor = components['schemas']['ProfileEditor'];
export type ProfileEditorFields = components['schemas']['ProfileEditorFields'];
export type ProfileEditorUpdate = components['schemas']['ProfileEditorUpdate'];
export type ProfileOnboarding = components['schemas']['ProfileOnboarding'];
export type OnboardingUpdate = components['schemas']['OnboardingUpdate'];
export type ProfilePrivacySettings = components['schemas']['ProfilePrivacySettings'];
export type ProfilePrivacyUpdateRequest = components['schemas']['ProfilePrivacyUpdateRequest'];
export type FriendDirectory = components['schemas']['FriendDirectory'];
export type FriendPlayer = components['schemas']['FriendPlayer'];
export type FriendMeeting = components['schemas']['FriendMeeting'];
export type FriendGameList = components['schemas']['FriendGameList'];
export type FriendQuery = {
  tab?: 'friends' | 'requests' | 'recent' | 'players';
  sort?: 'games' | 'date' | 'name';
  search?: string;
  after?: string;
  friend?: string;
  archive?: boolean;
};
export type ProfileFriendship = components['schemas']['ProfileFriendship'];
export type ProfileFriendSummary = components['schemas']['ProfileFriendSummary'];
export type ProfileFriendPage = components['schemas']['ProfileFriendPage'];
export type ProfileFriendRequestSummary = components['schemas']['ProfileFriendRequestSummary'];
export type ProfileFriendRequestPage = components['schemas']['ProfileFriendRequestPage'];
export type ProfileLevelChanges = components['schemas']['ProfileLevelChanges'];
export type ProfileLevelHistory = components['schemas']['ProfileLevelHistory'];
export type ProfileLevelHistoryPoint = components['schemas']['ProfileLevelHistoryPoint'];
export interface CanonicalProfileLevel {
  readonly id: string;
  readonly sportCode: string;
  readonly code: string;
  readonly title: string;
  readonly rank: number;
  readonly sortOrder: number;
  readonly aliases: readonly string[];
  readonly active: boolean;
  readonly scaleVersion: number;
}
export interface PlayerSportLevel {
  readonly playerId: string;
  readonly sportCode: string;
  readonly levelId: string;
  readonly code: string;
  readonly title: string;
  readonly rank: number;
  readonly source: 'SELF_DECLARED' | 'ONBOARDING' | 'MANUAL' | 'CALCULATED' | 'VIVA' | 'MIGRATED';
  readonly numericValue: number | null;
  readonly scaleVersion: number;
  readonly updatedAt: string;
}
export interface PlayerLevelState {
  readonly sportCode: string;
  readonly scaleVersion: number | null;
  readonly levels: readonly CanonicalProfileLevel[];
  readonly currentLevel: PlayerSportLevel | null;
  readonly projectionStatus?: 'PENDING' | 'PROJECTED';
}
export interface LevelAssessmentOption {
  readonly id: string;
  readonly label: string;
}
export interface LevelAssessmentQuestion {
  readonly id: string;
  readonly text: string;
  readonly type: 'single' | 'multi';
  readonly options: readonly LevelAssessmentOption[];
}
export interface LevelAssessmentDefinition {
  readonly version: 'padel-self-assessment-v1';
  readonly sportCode: 'PADEL';
  readonly baseQuestionId: string;
  readonly questions: readonly LevelAssessmentQuestion[];
  readonly branches: Readonly<Record<string, readonly string[]>>;
}
export interface CompleteLevelAssessmentResponse {
  readonly assessment: {
    readonly version: string;
    readonly numericScore: number;
    readonly levelCode: string;
  };
  readonly level: PlayerSportLevel;
}
export type BookingPreferences = components['schemas']['BookingPreferences'];
export type BookingPreferencesUpdateRequest =
  components['schemas']['BookingPreferencesUpdateRequest'];
export type BookingRecommendationPage = components['schemas']['BookingRecommendationPage'];
export type TrainingSchedulePage = components['schemas']['TrainingSchedulePage'];
export type EventCatalogQuery = components['schemas']['EventCatalogQuery'];
export type EventCatalogPage = UserApiV2Components['schemas']['EventCatalogPage'];
export type EventCatalogItem = EventCatalogPage['items'][number];
export type EventCatalogFacets = NonNullable<EventCatalogPage['facets']>;
export type EventCatalogSourceStatus = EventCatalogPage['sourceStatus'][number];
export type UserUpcomingBookings = components['schemas']['UserUpcomingBookings'];
export type ActivityHistoryKind = components['schemas']['ActivityHistoryKind'];
export type ActivityHistoryStatus = components['schemas']['ActivityHistoryStatus'];
export type ActivityHistoryItem = components['schemas']['ActivityHistoryItem'];
export type ActivityHistoryPage = components['schemas']['ActivityHistoryPage'];
export type ConversationPage = components['schemas']['ConversationPage'];
export type ConversationSummary = components['schemas']['ConversationSummary'];
export type ConversationNotificationPolicy =
  components['schemas']['ConversationNotificationPolicy'];
export type ConversationNotificationPolicyUpdateRequest =
  components['schemas']['ConversationNotificationPolicyUpdateRequest'];
export type ConversationNotificationPolicyResult =
  components['schemas']['ConversationNotificationPolicyResult'];
export type ConversationMessagePage = components['schemas']['ConversationMessagePage'];
export type ConversationMessage = components['schemas']['ConversationMessage'];
export type CreateDirectConversationResult =
  components['schemas']['CreateDirectConversationResult'];
export type GameConversationSummary = components['schemas']['GameConversationSummary'];
export type GetOrCreateGameConversationResult =
  components['schemas']['GetOrCreateGameConversationResult'];
export type SendConversationMessageResult = components['schemas']['SendConversationMessageResult'];
export type ConversationReadCursorResult = components['schemas']['ConversationReadCursorResult'];

/**
 * One picture of a station-support dialog. The station contour is a provider bridge rather than a
 * PadlHub conversation, so its attachment travels as its own small type instead of a media asset.
 */
export interface StationSupportAttachment {
  readonly id: string;
  readonly fileName: string;
  readonly contentType: string;
  readonly byteSize: number;
  readonly url: string;
}
export type MessagingRealtimeTicket = components['schemas']['MessagingRealtimeTicket'];
export type NotificationInboxPage = components['schemas']['NotificationInboxPage'];
export type NotificationReadCursorResult = components['schemas']['NotificationReadCursorResult'];
export type BotNotificationsView = components['schemas']['BotNotificationsView'];
export type BotNotificationsUpdateRequest = components['schemas']['BotNotificationsUpdateRequest'];
export type NotificationPreferencesView = components['schemas']['NotificationPreferencesView'];
export type NotificationPreferencesUpdateRequest =
  components['schemas']['NotificationPreferencesUpdateRequest'];
export type WebPushConfiguration = components['schemas']['WebPushConfiguration'];
export type WebPushEndpointRegistration = components['schemas']['WebPushEndpointRegistration'];
export type WebPushEndpointCommandResult = components['schemas']['WebPushEndpointCommandResult'];
/** Additive Android endpoint contract until the generated OpenAPI snapshot is refreshed in integration. */
export interface AndroidPushConfiguration {
  readonly enabled: boolean;
  readonly reason?:
    | 'GLOBAL_GATE_DISABLED'
    | 'TENANT_GATE_DISABLED'
    | 'PROVIDER_NOT_CONFIGURED'
    | 'RUNTIME_UNAVAILABLE';
}
export interface AndroidPushEndpointRegistration {
  readonly installationId: string;
  readonly token: string;
}
export type AndroidPushEndpointCommandResult = WebPushEndpointCommandResult;
export type GameCard = components['schemas']['GameCardView'];
export type GameCardPage = components['schemas']['GameCardPage'];
export type LegacyGameDiscoveryPage = components['schemas']['LegacyGameDiscoveryPage'];
export const LEGACY_GAME_DISCOVERY_MAX_AGE_MS = 120_000;
export type GameCommandResult = components['schemas']['GameCommandResult'];
export type WholeCourtCheckoutOffer = components['schemas']['WholeCourtCheckoutOffer'];
export type CreateGameRequest = components['schemas']['CreateGameRequest'];
/** Same generated request surface; named for the managed commercial (paid) create path. */
export type PaidGameCreateRequest = components['schemas']['CreateGameRequest'];
export type GameOperationCommercial = components['schemas']['GameOperationCommercial'];
export type GameCommercialCreateQuote = components['schemas']['GameCommercialCreateQuote'];
export type GameOperationReceipt = components['schemas']['GameOperationReceipt'];
export type CancelGameRequest = components['schemas']['CancelGameRequest'];
export type ManagedSubscriptionWarnQuoteRequest =
  components['schemas']['ManagedSubscriptionWarnQuoteRequest'];
export type ManagedSubscriptionWarnQuoteResponse =
  components['schemas']['ManagedSubscriptionWarnQuoteResponse'];
export type SubmitGameResultRequest = components['schemas']['SubmitGameResultRequest'];
export type DisputeGameResultRequest = components['schemas']['DisputeGameResultRequest'];
export type PublicGameCard = PublicApiComponents['schemas']['PublicGameCard'];
export type PublicGameCardPage = PublicApiComponents['schemas']['PublicGameCardPage'];
export type PublicTournamentSummary = PublicApiComponents['schemas']['PublicTournamentSummary'];
export type PublicTournamentSummaryPage =
  PublicApiComponents['schemas']['PublicTournamentSummaryPage'];
export type TournamentParticipant = components['schemas']['TournamentParticipant'];
export type TournamentParticipantRoster = components['schemas']['TournamentParticipantRoster'];
export type PublicGiftCertificateCatalog =
  PublicApiComponents['schemas']['PublicGiftCertificateCatalog'];
export type CreateGiftCertificateOrderRequest =
  PublicApiComponents['schemas']['CreateGiftCertificateOrderRequest'];
export type GiftCertificateOrder = PublicApiComponents['schemas']['GiftCertificateOrder'];
export type GiftCertificateOrderCommandResult =
  PublicApiComponents['schemas']['GiftCertificateOrderCommandResult'];
export type GiftCertificateBankTestProvider =
  PublicApiComponents['schemas']['GiftCertificateBankTestProvider'];
export type GiftCertificatePaymentIntent =
  PublicApiComponents['schemas']['GiftCertificatePaymentIntent'];
export type GiftCertificatePaymentConfirmation =
  PublicApiComponents['schemas']['GiftCertificatePaymentConfirmation'];

export interface PublicGameFilters {
  readonly stationId?: string;
  readonly startsFrom?: string;
  readonly startsTo?: string;
  readonly kind?: components['schemas']['GameKind'];
  readonly levelFrom?: components['schemas']['GamePlayerLevel'];
  readonly levelTo?: components['schemas']['GamePlayerLevel'];
  readonly availability?: 'JOINABLE' | 'INCLUDE_FULL';
  readonly limit?: number;
  readonly cursor?: string;
}

export interface PublicTournamentFilters {
  readonly cursor?: string;
  readonly signal?: AbortSignal;
  readonly dateFrom: string;
  readonly dateTo: string;
  readonly availability?: 'JOINABLE' | 'INCLUDE_FULL';
  readonly limit?: number;
}

export interface PublicTournamentSummaryRange {
  readonly dateFrom: string;
  readonly dateTo: string;
}

export interface ActivityHistoryFilters {
  readonly kind?: ActivityHistoryKind;
  readonly status?: ActivityHistoryStatus;
  readonly cursor?: string;
  readonly limit?: number;
}

export interface BookingRecommendationFilters {
  readonly surface?: 'HOME';
  /** First weekly slice only. An empty preview is provisional. */
  readonly preview?: boolean;
  readonly limit?: number;
  readonly cursor?: string;
  /** Optional Moscow date for the server-managed recommendation view. */
  readonly localDate?: string;
}

export interface ProfilePhotoSyncResult {
  readonly avatarUrl: string;
  readonly replayed: boolean;
}

export interface ProfilePhotoRemoveResult {
  readonly removed: boolean;
  readonly replayed: boolean;
}

export interface VivaDelegatedAccess {
  readonly accessToken: string;
  readonly expiresAt: string;
  readonly profilePhotoGrant: string;
  readonly profilePhoto?: {
    readonly avatarUrl: string;
    readonly syncedAt: string;
  } | null;
}

export interface CommunityDiscoveryFilters {
  readonly query?: string;
  readonly limit?: number;
  readonly cursor?: string;
}

function normalizeBookingPreferences(settings: BookingPreferences): BookingPreferences {
  const candidate = settings as Partial<BookingPreferences>;
  return {
    ...settings,
    recommendFriends:
      typeof candidate.recommendFriends === 'boolean' ? candidate.recommendFriends : true,
    recommendationDisplay:
      candidate.recommendationDisplay === 'ROWS' ? candidate.recommendationDisplay : 'CARDS',
  };
}

export interface BookingScreenScheduleReadCommand {
  readonly commandId: string;
  readonly operation: 'schedule.read';
  readonly date: string;
  readonly directoryRegion?: 'default' | 'spb';
}

export interface BookingScreenUpcomingReadCommand {
  readonly commandId: string;
  readonly operation: 'bookings.read';
  readonly detailsOperation: 'bookings.details.read';
  readonly page: 0;
  readonly size: 50;
}

export interface BookingScreenActivityHistoryReadCommand {
  readonly commandId: string;
  readonly operation: 'bookings.history.read';
  readonly page: number;
  readonly size: number;
}

export type BookingScreenReadCommand =
  | BookingScreenScheduleReadCommand
  | BookingScreenUpcomingReadCommand
  | BookingScreenActivityHistoryReadCommand;

export interface BookingScreenReadJob {
  readonly jobId: string;
  readonly screen:
    'FOR_ME' | 'GROUP_TRAININGS' | 'MY_BOOKINGS' | 'EVENT_CATALOG' | 'ACTIVITY_HISTORY';
  readonly expiresAt: string;
  readonly commands: readonly BookingScreenReadCommand[];
  readonly concurrency: number;
}

export interface BookingScreenRecommendationReadCompletion {
  readonly screen: 'FOR_ME';
  readonly state: 'READY' | 'PARTIAL';
  readonly completedCommands: number;
  readonly totalCommands: number;
  readonly page: BookingRecommendationPage;
}

export interface BookingScreenUpcomingReadCompletion {
  readonly screen: 'MY_BOOKINGS';
  readonly state: 'READY' | 'PARTIAL';
  readonly completedCommands: number;
  readonly totalCommands: number;
  readonly bookings: UserUpcomingBookings;
}

export interface BookingScreenTrainingScheduleReadCompletion {
  readonly screen: 'GROUP_TRAININGS';
  readonly state: 'READY' | 'PARTIAL';
  readonly completedCommands: number;
  readonly totalCommands: number;
  readonly trainings: TrainingSchedulePage;
}

export interface BookingScreenEventCatalogReadCompletion {
  readonly screen: 'EVENT_CATALOG';
  readonly state: 'READY' | 'PARTIAL';
  readonly completedCommands: number;
  readonly totalCommands: number;
  readonly catalog: EventCatalogPage;
}

export interface ActivityHistoryReadCompletion {
  readonly screen: 'ACTIVITY_HISTORY';
  readonly state: 'READY' | 'PARTIAL';
  readonly completedCommands: number;
  readonly totalCommands: number;
}

export type BookingScreenReadCompletion =
  | BookingScreenRecommendationReadCompletion
  | BookingScreenTrainingScheduleReadCompletion
  | BookingScreenEventCatalogReadCompletion
  | BookingScreenUpcomingReadCompletion;

export type RequestAuthMode = 'none' | 'required';
export type SessionIntent =
  | 'refresh'
  | 'logout'
  | 'password-login'
  | 'identity-subject-link-start'
  | 'identity-subject-link-verify';

export type VivaOAuthProvider = 'vkid' | 'yandex';

export type ApiRequestInit = RequestInit & {
  readonly auth?: RequestAuthMode;
  readonly idempotencyKey?: string;
  readonly retryOnUnauthorized?: boolean;
  readonly sessionIntent?: SessionIntent;
};

export interface ApiClientOptions {
  /** Process-local clients do not hold a browser refresh credential. */
  readonly sessionMode?: 'cookie' | 'memory';
  readonly onSessionExpired?: () => void;
  readonly baseUrl: string;
  readonly tenantKey: string;
  readonly initialAccessToken?: string;
  readonly platform: 'web' | 'ios' | 'android' | 'cup-admin';
  readonly appVersion: string;
  readonly appBuild?: string;
  readonly fetchImplementation?: typeof fetch;
}

export class ApiClientError extends Error {
  public constructor(
    message: string,
    public readonly status: number,
    public readonly code: string,
    public readonly correlationId: string,
  ) {
    super(message);
    this.name = 'ApiClientError';
  }
}

// Admission can be durably PREPARED even when its response is lost. This is
// recovery information for the existing JOIN attempt, never permission to buy again.
export class BookedOperationAdmissionUncertainError extends ApiClientError {
  public readonly operationStatus = 'UNKNOWN' as const;
  public readonly recoveryAction = 'KEEP_SAME_ATTEMPT' as const;
  public readonly canStartNewPurchase = false;

  public constructor(
    public readonly request: BookedOperationAdmissionRequest,
    public readonly idempotencyKey: string,
    correlationId: string,
  ) {
    super(
      'Статус операции не подтверждён. Сохраните текущую попытку; новую покупку не начинайте.',
      503,
      'BOOKED_OPERATION_ADMISSION_UNAVAILABLE',
      correlationId,
    );
    this.name = 'BookedOperationAdmissionUncertainError';
  }
}

export class GameJoinAttemptUncertainError extends ApiClientError {
  public readonly operationStatus = 'UNKNOWN' as const;
  public readonly recoveryAction = 'KEEP_SAME_ATTEMPT' as const;
  public readonly canStartNewPurchase = false;

  public constructor(
    public readonly gameId: string,
    public readonly idempotencyKey: string,
    correlationId: string,
  ) {
    super(
      'Статус записи не подтверждён. Сохраните текущую попытку и проверьте статус операции.',
      503,
      'GAME_OWNER_UNAVAILABLE',
      correlationId,
    );
    this.name = 'GameJoinAttemptUncertainError';
  }
}

export interface PaidGameJoinRequest {
  readonly expectedRevision: number;
  readonly subscriptionInstanceId: string;
  readonly priceConsent: { readonly amountMinor: number; readonly currency: 'RUB' };
  readonly invitationId?: string;
}

export class CommunityEventGapExpiredError extends ApiClientError {
  public readonly recoveryAction = 'FULL_CANONICAL_RELOAD' as const;

  public constructor(
    message: string,
    correlationId: string,
    public readonly latestSequence: number,
    public readonly retainedFromSequence: number,
  ) {
    super(message, 409, 'COMMUNITY_EVENT_GAP_EXPIRED', correlationId);
    this.name = 'CommunityEventGapExpiredError';
  }
}

interface RequestPolicy {
  readonly auth: RequestAuthMode;
  readonly idempotencyKey?: string;
  readonly retryOnUnauthorized: boolean;
  readonly sessionIntent?: SessionIntent;
  readonly requestInit: RequestInit;
}

type HeaderRecord = Record<string, string>;

let fallbackRequestSequence = 0;

function createCorrelationId(): string {
  const webCrypto = typeof globalThis === 'object' ? globalThis.crypto : undefined;
  if (typeof webCrypto?.randomUUID === 'function') return webCrypto.randomUUID();

  // Correlation and idempotency keys are opaque operation identifiers, not
  // credentials. Some embedded browsers expose fetch but omit Web Crypto, so
  // retain retry safety instead of failing before the request can be sent.
  fallbackRequestSequence = (fallbackRequestSequence + 1) % Number.MAX_SAFE_INTEGER;
  return `phub-${Date.now().toString(36)}-${fallbackRequestSequence.toString(36)}-${Math.random()
    .toString(36)
    .slice(2, 14)}`;
}

function createHeaderRecord(init: HeadersInit | undefined): HeaderRecord {
  if (!init) return {};
  if (Array.isArray(init)) {
    return Object.fromEntries(init.map(([name, value]) => [name, String(value)]));
  }

  const possibleHeaders = init as { readonly forEach?: unknown };
  if (typeof possibleHeaders.forEach === 'function') {
    const values: HeaderRecord = {};
    (possibleHeaders as { forEach(callback: (value: string, name: string) => void): void }).forEach(
      (value, name) => {
        values[name] = value;
      },
    );
    return values;
  }

  return Object.fromEntries(
    Object.entries(init as Record<string, string>).map(([name, value]) => [name, String(value)]),
  );
}

function findHeaderName(headers: HeaderRecord, name: string): string | undefined {
  const normalizedName = name.toLowerCase();
  return Object.keys(headers).find((candidate) => candidate.toLowerCase() === normalizedName);
}

function setHeader(headers: HeaderRecord, name: string, value: string): void {
  const existingName = findHeaderName(headers, name);
  if (existingName) delete headers[existingName];
  headers[name] = value;
}

function deleteHeader(headers: HeaderRecord, name: string): void {
  const existingName = findHeaderName(headers, name);
  if (existingName) delete headers[existingName];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isAuthenticatedSession(value: unknown): value is AuthenticatedSession {
  if (!isRecord(value) || !isRecord(value.user) || !isRecord(value.context)) return false;
  return (
    typeof value.accessToken === 'string' &&
    value.accessToken.length > 0 &&
    value.tokenType === 'Bearer' &&
    typeof value.expiresAt === 'string' &&
    typeof value.user.id === 'string' &&
    typeof value.user.displayName === 'string' &&
    typeof value.context.tenantId === 'string' &&
    typeof value.context.userId === 'string'
  );
}

function jsonRequestBody(value: unknown): string {
  return JSON.stringify(value);
}

function abortReason(signal: AbortSignal): Error {
  const reason: unknown = signal.reason;
  return reason instanceof Error
    ? reason
    : new DOMException('The operation was aborted.', 'AbortError');
}

export class PadlHubApiClient {
  private readonly fetchImplementation: typeof fetch;
  private readonly apiRoot: string;
  private readonly apiV2Root: string;
  private readonly publicApiRoot: string;
  private readonly adminApiRoot: string;
  private accessToken: string | undefined;
  private refreshInFlight: Promise<AuthenticatedSession> | undefined;
  private sessionGeneration = 0;
  private authenticatedPrincipal: string | undefined;
  private sessionRetired = false;

  public constructor(private readonly options: ApiClientOptions) {
    this.fetchImplementation =
      options.fetchImplementation ?? ((input, init) => globalThis.fetch(input, init));
    this.apiRoot = `${options.baseUrl.replace(/\/$/, '')}/user/api/v1/${encodeURIComponent(options.tenantKey)}`;
    this.apiV2Root = `${options.baseUrl.replace(/\/$/, '')}/user/api/v2/${encodeURIComponent(options.tenantKey)}`;
    this.publicApiRoot = `${options.baseUrl.replace(/\/$/, '')}/public/api/v1/${encodeURIComponent(options.tenantKey)}`;
    this.adminApiRoot = `${options.baseUrl.replace(/\/$/, '')}/admin/api/v1/${encodeURIComponent(options.tenantKey)}`;
    this.accessToken = options.initialAccessToken?.trim() || undefined;
  }

  private get ownsBrowserSession(): boolean {
    // Native cookie transport is owned by its native session lifecycle, not this SDK.
    return (
      this.options.sessionMode !== 'memory' &&
      (this.options.platform === 'web' || this.options.platform === 'cup-admin')
    );
  }

  public setAccessToken(accessToken: string | undefined): void {
    if (this.ownsBrowserSession) {
      this.sessionGeneration += 1;
      this.refreshInFlight = undefined;
      this.authenticatedPrincipal = undefined;
    }
    const normalized = accessToken?.trim();
    this.accessToken = normalized ? normalized : undefined;
    this.sessionRetired = !this.accessToken;
  }

  public clearAccessToken(): void {
    this.setAccessToken(undefined);
  }

  public getAccessToken(): string | undefined {
    return this.accessToken;
  }

  private resolveApiMediaUrl(url: string): string {
    return url.startsWith('/') && this.options.baseUrl
      ? new URL(url, `${this.options.baseUrl.replace(/\/$/, '')}/`).toString()
      : url;
  }

  public async request<TResponse>(path: string, init: ApiRequestInit = {}): Promise<TResponse> {
    const {
      auth = 'required',
      idempotencyKey,
      retryOnUnauthorized = true,
      sessionIntent,
      ...requestInit
    } = init;
    const policy: RequestPolicy = {
      auth,
      retryOnUnauthorized,
      requestInit,
      ...(idempotencyKey === undefined ? {} : { idempotencyKey }),
      ...(sessionIntent === undefined ? {} : { sessionIntent }),
    };
    return this.requestWithPolicy<TResponse>(path, policy, createCorrelationId(), true);
  }

  public requestAdmin<TResponse>(path: string, init: ApiRequestInit = {}): Promise<TResponse> {
    const method = (init.method ?? 'GET').toUpperCase();
    return this.requestFromRoot<TResponse>(this.adminApiRoot, path, {
      ...init,
      auth: 'required',
      credentials: 'same-origin',
      // Commands, including binary uploads and read-only POSTs, require an explicit retry.
      retryOnUnauthorized:
        (method === 'GET' || method === 'HEAD') && init.retryOnUnauthorized !== false,
    });
  }

  public createAuthChallenge(input: AuthChallengeRequest): Promise<AuthChallenge> {
    const idempotencyKey = createCorrelationId();
    return this.retryOnceOnNetworkFailure(() =>
      this.request<AuthChallenge>('/auth/challenges', {
        method: 'POST',
        auth: 'none',
        credentials: 'include',
        idempotencyKey,
        body: jsonRequestBody(input),
      }),
    );
  }

  public async loginWithPassword(input: PasswordLoginRequest): Promise<AuthenticatedSession> {
    if (this.ownsBrowserSession) this.clearAccessToken();
    const generation = this.sessionGeneration;
    const idempotencyKey = createCorrelationId();
    const session = await this.retryOnceOnNetworkFailure(() => {
      this.assertSessionGeneration(generation);
      return this.request<AuthenticatedSession>('/auth/password/login', {
        method: 'POST',
        auth: 'none',
        credentials: 'include',
        idempotencyKey,
        sessionIntent: 'password-login',
        body: jsonRequestBody(input),
      });
    });
    this.assertSessionGeneration(generation);
    this.applyAuthenticatedSession(session);
    return session;
  }

  public async verifyAuthChallenge(
    challengeId: string,
    input: VerifyAuthChallengeRequest,
  ): Promise<AuthenticatedSession> {
    if (this.ownsBrowserSession) this.clearAccessToken();
    const generation = this.sessionGeneration;
    const idempotencyKey = createCorrelationId();
    const session = await this.retryOnceOnNetworkFailure(() => {
      this.assertSessionGeneration(generation);
      return this.request<AuthenticatedSession>(
        `/auth/challenges/${encodeURIComponent(challengeId)}/verify`,
        {
          method: 'POST',
          auth: 'none',
          credentials: 'include',
          idempotencyKey,
          body: jsonRequestBody(input),
        },
      );
    });
    this.assertSessionGeneration(generation);
    this.applyAuthenticatedSession(session);
    return session;
  }

  public createBotAuthAttempt(input: BotAuthAttemptStartRequest): Promise<BotAuthAttemptStart> {
    const idempotencyKey = createCorrelationId();
    return this.retryOnceOnNetworkFailure(() =>
      this.request<BotAuthAttemptStart>('/auth/bot/attempts', {
        method: 'POST',
        auth: 'none',
        credentials: 'include',
        idempotencyKey,
        body: jsonRequestBody(input),
      }),
    );
  }

  public getBotAuthAttempt(attemptId: string): Promise<BotAuthAttemptStatus> {
    return this.request<BotAuthAttemptStatus>(
      `/auth/bot/attempts/${encodeURIComponent(attemptId)}`,
      {
        method: 'GET',
        auth: 'none',
        credentials: 'include',
        retryOnUnauthorized: false,
      },
    );
  }

  public async completeBotAuthAttempt(
    attemptId: string,
    input: BotAuthAttemptCompleteRequest,
    idempotencyKey = createCorrelationId(),
  ): Promise<AuthenticatedSession> {
    if (this.ownsBrowserSession) this.clearAccessToken();
    const generation = this.sessionGeneration;
    const session = await this.retryOnceOnNetworkFailure(() => {
      this.assertSessionGeneration(generation);
      return this.request<AuthenticatedSession>(
        `/auth/bot/attempts/${encodeURIComponent(attemptId)}/complete`,
        {
          method: 'POST',
          auth: 'none',
          credentials: 'include',
          idempotencyKey,
          body: jsonRequestBody(input),
        },
      );
    });
    this.assertSessionGeneration(generation);
    this.applyAuthenticatedSession(session);
    return session;
  }

  public cancelBotAuthAttempt(
    attemptId: string,
    idempotencyKey = createCorrelationId(),
  ): Promise<void> {
    return this.retryOnceOnNetworkFailure(() =>
      this.request<void>(`/auth/bot/attempts/${encodeURIComponent(attemptId)}/cancel`, {
        method: 'POST',
        auth: 'none',
        credentials: 'include',
        retryOnUnauthorized: false,
        idempotencyKey,
      }),
    );
  }

  public createIdentitySubjectLinkChallenge(
    input: IdentitySubjectLinkChallengeRequest,
    idempotencyKey = createCorrelationId(),
  ): Promise<AuthChallenge> {
    return this.retryOnceOnNetworkFailure(() =>
      this.request<AuthChallenge>('/auth/identity-subject-link/challenges', {
        method: 'POST',
        auth: 'required',
        credentials: 'include',
        retryOnUnauthorized: false,
        idempotencyKey,
        sessionIntent: 'identity-subject-link-start',
        body: jsonRequestBody(input),
      }),
    );
  }

  public verifyIdentitySubjectLinkChallenge(
    challengeId: string,
    input: IdentitySubjectLinkVerifyRequest,
    idempotencyKey = createCorrelationId(),
  ): Promise<IdentitySubjectLinkResult> {
    return this.retryOnceOnNetworkFailure(() =>
      this.request<IdentitySubjectLinkResult>(
        `/auth/identity-subject-link/challenges/${encodeURIComponent(challengeId)}/verify`,
        {
          method: 'POST',
          auth: 'required',
          credentials: 'include',
          retryOnUnauthorized: false,
          idempotencyKey,
          sessionIntent: 'identity-subject-link-verify',
          body: jsonRequestBody(input),
        },
      ),
    );
  }

  public createYandexOAuthAuthorization(input: {
    readonly acceptance: {
      readonly publicOfferAccepted: true;
      readonly personalDataPolicyAccepted: true;
    };
  }): Promise<{ readonly redirectUrl: string }> {
    const idempotencyKey = createCorrelationId();
    return this.request<{ readonly redirectUrl: string }>('/auth/yandex/authorize', {
      method: 'POST',
      auth: 'none',
      credentials: 'include',
      idempotencyKey,
      body: jsonRequestBody(input),
    });
  }

  public createVivaOAuthAuthorization(input: {
    readonly provider: VivaOAuthProvider;
    readonly acceptance: {
      readonly publicOfferAccepted: true;
      readonly personalDataPolicyAccepted: true;
    };
  }): Promise<{ readonly redirectUrl: string }> {
    const idempotencyKey = createCorrelationId();
    return this.request<{ readonly redirectUrl: string }>('/auth/viva/authorize', {
      method: 'POST',
      auth: 'none',
      credentials: 'include',
      idempotencyKey,
      body: jsonRequestBody(input),
    });
  }

  public issueVivaAccessToken(
    input: {
      readonly handoffCode?: string;
    } = {},
  ): Promise<VivaDelegatedAccess> {
    const idempotencyKey = createCorrelationId();
    return this.request<VivaDelegatedAccess>('/auth/viva/access', {
      method: 'POST',
      signal: AbortSignal.timeout(15_000),
      auth: 'required',
      credentials: 'include',
      idempotencyKey,
      body: jsonRequestBody(input),
    });
  }

  public issueCupSupportStagingHandoff(draft: string): Promise<{ readonly proof: string }> {
    return this.request<{ readonly proof: string }>('/auth/cup-support-staging-handoff', {
      method: 'POST',
      auth: 'required',
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'error',
      retryOnUnauthorized: false,
      idempotencyKey: createCorrelationId(),
      body: jsonRequestBody({ draft }),
    });
  }

  public refreshSession(): Promise<AuthenticatedSession> {
    return this.startSessionRefresh(false);
  }

  private startSessionRefresh(automatic: boolean): Promise<AuthenticatedSession> {
    if (this.options.sessionMode === 'memory') {
      this.clearAccessToken();
      return Promise.reject(
        new ApiClientError('Войдите заново.', 401, 'AUTH_SESSION_REVOKED', createCorrelationId()),
      );
    }
    if (this.refreshInFlight) return this.refreshInFlight;

    const refresh = this.performSessionRefresh(automatic).finally(() => {
      if (this.refreshInFlight === refresh) this.refreshInFlight = undefined;
    });
    this.refreshInFlight = refresh;
    return refresh;
  }

  private waitForSessionRefresh(
    signal: AbortSignal | null | undefined,
  ): Promise<AuthenticatedSession> {
    if (this.ownsBrowserSession && this.sessionRetired)
      return Promise.reject(this.sessionChangedError());
    if (!signal) return this.startSessionRefresh(true);
    if (signal.aborted) return Promise.reject(abortReason(signal));

    const refresh = this.startSessionRefresh(true);
    let onAbort = (): void => undefined;
    const callerAbort = new Promise<never>((_resolve, reject) => {
      onAbort = () => reject(abortReason(signal));
      signal.addEventListener('abort', onAbort, { once: true });
      if (signal.aborted) onAbort();
    });

    return Promise.race([refresh, callerAbort]).finally(() => {
      signal.removeEventListener('abort', onAbort);
    });
  }

  public async revokeSession(): Promise<void> {
    if (this.ownsBrowserSession) this.clearAccessToken();
    const generation = this.sessionGeneration;
    if (this.options.sessionMode === 'memory') {
      this.clearAccessToken();
      return;
    }
    const idempotencyKey = createCorrelationId();
    await this.retryOnceOnNetworkFailure(() => {
      this.assertSessionGeneration(generation);
      return this.request<void>('/auth/session', {
        method: 'DELETE',
        auth: 'none',
        credentials: 'include',
        retryOnUnauthorized: false,
        sessionIntent: 'logout',
        idempotencyKey,
      });
    });
    this.assertSessionGeneration(generation);
    if (!this.ownsBrowserSession) this.clearAccessToken();
  }

  public getUserContext(): Promise<UserContext> {
    return this.request<UserContext>('/context');
  }

  public createVivaOAuthRecovery(): Promise<{ readonly redirectUrl: string }> {
    const idempotencyKey = createCorrelationId();
    return this.retryOnceOnNetworkFailure(() =>
      this.request<{ readonly redirectUrl: string }>('/auth/viva/reauthorize', {
        method: 'POST',
        credentials: 'include',
        idempotencyKey,
        body: jsonRequestBody({ provider: 'yandex' }),
      }),
    );
  }

  public issueRealtimeTicket(): Promise<RealtimeTicket> {
    return this.request<RealtimeTicket>('/realtime/tickets', {
      method: 'POST',
      auth: 'required',
      cache: 'no-store',
    });
  }

  public getClientRoutingPlan(): Promise<ClientRoutingPlan> {
    return this.request<ClientRoutingPlan>('/routing-plan', {
      signal: AbortSignal.timeout(15_000),
    });
  }

  public recordDirectVivaReadMetric(input: {
    readonly operation: string;
    readonly routingRevision: string;
    readonly outcome: string;
    readonly statusClass?: string;
    readonly durationMs: number;
  }): Promise<void> {
    return this.request<void>('/routing-outcomes', {
      method: 'POST',
      retryOnUnauthorized: false,
      body: jsonRequestBody(input),
    });
  }

  public getUserProfile(signal?: AbortSignal): Promise<UserProfile> {
    return this.request<UserProfile>('/profile', signal ? { signal } : {});
  }

  /** One server-owned answer for the verified user's configured residency product. */
  public getClientResidency(): Promise<ClientResidencyStatus> {
    return this.request<ClientResidencyStatus>('/residency');
  }

  public listGameCreateSlots(
    input: GameCreateScheduleSelection,
  ): Promise<{ slots: GameCreateScheduleSlot[] }> {
    const params = new URLSearchParams({
      stationId: input.stationId,
      day: input.day,
      durationMinutes: String(input.durationMinutes),
    });
    return this.request<{ slots: GameCreateScheduleSlot[] }>(
      `/games/create-schedule?${params}`,
      input.signal ? { signal: input.signal } : {},
    );
  }

  public getGameCreateScheduleQuote(
    input: GameCreateScheduleSelection & { readonly slotId: string },
  ): Promise<{ quote: GameCreateScheduleQuote }> {
    const params = new URLSearchParams({
      stationId: input.stationId,
      day: input.day,
      durationMinutes: String(input.durationMinutes),
      slotId: input.slotId,
    });
    return this.request<{ quote: GameCreateScheduleQuote }>(
      `/games/create-schedule?${params}`,
      input.signal ? { signal: input.signal } : {},
    );
  }

  public async syncUserProfilePhoto(input: {
    readonly body: ArrayBuffer;
    readonly contentType: string;
    readonly grant: string;
    readonly idempotencyKey?: string;
  }): Promise<ProfilePhotoSyncResult> {
    const idempotencyKey = input.idempotencyKey ?? createCorrelationId();
    const result = await this.request<ProfilePhotoSyncResult>('/profile/photo', {
      method: 'POST',
      idempotencyKey,
      retryOnUnauthorized: false,
      headers: {
        'Content-Type': input.contentType,
        'X-Profile-Photo-Grant': input.grant,
      },
      body: input.body,
    });
    return { ...result, avatarUrl: this.resolveApiMediaUrl(result.avatarUrl) };
  }

  public removeUserProfilePhoto(input: {
    readonly grant: string;
    readonly idempotencyKey?: string;
  }): Promise<ProfilePhotoRemoveResult> {
    return this.request<ProfilePhotoRemoveResult>('/profile/photo', {
      method: 'DELETE',
      idempotencyKey: input.idempotencyKey ?? createCorrelationId(),
      retryOnUnauthorized: false,
      headers: { 'X-Profile-Photo-Grant': input.grant },
    });
  }

  /**
   * Hands the provider-asserted viewer phone from the certified client transport to the server, which
   * links it in integration custody. Repeating the call is safe: an existing link short-circuits.
   */
  public linkProviderPhone(input: {
    readonly phoneE164: string;
  }): Promise<{ readonly outcome: 'linked' | 'unchanged' | 'conflict' | 'absent' }> {
    return this.request<{ readonly outcome: 'linked' | 'unchanged' | 'conflict' | 'absent' }>(
      '/profile/provider-phone',
      {
        method: 'POST',
        idempotencyKey: createCorrelationId(),
        retryOnUnauthorized: false,
        body: JSON.stringify({ phoneE164: input.phoneE164 }),
        headers: { 'Content-Type': 'application/json' },
      },
    );
  }

  public getPlayerProfile(userId: string): Promise<PlayerProfileView> {
    return this.request<PlayerProfileView>(`/profiles/${encodeURIComponent(userId)}`);
  }

  public getProfileContacts(): Promise<ProfileContacts> {
    return this.request<ProfileContacts>('/profile/contacts');
  }

  public async getProfileEditor(): Promise<ProfileEditor> {
    const profile = await this.request<ProfileEditor>('/profile/editor', { cache: 'no-store' });
    return {
      ...profile,
      avatarUrl: profile.avatarUrl ? this.resolveApiMediaUrl(profile.avatarUrl) : null,
    };
  }
  public async updateProfileEditor(
    input: ProfileEditorUpdate,
    idempotencyKey = createCorrelationId(),
  ): Promise<ProfileEditor> {
    const profile = await this.request<ProfileEditor>('/profile/editor', {
      method: 'PUT',
      idempotencyKey,
      retryOnUnauthorized: false,
      body: jsonRequestBody(input),
    });
    return {
      ...profile,
      avatarUrl: profile.avatarUrl ? this.resolveApiMediaUrl(profile.avatarUrl) : null,
    };
  }
  public async uploadProfileAvatar(
    userId: string,
    file: File,
    idempotencyKey = createCorrelationId(),
  ): Promise<ProfilePhotoSyncResult> {
    const result = await this.request<ProfilePhotoSyncResult>(
      '/profile/editor/avatar/' + encodeURIComponent(userId),
      {
        method: 'POST',
        idempotencyKey,
        retryOnUnauthorized: false,
        headers: { 'Content-Type': file.type },
        body: await file.arrayBuffer(),
      },
    );
    return { ...result, avatarUrl: this.resolveApiMediaUrl(result.avatarUrl) };
  }
  public getProfileOnboarding(): Promise<ProfileOnboarding> {
    return this.request<ProfileOnboarding>('/profile/onboarding', { cache: 'no-store' });
  }
  public saveProfileOnboarding(input: OnboardingUpdate): Promise<ProfileOnboarding> {
    const idempotencyKey = createCorrelationId();
    return this.request<ProfileOnboarding>('/profile/onboarding', {
      method: 'PUT',
      idempotencyKey,
      body: jsonRequestBody(input),
    });
  }

  public getProfilePrivacySettings(): Promise<ProfilePrivacySettings> {
    return this.request<ProfilePrivacySettings>('/profile/privacy');
  }

  public getFriendDirectory(query: FriendQuery = {}): Promise<FriendDirectory> {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(query))
      if (value !== undefined) params.set(key, String(value));
    return this.request<FriendDirectory>('/profile/friend-directory?' + params.toString());
  }
  public getFriendGames(userId: string): Promise<FriendGameList> {
    return this.request<FriendGameList>(
      '/profile/friends/' + encodeURIComponent(userId) + '/games',
    );
  }
  private friendCommand<T>(send: () => Promise<T>): Promise<T> {
    const generation = this.sessionGeneration;
    const token = this.getAccessToken();
    const check = () => {
      this.assertSessionGeneration(generation);
      if (!this.ownsBrowserSession && token !== this.getAccessToken())
        throw this.sessionChangedError();
    };
    return this.retryOnceOnNetworkFailure(async () => {
      check();
      const value = await send();
      check();
      return value;
    });
  }
  public actOnFriend(input: components['schemas']['FriendAction']) {
    const idempotencyKey = createCorrelationId();
    return this.friendCommand(() => {
      return this.request<components['schemas']['FriendActionResult']>('/profile/friend-actions', {
        method: 'POST',
        idempotencyKey,
        body: jsonRequestBody(input),
      });
    });
  }

  public listProfileFriends(limit = 8): Promise<ProfileFriendPage> {
    return this.request<ProfileFriendPage>(`/profile/friends?limit=${encodeURIComponent(limit)}`);
  }

  public getProfileFriendship(userId: string): Promise<ProfileFriendship> {
    return this.request<ProfileFriendship>(`/profile/friends/${encodeURIComponent(userId)}`);
  }

  public addProfileFriend(userId: string): Promise<ProfileFriendship> {
    const idempotencyKey = createCorrelationId();
    return this.friendCommand(() =>
      this.request<ProfileFriendship>(`/profile/friends/${encodeURIComponent(userId)}`, {
        method: 'POST',
        idempotencyKey,
      }),
    );
  }

  public removeProfileFriend(
    userId: string,
    expectedCreatedAt: string,
  ): Promise<ProfileFriendship> {
    const idempotencyKey = createCorrelationId();
    return this.friendCommand(() =>
      this.request<ProfileFriendship>(`/profile/friends/${encodeURIComponent(userId)}`, {
        method: 'DELETE',
        idempotencyKey,
        body: jsonRequestBody({ expectedCreatedAt }),
      }),
    );
  }

  public listProfileFriendRequests(
    limit = 8,
    direction: 'incoming' | 'outgoing' = 'incoming',
  ): Promise<ProfileFriendRequestPage> {
    return this.request<ProfileFriendRequestPage>(
      `/profile/friend-requests?limit=${encodeURIComponent(limit)}&direction=${direction}`,
    );
  }

  public acceptProfileFriendRequest(requestId: string): Promise<ProfileFriendship> {
    const idempotencyKey = createCorrelationId();
    return this.friendCommand(() =>
      this.request<ProfileFriendship>(
        `/profile/friend-requests/${encodeURIComponent(requestId)}/accept`,
        { method: 'POST', idempotencyKey },
      ),
    );
  }

  public declineProfileFriendRequest(requestId: string): Promise<ProfileFriendship> {
    const idempotencyKey = createCorrelationId();
    return this.friendCommand(() =>
      this.request<ProfileFriendship>(
        `/profile/friend-requests/${encodeURIComponent(requestId)}/decline`,
        { method: 'POST', idempotencyKey },
      ),
    );
  }

  public getProfileLevelChanges(cursor?: string): Promise<ProfileLevelChanges> {
    return this.request<ProfileLevelChanges>(
      '/profile/level-history/changes' + (cursor ? '?cursor=' + encodeURIComponent(cursor) : ''),
    );
  }

  public getProfileLevelHistory(limit = 100): Promise<ProfileLevelHistory> {
    return this.request<ProfileLevelHistory>(
      `/profile/level-history?limit=${encodeURIComponent(limit)}`,
    );
  }

  public getOwnPlayerLevel(sportCode = 'PADEL'): Promise<PlayerLevelState> {
    return this.request<PlayerLevelState>(
      `/profile/level?sportCode=${encodeURIComponent(sportCode)}`,
      { cache: 'no-store', signal: AbortSignal.timeout(15_000) },
    );
  }

  public setOwnPlayerLevel(levelId: string, sportCode = 'PADEL'): Promise<PlayerSportLevel> {
    const idempotencyKey = createCorrelationId();
    return this.retryOnceOnNetworkFailure(() =>
      this.request<PlayerSportLevel>('/profile/level', {
        method: 'PUT',
        idempotencyKey,
        body: jsonRequestBody({ sportCode, levelId }),
      }),
    );
  }

  public getOwnLevelAssessment(): Promise<LevelAssessmentDefinition> {
    return this.request<LevelAssessmentDefinition>('/profile/level-assessment', {
      cache: 'no-store',
    });
  }

  public completeOwnLevelAssessment(
    assessmentVersion: LevelAssessmentDefinition['version'],
    answers: Readonly<Record<string, readonly string[]>>,
  ): Promise<CompleteLevelAssessmentResponse> {
    const idempotencyKey = createCorrelationId();
    return this.retryOnceOnNetworkFailure(() =>
      this.request<CompleteLevelAssessmentResponse>('/profile/level-assessment', {
        method: 'POST',
        idempotencyKey,
        body: jsonRequestBody({ sportCode: 'PADEL', assessmentVersion, answers }),
      }),
    );
  }

  public updateProfilePrivacySettings(
    input: ProfilePrivacyUpdateRequest,
  ): Promise<ProfilePrivacySettings> {
    const idempotencyKey = createCorrelationId();
    return this.retryOnceOnNetworkFailure(() =>
      this.request<ProfilePrivacySettings>('/profile/privacy', {
        method: 'PUT',
        idempotencyKey,
        body: jsonRequestBody(input),
      }),
    );
  }

  public async getBookingPreferences(): Promise<BookingPreferences> {
    return normalizeBookingPreferences(
      await this.request<BookingPreferences>('/profile/booking-preferences'),
    );
  }

  public async updateBookingPreferences(
    input: BookingPreferencesUpdateRequest,
  ): Promise<BookingPreferences> {
    const idempotencyKey = createCorrelationId();
    return normalizeBookingPreferences(
      await this.retryOnceOnNetworkFailure(() =>
        this.request<BookingPreferences>('/profile/booking-preferences', {
          method: 'PUT',
          idempotencyKey,
          body: jsonRequestBody(input),
        }),
      ),
    );
  }

  public getUpcomingBookings(): Promise<UserUpcomingBookings> {
    return this.request<UserUpcomingBookings>('/bookings/upcoming');
  }

  public listActivityHistory(input: ActivityHistoryFilters = {}): Promise<ActivityHistoryPage> {
    const query = new URLSearchParams();
    if (input.kind) query.set('kind', input.kind);
    if (input.status) query.set('status', input.status);
    if (input.cursor) query.set('cursor', input.cursor);
    if (input.limit !== undefined) query.set('limit', String(input.limit));
    const suffix = query.size > 0 ? `?${query.toString()}` : '';
    return this.request<ActivityHistoryPage>(`/bookings/history${suffix}`);
  }

  public startActivityHistoryReadJob(
    input: ActivityHistoryFilters = {},
  ): Promise<BookingScreenReadJob> {
    return this.request<BookingScreenReadJob>('/activity-history-read-jobs', {
      method: 'POST',
      idempotencyKey: createCorrelationId(),
      body: jsonRequestBody(input),
    });
  }

  public submitActivityHistoryReadResult(
    jobId: string,
    commandId: string,
    payload: unknown,
  ): Promise<{
    readonly accepted: boolean;
    readonly replayed: boolean;
    readonly itemCount: number;
  }> {
    return this.request(
      `/activity-history-read-jobs/${encodeURIComponent(jobId)}/results/${encodeURIComponent(commandId)}`,
      {
        method: 'POST',
        idempotencyKey: createCorrelationId(),
        body: jsonRequestBody({ payload }),
      },
    );
  }

  public completeActivityHistoryReadJob(jobId: string): Promise<ActivityHistoryReadCompletion> {
    return this.request<ActivityHistoryReadCompletion>(
      `/activity-history-read-jobs/${encodeURIComponent(jobId)}/complete`,
      {
        method: 'POST',
        idempotencyKey: createCorrelationId(),
        body: jsonRequestBody({}),
      },
    );
  }

  public listBookingRecommendations(
    input: BookingRecommendationFilters = {},
  ): Promise<BookingRecommendationPage> {
    const query = new URLSearchParams({ limit: String(input.limit ?? 6) });
    if (input.preview) query.set('preview', 'true');
    if (input.surface) query.set('surface', input.surface);
    if (input.cursor) query.set('cursor', input.cursor);
    if (input.localDate) query.set('localDate', input.localDate);
    return this.request<BookingRecommendationPage>(
      `/recommendations/bookings?${query.toString()}`,
    ).then((page) => this.resolveRecommendationPhotos(page));
  }

  private resolveRecommendationPhotos(page: BookingRecommendationPage): BookingRecommendationPage {
    return {
      ...page,
      items: page.items.map((item) =>
        item.cardImageUrl
          ? { ...item, cardImageUrl: this.resolveApiMediaUrl(item.cardImageUrl) }
          : item,
      ),
    };
  }

  public recordPromotionEngagement(
    promotionId: string,
    kind: 'IMPRESSION' | 'CLICK',
  ): Promise<{ readonly accepted: boolean }> {
    return this.request<{ readonly accepted: boolean }>(
      `/promotions/${encodeURIComponent(promotionId)}/engagements`,
      {
        method: 'POST',
        idempotencyKey: createCorrelationId(),
        keepalive: true,
        body: jsonRequestBody({ kind }),
      },
    );
  }

  public startBookingScreenReadJob(
    screen: 'FOR_ME',
    localDate: string,
  ): Promise<BookingScreenReadJob>;
  public startBookingScreenReadJob(
    screen: 'FOR_ME' | 'GROUP_TRAININGS' | 'MY_BOOKINGS',
  ): Promise<BookingScreenReadJob>;
  public startBookingScreenReadJob(
    screen: 'FOR_ME' | 'GROUP_TRAININGS' | 'MY_BOOKINGS',
    localDate?: string,
  ): Promise<BookingScreenReadJob> {
    return this.request<BookingScreenReadJob>('/booking-screen-read-jobs', {
      method: 'POST',
      idempotencyKey: createCorrelationId(),
      body: jsonRequestBody({ screen, ...(localDate ? { localDate } : {}) }),
    });
  }

  public startEventCatalogReadJob(
    query: EventCatalogQuery,
    trainingDirectoryVersion?: 2,
  ): Promise<BookingScreenReadJob> {
    return this.request<BookingScreenReadJob>('/booking-screen-read-jobs', {
      method: 'POST',
      signal: AbortSignal.timeout(15_000),
      idempotencyKey: createCorrelationId(),
      body: jsonRequestBody({
        screen: 'EVENT_CATALOG',
        query,
        ...(trainingDirectoryVersion === 2 &&
        this.options.platform === 'web' &&
        this.options.tenantKey === 'local-padel' &&
        query.surface === 'TRAININGS' &&
        query.localDates.length <= 7
          ? { trainingDirectoryVersion: 2 }
          : {}),
      }),
    });
  }

  public continueEventCatalog(cursor: string, limit = 20): Promise<EventCatalogPage> {
    const query = new URLSearchParams({ cursor, limit: String(limit) });
    return this.requestFromRoot<EventCatalogPage>(
      this.apiV2Root,
      `/event-catalog?${query.toString()}`,
      { signal: AbortSignal.timeout(15_000) },
    );
  }

  public submitBookingScreenReadResult(
    jobId: string,
    commandId: string,
    payload: unknown,
  ): Promise<{
    readonly accepted: boolean;
    readonly replayed: boolean;
    readonly itemCount: number;
  }> {
    return this.request(
      `/booking-screen-read-jobs/${encodeURIComponent(jobId)}/results/${encodeURIComponent(commandId)}`,
      {
        method: 'POST',
        signal: AbortSignal.timeout(15_000),
        idempotencyKey: createCorrelationId(),
        body: jsonRequestBody({ payload }),
      },
    );
  }

  public completeBookingScreenReadJob(
    jobId: string,
    limit: number,
    phase?: 'HOME_INITIAL' | 'HOME_TOURNAMENTS' | 'FULL',
  ): Promise<BookingScreenReadCompletion> {
    return this.request<BookingScreenReadCompletion>(
      `/booking-screen-read-jobs/${encodeURIComponent(jobId)}/complete`,
      {
        method: 'POST',
        signal: AbortSignal.timeout(15_000),
        idempotencyKey: createCorrelationId(),
        body: jsonRequestBody({ limit, ...(phase ? { phase } : {}) }),
      },
    ).then((completion) =>
      completion.screen === 'FOR_ME'
        ? { ...completion, page: this.resolveRecommendationPhotos(completion.page) }
        : completion,
    );
  }

  public async getHomeDashboard(): Promise<HomeDashboard> {
    const dashboard = await this.request<HomeDashboard>('/home');
    return {
      ...dashboard,
      ...(Array.isArray(dashboard.locations)
        ? {
            locations: dashboard.locations.map((location) => ({
              ...location,
              imageUrl: location.imageUrl ? this.resolveApiMediaUrl(location.imageUrl) : null,
            })),
          }
        : {}),
      ...(Array.isArray(dashboard.communities)
        ? {
            communities: dashboard.communities.map((community) => ({
              ...community,
              logoUrl: community.logoUrl ? this.resolveApiMediaUrl(community.logoUrl) : null,
            })),
          }
        : {}),
    };
  }

  public async getHomeBase(): Promise<HomeBase> {
    const homeBase = await this.request<HomeBase>('/home/base');
    return {
      ...homeBase,
      communities:
        homeBase.communities.status === 'UNAVAILABLE'
          ? homeBase.communities
          : {
              ...homeBase.communities,
              value: homeBase.communities.value.map((community) => ({
                ...community,
                logoUrl: community.logoUrl ? this.resolveApiMediaUrl(community.logoUrl) : null,
              })),
            },
      locations: homeBase.locations.map((location) => ({
        ...location,
        imageUrl: location.imageUrl ? this.resolveApiMediaUrl(location.imageUrl) : null,
      })),
    };
  }

  public listLegacyGameDiscovery(): Promise<LegacyGameDiscoveryPage> {
    return this.request('/games/legacy-discovery', {
      cache: 'no-store',
      signal: AbortSignal.timeout(15_000),
    });
  }

  public listPublicGames(input: PublicGameFilters = {}): Promise<PublicGameCardPage> {
    const query = new URLSearchParams();
    if (input.stationId) query.set('stationId', input.stationId);
    if (input.startsFrom) query.set('startsFrom', input.startsFrom);
    if (input.startsTo) query.set('startsTo', input.startsTo);
    if (input.kind) query.set('kind', input.kind);
    if (input.levelFrom) query.set('levelFrom', input.levelFrom);
    if (input.levelTo) query.set('levelTo', input.levelTo);
    if (input.availability) query.set('availability', input.availability);
    if (input.limit !== undefined) query.set('limit', String(input.limit));
    if (input.cursor) query.set('cursor', input.cursor);
    const suffix = query.size > 0 ? `?${query.toString()}` : '';
    return this.requestFromRoot<PublicGameCardPage>(this.publicApiRoot, `/games${suffix}`, {
      auth: 'none',
    });
  }

  public listPublicTournamentSummaries(
    input: PublicTournamentFilters,
  ): Promise<PublicTournamentSummaryPage> {
    const query = new URLSearchParams({
      dateFrom: input.dateFrom,
      dateTo: input.dateTo,
    });
    if (input.availability) query.set('availability', input.availability);
    if (input.limit !== undefined) query.set('limit', String(input.limit));
    if (input.cursor) query.set('cursor', input.cursor);
    return this.requestFromRoot<PublicTournamentSummaryPage>(
      this.publicApiRoot,
      `/tournaments?${query.toString()}`,
      { auth: 'none', ...(input.signal ? { signal: input.signal } : {}) },
    );
  }

  public getPublicTournamentSummary(
    summaryId: string,
    input: PublicTournamentSummaryRange,
  ): Promise<PublicTournamentSummary> {
    const query = new URLSearchParams({
      dateFrom: input.dateFrom,
      dateTo: input.dateTo,
    });
    return this.requestFromRoot<PublicTournamentSummary>(
      this.publicApiRoot,
      `/tournaments/${encodeURIComponent(summaryId)}?${query.toString()}`,
      { auth: 'none' },
    );
  }

  public async getTournamentChatReadPosition(
    tournamentId: string,
  ): Promise<TournamentChatReadPosition> {
    const value = await this.request<unknown>(
      `/tournaments/${encodeURIComponent(tournamentId)}/chat/read-position`,
      { cache: 'no-store', retryOnUnauthorized: false },
    );
    return parseTournamentChatReadPosition(value, tournamentId);
  }
  public async advanceTournamentChatRead(
    tournamentId: string,
    input: TournamentChatReadRequest,
    assertCurrent?: () => void,
  ): Promise<TournamentChatReadReceipt> {
    const token = this.getAccessToken();
    if (!token) throw new TournamentChatError('TOURNAMENT_CHAT_FORBIDDEN', 403);
    const request = parseTournamentChatReadRequest(input);
    const hash = await tournamentChatReadHash(tournamentId, request);
    assertCurrent?.();
    if (this.getAccessToken() !== token)
      throw new TournamentChatError('TOURNAMENT_CHAT_FORBIDDEN', 403);
    const value = await this.request<unknown>(
      `/tournaments/${encodeURIComponent(tournamentId)}/chat/read-requests`,
      {
        method: 'POST',
        body: JSON.stringify(request),
        idempotencyKey: request.requestId,
        retryOnUnauthorized: false,
      },
    );
    assertCurrent?.();
    return parseTournamentChatReadReceipt(value, tournamentId, request.requestId, hash);
  }
  public async getTournamentChatReadRequest(
    tournamentId: string,
    requestId: string,
  ): Promise<TournamentChatReadReceipt> {
    const value = await this.request<unknown>(
      `/tournaments/${encodeURIComponent(tournamentId)}/chat/read-requests/${encodeURIComponent(requestId)}`,
      { cache: 'no-store', retryOnUnauthorized: false },
    );
    return parseTournamentChatReadReceipt(value, tournamentId, requestId);
  }
  public async sendTournamentChatMessage(
    tournamentId: string,
    input: TournamentChatRequest,
    assertCurrent?: () => void,
  ): Promise<TournamentChatReceipt> {
    const token = this.getAccessToken();
    if (!token) throw new TournamentChatError('TOURNAMENT_CHAT_FORBIDDEN', 403);
    const request = parseTournamentChatRequest(input);
    const hash = await tournamentChatRequestHash(tournamentId, request);
    assertCurrent?.();
    if (this.getAccessToken() !== token)
      throw new TournamentChatError('TOURNAMENT_CHAT_FORBIDDEN', 403);
    const value = await this.request<unknown>(
      `/tournaments/${encodeURIComponent(tournamentId)}/chat/message-requests`,
      {
        method: 'POST',
        body: JSON.stringify(request),
        idempotencyKey: request.requestId,
        retryOnUnauthorized: false,
      },
    );
    assertCurrent?.();
    return parseTournamentChatReceipt(value, tournamentId, request.requestId, hash);
  }
  public async getTournamentChatRequest(
    tournamentId: string,
    requestId: string,
  ): Promise<TournamentChatReceipt> {
    const value = await this.request<unknown>(
      `/tournaments/${encodeURIComponent(tournamentId)}/chat/message-requests/${encodeURIComponent(requestId)}`,
      { cache: 'no-store', retryOnUnauthorized: false },
    );
    return parseTournamentChatReceipt(value, tournamentId, requestId);
  }
  public async getTournamentChatHistory(
    tournamentId: string,
    limit = 50,
    cursor?: string,
  ): Promise<TournamentChatPage> {
    const query = new URLSearchParams({ limit: String(limit), ...(cursor ? { cursor } : {}) });
    const value = await this.request<unknown>(
      `/tournaments/${encodeURIComponent(tournamentId)}/chat/messages?${query}`,
      { cache: 'no-store', retryOnUnauthorized: false },
    );
    return parseTournamentChatPage(value, tournamentId, limit, cursor);
  }
  public commandTournament(
    tournamentId: string,
    input: TournamentLocalInput,
    idempotencyKey: string,
  ): Promise<TournamentLocalResult> {
    return this.request<TournamentLocalResult>(
      `/tournaments/${encodeURIComponent(tournamentId)}/registrations`,
      { method: 'POST', body: JSON.stringify(input), idempotencyKey, retryOnUnauthorized: false },
    );
  }
  public retryTournament(
    tournamentId: string,
    operationId: string,
    idempotencyKey: string,
  ): Promise<TournamentLocalResult> {
    return this.request<TournamentLocalResult>(
      `/tournaments/${encodeURIComponent(tournamentId)}/registration-operations/${encodeURIComponent(operationId)}/retry`,
      { method: 'POST', idempotencyKey, retryOnUnauthorized: false },
    );
  }
  public getTournamentRegistration(
    tournamentId: string,
    selector: { operationId?: string; idempotencyKey?: string } = {},
  ): Promise<TournamentLocalStatus> {
    return this.request<TournamentLocalStatus>(
      `/tournaments/${encodeURIComponent(tournamentId)}/registration-operation${selector.operationId ? '?operationId=' + encodeURIComponent(selector.operationId) : ''}`,
      {
        cache: 'no-store',
        retryOnUnauthorized: false,
        ...(selector.idempotencyKey ? { idempotencyKey: selector.idempotencyKey } : {}),
      },
    );
  }

  public getTournamentParticipants(tournamentId: string): Promise<TournamentParticipantRoster> {
    return this.request<TournamentParticipantRoster>(
      `/tournaments/${encodeURIComponent(tournamentId)}/participants`,
    );
  }

  public getPublicGiftCertificateCatalog(): Promise<PublicGiftCertificateCatalog> {
    return this.requestFromRoot<PublicGiftCertificateCatalog>(
      this.publicApiRoot,
      '/gift-certificate-catalog',
      { auth: 'none' },
    );
  }

  public recordGiftCertificateOpening(designId: string, openingId: string): Promise<void> {
    return this.requestFromRoot<void>(this.publicApiRoot, '/gift-certificate-openings', {
      method: 'POST',
      auth: 'none',
      credentials: 'omit',
      keepalive: true,
      body: jsonRequestBody({ designId, openingId }),
    });
  }

  public createPublicGiftCertificateOrder(
    input: CreateGiftCertificateOrderRequest,
    analyticsOpeningId?: string,
  ): Promise<GiftCertificateOrderCommandResult> {
    const idempotencyKey = createCorrelationId();
    return this.retryOnceOnNetworkFailure(() =>
      this.requestFromRoot<GiftCertificateOrderCommandResult>(
        this.publicApiRoot,
        '/gift-certificate-orders',
        {
          method: 'POST',
          auth: 'none',
          credentials: 'include',
          idempotencyKey,
          ...(analyticsOpeningId
            ? { headers: { 'X-Gift-Certificate-Opening': analyticsOpeningId } }
            : {}),
          body: jsonRequestBody(input),
        },
      ),
    );
  }

  public getPublicGiftCertificateOrder(orderId: string): Promise<GiftCertificateOrder> {
    return this.requestFromRoot<GiftCertificateOrder>(
      this.publicApiRoot,
      `/gift-certificate-orders/${encodeURIComponent(orderId)}`,
      { auth: 'none', credentials: 'include' },
    );
  }

  public downloadPublicGiftCertificate(orderId: string): Promise<Blob> {
    return this.downloadFromRoot(
      this.publicApiRoot,
      `/gift-certificate-orders/${encodeURIComponent(orderId)}/certificate.pdf`,
      'none',
      'include',
    );
  }

  public getPublicGiftCertificateBankTestProviders(): Promise<{
    readonly providers: readonly GiftCertificateBankTestProvider[];
  }> {
    return this.requestFromRoot(this.publicApiRoot, '/gift-certificate-bank-test', {
      auth: 'none',
    });
  }

  public reconcilePublicGiftCertificateBankTestPayment(orderId: string): Promise<void> {
    return this.requestFromRoot(
      this.publicApiRoot,
      `/gift-certificate-orders/${encodeURIComponent(orderId)}/bank-test-reconcile`,
      {
        method: 'POST',
        auth: 'none',
        credentials: 'include',
        idempotencyKey: createCorrelationId(),
      },
    );
  }

  public createPublicGiftCertificatePaymentIntent(
    orderId: string,
    provider?: GiftCertificateBankTestProvider,
  ): Promise<GiftCertificatePaymentIntent> {
    const idempotencyKey = createCorrelationId();
    return this.retryOnceOnNetworkFailure(() =>
      this.requestFromRoot<GiftCertificatePaymentIntent>(
        this.publicApiRoot,
        `/gift-certificate-orders/${encodeURIComponent(orderId)}/payment-intents`,
        {
          method: 'POST',
          auth: 'none',
          credentials: 'include',
          idempotencyKey,
          ...(provider ? { body: jsonRequestBody({ provider }) } : {}),
        },
      ),
    );
  }

  public confirmPublicGiftCertificateSandboxPayment(
    paymentId: string,
  ): Promise<GiftCertificatePaymentConfirmation> {
    const idempotencyKey = createCorrelationId();
    return this.retryOnceOnNetworkFailure(() =>
      this.requestFromRoot<GiftCertificatePaymentConfirmation>(
        this.publicApiRoot,
        `/gift-certificate-payments/${encodeURIComponent(paymentId)}/sandbox-confirm`,
        { method: 'POST', auth: 'none', credentials: 'include', idempotencyKey, body: '{}' },
      ),
    );
  }

  public createGiftCertificateOrder(
    input: CreateGiftCertificateOrderRequest,
    analyticsOpeningId?: string,
  ): Promise<GiftCertificateOrderCommandResult> {
    const idempotencyKey = createCorrelationId();
    return this.retryOnceOnNetworkFailure(() =>
      this.request<GiftCertificateOrderCommandResult>('/gift-certificate-orders', {
        method: 'POST',
        idempotencyKey,
        ...(analyticsOpeningId
          ? { headers: { 'X-Gift-Certificate-Opening': analyticsOpeningId } }
          : {}),
        body: jsonRequestBody(input),
      }),
    );
  }

  public getGiftCertificateOrder(orderId: string): Promise<GiftCertificateOrder> {
    return this.request<GiftCertificateOrder>(
      `/gift-certificate-orders/${encodeURIComponent(orderId)}`,
    );
  }

  public downloadGiftCertificate(orderId: string): Promise<Blob> {
    return this.downloadFromRoot(
      this.apiRoot,
      `/gift-certificate-orders/${encodeURIComponent(orderId)}/certificate.pdf`,
      'required',
      'same-origin',
    );
  }

  public createGiftCertificatePaymentIntent(
    orderId: string,
  ): Promise<GiftCertificatePaymentIntent> {
    const idempotencyKey = createCorrelationId();
    return this.retryOnceOnNetworkFailure(() =>
      this.request<GiftCertificatePaymentIntent>(
        `/gift-certificate-orders/${encodeURIComponent(orderId)}/payment-intents`,
        { method: 'POST', idempotencyKey },
      ),
    );
  }

  public confirmGiftCertificateSandboxPayment(
    paymentId: string,
  ): Promise<GiftCertificatePaymentConfirmation> {
    const idempotencyKey = createCorrelationId();
    return this.retryOnceOnNetworkFailure(() =>
      this.request<GiftCertificatePaymentConfirmation>(
        `/gift-certificate-payments/${encodeURIComponent(paymentId)}/sandbox-confirm`,
        { method: 'POST', idempotencyKey, body: '{}' },
      ),
    );
  }

  public listMyGames(
    input: {
      readonly scope?: 'UPCOMING' | 'HISTORY';
      readonly limit?: number;
      readonly cursor?: string;
    } = {},
  ): Promise<GameCardPage> {
    const query = new URLSearchParams();
    if (input.scope) query.set('scope', input.scope);
    if (input.limit !== undefined) query.set('limit', String(input.limit));
    if (input.cursor) query.set('cursor', input.cursor);
    const suffix = query.size > 0 ? `?${query.toString()}` : '';
    return this.request<GameCardPage>(`/games${suffix}`);
  }

  public quoteManagedSubscriptionRuntimeWarn(
    input: ManagedSubscriptionWarnQuoteRequest,
    options: { readonly idempotencyKey?: string } = {},
  ): Promise<ManagedSubscriptionWarnQuoteResponse> {
    const idempotencyKey = options.idempotencyKey ?? createCorrelationId();
    return this.retryOnceOnNetworkFailure(() =>
      this.request<ManagedSubscriptionWarnQuoteResponse>('/subscription-runtime/quote', {
        method: 'POST',
        auth: 'required',
        cache: 'no-store',
        idempotencyKey,
        body: jsonRequestBody(input),
      }),
    );
  }

  /** ADR 0028: one fresh LK1-attested list; PadlHub UUIDs only, display-only state. */
  public listJoinableSubscriptions(): Promise<JoinableSubscriptions> {
    return this.request<JoinableSubscriptions>('/subscriptions/joinable', {
      auth: 'required',
      cache: 'no-store',
      retryOnUnauthorized: false,
    });
  }

  public getGameJoinConditions(
    gameId: string,
    input: { readonly expectedRevision: number; readonly subscriptionInstanceId: string },
  ): Promise<GameJoinConditions> {
    const query = new URLSearchParams({
      expectedRevision: String(input.expectedRevision),
      subscriptionInstanceId: input.subscriptionInstanceId,
    });
    return this.request<GameJoinConditions>(
      `/games/${encodeURIComponent(gameId)}/join-conditions?${query.toString()}`,
      { auth: 'required', cache: 'no-store', retryOnUnauthorized: false },
    );
  }

  public getGame(gameId: string): Promise<GameCard> {
    return this.request<{ readonly game: GameCard }>(`/games/${encodeURIComponent(gameId)}`).then(
      ({ game }) => game,
    );
  }

  public createGame(
    input: CreateGameRequest,
    options: { readonly idempotencyKey?: string } = {},
  ): Promise<GameCommandResult> {
    const idempotencyKey = options.idempotencyKey ?? createCorrelationId();
    return this.retryOnceOnNetworkFailure(() =>
      this.request<GameCommandResult>('/games', {
        method: 'POST',
        idempotencyKey,
        body: jsonRequestBody(input),
      }),
    );
  }

  public issueCustomerDisplay(
    operationId: string,
    signal: AbortSignal,
  ): Promise<{
    receiptId: string;
    templateCode: 'PAID';
    locale: 'ru-RU';
    expiresAt: string;
  }> {
    if (this.options.sessionMode === 'memory' || !this.accessToken)
      return Promise.reject(this.sessionChangedError());
    return this.request('/customer-displays', {
      method: 'POST',
      idempotencyKey: crypto.randomUUID(),
      body: jsonRequestBody({ action: 'issue', operationId }),
      cache: 'no-store',
      credentials: 'omit',
      redirect: 'error',
      retryOnUnauthorized: false,
      signal,
    });
  }

  public confirmCustomerDisplay(
    receiptId: string,
    signal: AbortSignal,
  ): Promise<{
    id: string;
    replayed: boolean;
  }> {
    if (this.options.sessionMode === 'memory' || !this.accessToken)
      return Promise.reject(this.sessionChangedError());
    return this.request('/customer-displays', {
      method: 'POST',
      idempotencyKey: crypto.randomUUID(),
      body: jsonRequestBody({
        action: 'confirm',
        receiptId,
        templateCode: 'PAID',
        locale: 'ru-RU',
      }),
      cache: 'no-store',
      credentials: 'omit',
      redirect: 'error',
      retryOnUnauthorized: false,
      signal,
    });
  }

  /**
   * Managed commercial (paid) CREATE. The caller owns the idempotency key: a lost response is
   * recovered by reading the same operation, never by a new POST with a different key. Network
   * retries and auth-refresh replays are disabled for this command.
   *
   * Server-side the request is additive: `subscriptionInstanceId`/`priceConsent` are accepted only
   * while the managed contour is enabled; with the contour disabled the legacy strict body applies
   * and a paid create keeps the existing `GAME_PAYMENT_REQUIRED` refusal.
   */
  public getSubscriptionPurchaseCapability(): Promise<{
    contractVersion: 1;
    available: boolean;
    offers: { id: string; title: string }[];
  }> {
    return this.request('/subscription-purchase-operations/capability', {
      cache: 'no-store',
      retryOnUnauthorized: false,
    });
  }
  public quoteSubscriptionPurchase(
    offerId: string,
    key: string,
  ): Promise<SubscriptionPurchaseQuote> {
    return this.request('/subscription-purchase-operations/quote', {
      method: 'POST',
      idempotencyKey: key,
      body: jsonRequestBody({ offerId }),
      cache: 'no-store',
      retryOnUnauthorized: false,
    });
  }
  public purchaseSubscription(
    input: SubscriptionPurchaseConsent,
    key: string,
  ): Promise<SubscriptionPurchaseResult> {
    return this.request('/subscription-purchase-operations', {
      method: 'POST',
      idempotencyKey: key,
      body: jsonRequestBody(input),
      cache: 'no-store',
      retryOnUnauthorized: false,
    });
  }
  public getSubscriptionPurchase(key: string): Promise<SubscriptionPurchaseResult> {
    return this.request('/subscription-purchase-operations/by-key', {
      headers: { 'Idempotency-Key': key },
      cache: 'no-store',
      retryOnUnauthorized: false,
    });
  }
  public reconcileSubscriptionPurchase(
    id: string,
    key: string,
  ): Promise<SubscriptionPurchaseResult> {
    return this.request(
      '/subscription-purchase-operations/' + encodeURIComponent(id) + '/reconcile',
      {
        method: 'POST',
        idempotencyKey: key,
        body: jsonRequestBody({}),
        cache: 'no-store',
        retryOnUnauthorized: false,
      },
    );
  }
  public launchSubscriptionPayment(id: string, key: string): Promise<SubscriptionPaymentLaunch> {
    return this.request(
      '/subscription-purchase-operations/' + encodeURIComponent(id) + '/payment-launch',
      {
        method: 'POST',
        idempotencyKey: key,
        body: jsonRequestBody({}),
        cache: 'no-store',
        retryOnUnauthorized: false,
      },
    );
  }
  public getQuarterCreateLocations(): Promise<{
    items: { stationId: string; courtId: string; stationTitle: string; courtName: string }[];
  }> {
    return this.request('/game-create-operations/locations', {
      cache: 'no-store',
      retryOnUnauthorized: false,
    });
  }
  public getQuarterCreateCapability(): Promise<{ contractVersion: 1; available: boolean }> {
    return this.request('/game-create-operations/capability', {
      cache: 'no-store',
      retryOnUnauthorized: false,
    });
  }
  public createQuarterGame(input: QuarterCreateInput, key: string): Promise<QuarterCreateResult> {
    return this.request('/game-create-operations', {
      method: 'POST',
      idempotencyKey: key,
      body: jsonRequestBody(input),
      retryOnUnauthorized: false,
      cache: 'no-store',
    });
  }
  public getQuarterCreateOperation(key: string): Promise<QuarterCreateResult> {
    return this.request('/game-create-operations/by-key', {
      headers: { 'Idempotency-Key': key },
      retryOnUnauthorized: false,
      cache: 'no-store',
    });
  }
  public reconcileQuarterCreateOperation(
    id: string,
    input: QuarterCreateInput,
    key: string,
  ): Promise<QuarterCreateResult> {
    return this.request('/game-create-operations/' + encodeURIComponent(id) + '/reconcile', {
      method: 'POST',
      idempotencyKey: key,
      body: jsonRequestBody(input),
      retryOnUnauthorized: false,
      cache: 'no-store',
    });
  }
  public createPaidGame(
    input: CreateGameRequest,
    idempotencyKey: string,
  ): Promise<GameCommandResult> {
    return this.request<GameCommandResult>('/games', {
      method: 'POST',
      idempotencyKey,
      body: jsonRequestBody(input),
      retryOnUnauthorized: false,
      cache: 'no-store',
    });
  }

  public getWholeCourtCheckoutOffer(): Promise<{ readonly offer: WholeCourtCheckoutOffer | null }> {
    return this.request('/games/whole-court-offer', { cache: 'no-store' });
  }

  public advanceWholeCourtCheckout(
    operationId: string,
    idempotencyKey: string,
    mode: 'reserve' | 'confirm',
  ): Promise<GameCommandResult> {
    return this.request(`/game-operations/${encodeURIComponent(operationId)}/whole-court`, {
      method: 'POST',
      idempotencyKey,
      body: jsonRequestBody({ mode }),
      cache: 'no-store',
      retryOnUnauthorized: false,
    });
  }

  public cancelGame(gameId: string, input: CancelGameRequest): Promise<GameCommandResult> {
    return this.gameCommand(gameId, '/cancel', 'POST', input);
  }

  public joinGame(
    gameId: string,
    expectedRevision?: number,
    invitationId?: string,
  ): Promise<GameCommandResult> {
    return this.gameCommand(gameId, '/join', 'POST', { expectedRevision, invitationId });
  }

  /**
   * Paid JOIN through the existing owner of booking/entitlement. The caller owns the idempotency key:
   * a lost response must be recovered by reading the same operation, never by a new POST with a new key.
   * Network retries and auth-refresh replays are disabled for this command.
   */
  public async joinPaidGame(
    gameId: string,
    input: PaidGameJoinRequest,
    idempotencyKey: string,
  ): Promise<GameCommandResult> {
    const attempt = Object.freeze({
      ...input,
      priceConsent: Object.freeze({ ...input.priceConsent }),
    });
    try {
      return await this.request<GameCommandResult>(`/games/${encodeURIComponent(gameId)}/join`, {
        method: 'POST',
        idempotencyKey,
        body: jsonRequestBody(attempt),
        retryOnUnauthorized: false,
        cache: 'no-store',
      });
    } catch (error) {
      if (error instanceof ApiClientError && error.status < 500) throw error;
      throw new GameJoinAttemptUncertainError(
        gameId,
        idempotencyKey,
        error instanceof ApiClientError ? error.correlationId : '',
      );
    }
  }

  /**
   * Recovery by the original key. Returns the same commercial operation even when the JOIN response
   * was lost; it never dispatches a replacement booking.
   */
  public getPaidJoinOperation(gameId: string, idempotencyKey: string): Promise<GameCommandResult> {
    return this.request<GameCommandResult>(`/games/${encodeURIComponent(gameId)}/join-operation`, {
      cache: 'no-store',
      retryOnUnauthorized: false,
      idempotencyKey,
    });
  }

  public listTrainingCatalogue(query: EventCatalogQuery): Promise<EventCatalogPage> {
    if (query.surface !== 'TRAININGS')
      return Promise.reject(new Error('TRAINING_CATALOGUE_INPUT_INVALID'));
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(query)) {
      if (key === 'surface' || value === undefined) continue;
      params.set(key, Array.isArray(value) ? value.join(',') : String(value));
    }
    return this.request<EventCatalogPage>(`/trainings/catalog?${params.toString()}`, {
      cache: 'no-store',
      retryOnUnauthorized: this.options.platform === 'web' && Boolean(this.authenticatedPrincipal),
    });
  }

  public continueTrainingCatalogue(cursor: string, limit = 20): Promise<EventCatalogPage> {
    const params = new URLSearchParams({ cursor, limit: String(limit) });
    return this.request<EventCatalogPage>(`/trainings/catalog?${params.toString()}`, {
      cache: 'no-store',
      retryOnUnauthorized: this.options.platform === 'web' && Boolean(this.authenticatedPrincipal),
    });
  }

  public registerTraining(
    trainingId: string,
    input: { dateHint: string; subscriptionId: string },
    idempotencyKey: string,
  ): Promise<TrainingRegistrationResult> {
    return this.request<TrainingRegistrationResult>(
      `/trainings/${encodeURIComponent(trainingId)}/registrations`,
      { method: 'POST', body: JSON.stringify(input), idempotencyKey, retryOnUnauthorized: false },
    );
  }
  public getTrainingRegistration(
    trainingId: string,
    idempotencyKey: string,
  ): Promise<TrainingRegistrationResult> {
    return this.request<TrainingRegistrationResult>(
      `/trainings/${encodeURIComponent(trainingId)}/registration-operation`,
      { cache: 'no-store', idempotencyKey, retryOnUnauthorized: false },
    );
  }

  public leaveGame(
    gameId: string,
    options?: { readonly idempotencyKey?: string },
  ): Promise<GameCommandResult> {
    if (options?.idempotencyKey !== undefined)
      return this.request<GameCommandResult>(
        `/games/${encodeURIComponent(gameId)}/participants/me`,
        {
          method: 'DELETE',
          idempotencyKey: options.idempotencyKey,
          retryOnUnauthorized: false,
        },
      );
    return this.gameCommand(gameId, '/participants/me', 'DELETE');
  }

  /** Read-only recovery. A missing response/404 never authorizes a replacement leave key. */
  public getManagedLeaveOperation(
    gameId: string,
    idempotencyKey: string,
  ): Promise<GameCommandResult> {
    return this.request<GameCommandResult>(`/games/${encodeURIComponent(gameId)}/leave-operation`, {
      cache: 'no-store',
      retryOnUnauthorized: false,
      idempotencyKey,
    });
  }

  /** Restrictive recovery: this route cannot start a new SELF LEAVE, including on an older API. */
  public reconcileManagedLeaveOperation(
    gameId: string,
    idempotencyKey: string,
  ): Promise<GameCommandResult> {
    return this.request<GameCommandResult>(
      `/games/${encodeURIComponent(gameId)}/leave-operation/reconcile`,
      {
        method: 'POST',
        headers: { 'Idempotency-Key': idempotencyKey },
        retryOnUnauthorized: false,
      },
    );
  }

  public joinGameWaitlist(gameId: string, invitationId?: string): Promise<GameCommandResult> {
    return this.gameCommand(gameId, '/waitlist', 'POST', { invitationId });
  }

  public leaveGameWaitlist(gameId: string): Promise<GameCommandResult> {
    return this.gameCommand(gameId, '/waitlist/me', 'DELETE');
  }

  public submitGameResult(
    gameId: string,
    input: SubmitGameResultRequest,
  ): Promise<GameCommandResult> {
    return this.gameCommand(gameId, '/result-submissions', 'POST', input);
  }

  public confirmGameResult(gameId: string, submissionId: string): Promise<GameCommandResult> {
    return this.gameCommand(
      gameId,
      `/result-submissions/${encodeURIComponent(submissionId)}/confirm`,
      'POST',
    );
  }

  public disputeGameResult(
    gameId: string,
    submissionId: string,
    input: DisputeGameResultRequest,
  ): Promise<GameCommandResult> {
    return this.gameCommand(
      gameId,
      `/result-submissions/${encodeURIComponent(submissionId)}/dispute`,
      'POST',
      input,
    );
  }

  public getGameOperation(operationId: string): Promise<GameCommandResult> {
    return this.request<GameCommandResult>(`/game-operations/${encodeURIComponent(operationId)}`);
  }

  public reconcilePaidJoinOperation(operationId: string): Promise<GameCommandResult> {
    return this.request<GameCommandResult>(
      `/game-operations/${encodeURIComponent(operationId)}/reconcile`,
      {
        method: 'POST',
        idempotencyKey: `join-reconcile:${operationId}`,
        cache: 'no-store',
        retryOnUnauthorized: false,
      },
    );
  }

  public getBookedOperation(operationId: string): Promise<BookedOperationReadOutcome> {
    return this.request<BookedOperationReadOutcome>(
      `/booked-operations/${encodeURIComponent(operationId)}`,
      { cache: 'no-store' },
    );
  }
  public async admitBookedOperation(
    body: BookedOperationAdmissionRequest,
    idempotencyKey: string,
  ): Promise<BookedOperationReadOutcome> {
    const attempt = Object.freeze({ ...body, target: Object.freeze({ ...body.target }) });
    try {
      return await this.request<BookedOperationReadOutcome>('/booked-operation-admissions', {
        method: 'POST',
        body: JSON.stringify(attempt),
        idempotencyKey,
        retryOnUnauthorized: false,
        headers: { 'Content-Type': 'application/json' },
        cache: 'no-store',
      });
    } catch (error) {
      if (error instanceof ApiClientError && error.status < 500) throw error;
      throw new BookedOperationAdmissionUncertainError(
        attempt,
        idempotencyKey,
        error instanceof ApiClientError ? error.correlationId : '',
      );
    }
  }

  public listGameTestCourts(): Promise<GameTestCourtList> {
    return this.request<GameTestCourtList>('/games/test-courts', { cache: 'no-store' });
  }

  public async listLocations(): Promise<LocationList> {
    const locations = await this.request<LocationList>('/locations');
    return {
      ...locations,
      items: locations.items.map((location) => ({
        ...location,
        coverImageUrl: location.coverImageUrl
          ? this.resolveApiMediaUrl(location.coverImageUrl)
          : null,
      })),
    };
  }

  public async getLocation(locationId: string): Promise<LocationDetail> {
    const location = await this.request<LocationDetail>(
      `/locations/${encodeURIComponent(locationId)}`,
    );
    return {
      ...location,
      gallery: location.gallery.map((image) => ({
        ...image,
        url: this.resolveApiMediaUrl(image.url),
      })),
    };
  }

  public async listMyCommunities(
    input: { readonly limit?: number; readonly cursor?: string } = {},
  ): Promise<CommunityMembershipPage> {
    const query = new URLSearchParams();
    if (input.limit !== undefined) query.set('limit', String(input.limit));
    if (input.cursor) query.set('cursor', input.cursor);
    const suffix = query.size > 0 ? `?${query.toString()}` : '';
    const page = await this.request<CommunityMembershipPage>(`/communities/mine${suffix}`);
    return {
      ...page,
      items: page.items.map((community) => ({
        ...community,
        logoUrl: community.logoUrl ? this.resolveApiMediaUrl(community.logoUrl) : null,
      })),
    };
  }

  public listConversations(limit = 50): Promise<ConversationPage> {
    const query = new URLSearchParams({ limit: String(limit) });
    return this.request<ConversationPage>(`/conversations?${query.toString()}`);
  }

  public issueMessagingRealtimeTicket(): Promise<MessagingRealtimeTicket> {
    return this.request<MessagingRealtimeTicket>('/messaging/realtime-ticket', {
      method: 'POST',
    });
  }

  public createDirectConversation(otherUserId: string): Promise<CreateDirectConversationResult> {
    const idempotencyKey = createCorrelationId();
    return this.retryOnceOnNetworkFailure(() =>
      this.request<CreateDirectConversationResult>('/conversations/direct', {
        method: 'POST',
        idempotencyKey,
        body: jsonRequestBody({ otherUserId }),
      }),
    );
  }

  public discoverCommunities(
    input: CommunityDiscoveryFilters = {},
  ): Promise<CommunityDiscoveryPage> {
    const query = new URLSearchParams();
    if (input.query) query.set('query', input.query);
    if (input.limit !== undefined) query.set('limit', String(input.limit));
    if (input.cursor) query.set('cursor', input.cursor);
    const suffix = query.size > 0 ? `?${query.toString()}` : '';
    return this.request<CommunityDiscoveryPage>(`/communities${suffix}`);
  }

  public getCommunityDetail(communityId: string): Promise<CommunityDetailView> {
    return this.request<CommunityDetailView>(`/communities/${encodeURIComponent(communityId)}`);
  }

  public getMyCommunityMembershipState(communityId: string): Promise<CommunityOwnMembershipState> {
    return this.request<CommunityOwnMembershipState>(
      `/communities/${encodeURIComponent(communityId)}/members/me`,
    );
  }

  public joinOrRequestCommunityMembership(
    communityId: string,
    input: CommunityMembershipRevisionRequest,
  ): Promise<CommunityOwnMembershipState> {
    const idempotencyKey = createCorrelationId();
    return this.retryOnceOnNetworkFailure(() =>
      this.request<CommunityOwnMembershipState>(
        `/communities/${encodeURIComponent(communityId)}/members/me/join`,
        {
          method: 'POST',
          idempotencyKey,
          body: jsonRequestBody(input),
        },
      ),
    );
  }

  public cancelMyCommunityJoinRequest(
    communityId: string,
    requestId: string,
    input: CommunityJoinRequestCancelRequest,
  ): Promise<CommunityOwnMembershipState> {
    const idempotencyKey = createCorrelationId();
    return this.retryOnceOnNetworkFailure(() =>
      this.request<CommunityOwnMembershipState>(
        `/communities/${encodeURIComponent(communityId)}/join-requests/${encodeURIComponent(requestId)}/cancel`,
        {
          method: 'POST',
          idempotencyKey,
          body: jsonRequestBody(input),
        },
      ),
    );
  }

  public leaveCommunity(
    communityId: string,
    input: CommunityMembershipRevisionRequest,
  ): Promise<CommunityOwnMembershipState> {
    const idempotencyKey = createCorrelationId();
    return this.retryOnceOnNetworkFailure(() =>
      this.request<CommunityOwnMembershipState>(
        `/communities/${encodeURIComponent(communityId)}/members/me/leave`,
        {
          method: 'POST',
          idempotencyKey,
          body: jsonRequestBody(input),
        },
      ),
    );
  }

  public transferCommunityOwnership(
    communityId: string,
    input: CommunityOwnershipTransferRequest,
  ): Promise<CommunityOwnershipTransferState> {
    const idempotencyKey = createCorrelationId();
    return this.retryOnceOnNetworkFailure(() =>
      this.request<CommunityOwnershipTransferState>(
        `/communities/${encodeURIComponent(communityId)}/ownership-transfers`,
        {
          method: 'POST',
          idempotencyKey,
          body: jsonRequestBody(input),
        },
      ),
    );
  }

  public listCommunityFeed(
    communityId: string,
    input: { readonly limit?: number; readonly cursor?: string } = {},
  ): Promise<CommunityFeedPage> {
    const query = new URLSearchParams();
    if (input.limit !== undefined) query.set('limit', String(input.limit));
    if (input.cursor) query.set('cursor', input.cursor);
    const suffix = query.size > 0 ? `?${query.toString()}` : '';
    return this.request<CommunityFeedPage>(
      `/communities/${encodeURIComponent(communityId)}/feed${suffix}`,
      { cache: 'no-store' },
    );
  }

  public recoverCommunityEvents(
    communityId: string,
    input: { readonly afterSequence?: number; readonly limit?: number } = {},
  ): Promise<CommunityRealtimeEventPage> {
    const query = new URLSearchParams();
    if (input.afterSequence !== undefined) {
      query.set('afterSequence', String(input.afterSequence));
    }
    if (input.limit !== undefined) query.set('limit', String(input.limit));
    const suffix = query.size > 0 ? `?${query.toString()}` : '';
    return this.request<CommunityRealtimeEventPage>(
      `/communities/${encodeURIComponent(communityId)}/events${suffix}`,
      { cache: 'no-store' },
    );
  }

  public createCommunityPost(
    communityId: string,
    input: CommunityPostCreateRequest,
  ): Promise<CommunityPost> {
    return this.communityContentCommand(
      `/communities/${encodeURIComponent(communityId)}/posts`,
      'POST',
      input,
    );
  }

  public issueCommunityMediaUpload(
    communityId: string,
    input: CommunityMediaUploadIssueRequest,
  ): Promise<CommunityMediaUploadIssued> {
    return this.communityContentCommand(
      `/communities/${encodeURIComponent(communityId)}/media/uploads`,
      'POST',
      input,
    );
  }

  public finalizeCommunityMediaUpload(
    communityId: string,
    mediaId: string,
    input: CommunityMediaFinalizeRequest,
  ): Promise<CommunityMediaStatus> {
    return this.communityContentCommand(
      `/communities/${encodeURIComponent(communityId)}/media/${encodeURIComponent(mediaId)}/finalize`,
      'POST',
      input,
    );
  }

  public getCommunityMediaStatus(
    communityId: string,
    mediaId: string,
  ): Promise<CommunityMediaStatus> {
    return this.request<CommunityMediaStatus>(
      `/communities/${encodeURIComponent(communityId)}/media/${encodeURIComponent(mediaId)}`,
      { cache: 'no-store' },
    );
  }

  public downloadCommunityMediaVariant(
    communityId: string,
    mediaId: string,
    variant: CommunityMediaVariantName,
  ): Promise<Blob> {
    return this.downloadFromRoot(
      this.apiRoot,
      `/communities/${encodeURIComponent(communityId)}/media/${encodeURIComponent(mediaId)}/variants/${encodeURIComponent(variant)}`,
      'required',
      'same-origin',
      createCorrelationId(),
      true,
      'image/webp',
    );
  }

  /**
   * Chat attachment bytes. The route answers 302 to a short-lived signed URL and the fetch follows
   * it with the bearer token; a browser cannot send that header from an `<img src>`, so a reader is
   * handed a blob it turns into an object URL.
   */
  public downloadConversationMedia(
    conversationId: string,
    mediaId: string,
    accept = 'application/octet-stream',
  ): Promise<Blob> {
    return this.downloadFromRoot(
      this.apiRoot,
      `/conversations/${encodeURIComponent(conversationId)}/media/${encodeURIComponent(mediaId)}/content`,
      'required',
      'same-origin',
      createCorrelationId(),
      true,
      accept,
    );
  }

  public editCommunityPost(
    communityId: string,
    postId: string,
    input: CommunityPostEditRequest,
  ): Promise<CommunityPost> {
    return this.communityContentCommand(
      `/communities/${encodeURIComponent(communityId)}/posts/${encodeURIComponent(postId)}`,
      'PATCH',
      input,
    );
  }

  public archiveCommunityPost(
    communityId: string,
    postId: string,
    input: CommunityContentRevisionRequest,
  ): Promise<CommunityPost> {
    return this.communityContentCommand(
      `/communities/${encodeURIComponent(communityId)}/posts/${encodeURIComponent(postId)}/archive`,
      'POST',
      input,
    );
  }

  public restoreCommunityPost(
    communityId: string,
    postId: string,
    input: CommunityContentRevisionRequest,
  ): Promise<CommunityPost> {
    return this.communityContentCommand(
      `/communities/${encodeURIComponent(communityId)}/posts/${encodeURIComponent(postId)}/restore`,
      'POST',
      input,
    );
  }

  public listCommunityComments(
    communityId: string,
    postId: string,
    input: { readonly limit?: number; readonly cursor?: string } = {},
  ): Promise<CommunityCommentPage> {
    const query = new URLSearchParams();
    if (input.limit !== undefined) query.set('limit', String(input.limit));
    if (input.cursor) query.set('cursor', input.cursor);
    const suffix = query.size > 0 ? `?${query.toString()}` : '';
    return this.request<CommunityCommentPage>(
      `/communities/${encodeURIComponent(communityId)}/posts/${encodeURIComponent(postId)}/comments${suffix}`,
      { cache: 'no-store' },
    );
  }

  public createCommunityComment(
    communityId: string,
    postId: string,
    input: CommunityCommentCreateRequest,
  ): Promise<CommunityComment> {
    return this.communityContentCommand(
      `/communities/${encodeURIComponent(communityId)}/posts/${encodeURIComponent(postId)}/comments`,
      'POST',
      input,
    );
  }

  public editCommunityComment(
    communityId: string,
    postId: string,
    commentId: string,
    input: CommunityCommentEditRequest,
  ): Promise<CommunityComment> {
    return this.communityContentCommand(
      `/communities/${encodeURIComponent(communityId)}/posts/${encodeURIComponent(postId)}/comments/${encodeURIComponent(commentId)}`,
      'PATCH',
      input,
    );
  }

  public archiveCommunityComment(
    communityId: string,
    postId: string,
    commentId: string,
    input: CommunityContentRevisionRequest,
  ): Promise<CommunityComment> {
    return this.communityContentCommand(
      `/communities/${encodeURIComponent(communityId)}/posts/${encodeURIComponent(postId)}/comments/${encodeURIComponent(commentId)}/archive`,
      'POST',
      input,
    );
  }

  public restoreCommunityComment(
    communityId: string,
    postId: string,
    commentId: string,
    input: CommunityContentRevisionRequest,
  ): Promise<CommunityComment> {
    return this.communityContentCommand(
      `/communities/${encodeURIComponent(communityId)}/posts/${encodeURIComponent(postId)}/comments/${encodeURIComponent(commentId)}/restore`,
      'POST',
      input,
    );
  }

  public setCommunityReaction(
    communityId: string,
    targetType: 'POST' | 'COMMENT',
    targetId: string,
    input: CommunityReactionRequest,
  ): Promise<CommunityReactionState> {
    const segment = targetType === 'POST' ? 'posts' : 'comments';
    return this.communityContentCommand(
      `/communities/${encodeURIComponent(communityId)}/${segment}/${encodeURIComponent(targetId)}/reaction`,
      'PUT',
      input,
    );
  }

  public removeCommunityReaction(
    communityId: string,
    targetType: 'POST' | 'COMMENT',
    targetId: string,
  ): Promise<CommunityReactionState> {
    const segment = targetType === 'POST' ? 'posts' : 'comments';
    return this.communityContentCommand(
      `/communities/${encodeURIComponent(communityId)}/${segment}/${encodeURIComponent(targetId)}/reaction`,
      'DELETE',
    );
  }

  private communityContentCommand<TResult>(
    path: string,
    method: 'POST' | 'PATCH' | 'PUT' | 'DELETE',
    input?: unknown,
  ): Promise<TResult> {
    const idempotencyKey = createCorrelationId();
    return this.retryOnceOnNetworkFailure(() =>
      this.request<TResult>(path, {
        method,
        cache: 'no-store',
        idempotencyKey,
        ...(input === undefined ? {} : { body: jsonRequestBody(input) }),
      }),
    );
  }

  public listCommunityDirectInvites(
    communityId: string,
    input: { readonly limit?: number; readonly cursor?: string } = {},
  ): Promise<CommunityDirectInvitePage> {
    const query = new URLSearchParams();
    if (input.limit !== undefined) query.set('limit', String(input.limit));
    if (input.cursor) query.set('cursor', input.cursor);
    const suffix = query.size > 0 ? `?${query.toString()}` : '';
    return this.request<CommunityDirectInvitePage>(
      `/communities/${encodeURIComponent(communityId)}/direct-invites${suffix}`,
      { cache: 'no-store' },
    );
  }

  public createCommunityDirectInvite(
    communityId: string,
    input: CommunityDirectInviteCreateRequest,
  ): Promise<CommunityDirectInviteCreated> {
    const idempotencyKey = createCorrelationId();
    return this.retryOnceOnNetworkFailure(() =>
      this.request<CommunityDirectInviteCreated>(
        `/communities/${encodeURIComponent(communityId)}/direct-invites`,
        {
          method: 'POST',
          cache: 'no-store',
          idempotencyKey,
          body: jsonRequestBody(input),
        },
      ),
    );
  }

  public previewCommunityDirectInvite(
    input: CommunityDirectInviteTokenRequest,
  ): Promise<CommunityDirectInvitePreview> {
    return this.request<CommunityDirectInvitePreview>('/community-direct-invites/preview', {
      method: 'POST',
      cache: 'no-store',
      body: jsonRequestBody(input),
    });
  }

  public redeemCommunityDirectInvite(
    input: CommunityDirectInviteRedeemRequest,
  ): Promise<CommunityOwnMembershipState> {
    const idempotencyKey = createCorrelationId();
    return this.retryOnceOnNetworkFailure(() =>
      this.request<CommunityOwnMembershipState>('/community-direct-invites/redeem', {
        method: 'POST',
        cache: 'no-store',
        idempotencyKey,
        body: jsonRequestBody(input),
      }),
    );
  }

  public getOrCreateGameConversation(gameId: string): Promise<GetOrCreateGameConversationResult> {
    const idempotencyKey = createCorrelationId();
    return this.retryOnceOnNetworkFailure(() =>
      this.request<GetOrCreateGameConversationResult>('/conversations/game', {
        method: 'POST',
        idempotencyKey,
        body: jsonRequestBody({ gameId }),
      }),
    );
  }

  public listConversationMessages(
    conversationId: string,
    input: { readonly afterSequence?: number; readonly limit?: number } = {},
  ): Promise<ConversationMessagePage> {
    const query = new URLSearchParams();
    if (input.afterSequence !== undefined) query.set('afterSequence', String(input.afterSequence));
    if (input.limit !== undefined) query.set('limit', String(input.limit));
    const suffix = query.size > 0 ? `?${query.toString()}` : '';
    return this.request<ConversationMessagePage>(
      `/conversations/${encodeURIComponent(conversationId)}/messages${suffix}`,
    );
  }

  /**
   * Station-support pictures are stored by PadlHub before the message exists, so the command itself
   * only carries the id of an object the caller already uploaded.
   */
  public uploadStationSupportAttachment(input: {
    readonly fileName: string;
    readonly contentType: string;
    /** Base64 payload, the `data` property the upload route declares. */
    readonly data: string;
  }): Promise<StationSupportAttachment> {
    const idempotencyKey = createCorrelationId();
    return this.retryOnceOnNetworkFailure(() =>
      this.request<StationSupportAttachment>('/support/attachments', {
        method: 'POST',
        idempotencyKey,
        body: jsonRequestBody(input),
      }),
    );
  }

  public downloadStationSupportAttachment(attachmentId: string): Promise<Blob> {
    return this.downloadFromRoot(
      this.apiRoot,
      `/support/attachments/${encodeURIComponent(attachmentId)}/content`,
      'required',
      'same-origin',
      createCorrelationId(),
      true,
      'image/webp',
    );
  }

  public sendConversationMessage(
    conversationId: string,
    body: string,
  ): Promise<SendConversationMessageResult> {
    const commandId = createCorrelationId();
    return this.retryOnceOnNetworkFailure(() =>
      this.request<SendConversationMessageResult>(
        `/conversations/${encodeURIComponent(conversationId)}/messages`,
        {
          method: 'POST',
          idempotencyKey: commandId,
          body: jsonRequestBody({ clientMessageId: commandId, body }),
        },
      ),
    );
  }

  public revokeCommunityDirectInvite(
    inviteId: string,
    input: CommunityDirectInviteRevokeRequest,
  ): Promise<CommunityDirectInviteState> {
    const idempotencyKey = createCorrelationId();
    return this.retryOnceOnNetworkFailure(() =>
      this.request<CommunityDirectInviteState>(
        `/community-direct-invites/${encodeURIComponent(inviteId)}/revoke`,
        {
          method: 'POST',
          cache: 'no-store',
          idempotencyKey,
          body: jsonRequestBody(input),
        },
      ),
    );
  }

  public markConversationRead(
    conversationId: string,
    throughSequence: number,
  ): Promise<ConversationReadCursorResult> {
    const idempotencyKey = createCorrelationId();
    return this.retryOnceOnNetworkFailure(() =>
      this.request<ConversationReadCursorResult>(
        `/conversations/${encodeURIComponent(conversationId)}/read-cursor`,
        {
          method: 'PUT',
          idempotencyKey,
          body: jsonRequestBody({ throughSequence }),
        },
      ),
    );
  }

  public updateConversationNotificationPolicy(
    conversationId: string,
    input: ConversationNotificationPolicyUpdateRequest,
  ): Promise<ConversationNotificationPolicyResult> {
    const idempotencyKey = createCorrelationId();
    return this.retryOnceOnNetworkFailure(() =>
      this.request<ConversationNotificationPolicyResult>(
        `/conversations/${encodeURIComponent(conversationId)}/notification-policy`,
        {
          method: 'PUT',
          idempotencyKey,
          body: jsonRequestBody(input),
        },
      ),
    );
  }

  public async getCommunityReadExperienceDetail(
    communityId: string,
  ): Promise<CommunityReadExperienceDetail> {
    const detail = await this.request<CommunityReadExperienceDetail>(
      `/community-views/${encodeURIComponent(communityId)}`,
      { cache: 'no-store' },
    );
    return {
      ...detail,
      logoUrl: detail.logoUrl ? this.resolveApiMediaUrl(detail.logoUrl) : null,
    };
  }

  public listCommunityReadExperienceFeed(
    communityId: string,
    input: { readonly limit?: number; readonly cursor?: string } = {},
  ): Promise<CommunityReadExperienceFeedPage> {
    return this.communityReadExperiencePage<CommunityReadExperienceFeedPage>(
      communityId,
      '/feed',
      input,
    );
  }

  public listCommunityReadExperienceChat(
    communityId: string,
    input: { readonly limit?: number; readonly cursor?: string } = {},
  ): Promise<CommunityReadExperienceChatPage> {
    return this.communityReadExperiencePage<CommunityReadExperienceChatPage>(
      communityId,
      '/chat',
      input,
    );
  }

  public async listStationStreamSummaries(
    communityIds: readonly string[],
    preview = false,
  ): Promise<StationStreamSummaries> {
    if (
      communityIds.length < 1 ||
      communityIds.length > 50 ||
      new Set(communityIds).size !== communityIds.length ||
      communityIds.some(
        (id) =>
          !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id),
      )
    )
      throw new Error('STATION_STREAM_REQUEST_INVALID');
    const query = new URLSearchParams({ communityIds: communityIds.join(',') });
    if (preview) query.set('preview', '1');
    return parseStationStreamSummaries(
      await this.request<unknown>(`/community-views/station-stream-summaries?${query}`, {
        cache: 'no-store',
        retryOnUnauthorized: false,
        signal: AbortSignal.timeout(15_000),
      }),
      communityIds,
    );
  }
  public async getStationCommunityStream(
    communityId: string,
    input: { readonly limit?: number; readonly cursor?: string } = {},
  ): Promise<StationStreamPage> {
    const limit = input.limit ?? 50;
    if (
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
        communityId,
      ) ||
      !Number.isInteger(limit) ||
      limit < 1 ||
      limit > 50 ||
      (input.cursor !== undefined && !/^[A-Za-z0-9_-]{16,1024}$/.test(input.cursor))
    )
      throw new Error('STATION_STREAM_REQUEST_INVALID');
    const query = new URLSearchParams({
      limit: String(limit),
      ...(input.cursor ? { cursor: input.cursor } : {}),
    });
    return parseStationStreamPage(
      await this.request<unknown>(`/community-views/${communityId}/station-stream?${query}`, {
        cache: 'no-store',
        retryOnUnauthorized: false,
        signal: AbortSignal.timeout(15_000),
      }),
      limit,
      input.cursor === undefined,
    );
  }
  public async requestStationCommunityRead(
    communityId: string,
    input: StationReadRequest,
  ): Promise<StationReadReceipt> {
    validateStationReadRequest({
      requestId: communityId,
      streamId: communityId,
      membershipEpoch: 0,
      throughSequence: 0,
    });
    const original = validateStationReadRequest(input);
    const value = await this.request<unknown>(
      `/community-views/${encodeURIComponent(communityId)}/read-requests`,
      {
        method: 'POST',
        idempotencyKey: original.requestId,
        body: jsonRequestBody(original),
        cache: 'no-store',
        retryOnUnauthorized: false,
        signal: AbortSignal.timeout(15_000),
      },
    );
    return parseStationReadReceipt(value, original.requestId, original);
  }
  public async getStationCommunityReadRequest(
    communityId: string,
    requestId: string,
  ): Promise<StationReadReceipt> {
    validateStationReadRequest({
      requestId,
      streamId: communityId,
      membershipEpoch: 0,
      throughSequence: 0,
    });
    return parseStationReadReceipt(
      await this.request<unknown>(
        `/community-views/${encodeURIComponent(communityId)}/read-requests/${requestId}`,
        {
          cache: 'no-store',
          retryOnUnauthorized: false,
          signal: AbortSignal.timeout(15_000),
        },
      ),
      requestId,
    );
  }

  public async sendStationCommunityMessage(
    communityId: string,
    input: StationMessageRequest,
  ): Promise<StationMessageReceipt> {
    const value = await this.request<unknown>(
      `/community-views/${encodeURIComponent(communityId)}/message-requests`,
      {
        method: 'POST',
        idempotencyKey: input.requestId,
        body: jsonRequestBody(input),
        cache: 'no-store',
        retryOnUnauthorized: false,
        signal: AbortSignal.timeout(15_000),
      },
    );
    return parseStationMessageReceipt(value, input.requestId, input.text);
  }

  public async getStationCommunityMessageRequest(
    communityId: string,
    requestId: string,
  ): Promise<StationMessageReceipt> {
    const value = await this.request<unknown>(
      `/community-views/${encodeURIComponent(communityId)}/message-requests/${encodeURIComponent(requestId)}`,
      { cache: 'no-store', retryOnUnauthorized: false, signal: AbortSignal.timeout(15_000) },
    );
    return parseStationMessageReceipt(value, requestId);
  }

  public getCommunityReadExperienceRating(
    communityId: string,
    input: {
      readonly period?: 'all' | '30d';
      readonly tab?: 'overall' | 'dynamics' | 'games' | 'tournaments';
    } = {},
  ): Promise<CommunityReadExperienceRating> {
    const query = new URLSearchParams();
    if (input.period) query.set('period', input.period);
    if (input.tab) query.set('tab', input.tab);
    const suffix = query.size > 0 ? `?${query.toString()}` : '';
    return this.request<CommunityReadExperienceRating>(
      `/community-views/${encodeURIComponent(communityId)}/rating${suffix}`,
      { cache: 'no-store' },
    );
  }

  private communityReadExperiencePage<T>(
    communityId: string,
    suffix: '/feed' | '/chat',
    input: { readonly limit?: number; readonly cursor?: string },
  ): Promise<T> {
    const query = new URLSearchParams();
    if (input.limit !== undefined) query.set('limit', String(input.limit));
    if (input.cursor) query.set('cursor', input.cursor);
    const querySuffix = query.size > 0 ? `?${query.toString()}` : '';
    return this.request<T>(
      `/community-views/${encodeURIComponent(communityId)}${suffix}${querySuffix}`,
      { cache: 'no-store' },
    );
  }

  public createCommunity(input: CommunityCreateRequest): Promise<CommunityCreatedState> {
    const idempotencyKey = createCorrelationId();
    return this.retryOnceOnNetworkFailure(() =>
      this.request<CommunityCreatedState>('/communities', {
        method: 'POST',
        idempotencyKey,
        body: jsonRequestBody(input),
      }),
    );
  }

  public setMyCommunityMembershipPin(
    communityId: string,
    input: CommunityMembershipPinRequest,
  ): Promise<CommunityMembershipPinState> {
    const idempotencyKey = createCorrelationId();
    return this.retryOnceOnNetworkFailure(() =>
      this.request<CommunityMembershipPinState>(
        `/communities/${encodeURIComponent(communityId)}/members/me/pin`,
        {
          method: 'PUT',
          idempotencyKey,
          body: jsonRequestBody(input),
        },
      ),
    );
  }

  public listNotifications(
    input: {
      readonly limit?: number;
      readonly unreadOnly?: boolean;
      readonly cursor?: string;
    } = {},
  ): Promise<NotificationInboxPage> {
    const query = new URLSearchParams();
    if (input.limit !== undefined) query.set('limit', String(input.limit));
    if (input.unreadOnly !== undefined) query.set('unreadOnly', String(input.unreadOnly));
    if (input.cursor) query.set('cursor', input.cursor);
    const suffix = query.size > 0 ? `?${query.toString()}` : '';
    return this.request<NotificationInboxPage>(`/notifications${suffix}`);
  }

  public listSupportTickets(
    input: {
      readonly cursor?: string;
      readonly status?: SupportTicketSummary['status'];
      readonly category?: SupportTicketSummary['category'];
      readonly priority?: SupportTicketSummary['priority'];
      readonly query?: string;
    } = {},
  ): Promise<SupportTicketPage> {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(input)) if (v) q.set(k, v);
    return this.request<SupportTicketPage>(`/support/tickets${q.size ? `?${q}` : ''}`, {
      cache: 'no-store',
    });
  }
  public getSupportTicket(id: string, before?: string): Promise<SupportTicket> {
    return this.request<SupportTicket>(
      `/support/tickets/${encodeURIComponent(id)}${before ? `?before=${encodeURIComponent(before)}` : ''}`,
      { cache: 'no-store' },
    );
  }
  public createSupportTicket(
    input: {
      readonly subject: string;
      readonly category: SupportTicketSummary['category'];
      readonly body: string;
    },
    idempotencyKey: string,
  ): Promise<SupportTicket> {
    return this.request<SupportTicket>('/support/tickets', {
      method: 'POST',
      idempotencyKey,
      body: jsonRequestBody(input),
    });
  }
  public sendSupportTicketMessage(
    id: string,
    input: { readonly body: string; readonly expectedVersion: number },
    idempotencyKey: string,
  ): Promise<SupportTicket> {
    return this.request<SupportTicket>(`/support/tickets/${encodeURIComponent(id)}/messages`, {
      method: 'POST',
      idempotencyKey,
      body: jsonRequestBody(input),
    });
  }
  public listAdminSupportTickets(
    input: {
      readonly cursor?: string;
      readonly status?: SupportTicketSummary['status'];
      readonly category?: SupportTicketSummary['category'];
      readonly priority?: SupportTicketSummary['priority'];
      readonly query?: string;
    } = {},
  ): Promise<SupportTicketPage> {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(input)) if (v) q.set(k, v);
    return this.requestAdmin<SupportTicketPage>(`/support/tickets${q.size ? `?${q}` : ''}`, {
      cache: 'no-store',
    });
  }
  public getAdminSupportTicket(id: string, before?: string): Promise<SupportTicket> {
    return this.requestAdmin<SupportTicket>(
      `/support/tickets/${encodeURIComponent(id)}${before ? `?before=${encodeURIComponent(before)}` : ''}`,
      { cache: 'no-store' },
    );
  }
  public updateAdminSupportTicket(
    id: string,
    input: {
      readonly expectedVersion: number;
      readonly status?: SupportTicketSummary['status'];
      readonly priority?: SupportTicketSummary['priority'];
      readonly category?: SupportTicketSummary['category'];
      readonly assignedTo?: string | null;
      readonly tags?: readonly string[];
    },
    idempotencyKey: string,
  ): Promise<SupportTicket> {
    return this.requestAdmin<SupportTicket>(`/support/tickets/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      idempotencyKey,
      body: jsonRequestBody(input),
    });
  }
  public sendAdminSupportTicketMessage(
    id: string,
    input: { readonly body: string; readonly internal: boolean; readonly expectedVersion: number },
    idempotencyKey: string,
  ): Promise<SupportTicket> {
    return this.requestAdmin<SupportTicket>(`/support/tickets/${encodeURIComponent(id)}/messages`, {
      method: 'POST',
      idempotencyKey,
      body: jsonRequestBody(input),
    });
  }

  public markNotificationsRead(throughId: string): Promise<NotificationReadCursorResult> {
    const idempotencyKey = createCorrelationId();
    return this.retryOnceOnNetworkFailure(() =>
      this.request<NotificationReadCursorResult>('/notifications/read-cursor', {
        method: 'PUT',
        idempotencyKey,
        body: jsonRequestBody({ throughId }),
      }),
    );
  }

  public getBotNotifications(): Promise<BotNotificationsView> {
    return this.request<BotNotificationsView>('/notifications/bots');
  }

  public updateBotNotifications(
    input: BotNotificationsUpdateRequest,
  ): Promise<BotNotificationsView> {
    const idempotencyKey = createCorrelationId();
    return this.retryOnceOnNetworkFailure(() =>
      this.request<BotNotificationsView>('/notifications/bots', {
        method: 'PUT',
        idempotencyKey,
        body: jsonRequestBody(input),
      }),
    );
  }

  public getNotificationPreferences(): Promise<NotificationPreferencesView> {
    return this.request<NotificationPreferencesView>('/notifications/preferences');
  }

  public updateNotificationPreferences(
    input: NotificationPreferencesUpdateRequest,
  ): Promise<NotificationPreferencesView> {
    const idempotencyKey = createCorrelationId();
    return this.retryOnceOnNetworkFailure(() =>
      this.request<NotificationPreferencesView>('/notifications/preferences', {
        method: 'PUT',
        idempotencyKey,
        body: jsonRequestBody(input),
      }),
    );
  }

  public getWebPushConfiguration(): Promise<WebPushConfiguration> {
    return this.request<WebPushConfiguration>('/notification-endpoints/web/config');
  }

  public registerWebPushEndpoint(
    input: WebPushEndpointRegistration,
  ): Promise<WebPushEndpointCommandResult> {
    const idempotencyKey = createCorrelationId();
    return this.retryOnceOnNetworkFailure(() =>
      this.request<WebPushEndpointCommandResult>('/notification-endpoints/web', {
        method: 'POST',
        idempotencyKey,
        body: jsonRequestBody(input),
      }),
    );
  }

  public revokeWebPushEndpoint(installationId: string): Promise<WebPushEndpointCommandResult> {
    const idempotencyKey = createCorrelationId();
    return this.retryOnceOnNetworkFailure(() =>
      this.request<WebPushEndpointCommandResult>(
        `/notification-endpoints/web/${encodeURIComponent(installationId)}`,
        {
          method: 'DELETE',
          idempotencyKey,
        },
      ),
    );
  }

  public uploadConversationMediaBytes(
    conversationId: string,
    mediaId: string,
    bytes: Blob,
    idempotencyKey: string,
    signal?: AbortSignal,
  ): Promise<{ readonly uploaded: true }> {
    return this.request(
      `/conversations/${encodeURIComponent(conversationId)}/media/${encodeURIComponent(mediaId)}/bytes`,
      {
        method: 'PUT',
        retryOnUnauthorized: false,
        idempotencyKey,
        headers: { 'Content-Type': 'application/octet-stream' },
        body: bytes,
        ...(signal ? { signal } : {}),
      },
    );
  }

  public getAndroidPushConfiguration(): Promise<AndroidPushConfiguration> {
    return this.request<AndroidPushConfiguration>('/notification-endpoints/android/config');
  }

  public registerAndroidPushEndpoint(
    input: AndroidPushEndpointRegistration,
    idempotencyKey: string,
  ): Promise<AndroidPushEndpointCommandResult> {
    return this.retryOnceOnNetworkFailure(() =>
      this.request<AndroidPushEndpointCommandResult>('/notification-endpoints/android', {
        method: 'POST',
        idempotencyKey,
        body: jsonRequestBody(input),
      }),
    );
  }

  public revokeAndroidPushEndpoint(
    installationId: string,
    idempotencyKey: string,
  ): Promise<AndroidPushEndpointCommandResult> {
    return this.retryOnceOnNetworkFailure(() =>
      this.request<AndroidPushEndpointCommandResult>(
        `/notification-endpoints/android/${encodeURIComponent(installationId)}`,
        { method: 'DELETE', idempotencyKey },
      ),
    );
  }

  public getIOSPushConfiguration(): Promise<AndroidPushConfiguration> {
    return this.request<AndroidPushConfiguration>('/notification-endpoints/ios/config');
  }

  public registerIOSPushEndpoint(
    input: AndroidPushEndpointRegistration,
    idempotencyKey: string,
  ): Promise<AndroidPushEndpointCommandResult> {
    return this.retryOnceOnNetworkFailure(() =>
      this.request<AndroidPushEndpointCommandResult>('/notification-endpoints/ios', {
        method: 'POST',
        idempotencyKey,
        body: jsonRequestBody(input),
      }),
    );
  }

  public revokeIOSPushEndpoint(
    installationId: string,
    idempotencyKey: string,
  ): Promise<AndroidPushEndpointCommandResult> {
    return this.retryOnceOnNetworkFailure(() =>
      this.request<AndroidPushEndpointCommandResult>(
        `/notification-endpoints/ios/${encodeURIComponent(installationId)}`,
        { method: 'DELETE', idempotencyKey },
      ),
    );
  }

  private sessionChangedError(): ApiClientError {
    return new ApiClientError(
      'AUTH_PRINCIPAL_CHANGED',
      401,
      'AUTH_PRINCIPAL_CHANGED',
      createCorrelationId(),
    );
  }

  private assertSessionGeneration(generation: number): void {
    if (this.ownsBrowserSession && generation !== this.sessionGeneration)
      throw this.sessionChangedError();
  }

  private async performSessionRefresh(automatic: boolean): Promise<AuthenticatedSession> {
    const generation = this.sessionGeneration;
    const principal = this.authenticatedPrincipal;
    const request = () => {
      this.assertSessionGeneration(generation);
      return this.requestSessionRefresh(idempotencyKey);
    };
    const idempotencyKey = createCorrelationId();
    try {
      let session: AuthenticatedSession;
      try {
        session = await this.retryOnceOnNetworkFailure(request);
      } catch (error) {
        this.assertSessionGeneration(generation);
        if (!(error instanceof ApiClientError) || error.code !== 'AUTH_REFRESH_RACE') throw error;
        await new Promise((resolve) => setTimeout(resolve, 150));
        session = await this.retryOnceOnNetworkFailure(request);
      }
      this.assertSessionGeneration(generation);
      if (!isAuthenticatedSession(session))
        throw new Error('PadlHub authentication response is invalid');
      const refreshedPrincipal = `${session.context.tenantId}:${session.context.userId}`;
      if (
        this.ownsBrowserSession &&
        (session.user.id !== session.context.userId ||
          (automatic && principal && principal !== refreshedPrincipal))
      )
        throw this.sessionChangedError();
      if (this.ownsBrowserSession && principal && principal !== refreshedPrincipal) {
        // An explicit restore can adopt a new cookie identity; previous reads cannot.
        this.sessionGeneration += 1;
        this.refreshInFlight = undefined;
      }
      // Same-principal refresh does not retire other callers sharing this generation.
      this.accessToken = session.accessToken.trim();
      this.authenticatedPrincipal = refreshedPrincipal;
      this.sessionRetired = false;
      return session;
    } catch (error) {
      this.assertSessionGeneration(generation);
      this.clearAccessToken();
      throw error;
    }
  }

  private requestSessionRefresh(idempotencyKey: string): Promise<AuthenticatedSession> {
    return this.request<AuthenticatedSession>('/auth/session/refresh', {
      method: 'POST',
      auth: 'none',
      credentials: 'include',
      retryOnUnauthorized: false,
      sessionIntent: 'refresh',
      idempotencyKey,
    });
  }

  private async retryOnceOnNetworkFailure<TResult>(
    operation: () => Promise<TResult>,
  ): Promise<TResult> {
    try {
      return await operation();
    } catch (error) {
      if (!(error instanceof TypeError)) throw error;
      return operation();
    }
  }

  private gameCommand(
    gameId: string,
    suffix: string,
    method: 'POST' | 'DELETE',
    body?: unknown,
  ): Promise<GameCommandResult> {
    const idempotencyKey = createCorrelationId();
    return this.retryOnceOnNetworkFailure(() =>
      this.request<GameCommandResult>(`/games/${encodeURIComponent(gameId)}${suffix}`, {
        method,
        idempotencyKey,
        ...(body === undefined ? {} : { body: jsonRequestBody(body) }),
      }),
    );
  }

  private applyAuthenticatedSession(session: AuthenticatedSession): void {
    if (!isAuthenticatedSession(session)) {
      this.clearAccessToken();
      throw new Error('PadlHub authentication response is invalid');
    }
    if (this.ownsBrowserSession && session.user.id !== session.context.userId) {
      this.clearAccessToken();
      throw this.sessionChangedError();
    }
    this.setAccessToken(session.accessToken);
    this.authenticatedPrincipal = `${session.context.tenantId}:${session.context.userId}`;
  }

  private async requestWithPolicy<TResponse>(
    path: string,
    policy: RequestPolicy,
    correlationId: string,
    allowRefresh: boolean,
    apiRoot = this.apiRoot,
  ): Promise<TResponse> {
    const headers = createHeaderRecord(policy.requestInit.headers);
    setHeader(headers, 'Accept', 'application/json');
    setHeader(headers, 'X-Correlation-ID', correlationId);
    setHeader(headers, 'X-App-Platform', this.options.platform);
    setHeader(headers, 'X-App-Version', this.options.appVersion);
    if (this.options.appBuild) setHeader(headers, 'X-App-Build', this.options.appBuild);
    if (policy.idempotencyKey) setHeader(headers, 'Idempotency-Key', policy.idempotencyKey);
    if (policy.sessionIntent) setHeader(headers, 'X-Session-Intent', policy.sessionIntent);
    if (policy.requestInit.body && !findHeaderName(headers, 'Content-Type')) {
      setHeader(headers, 'Content-Type', 'application/json');
    }

    if (policy.auth === 'required') {
      const accessToken = this.getAccessToken();
      if (accessToken) setHeader(headers, 'Authorization', `Bearer ${accessToken}`);
      else deleteHeader(headers, 'Authorization');
    } else {
      deleteHeader(headers, 'Authorization');
    }

    const normalizedPath = path.startsWith('/') ? path : `/${path}`;
    const requestAccessToken = this.accessToken;
    const requestGeneration = this.sessionGeneration;
    const response = await this.fetchImplementation(`${apiRoot}${normalizedPath}`, {
      ...policy.requestInit,
      credentials:
        this.options.sessionMode === 'memory'
          ? 'omit'
          : (policy.requestInit.credentials ?? 'same-origin'),
      headers,
    });
    if (policy.auth === 'required') this.assertSessionGeneration(requestGeneration);

    if (
      response.status === 401 &&
      policy.auth === 'required' &&
      policy.retryOnUnauthorized &&
      this.options.sessionMode !== 'memory' &&
      allowRefresh
    ) {
      const signal = policy.requestInit.signal;
      await this.waitForSessionRefresh(signal);
      this.assertSessionGeneration(requestGeneration);
      if (signal?.aborted) throw abortReason(signal);
      return this.requestWithPolicy<TResponse>(path, policy, correlationId, false, apiRoot);
    }

    if (response.status === 401 && policy.auth === 'required')
      this.expireMemorySession(requestAccessToken);
    if (!response.ok) {
      const error = await this.toApiClientError(response, correlationId);
      if (policy.auth === 'required') this.assertSessionGeneration(requestGeneration);
      throw error;
    }
    if (response.status === 204) return undefined as TResponse;
    const result = (await response.json()) as TResponse;
    if (policy.auth === 'required') this.assertSessionGeneration(requestGeneration);
    return result;
  }

  private requestFromRoot<TResponse>(
    apiRoot: string,
    path: string,
    init: ApiRequestInit = {},
  ): Promise<TResponse> {
    const {
      auth = 'required',
      idempotencyKey,
      retryOnUnauthorized = true,
      sessionIntent,
      ...requestInit
    } = init;
    const policy: RequestPolicy = {
      auth,
      retryOnUnauthorized,
      requestInit,
      ...(idempotencyKey === undefined ? {} : { idempotencyKey }),
      ...(sessionIntent === undefined ? {} : { sessionIntent }),
    };
    return this.requestWithPolicy<TResponse>(path, policy, createCorrelationId(), true, apiRoot);
  }

  private async downloadFromRoot(
    apiRoot: string,
    path: string,
    auth: RequestAuthMode,
    credentials: RequestCredentials,
    correlationId = createCorrelationId(),
    allowRefresh = true,
    accept = 'application/pdf',
  ): Promise<Blob> {
    const headers: HeaderRecord = {};
    setHeader(headers, 'Accept', accept);
    setHeader(headers, 'X-Correlation-ID', correlationId);
    setHeader(headers, 'X-App-Platform', this.options.platform);
    setHeader(headers, 'X-App-Version', this.options.appVersion);
    if (this.options.appBuild) setHeader(headers, 'X-App-Build', this.options.appBuild);
    if (auth === 'required' && this.accessToken) {
      setHeader(headers, 'Authorization', `Bearer ${this.accessToken}`);
    }
    const requestAccessToken = this.accessToken;
    const requestGeneration = this.sessionGeneration;
    const response = await this.fetchImplementation(`${apiRoot}${path}`, {
      method: 'GET',
      credentials: this.options.sessionMode === 'memory' ? 'omit' : credentials,
      headers,
    });
    if (auth === 'required') this.assertSessionGeneration(requestGeneration);
    if (
      response.status === 401 &&
      auth === 'required' &&
      this.options.sessionMode !== 'memory' &&
      allowRefresh
    ) {
      await this.waitForSessionRefresh(undefined);
      this.assertSessionGeneration(requestGeneration);
      return this.downloadFromRoot(apiRoot, path, auth, credentials, correlationId, false, accept);
    }
    if (response.status === 401 && auth === 'required')
      this.expireMemorySession(requestAccessToken);
    if (!response.ok) {
      const error = await this.toApiClientError(response, correlationId);
      if (auth === 'required') this.assertSessionGeneration(requestGeneration);
      throw error;
    }
    const result = await response.blob();
    if (auth === 'required') this.assertSessionGeneration(requestGeneration);
    return result;
  }

  private expireMemorySession(requestAccessToken: string | undefined): void {
    if (
      this.options.sessionMode !== 'memory' ||
      !requestAccessToken ||
      requestAccessToken !== this.accessToken
    )
      return;
    this.clearAccessToken();
    this.options.onSessionExpired?.();
  }

  private async toApiClientError(
    response: Response,
    fallbackCorrelationId: string,
  ): Promise<ApiClientError> {
    const body = (await response.json().catch(() => undefined)) as
      | {
          code?: string;
          message?: string;
          correlationId?: string;
          recoveryAction?: string;
          latestSequence?: number;
          retainedFromSequence?: number;
        }
      | undefined;
    const correlationId =
      body?.correlationId ?? response.headers.get('X-Correlation-ID') ?? fallbackCorrelationId;
    if (
      response.status === 409 &&
      body?.code === 'COMMUNITY_EVENT_GAP_EXPIRED' &&
      body.recoveryAction === 'FULL_CANONICAL_RELOAD' &&
      Number.isSafeInteger(body.latestSequence) &&
      Number.isSafeInteger(body.retainedFromSequence) &&
      (body.latestSequence as number) >= 0 &&
      (body.retainedFromSequence as number) > 0
    ) {
      return new CommunityEventGapExpiredError(
        body.message ?? 'Каноническое состояние нужно загрузить заново.',
        correlationId,
        body.latestSequence as number,
        body.retainedFromSequence as number,
      );
    }
    return new ApiClientError(
      body?.message ?? 'Запрос не выполнен.',
      response.status,
      body?.code ?? 'UNEXPECTED_API_ERROR',
      correlationId,
    );
  }
}
