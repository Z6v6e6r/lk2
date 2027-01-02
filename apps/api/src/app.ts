import type { BotNotificationRepository } from '@phub/database/bot-notifications';
import type { ProfileEditorRepository } from '@phub/database/profile-editor';
import type { ProfileCountersRepository } from '@phub/database/profile-counters';
import { registerProfileEditorRoutes } from './profile/profile-editor-routes.js';
import type { ProfileOnboardingRepository } from '@phub/database/profile-onboarding';
import { redactPlayerNames } from './profile/public-player-names.js';
import {
  registerLegacyDiscoveryRoute,
  type LegacyDiscoveryRuntime,
} from './games/legacy-discovery.js';
import { PlayerLevelProjectionConflictError } from '@phub/database';
import {
  registerJoinableSubscriptionsRoutes,
  type JoinableSubscriptionsOptions,
} from './subscriptions/joinable-subscriptions-routes.js';
import { registerCustomerDisplay, type Observer } from './admin/customer-display.js';
import { registerMonthlyPurchaseRoutes } from './subscriptions/monthly-purchase-routes.js';
import type { MonthlyPurchaseRuntime } from './subscriptions/monthly-purchase-runtime.js';
import { registerTournamentChatRoutes } from './tournaments/tournament-chat-routes.js';
import type { TournamentChatOwner } from './tournaments/tournament-chat-owner-client.js';
import { registerStationStreamRoutes } from './communities/station-stream-routes.js';
import { pilotActor } from './communities/community-chat-pilot.js';
import type { StationStreamOwner } from './communities/station-stream-owner-client.js';
import {
  registerOrganizerProfileLookup,
  type OrganizerLookupOptions,
} from './tournaments/organizer-profile-lookup.js';
import { registerStationMessageRoutes } from './communities/station-message-routes.js';
import type { StationMessageOwner } from './communities/station-message-owner-client.js';
import { registerQuarterCreateRoutes } from './games/game-quarter-create-routes.js';
import { registerGameCreateScheduleRoutes } from './games/game-create-schedule-routes.js';
import type { QuarterCreateRuntime } from './games/game-quarter-create-runtime.js';
import { registerTournamentLocalRoutes } from './tournaments/tournament-local-routes.js';
import type { TournamentLocalRuntime } from './tournaments/tournament-local-runtime.js';
import { registerTrainingCatalogueRoutes } from './bookings/training-catalogue-routes.js';
import type { TrainingCatalogueSource } from './bookings/training-catalogue-source.js';
import { registerTrainingRegistrationRoutes } from './bookings/training-registration-routes.js';
import type { TrainingRegistrationRuntime } from './bookings/training-registration-runtime.js';
import type { ManagedSelfLeaveRuntime } from './games/game-managed-self-leave.js';
import { attachUpcomingRosters } from './bookings/upcoming-rosters.js';
import { refreshUpcomingBookingsFromAdmin } from './bookings/upcoming-bookings-admin-fallback.js';
import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';

import cors from '@fastify/cors';
import cookie from '@fastify/cookie';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import { cupAdminDelegationTenantKeys, monthlySubscriptionLaunchOrigins } from '@phub/config';
import type { AppConfig, RuntimeContourAttestation } from '@phub/config';
import type {
  CommunityCreateService,
  CommunityDirectoryService,
  CommunityDirectInviteService,
  CommunityMembershipPinService,
  CommunityMembershipLifecycleService,
  CommunityReadService,
  CommunityOwnershipTransferService,
  CommunityContentService,
  CommunityContentModerationService,
  CommunityEventRecoveryService,
  CommunityMediaService,
  CommunityReadExperienceService,
} from '@phub/communities';
import { checkDatabaseReady } from '@phub/database';
import type { ContactReader } from '@phub/database/contacts';
import type { SupportTicketRepository } from '@phub/database/support-tickets';
import type {
  ClientRoutingPlanRepository,
  CommunityLogoMediaRepository,
  CupPlayerLevelProjectionRepository,
  CommunityMediaPersistenceRepository,
  AdminNotificationRepository,
  BookingPreferencesRepository,
  BookingScreenMappingRepository,
  ActivityHistoryRepository,
  HomeBaseProjectionRepository,
  HomeDashboardProjectionRepository,
  GameResultRepository,
  GameRosterRepository,
  GameRepository,
  GameTestCourtRepository,
  GiftCertificateAnalyticsRepository,
  GiftCertificateCatalogRepository,
  GiftCertificateCheckRepository,
  GiftCertificateIssuanceRepository,
  GiftCertificateMediaRepository,
  GiftCertificateSaleRepository,
  LocationMediaRepository,
  LocationRepository,
  LevelEligibilityPolicyRepository,
  LegacyGameRosterBridgeRepository,
  PlayerLevelRepository,
  MessagingMediaRepository,
  MessagingModerationRepository,
  MessagingRepository,
  NotificationEndpointRepository,
  NotificationInboxRepository,
  NotificationPreferenceRepository,
  ParticipationCommandRepository,
  ProfileFriendshipRepository,
  ProfileReachabilityRepository,
  ProfileLevelHistoryRepository,
  ProfilePrivacyRepository,
  ProfileSummaryRepository,
  CupProjectedProfileLevel,
  PromotionEngagementRepository,
  RealtimeAuthorizationRepository,
  TrainerAvatarRepository,
  UpcomingBookingsRepository,
  SubscriptionRuntimeActorContextRepository,
} from '@phub/database';
import {
  DIRECT_VIVA_READ_OPERATIONS,
  isValidIdempotencyKey,
  padelGradeForScore,
  profilePhotoDeliveryUrl,
  type ClientPlatform,
} from '@phub/domain';
import { homeBaseSchema, normalizeHomeBaseFreshness, type HomeBase } from '@phub/home-projection';
import type { NotificationEndpointCipher } from '@phub/notifications';
import type { VivaExerciseRecommendationSourceAdapter } from '@phub/viva-adapter';
import type {
  ManagedSubscriptionRuntimeQuoteClient,
  SubscriptionPolicyRegistryClient,
} from '@phub/subscription-runtime-adapter';
import type { Logger } from 'pino';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import type Redis from 'ioredis';
import { jwtVerify, type JWTPayload } from 'jose';
import type { Pool } from 'pg';
import { z } from 'zod';

import { registerAuthRoutes } from './auth/auth-routes.js';
import {
  cupSupportHandoffBody,
  type CupSupportHandoffIssuer,
} from './auth/cup-support-staging-handoff.js';
import type { PhoneSubjectLinkService } from './auth/phone-subject-link-service.js';
import { registerNotificationScenarioRoutes } from './admin/notification-scenario-routes.js';
import type { NotificationScenarioRepository } from '@phub/database/notification-scenarios';

import { registerAdminNotificationRoutes } from './admin/notification-admin-routes.js';
import { registerLocationAdminRoutes } from './admin/location-admin-routes.js';
import { registerLevelEligibilityAdminRoutes } from './admin/level-eligibility-admin-routes.js';
import { registerRulesRegistryAdminRoutes } from './admin/rules-registry-admin-routes.js';
import { registerGiftCertificateAdminRoutes } from './admin/gift-certificate-admin-routes.js';
import { registerGiftCertificateCheckRoutes } from './admin/gift-certificate-check-routes.js';
import type { LegacyGiftCertificateSource } from './admin/gift-certificate-legacy-source.js';
import { registerGiftCertificatePurchaseJournalRoutes } from './admin/gift-certificate-purchase-journal-routes.js';
import { registerCommunityMembershipAdminRoutes } from './admin/community-membership-admin-routes.js';
import { registerCommunityDirectInviteAdminRoutes } from './admin/community-direct-invite-admin-routes.js';
import { registerCommunityCreateQuotaAdminRoutes } from './admin/community-create-quota-admin-routes.js';
import { registerCommunityContentModerationAdminRoutes } from './admin/community-content-moderation-admin-routes.js';
import { registerMessagingModerationAdminRoutes } from './admin/messaging-moderation-admin-routes.js';
import {
  registerUserVivaAdminRoutes,
  type UserVivaAdminSource,
} from './admin/user-viva-admin-routes.js';
import type { AuthService } from './auth/auth-service.js';
import { registerBookingPreferenceRoutes } from './bookings/booking-preference-routes.js';
import {
  registerBookingRecommendationRoutes,
  tournamentStationBindings,
  type EventCatalogItem,
} from './bookings/booking-recommendation-routes.js';
import type { BookingScreenReadJobStore } from './bookings/booking-screen-read-job-store.js';
import type { CupHomeEvents } from './bookings/cup-home-events.js';
import type { EventCatalogSnapshotStore } from './bookings/event-catalog-snapshot-store.js';
import {
  registerActivityHistoryRoutes,
  type ActivityHistoryArchive,
  type ActivityHistoryProjectionService,
  type ActivityHistoryRefreshService,
} from './bookings/activity-history-routes.js';
import { registerCommunityRoutes } from './communities/community-routes.js';
import { registerCommunityLogoMediaRoutes } from './communities/community-logo-media-routes.js';
import { registerCommunityExperienceRoutes } from './communities/community-experience-routes.js';
import { registerCommunityDirectInviteRoutes } from './communities/community-direct-invite-routes.js';
import { registerCommunityContentRoutes } from './communities/community-content-routes.js';
import { registerCommunityEventRoutes } from './communities/community-event-routes.js';
import {
  registerCommunityMediaRoutes,
  type CommunityMediaDeliveryAuthorizer,
} from './communities/community-media-routes.js';
import type { CommunityMediaObjectStore } from './communities/community-media-object-store.js';
import {
  EventAvatarMediaProxy,
  PersistentTrainerAvatarMedia,
  type EventAvatarMedia,
} from './event-avatar-media.js';
import { registerCoachGameSummaryRoutes } from './coach-games/coach-game-summary-routes.js';
import { registerGameRoutes } from './games/game-routes.js';
import { registerSalePilot } from './games/local-sale-pilot/routes.js';
import { registerSaleDesk, type SaleDesk } from './games/local-sale-pilot/desk.js';
import type { SalePilot } from './games/local-sale-pilot/sale.js';
import type { WholeCourtRuntime } from './games/game-whole-court-create.js';
import type { GameCommercialCreateOptions } from './games/game-create-commercial-runtime.js';
import type { GameCommercialJoinOptions } from './games/game-routes.js';
import { registerLegacyGameRosterBridgeRoutes } from './games/legacy-game-roster-bridge-routes.js';
import type { LegacyLkIdentityVerifier } from './games/legacy-lk-identity-verifier.js';
import { registerGameResultRoutes } from './games/game-result-routes.js';
import { registerGameReadRoutes } from './games/game-read-routes.js';
import { registerGiftCertificateRoutes } from './gift-certificates/gift-certificate-routes.js';
import type { GiftCertificateArtifactReadStore } from './gift-certificates/gift-certificate-artifact-store.js';
import { registerGiftCertificateMediaRoutes } from './gift-certificates/gift-certificate-media-routes.js';
import type { GiftCertificateMediaStore } from './gift-certificates/gift-certificate-media-store.js';
import { giftCertificateBankTests } from './gift-certificates/gift-certificate-bank-test.js';
import { registerGiftCertificateSaleRoutes } from './gift-certificates/gift-certificate-sale-routes.js';
import { buildMockHomeDashboard } from './home/home-dashboard.js';
import { buildAdminSubscriptionsHomeFallback } from './home/home-subscriptions-admin-fallback.js';
import {
  homeDashboardSchema,
  normalizeHomeDashboardPayload,
  type HomeDashboard,
} from './home/home-dashboard-schema.js';
import { sendApiError } from './http-errors.js';
import { registerLocationRoutes } from './locations/location-routes.js';
import { registerParticipationCommandRoutes } from './eligibility/participation-command-routes.js';
import { registerLocationMediaRoutes } from './locations/location-media-routes.js';
import type { LocationMediaStore } from './locations/location-media-store.js';
import { registerMessagingMediaRoutes } from './messaging/messaging-media-routes.js';
import type { MessagingMediaObjectStore } from './messaging/messaging-media-object-store.js';
import { registerMessagingReportRoutes } from './messaging/messaging-report-routes.js';
import { registerMessagingRoutes } from './messaging/messaging-routes.js';
import type { RealtimeTicketIssuer } from './messaging/realtime-ticket-issuer.js';
import type { TrainerAvatarMediaStore } from './trainer-avatar-media-store.js';
import { registerStationSupportRoutes } from './support/station-support-routes.js';
import {
  CupReplyRejected,
  cupReplyCommand,
  cupReplyCommandKey,
  cupReplyCursor,
  type CupReplyReader,
  type CupReplyWriter,
} from './support/cup-replies.js';
import { registerSupportTicketRoutes } from './support/support-ticket-routes.js';
import type { StationSupportProvider } from './support/station-support-provider.js';
import type { StationSupportMediaStore } from './support/station-support-media.js';
import type { StationSupportRepository } from './support/station-support-repository.js';
import { registerNotificationRoutes } from './notifications/notification-routes.js';
import { registerWebPushRoutes } from './notifications/web-push-routes.js';
import { registerAndroidPushRoutes } from './notifications/android-push-routes.js';
import { registerClientResidencyRoutes } from './residency/client-residency-routes.js';
import type { ClientResidencyService } from './residency/client-residency-service.js';
import {
  registerProfileOnboardingRoutes,
  enforceOnboarding,
} from './profile/profile-onboarding-routes.js';
import { registerProfilePrivacyRoutes } from './profile/profile-privacy-routes.js';
import { registerProfileFriendshipRoutes } from './profile/profile-friendship-routes.js';
import { registerLevelChanges, type LevelChanges } from './profile/profile-level-changes.js';
import { registerProfileLevelHistoryRoutes } from './profile/profile-level-history-routes.js';
import { registerProfileLevelRoutes } from './profile/profile-level-routes.js';
import { registerCupPlayerLevelProjectionRoutes } from './profile/cup-player-level-projection-routes.js';
import { registerPromotionEngagementRoutes } from './promotions/promotion-engagement-routes.js';
import type { PromotionEngagementSink } from './promotions/legacy-promotion-engagement-sink.js';
import { registerProfilePhotoMediaRoutes } from './profile/profile-photo-media-routes.js';
import { registerProfileProviderIdentityRoutes } from './profile/profile-provider-identity-routes.js';
import type { LegacyViewerAssociationProof } from './profile/legacy-viewer-association-proof.js';
import type { ProfilePhotoMediaStore } from './profile/profile-photo-media-store.js';
import {
  buildLocalHomeProfile,
  freshProviderObservation,
  localProfileLevel,
} from './profile/local-home-profile.js';
import {
  homeProfilePhotoUserIds,
  stabilizeHomeProfilePhotos,
  stableProfilePhotoUrl,
} from './profile/profile-photo-url.js';
import { registerProfileContactRoutes } from './profile/profile-contact-routes.js';
import { buildPlayerProfileView } from './profile/profile-view.js';
import type { ProfileProviderObservationRepository } from '@phub/database/profile-provider-observation';
import type { ProfileProviderReadJobStore } from './profile/profile-read-job-store.js';
import { registerProfileProviderReadRoutes } from './profile/profile-provider-read-routes.js';
import { buildClientRoutingPlan, canUseDirectViva } from './routing/client-routing-plan.js';
import { registerRealtimeRoutes } from './realtime/realtime-routes.js';
import {
  registerTournamentSummaryRoutes,
  type TournamentSummarySource,
} from './tournaments/tournament-summary-routes.js';
import type { SubscriptionRuntimeActorDelegationIssuer } from './subscriptions/subscription-runtime-actor-delegation-issuer.js';
import {
  registerGameJoinConditionsRoutes,
  type GameJoinConditionsRouteOptions,
} from './games/game-join-conditions-routes.js';
import { registerSubscriptionRuntimeWarnRoutes } from './subscriptions/subscription-runtime-warn-routes.js';
import {
  registerBookedOperationReadRoutes,
  type BookedOperationReadRouteOptions,
} from './subscriptions/booked-operation-read-routes.js';
import {
  registerBookedOperationAdmissionRoutes,
  type BookedOperationAdmissionRouteOptions,
} from './subscriptions/booked-operation-admission-routes.js';

interface PadlHubClaims extends JWTPayload {
  readonly sub: string;
  readonly tenants: readonly string[];
  readonly roles: readonly string[];
  readonly permissions: readonly string[];
  readonly sid: string;
}

const directVivaOutcomeSchema = z
  .object({
    operation: z.enum([...DIRECT_VIVA_READ_OPERATIONS, 'profile.photo.sync']),
    routingRevision: z.string().regex(/^[0-9]+$/),
    outcome: z.enum(['SUCCESS', 'UNAVAILABLE', 'REAUTH_REQUIRED', 'INVALID', 'CIRCUIT_OPEN']),
    statusClass: z
      .string()
      .regex(/^[1-5]xx$/)
      .optional(),
    durationMs: z.number().int().min(0).max(60_000),
  })
  .strict();

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const CORRELATION_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/;
const TENANT_KEY_PATTERN = /^[a-z0-9][a-z0-9-]{1,62}$/;

declare module 'fastify' {
  interface FastifyRequest {
    padlHubClaims?: PadlHubClaims;
    tenantId?: string;
    /**
     * Set only by `authenticateCupAdmin`: the request was authorized by the ЦУП delegation
     * credential, which is tenant-scoped by configuration rather than by `padlHubClaims.tenants`.
     */
    cupAdminDelegated?: boolean;
  }
}

export interface BuildAppOptions {
  readonly config: AppConfig;
  readonly logger: Logger;
  readonly pool?: Pool;
  readonly authService?: AuthService;
  readonly phoneSubjectLinkService?: PhoneSubjectLinkService;
  readonly playerIdentityService?: PhoneSubjectLinkService;
  readonly cupSupportHandoffIssuer?: CupSupportHandoffIssuer;
  readonly cupReplyReader?: CupReplyReader;
  readonly cupReplyWriter?: CupReplyWriter;
  readonly cupReplyPilotUserId?: string;
  readonly accessSessionChecker?: (input: {
    readonly tenantId: string;
    readonly userId: string;
    readonly sessionId: string;
  }) => Promise<boolean>;
  readonly authDependencyReady?: () => Promise<boolean>;
  readonly runtimeContourAttestation?: RuntimeContourAttestation;
  readonly communityDirectory?: CommunityDirectoryService;
  readonly stationMessageOwner?: StationMessageOwner;
  readonly tournamentChatOwner?: TournamentChatOwner;
  readonly stationStreamOwner?: StationStreamOwner;
  readonly communityReadExperienceService?: CommunityReadExperienceService;
  readonly communityCreateService?: CommunityCreateService;
  readonly communityMembershipPinService?: CommunityMembershipPinService;
  readonly communityMembershipLifecycleService?: CommunityMembershipLifecycleService;
  readonly communityReadService?: CommunityReadService;
  readonly communityDirectInviteService?: CommunityDirectInviteService;
  readonly communityOwnershipTransferService?: CommunityOwnershipTransferService;
  readonly communityContentService?: CommunityContentService;
  readonly communityContentModerationService?: CommunityContentModerationService;
  readonly communityEventRecoveryService?: CommunityEventRecoveryService;
  readonly communityMediaService?: CommunityMediaService;
  readonly communityMediaDeliveryAuthorizer?: CommunityMediaDeliveryAuthorizer;
  readonly communityMediaModerationAuthorizer?: CommunityMediaDeliveryAuthorizer;
  readonly communityMediaObjectStore?: CommunityMediaObjectStore;
  readonly communityMediaOperationsRepository?: Pick<
    CommunityMediaPersistenceRepository,
    'replayFailedScan' | 'replayDeadGc'
  >;
  readonly homeDashboardRepository?: Pick<HomeDashboardProjectionRepository, 'get'>;
  readonly homeBaseRepository?: Pick<HomeBaseProjectionRepository, 'get'>;
  readonly homeBaseProjector?: (input: {
    readonly tenantId: string;
    readonly userId: string;
    readonly correlationId: string;
  }) => Promise<unknown>;
  readonly gameRosterRepository?: Pick<
    GameRosterRepository,
    'join' | 'joinWaitlist' | 'leave' | 'leaveWaitlist' | 'getOperation'
  > &
    Partial<Pick<GameRosterRepository, 'confirmPayment' | 'expireReservation'>>;
  readonly legacyGameRosterBridgeRepository?: LegacyGameRosterBridgeRepository;
  readonly legacyLkIdentityVerifier?: LegacyLkIdentityVerifier;
  readonly gameResultRepository?: Pick<GameResultRepository, 'submit' | 'confirm' | 'dispute'>;
  readonly gameCommandRepository?: Pick<
    GameRepository,
    'create' | 'cancel' | 'getManagementOperation'
  >;
  readonly gameTestCourtRepository?: GameTestCourtRepository;
  readonly legacyDiscovery?: LegacyDiscoveryRuntime;
  readonly gameReadRepository?: Pick<
    GameRepository,
    'getCardProjection' | 'listPublicCardProjections' | 'listViewerCardProjections'
  > &
    Partial<
      Pick<
        GameRepository,
        'listRecommendationCardProjections' | 'getCardProjections' | 'canViewFriendInvitation'
      >
    >;
  readonly clientRoutingPlanRepository?: Pick<ClientRoutingPlanRepository, 'get'>;
  readonly notificationRepository?: NotificationInboxRepository;
  readonly botNotificationRepository?: BotNotificationRepository;
  readonly notificationPreferenceRepository?: NotificationPreferenceRepository;
  readonly notificationEndpointRepository?: NotificationEndpointRepository;
  readonly notificationEndpointCipher?: NotificationEndpointCipher;
  /** Signs the per-delivery receipt tokens the service worker reports displays and clicks with. */
  readonly notificationReceiptSecret?: string;
  readonly notificationScenarioRepository?: NotificationScenarioRepository;
  readonly adminNotificationRepository?: AdminNotificationRepository;
  readonly messagingRepository?: MessagingRepository;
  readonly messagingMediaRepository?: MessagingMediaRepository;
  readonly messagingModerationRepository?: MessagingModerationRepository;
  readonly messagingMediaObjectStore?: MessagingMediaObjectStore;
  readonly realtimeTicketIssuer?: RealtimeTicketIssuer;
  readonly locationRepository?: LocationRepository;
  /** Proxies the legacy station-support dialogs CUP operators answer; absent means the tab is closed. */
  readonly stationSupportProvider?: StationSupportProvider;
  readonly stationSupportRepository?: StationSupportRepository;
  readonly supportTicketRepository?: SupportTicketRepository;
  /**
   * Chat pictures for that contour. Absent when the deployment has no media bucket; the tab then
   * keeps working as text-only instead of failing.
   */
  readonly stationSupportMediaStore?: StationSupportMediaStore;
  /** Hosts a provider-stored picture may be downloaded from; the legacy origin is the default. */
  readonly stationSupportMediaAllowedHosts?: readonly string[];
  readonly levelEligibilityPolicyRepository?: LevelEligibilityPolicyRepository;
  readonly playerLevelRepository?: PlayerLevelRepository;
  readonly cupPlayerLevelProjectionRepository?: CupPlayerLevelProjectionRepository;
  readonly organizerProfileLookup?: OrganizerLookupOptions;
  readonly participationCommandRepository?: ParticipationCommandRepository;
  readonly locationMediaRepository?: LocationMediaRepository;
  readonly giftCertificateAnalyticsRepository?: GiftCertificateAnalyticsRepository;
  readonly giftCertificateCatalogRepository?: GiftCertificateCatalogRepository;
  readonly giftCertificateCheckRepository?: GiftCertificateCheckRepository;
  readonly legacyGiftCertificateSource?: LegacyGiftCertificateSource;
  readonly giftCertificateMediaRepository?: GiftCertificateMediaRepository;
  readonly giftCertificateSaleRepository?: GiftCertificateSaleRepository;
  readonly giftCertificateIssuanceRepository?: GiftCertificateIssuanceRepository;
  readonly giftCertificateMediaStore?: GiftCertificateMediaStore;
  readonly locationMediaStore?: LocationMediaStore;
  readonly giftCertificateArtifactStore?: GiftCertificateArtifactReadStore;
  readonly profileContactReader?: ContactReader;
  readonly profileEditorRepository?: ProfileEditorRepository;
  readonly profileOnboardingRepository?: ProfileOnboardingRepository;
  readonly profilePrivacyRepository?: ProfilePrivacyRepository;
  readonly profileCountersRepository?: Pick<ProfileCountersRepository, 'get'>;
  readonly profileFriendshipRepository?: ProfileFriendshipRepository;
  readonly profileReachabilityRepository?: ProfileReachabilityRepository;
  readonly levelChanges?: LevelChanges;
  readonly profileLevelHistoryRepository?: ProfileLevelHistoryRepository;
  readonly profileProviderObservationRepository?: ProfileProviderObservationRepository;
  readonly profileSummaryRepository?: Pick<ProfileSummaryRepository, 'get'> &
    Partial<Pick<ProfileSummaryRepository, 'getCupProjectedLevels'>>;
  /** One server-side answer for the verified user's configured residency product. */
  readonly clientResidencyService?: ClientResidencyService;
  /** Read-only CUP view of a user's Viva card, subscriptions, bookings and transactions. */
  readonly userVivaAdminSource?: UserVivaAdminSource;
  readonly resolveUserVivaClientId?: (input: {
    readonly tenantId: string;
    readonly userId: string;
  }) => Promise<string | undefined>;
  readonly promotionEngagementRepository?: PromotionEngagementRepository;
  readonly promotionEngagementSink?: PromotionEngagementSink;
  readonly profilePhotoMediaRepository?: Pick<
    ProfileSummaryRepository,
    'getPhotoObjectKey' | 'getPhotoDeliveryIds'
  > &
    Partial<
      Pick<
        ProfileSummaryRepository,
        | 'getDisplayNames'
        | 'getCupProjectedLevels'
        | 'getPhotoDeliveryState'
        | 'findOwnerAvatarReplay'
        | 'reserveClientAssistedPhoto'
        | 'finalizeClientAssistedPhoto'
        | 'removeClientAssistedPhoto'
      >
    >;
  readonly profilePhotoMediaStore?: ProfilePhotoMediaStore;
  readonly providerIdentityLink?: {
    readonly linkProviderPhone: (input: {
      readonly tenantId: string;
      readonly userId: string;
      readonly phoneE164: string;
      readonly fetchedAt: string;
    }) => Promise<'linked' | 'unchanged' | 'conflict' | 'absent'>;
  };
  readonly legacyViewerAssociationProof?: Pick<LegacyViewerAssociationProof, 'prove'>;
  readonly communityLogoMediaRepository?: CommunityLogoMediaRepository;
  readonly bookingPreferencesRepository?: BookingPreferencesRepository;
  readonly bookingScreenReadJobStore?: BookingScreenReadJobStore;
  /**
   * Short-lived native provider-read job store. Only the Android profile.read exception needs it;
   * the GET /profile fallback reads the observation repository instead.
   */
  readonly profileProviderReadJobStore?: ProfileProviderReadJobStore;
  readonly trainingCatalogueSource?: TrainingCatalogueSource;
  readonly eventCatalogSnapshotStore?: EventCatalogSnapshotStore<EventCatalogItem>;
  readonly bookingScreenMappingRepository?: BookingScreenMappingRepository;
  readonly upcomingBookingsRepository?: UpcomingBookingsRepository;
  readonly activityHistoryRepository?: ActivityHistoryRepository;
  readonly activityHistoryRefresher?: ActivityHistoryRefreshService;
  readonly activityHistoryArchive?: ActivityHistoryArchive;
  readonly activityHistoryProjector?: ActivityHistoryProjectionService;
  readonly historyAdminSync?: boolean;
  /**
   * Current viewer game cards for history entries. History rows store the card snapshot taken at
   * sync time, so a result submitted afterwards would otherwise stay invisible in the list.
   */
  readonly activityHistoryGameCards?: (input: {
    readonly tenantId: string;
    readonly userId: string;
    readonly gameIds: readonly string[];
  }) => Promise<ReadonlyMap<string, unknown>>;
  readonly tournamentSummarySource?: TournamentSummarySource;
  readonly eventAvatarMedia?: EventAvatarMedia;
  readonly trainerAvatarRepository?: TrainerAvatarRepository;
  readonly trainerAvatarMediaStore?: TrainerAvatarMediaStore;
  readonly cupHomeEvents?: Pick<CupHomeEvents, 'read'>;
  readonly exerciseRecommendationSource?: Pick<
    VivaExerciseRecommendationSourceAdapter,
    'readDate'
  > &
    Partial<
      Pick<
        VivaExerciseRecommendationSourceAdapter,
        | 'readAvatarSource'
        | 'registerAvatarSource'
        | 'readTrainerAvatarSource'
        | 'registerTrainerAvatarSource'
        | 'readStationExternalId'
      >
    >;
  readonly rateLimitRedis?: Redis;
  readonly realtimeAuthorizationRepository?: RealtimeAuthorizationRepository;
  readonly subscriptionRuntimeActorContextRepository?: Pick<
    SubscriptionRuntimeActorContextRepository,
    'resolve'
  >;
  readonly subscriptionRuntimeDelegationIssuer?: Pick<
    SubscriptionRuntimeActorDelegationIssuer,
    'issue'
  >;
  readonly gameJoinConditionsOwner?: GameJoinConditionsRouteOptions['owner'];
  readonly gameCreateScheduleRead?: NonNullable<
    Parameters<typeof registerGameCreateScheduleRoutes>[1]['read']
  >;
  readonly trainingRegistration?: TrainingRegistrationRuntime;
  readonly tournamentLocal?: TournamentLocalRuntime;
  readonly gameManagedSelfLeave?: ManagedSelfLeaveRuntime;
  readonly gameCommercialJoin?: GameCommercialJoinOptions;
  readonly joinableSubscriptions?: JoinableSubscriptionsOptions;
  /** Managed commercial CREATE (WARN contour); absent keeps the old GAME_PAYMENT_REQUIRED guard. */
  readonly gameCommercialCreate?: GameCommercialCreateOptions;
  readonly gameWholeCourt?: WholeCourtRuntime;
  readonly gameQuarterCreate?: QuarterCreateRuntime;
  readonly gameSalePilot?: SalePilot;
  readonly gameSaleDesk?: SaleDesk;
  readonly customerObserver?: Observer;
  readonly monthlyPurchase?: MonthlyPurchaseRuntime;
  readonly subscriptionRuntimeQuoteClient?: Pick<ManagedSubscriptionRuntimeQuoteClient, 'quote'>;
  readonly bookedOperationRead?: Omit<
    BookedOperationReadRouteOptions,
    'authenticatedTenantHandlers'
  >;
  readonly bookedOperationAdmission?: Omit<BookedOperationAdmissionRouteOptions, 'commandHandlers'>;
  readonly subscriptionPolicyRegistryClient?: Pick<SubscriptionPolicyRegistryClient, 'read'>;
}

function clientPlatform(request: FastifyRequest): ClientPlatform {
  const value = request.headers['x-app-platform'];
  return value === 'web' || value === 'ios' || value === 'android' || value === 'cup-admin'
    ? value
    : 'internal';
}

function upcomingBookingsResponse(dashboard: HomeDashboard) {
  return {
    state: 'READY' as const,
    version: dashboard.snapshot.version,
    generatedAt: dashboard.snapshot.generatedAt,
    staleAt: dashboard.snapshot.staleAt,
    items: dashboard.upcoming,
  };
}

/**
 * Honest "section could not be produced" answer for the bookings read. The
 * `state` discriminator carries the meaning, so the version is an explicit
 * sentinel and the timestamps are the real observation time of the failed read
 * rather than a fabricated projection revision.
 */
function unavailableUpcomingBookingsResponse(observedAt = new Date().toISOString()) {
  return {
    state: 'UNAVAILABLE' as const,
    version: 'UNAVAILABLE',
    generatedAt: observedAt,
    staleAt: observedAt,
    items: [] as const,
  };
}

class ProfileLevelProjectionUnavailable extends Error {}

async function readCupProfileLevels(
  repository: Partial<Pick<ProfileSummaryRepository, 'getCupProjectedLevels'>> | undefined,
  tenantId: string,
  userIds: readonly string[],
): Promise<ReadonlyMap<string, CupProjectedProfileLevel>> {
  try {
    return (await repository?.getCupProjectedLevels?.(tenantId, userIds)) ?? new Map();
  } catch (error) {
    if (error instanceof PlayerLevelProjectionConflictError) throw error;
    throw new ProfileLevelProjectionUnavailable('CUP_PROFILE_LEVEL_READ_FAILED');
  }
}

// Never read or cache another player's private counts, even for an extended viewer.
async function ownerCounters(
  options: BuildAppOptions,
  request: FastifyRequest,
  reply: FastifyReply,
  target: string,
) {
  const tenantId = request.tenantId;
  const viewer = request.padlHubClaims;
  if (
    !tenantId ||
    !viewer ||
    target !== viewer.sub ||
    !viewer.permissions.includes('profile.read') ||
    !options.profileCountersRepository
  )
    return {};
  reply.header('Cache-Control', 'private, no-store');
  try {
    const counters = await options.profileCountersRepository.get(tenantId, viewer.sub);
    return counters ? { counters } : {};
  } catch {
    request.log.warn({ code: 'PROFILE_COUNTERS_UNAVAILABLE' }, 'Profile totals unavailable');
    return {};
  }
}

// A proof of ownership authorizes the viewer's personal level only. Never
// add it to the shared map used for participants or for another user's page.
async function withOwnCupLevel(
  options: BuildAppOptions,
  request: FastifyRequest,
  reply: FastifyReply,
  profile: HomeDashboard['profile'],
) {
  const tenantId = request.tenantId;
  const viewer = request.padlHubClaims;
  if (
    !tenantId ||
    !viewer ||
    viewer.sub !== profile.userId ||
    !viewer.permissions.includes('profile.read') ||
    !options.config.PLAYER_IDENTITY_LINK_ENABLED ||
    !options.playerLevelRepository ||
    profile.level
  )
    return profile;
  reply.header('Cache-Control', 'private, no-store');
  try {
    const state = await options.playerLevelRepository.getState(tenantId, viewer.sub, 'PADEL');
    const current = state.currentLevel;
    if (
      state.sportCode !== 'PADEL' ||
      state.projectionStatus !== 'PROJECTED' ||
      current?.playerId !== viewer.sub ||
      current.sportCode !== 'PADEL' ||
      !['MANUAL', 'CALCULATED', 'MIGRATED', 'VIVA'].includes(current.source)
    )
      return profile;
    const level = localProfileLevel(current.code, current.numericValue);
    if (!level || level.label !== padelGradeForScore(level.value)) return profile;
    return { ...profile, level };
  } catch (error) {
    if (error instanceof PlayerLevelProjectionConflictError) throw error;
    throw new ProfileLevelProjectionUnavailable('CUP_PROFILE_LEVEL_READ_FAILED');
  }
}

async function normalizeProjectedHomeDashboard(input: {
  readonly payload: unknown;
  readonly tenantId: string;
  readonly photoRepository?: Pick<ProfileSummaryRepository, 'getPhotoDeliveryIds'>;
  readonly levelRepository?: Partial<Pick<ProfileSummaryRepository, 'getCupProjectedLevels'>>;
}): Promise<unknown> {
  const normalized = normalizeHomeDashboardPayload(input.payload);
  const userIds = homeProfilePhotoUserIds(normalized);
  const [deliveryIds, projectedLevels] = await Promise.all([
    input.photoRepository?.getPhotoDeliveryIds(input.tenantId, userIds) ?? new Map(),
    readCupProfileLevels(input.levelRepository, input.tenantId, userIds),
  ]);
  return applyHomeProfileLevels(
    stabilizeHomeProfilePhotos(normalized, input.tenantId, deliveryIds),
    projectedLevels,
  );
}

function isProfileObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function applyHomeProfileLevels(
  value: unknown,
  projectedLevels: ReadonlyMap<string, CupProjectedProfileLevel>,
): unknown {
  if (!isProfileObject(value)) return value;
  const profile = isProfileObject(value.profile) ? { ...value.profile } : value.profile;
  if (isProfileObject(profile)) {
    const level =
      typeof profile.userId === 'string' ? projectedLevels.get(profile.userId) : undefined;
    delete profile.level;
    if (level) profile.level = localProfileLevel(level.label, level.value);
  }
  const upcoming = Array.isArray(value.upcoming)
    ? (value.upcoming as unknown[]).map((item) => {
        if (!isProfileObject(item) || !Array.isArray(item.participants)) return item;
        return {
          ...item,
          participants: (item.participants as unknown[]).map((participant) => {
            if (!isProfileObject(participant)) return participant;
            const level =
              typeof participant.profileId === 'string'
                ? projectedLevels.get(participant.profileId)
                : undefined;
            return {
              ...participant,
              level: level?.label ?? null,
              levelValue: level?.value ?? null,
            };
          }),
        };
      })
    : value.upcoming;
  return { ...value, profile, upcoming };
}

function parseAllowedOrigins(value: string): ReadonlySet<string> {
  return new Set(
    value
      .split(',')
      .map((origin) => origin.trim())
      .filter(Boolean),
  );
}

function parseTrustedProxies(value: string): readonly string[] {
  return value
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
}

function safeCorrelationId(header: string | readonly string[] | undefined): string {
  return typeof header === 'string' && CORRELATION_ID_PATTERN.test(header) ? header : randomUUID();
}

export function sanitizeRequestLogUrl(value: string): string {
  const queryIndex = value.indexOf('?');
  return queryIndex === -1 ? value : value.slice(0, queryIndex);
}

function requestLogSerializer(request: FastifyRequest) {
  return {
    method: request.method,
    url: sanitizeRequestLogUrl(request.url),
    host: request.headers.host,
    remoteAddress: request.ip,
    remotePort: request.socket.remotePort,
  };
}

function correlationIdFromHeader(request: FastifyRequest): string {
  return request.id;
}

function rateLimitKey(request: FastifyRequest): string {
  const authorization = request.headers.authorization;
  if (!authorization) return `anonymous:${request.ip}`;
  const principalHash = createHash('sha256').update(authorization).digest('base64url');
  return `authenticated:${principalHash}`;
}

export function requireIdempotencyKey(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  const value = request.headers['idempotency-key'];
  if (typeof value !== 'string' || !isValidIdempotencyKey(value)) {
    sendApiError(
      request,
      reply,
      400,
      'IDEMPOTENCY_KEY_REQUIRED',
      'Для этой операции требуется корректный Idempotency-Key.',
    );
    return Promise.resolve();
  }
  return Promise.resolve();
}

async function authenticateForAudience(
  request: FastifyRequest,
  reply: FastifyReply,
  audience: string,
): Promise<void> {
  const authorization = request.headers.authorization;
  if (!authorization?.startsWith('Bearer ')) {
    sendApiError(request, reply, 401, 'AUTH_REQUIRED', 'Требуется авторизация.');
    return;
  }

  const config = request.server.config;
  try {
    const result = await jwtVerify(
      authorization.slice('Bearer '.length),
      new TextEncoder().encode(config.JWT_ACCESS_SECRET),
      { issuer: config.JWT_ISSUER, audience, algorithms: ['HS256'], requiredClaims: ['exp'] },
    );
    const payload = result.payload as Partial<PadlHubClaims>;
    if (
      typeof payload.sub !== 'string' ||
      !UUID_PATTERN.test(payload.sub) ||
      !Array.isArray(payload.tenants) ||
      !payload.tenants.every((tenant) => typeof tenant === 'string' && UUID_PATTERN.test(tenant)) ||
      !Array.isArray(payload.roles) ||
      !payload.roles.every((role) => typeof role === 'string') ||
      !Array.isArray(payload.permissions) ||
      !payload.permissions.every((permission) => typeof permission === 'string') ||
      typeof payload.sid !== 'string' ||
      !UUID_PATTERN.test(payload.sid)
    ) {
      throw new Error('Required PadlHub claims are missing');
    }
    request.padlHubClaims = payload as PadlHubClaims;
  } catch {
    sendApiError(request, reply, 401, 'AUTH_TOKEN_INVALID', 'Сессия недействительна.');
  }
}

async function authenticate(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  return authenticateForAudience(request, reply, request.server.config.JWT_AUDIENCE);
}

async function authenticateAdmin(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  return authenticateForAudience(request, reply, request.server.config.JWT_ADMIN_AUDIENCE);
}

// The ЦУП delegation credential stands for the operator console itself: it carries exactly the
// grants the notification and station-card admin contours need and nothing else.
const CUP_ADMIN_DELEGATION_PERMISSIONS = [
  'notifications.manage',
  'locations.read',
  'locations.manage',
  'locations.publish',
] as const;
// The claims shape requires a session id and the console has no PadlHub session of its own to name.
const CUP_ADMIN_DELEGATION_SESSION_ID = '00000000-0000-4000-8000-000000000000';
// Versioned, tenant-bound, time-bound assertion: `cupv1.<issuedAtMs>.<hmacSha256Hex>`.
const CUP_ADMIN_DELEGATION_ASSERTION_VERSION = 'cupv1';
const CUP_ADMIN_DELEGATION_ASSERTION_PATTERN = /^cupv1\.(\d{10,16})\.([0-9a-f]{64})$/;
const CUP_GIFT_DELEGATION_ASSERTION_PATTERN = /^cupgiftv1\.(\d{10,16})\.([0-9a-f]{64})$/;
const CUP_GIFT_DELEGATION_PERMISSIONS = new Map<string, string>([
  ['GET /gift-certificate-catalog', 'gift_certificates.catalog.read'],
  ['PUT /gift-certificate-catalog/draft', 'gift_certificates.catalog.manage'],
  ['POST /gift-certificate-catalog/draft/publish', 'gift_certificates.catalog.publish'],
  ['POST /gift-certificate-media', 'gift_certificates.catalog.manage'],
] as const);

function cupAdminDelegationMac(secret: string, tenantKey: string, issuedAtMs: string): string {
  return createHmac('sha256', secret)
    .update(`${CUP_ADMIN_DELEGATION_ASSERTION_VERSION}\n${tenantKey}\n${issuedAtMs}`)
    .digest('hex');
}

/**
 * Verifies the ЦУП delegation assertion for one tenant at one moment.
 *
 * The shared secret never travels: the console sends an HMAC over the tenant key and the current
 * timestamp, so a captured request is worthless outside the replay window and cannot be replayed
 * against another tenant. Both sides of the comparison are fixed-length digests, which also removes
 * the length oracle a raw secret comparison would leak.
 */
function verifyCupAdminDelegationAssertion(input: {
  readonly presented: string;
  readonly secret: string;
  readonly tenantKey: string;
  readonly maxAgeMs: number;
  readonly nowMs: number;
  readonly giftRequest?: { readonly request: FastifyRequest; readonly path: string };
}): boolean {
  const pattern = input.giftRequest
    ? CUP_GIFT_DELEGATION_ASSERTION_PATTERN
    : CUP_ADMIN_DELEGATION_ASSERTION_PATTERN;
  const match = pattern.exec(input.presented);
  if (!match) return false;
  const issuedAtMs = match[1];
  const presentedMac = match[2];
  if (!issuedAtMs || !presentedMac) return false;
  const issuedAt = Number(issuedAtMs);
  if (!Number.isSafeInteger(issuedAt)) return false;
  if (Math.abs(input.nowMs - issuedAt) > input.maxAgeMs) return false;
  const expectedMac = input.giftRequest
    ? cupGiftDelegationMac(input.secret, input.tenantKey, issuedAtMs, input.giftRequest)
    : cupAdminDelegationMac(input.secret, input.tenantKey, issuedAtMs);
  return timingSafeEqual(Buffer.from(presentedMac, 'hex'), Buffer.from(expectedMac, 'hex'));
}

function cupGiftDelegationMac(
  secret: string,
  tenantKey: string,
  issuedAtMs: string,
  { request, path }: { request: FastifyRequest; path: string },
): string {
  const body = Buffer.isBuffer(request.body)
    ? request.body
    : request.body === undefined
      ? ''
      : JSON.stringify(request.body);
  const bodyHash = createHash('sha256').update(body).digest('hex');
  return createHmac('sha256', secret)
    .update(
      JSON.stringify([
        'cupgiftv1',
        tenantKey,
        issuedAtMs,
        request.method,
        path,
        request.id,
        request.headers['idempotency-key'] ?? '',
        request.headers['content-type'] ?? '',
        bodyHash,
      ]),
    )
    .digest('hex');
}

function authenticateCupGiftAdmin(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  const prefix = '/admin/api/v1/:tenantKey';
  const routeUrl = request.routeOptions.url;
  if (!routeUrl?.startsWith(prefix + '/')) return authenticateAdmin(request, reply);
  const path = routeUrl.slice(prefix.length);
  const operation = `${request.method} ${path}`;
  const permission = CUP_GIFT_DELEGATION_PERMISSIONS.get(operation);
  return permission
    ? authenticateCupDelegation(request, reply, { path, permission })
    : authenticateAdmin(request, reply);
}

/**
 * Authorization for the notification and station-card admin contours (`/admin/api/v1/...`).
 *
 * Accepts a real `phub-admin` PadlHub session, or — only while the owner-enabled
 * `CUP_ADMIN_DELEGATION_ENABLED` switch is on — the ЦУП server assertion, so the operator of the
 * console does not need a second PadlHub session for those two blocks. The delegated principal is
 * tenant-scoped by `CUP_ADMIN_DELEGATION_TENANT_KEYS`, keeps the ЦУП client guard, and its writes are
 * audited under `CUP_ADMIN_DELEGATION_ACTOR_ID`.
 */
function authenticateCupAdmin(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  return authenticateCupDelegation(request, reply);
}

async function authenticateCupDelegation(
  request: FastifyRequest,
  reply: FastifyReply,
  gift?: { readonly path: string; readonly permission: string },
): Promise<void> {
  const config = request.server.config;
  const authorization = request.headers.authorization;
  if (!authorization?.startsWith('Bearer ')) {
    sendApiError(request, reply, 401, 'AUTH_REQUIRED', 'Требуется авторизация.');
    return;
  }
  const presented = authorization.slice('Bearer '.length);
  const legacySecret = config.CUP_ADMIN_DELEGATION_TOKEN?.trim() ?? '';
  const giftSecret = config.CUP_GIFT_CATALOG_DELEGATION_TOKEN ?? '';
  const delegationSecret = gift ? (giftSecret !== legacySecret ? giftSecret : '') : legacySecret;
  const tenantKey = (request.params as { tenantKey?: string }).tenantKey ?? '';
  if (
    config.CUP_ADMIN_DELEGATION_ENABLED &&
    delegationSecret.length > 0 &&
    verifyCupAdminDelegationAssertion({
      presented,
      secret: delegationSecret,
      tenantKey,
      maxAgeMs: config.CUP_ADMIN_DELEGATION_MAX_AGE_SECONDS * 1000,
      nowMs: Date.now(),
      ...(gift ? { giftRequest: { request, path: gift.path } } : {}),
    })
  ) {
    if (request.headers['x-app-platform'] !== 'cup-admin') {
      sendApiError(
        request,
        reply,
        403,
        'ADMIN_CLIENT_REQUIRED',
        'Операция доступна только из ЦУП.',
      );
      return;
    }
    if (
      !cupAdminDelegationTenantKeys(config.CUP_ADMIN_DELEGATION_TENANT_KEYS).includes(tenantKey)
    ) {
      sendApiError(request, reply, 403, 'TENANT_ACCESS_DENIED', 'Доступ к организации запрещён.');
      return;
    }
    const actorUserId = config.CUP_ADMIN_DELEGATION_ACTOR_ID;
    if (!actorUserId) {
      // Unreachable in a started API: the loader refuses the switch without an actor.
      sendApiError(
        request,
        reply,
        503,
        'CUP_ADMIN_DELEGATION_UNAVAILABLE',
        'Делегирование ЦУП не настроено.',
      );
      return;
    }
    request.padlHubClaims = {
      sub: actorUserId,
      tenants: [],
      roles: ['admin'],
      permissions: gift ? [gift.permission] : [...CUP_ADMIN_DELEGATION_PERMISSIONS],
      sid: CUP_ADMIN_DELEGATION_SESSION_ID,
    };
    request.cupAdminDelegated = true;
    return;
  }
  await authenticateForAudience(request, reply, config.JWT_ADMIN_AUDIENCE);
}

function authorizeNotificationAdmin(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  if (reply.sent) return Promise.resolve();
  if (request.headers['x-app-platform'] !== 'cup-admin') {
    sendApiError(request, reply, 403, 'ADMIN_CLIENT_REQUIRED', 'Операция доступна только из ЦУП.');
    return Promise.resolve();
  }
  if (
    !request.padlHubClaims?.roles.includes('admin') ||
    !request.padlHubClaims.permissions.includes('notifications.manage')
  ) {
    sendApiError(
      request,
      reply,
      403,
      'ADMIN_PERMISSION_REQUIRED',
      'Нет права на отправку уведомлений.',
    );
  }
  return Promise.resolve();
}

function authorizeGamesPlayer(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  if (reply.sent) return Promise.resolve();
  if (!request.padlHubClaims?.permissions.includes('games.play')) {
    sendApiError(request, reply, 403, 'GAME_PERMISSION_REQUIRED', 'Нет права на участие в играх.');
  }
  return Promise.resolve();
}

function authorizeDirectChat(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  if (reply.sent) return Promise.resolve();
  if (!request.padlHubClaims?.permissions.includes('chat.direct.create')) {
    sendApiError(
      request,
      reply,
      403,
      'CHAT_PERMISSION_REQUIRED',
      'Нет права на создание личного диалога.',
    );
  }
  return Promise.resolve();
}

function authorizeMessagingCommand(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  if (reply.sent) return Promise.resolve();
  const permissions = request.padlHubClaims?.permissions ?? [];
  if (!permissions.includes('chat.direct.create') && !permissions.includes('games.play')) {
    sendApiError(request, reply, 403, 'CHAT_PERMISSION_REQUIRED', 'Нет права на операцию с чатом.');
  }
  return Promise.resolve();
}

async function resolveTenant(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  if (reply.sent) return;
  const tenantKey = (request.params as { tenantKey?: string }).tenantKey;
  const pool = request.server.pool;
  if (!tenantKey || !pool) {
    sendApiError(
      request,
      reply,
      503,
      'TENANT_CONTEXT_UNAVAILABLE',
      'Контекст организации недоступен.',
    );
    return;
  }
  if (!TENANT_KEY_PATTERN.test(tenantKey)) {
    sendApiError(
      request,
      reply,
      400,
      'TENANT_KEY_INVALID',
      'Некорректный идентификатор организации.',
    );
    return;
  }

  const result = await pool.query<{ id: string }>(
    'select id from identity.tenants where tenant_key = $1 and active = true',
    [tenantKey],
  );
  const tenantId = result.rows[0]?.id;
  if (!tenantId) {
    sendApiError(request, reply, 404, 'TENANT_NOT_FOUND', 'Организация не найдена.');
    return;
  }
  // The delegated ЦУП principal has no PadlHub session of its own: `authenticateCupAdmin` already
  // checked this same `:tenantKey` against the configured allowlist, and there is no session id to
  // revoke here. Every other caller keeps the claim and live-session checks below.
  if (request.cupAdminDelegated) {
    request.tenantId = tenantId;
    return;
  }
  if (!request.padlHubClaims?.tenants.includes(tenantId)) {
    sendApiError(request, reply, 403, 'TENANT_ACCESS_DENIED', 'Доступ к организации запрещён.');
    return;
  }
  const checker = request.server.accessSessionChecker;
  if (!checker) {
    sendApiError(
      request,
      reply,
      503,
      'AUTH_SESSION_CHECK_UNAVAILABLE',
      'Проверка сессии недоступна.',
    );
    return;
  }
  try {
    const active = await checker({
      tenantId,
      userId: request.padlHubClaims.sub,
      sessionId: request.padlHubClaims.sid,
    });
    if (active !== true) {
      sendApiError(request, reply, 401, 'AUTH_SESSION_REVOKED', 'Сессия недействительна.');
      return;
    }
  } catch {
    // Do not log database errors or credentials from the authorization dependency.
    sendApiError(
      request,
      reply,
      503,
      'AUTH_SESSION_CHECK_UNAVAILABLE',
      'Проверка сессии недоступна.',
    );
    return;
  }
  request.tenantId = tenantId;
  if (request.server.onboarding) await enforceOnboarding(request, reply, request.server.onboarding);
}

async function resolvePublicTenant(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  if (reply.sent) return;
  const tenantKey = (request.params as { tenantKey?: string }).tenantKey;
  const pool = request.server.pool;
  if (!tenantKey || !pool) {
    sendApiError(
      request,
      reply,
      503,
      'TENANT_CONTEXT_UNAVAILABLE',
      'Контекст организации недоступен.',
    );
    return;
  }
  if (!TENANT_KEY_PATTERN.test(tenantKey)) {
    sendApiError(
      request,
      reply,
      400,
      'TENANT_KEY_INVALID',
      'Некорректный идентификатор организации.',
    );
    return;
  }
  const result = await pool.query<{ id: string }>(
    'select id from identity.tenants where tenant_key = $1 and active = true',
    [tenantKey],
  );
  const tenantId = result.rows[0]?.id;
  if (!tenantId) {
    sendApiError(request, reply, 404, 'TENANT_NOT_FOUND', 'Организация не найдена.');
    return;
  }
  request.tenantId = tenantId;
}

declare module 'fastify' {
  interface FastifyInstance {
    onboarding: ProfileOnboardingRepository | null;
    accessSessionChecker: BuildAppOptions['accessSessionChecker'] | null;
    config: AppConfig;
    pool?: Pool;
  }
}

export async function buildApp(options: BuildAppOptions) {
  const clientRoutingPlanRepository = options.clientRoutingPlanRepository;
  const trustedProxies = parseTrustedProxies(options.config.TRUSTED_PROXY_CIDRS);
  const requestSafeLogger = options.logger.child(
    {},
    { serializers: { req: requestLogSerializer } },
  );
  const app = Fastify({
    loggerInstance: requestSafeLogger,
    trustProxy: trustedProxies.length > 0 ? [...trustedProxies] : false,
    requestIdHeader: false,
    genReqId: (request) => safeCorrelationId(request.headers['x-correlation-id']),
    bodyLimit: 1_048_576,
  });
  const remoteEventAvatarMedia = new EventAvatarMediaProxy({
    allowedHosts: options.config.PROFILE_PHOTO_ALLOWED_HOSTS.split(',')
      .map((host) => host.trim())
      .filter(Boolean),
    timeoutMs: options.config.VIVA_TIMEOUT_MS,
    maxBytes: options.config.PROFILE_PHOTO_MAX_BYTES,
    maxDimension: options.config.PROFILE_PHOTO_MAX_DIMENSION,
    webpQuality: options.config.PROFILE_PHOTO_WEBP_QUALITY,
    circuitFailureThreshold: 3,
    circuitResetMs: 30_000,
    onMetric: (metric) => options.logger.info({ metric }, 'event avatar media read'),
  });
  const eventAvatarMedia =
    options.eventAvatarMedia ??
    (options.trainerAvatarRepository && options.trainerAvatarMediaStore
      ? new PersistentTrainerAvatarMedia({
          remote: remoteEventAvatarMedia,
          repository: options.trainerAvatarRepository,
          store: options.trainerAvatarMediaStore,
          maxBytes: options.config.PROFILE_PHOTO_MAX_BYTES,
          onPersistenceError: (err) =>
            options.logger.warn({ err }, 'trainer avatar persistence failed'),
        })
      : remoteEventAvatarMedia);

  const pilot = options.config.COMMUNITY_CHAT_PILOT;
  const chatPilotFor = (tenantId: string, userId: string) =>
    Boolean(
      pilot &&
      options.config.COMMUNITIES_READ_MODE === 'local' &&
      options.config.VIVA_OAUTH_ENABLED &&
      options.communityDirectory &&
      options.stationStreamOwner &&
      options.stationMessageOwner &&
      pilotActor(pilot, { tenantId, userId }),
    );
  const userRuntimeCapabilities = {
    ...(options.profileEditorRepository && options.config.PROFILE_EDITOR_ENABLED
      ? { profileEditor: true }
      : {}),
    ...(options.profileOnboardingRepository ? { profileOnboarding: true } : {}),
    ...(options.config.PLAYER_IDENTITY_LINK_ENABLED && options.playerIdentityService
      ? { playerIdentityLink: true }
      : {}),
    phoneSubjectLink:
      options.config.AUTH_PHONE_SUBJECT_LINK_ENABLED && Boolean(options.phoneSubjectLinkService),
    communityDirectory: Boolean(options.communityDirectory),
    communityReadDetail:
      options.config.COMMUNITY_LEGACY_READ_DETAIL_ENABLED &&
      Boolean(options.communityReadExperienceService),
    communityReadFeed:
      options.config.COMMUNITY_LEGACY_READ_FEED_ENABLED &&
      Boolean(options.communityReadExperienceService),
    communityReadChat:
      options.config.COMMUNITY_LEGACY_READ_CHAT_ENABLED &&
      Boolean(options.communityReadExperienceService),
    communityReadRating:
      options.config.COMMUNITY_LEGACY_READ_RATING_ENABLED &&
      Boolean(options.communityReadExperienceService),
    communityCanonical: Boolean(options.communityReadService),
    communityDirectInvites:
      options.config.COMMUNITY_INVITES_ENABLED && Boolean(options.communityDirectInviteService),
    communityRealtime:
      options.config.COMMUNITIES_REALTIME_ENABLED &&
      Boolean(options.realtimeAuthorizationRepository) &&
      Boolean(options.realtimeTicketIssuer),
  } as const;
  const cupSupportAvailable = (tenantKey: string, userId: string, roles: readonly string[]) =>
    tenantKey === 'local-padel' &&
    options.config.JWT_AUDIENCE !== options.config.JWT_ADMIN_AUDIENCE &&
    Boolean(options.cupReplyReader && options.cupReplyWriter) &&
    options.cupReplyPilotUserId === userId.toLowerCase() &&
    roles.includes('client');

  app.decorate('config', options.config);
  const accessSessionChecker =
    options.accessSessionChecker ??
    (typeof options.authService?.isAccessSessionActive === 'function'
      ? options.authService.isAccessSessionActive.bind(options.authService)
      : undefined);
  app.decorate('onboarding', options.profileOnboardingRepository ?? null);
  app.decorate('accessSessionChecker', accessSessionChecker ?? null);
  if (options.pool) app.decorate('pool', options.pool);

  await app.register(cookie);

  const allowedOrigins = parseAllowedOrigins(options.config.CORS_ORIGINS);
  await app.register(cors, {
    origin(origin, callback) {
      if (!origin || allowedOrigins.has(origin)) callback(null, true);
      else callback(null, false);
    },
    credentials: true,
    methods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: [
      'Authorization',
      'Content-Type',
      'Idempotency-Key',
      'X-App-Build',
      'X-App-Platform',
      'X-App-Version',
      'X-Correlation-ID',
      'X-Profile-Photo-Grant',
      'X-Gift-Certificate-Opening',
      'X-Session-Intent',
    ],
    exposedHeaders: ['Retry-After', 'X-Correlation-ID'],
  });
  await app.register(helmet, { contentSecurityPolicy: false });
  await app.register(rateLimit, {
    max: 120,
    timeWindow: '1 minute',
    hook: 'preHandler',
    ...(options.rateLimitRedis ? { redis: options.rateLimitRedis } : {}),
    keyGenerator: rateLimitKey,
    // The plugin throws this object; statusCode lets the error handler answer 429, not 500.
    errorResponseBuilder: (request, context) => ({
      statusCode: context.statusCode,
      code: 'RATE_LIMIT_EXCEEDED',
      message: 'Слишком много запросов. Повторите позже.',
      correlationId: correlationIdFromHeader(request),
    }),
  });

  app.addHook('preSerialization', async (request, _reply, payload) => {
    const route = request.routeOptions.url;
    if (!route?.startsWith('/user/api/') && !route?.startsWith('/public/api/')) return payload;
    return redactPlayerNames(payload);
  });

  app.addHook('onRequest', async (request, reply) => {
    reply.header('X-Correlation-ID', correlationIdFromHeader(request));
  });

  app.get('/health', () => ({ status: 'ok', service: 'phub-api' }));
  app.get('/health/live', () => ({ status: 'ok', service: 'phub-api' }));
  app.get('/health/ready', async (_request, reply) => {
    const [databaseReady, authReady, communityMediaReady] = await Promise.all([
      options.pool ? checkDatabaseReady(options.pool) : Promise.resolve(false),
      options.authDependencyReady
        ? options.authDependencyReady().catch(() => false)
        : Promise.resolve(true),
      options.communityMediaObjectStore
        ? options.communityMediaObjectStore
            .checkReady()
            .then(() => true)
            .catch(() => false)
        : Promise.resolve(true),
    ]);
    if (!databaseReady || !authReady || !communityMediaReady) {
      return reply.status(503).send({
        status: 'not_ready',
        database: databaseReady,
        auth: authReady,
        communityMedia: communityMediaReady,
        ...(options.runtimeContourAttestation
          ? { runtimeContour: options.runtimeContourAttestation }
          : {}),
      });
    }
    return {
      status: 'ready',
      database: true,
      auth: true,
      communityMedia: true,
      ...(options.runtimeContourAttestation
        ? { runtimeContour: options.runtimeContourAttestation }
        : {}),
    };
  });

  if (options.authService) {
    registerAuthRoutes(
      app as unknown as FastifyInstance,
      options.authService,
      options.config,
      [authenticate, resolveTenant],
      clientRoutingPlanRepository
        ? async (tenantId, userId, platform, tenantKey) =>
            canUseDirectViva({
              tenantKey,
              config: options.config,
              stored: await clientRoutingPlanRepository.get(tenantId, userId),
              platform,
            })
        : undefined,
      (session, tenantKey) => ({
        ...userRuntimeCapabilities,
        ...(chatPilotFor(session.user.tenantId, session.user.id)
          ? { communityReadChat: true }
          : {}),
        ...(cupSupportAvailable(tenantKey, session.user.id, session.roles)
          ? { cupSupport: true }
          : {}),
      }),
      options.profilePhotoMediaRepository?.getPhotoDeliveryState
        ? async (tenantId, userId) => {
            const state = await options.profilePhotoMediaRepository?.getPhotoDeliveryState?.(
              tenantId,
              userId,
            );
            return state
              ? {
                  avatarUrl: profilePhotoDeliveryUrl(tenantId, state.deliveryId),
                  syncedAt: state.syncedAt,
                }
              : undefined;
          }
        : undefined,
      options.phoneSubjectLinkService,
      options.playerIdentityService,
    );
  }

  const issueCupSupportHandoff = options.cupSupportHandoffIssuer;
  if (issueCupSupportHandoff) {
    app.post<{ Params: { tenantKey: string } }>(
      '/user/api/v1/:tenantKey/auth/cup-support-staging-handoff',
      {
        bodyLimit: 1024,
        config: { rateLimit: { max: 20, timeWindow: '1 minute' } },
        preHandler: [authenticate, resolveTenant, requireIdempotencyKey],
      },
      async (request, reply) => {
        reply.header('Cache-Control', 'no-store');
        const claims = request.padlHubClaims;
        if (
          request.params.tenantKey !== 'local-padel' ||
          options.config.JWT_AUDIENCE === options.config.JWT_ADMIN_AUDIENCE ||
          claims?.aud !== options.config.JWT_AUDIENCE ||
          !claims.roles.includes('client') ||
          request.headers.origin !== 'https://lk2.padlhub.su'
        ) {
          return sendApiError(request, reply, 403, 'CUP_SUPPORT_HANDOFF_FORBIDDEN', 'Нет доступа.');
        }
        const body = cupSupportHandoffBody.safeParse(request.body);
        if (!body.success) {
          return sendApiError(request, reply, 400, 'INVALID_REQUEST', 'Черновик не распознан.');
        }
        if (typeof claims.exp !== 'number' || !Number.isSafeInteger(claims.exp)) {
          return sendApiError(request, reply, 401, 'AUTH_TOKEN_INVALID', 'Сессия недействительна.');
        }
        const proof = await issueCupSupportHandoff(
          claims.sub.toLowerCase(),
          body.data.draft,
          claims.exp,
        );
        if (!proof) {
          return sendApiError(request, reply, 401, 'AUTH_TOKEN_INVALID', 'Сессия недействительна.');
        }
        request.log.info('CUP Support STAGING intake handoff issued');
        return { proof };
      },
    );
  }

  function cupConversationRecipient(request: FastifyRequest<{ Params: { tenantKey: string } }>) {
    const claims = request.padlHubClaims;
    if (
      claims?.aud === options.config.JWT_AUDIENCE &&
      cupSupportAvailable(request.params.tenantKey, claims.sub, claims.roles)
    )
      return claims.sub.toLowerCase();
    return undefined;
  }

  const readCupReplies = options.cupReplyReader;
  if (readCupReplies) {
    app.get<{
      Params: { tenantKey: string };
      Querystring: { beforeAt?: string; beforeId?: string };
    }>(
      '/user/api/v1/:tenantKey/support/cup-replies',
      {
        preHandler: [authenticate, resolveTenant],
        config: { rateLimit: { max: 30, timeWindow: '1 minute' } },
      },
      async (request, reply) => {
        reply.header('Cache-Control', 'no-store');
        const recipient = cupConversationRecipient(request);
        if (!recipient) {
          return sendApiError(request, reply, 403, 'CUP_REPLY_FORBIDDEN', 'Нет доступа.');
        }
        const { beforeAt, beforeId } = request.query;
        const cursor =
          beforeAt === undefined && beforeId === undefined
            ? undefined
            : cupReplyCursor.safeParse({ at: beforeAt, id: beforeId });
        if (
          cursor?.success === false ||
          Object.keys(request.query).some((key) => key !== 'beforeAt' && key !== 'beforeId')
        ) {
          return sendApiError(request, reply, 400, 'INVALID_REQUEST', 'Некорректная страница.');
        }
        try {
          return await readCupReplies(recipient, cursor?.data);
        } catch {
          return sendApiError(
            request,
            reply,
            503,
            'CUP_REPLY_UNAVAILABLE',
            'Ответы CUP временно недоступны.',
          );
        }
      },
    );
  }

  const writeCupReply = options.cupReplyWriter;
  if (writeCupReply) {
    app.post<{ Params: { tenantKey: string } }>(
      '/user/api/v1/:tenantKey/support/cup-messages',
      {
        bodyLimit: 32_768,
        preHandler: [authenticate, resolveTenant, requireIdempotencyKey],
        config: { rateLimit: { max: 15, timeWindow: '1 minute' } },
      },
      async (request, reply) => {
        reply.header('Cache-Control', 'no-store');
        const recipient = cupConversationRecipient(request);
        if (!recipient)
          return sendApiError(request, reply, 403, 'CUP_REPLY_FORBIDDEN', 'Нет доступа.');
        const body = cupReplyCommand.safeParse(request.body);
        const key = cupReplyCommandKey.safeParse(request.headers['idempotency-key']);
        if (!body.success || !key.success) {
          return sendApiError(request, reply, 400, 'INVALID_REQUEST', 'Некорректное сообщение.');
        }
        try {
          const message = await writeCupReply(recipient, body.data, key.data);
          request.log.info('CUP Support customer message accepted');
          return reply.code(201).send(message);
        } catch (error) {
          if (error instanceof CupReplyRejected) {
            return error.status === 404
              ? sendApiError(request, reply, 404, 'CUP_TICKET_NOT_FOUND', 'Обращение недоступно.')
              : sendApiError(
                  request,
                  reply,
                  409,
                  'CUP_REPLY_CONFLICT',
                  'Проверьте статус обращения.',
                );
          }
          return sendApiError(
            request,
            reply,
            503,
            'CUP_REPLY_UNAVAILABLE',
            'Ответ временно недоступен.',
          );
        }
      },
    );
  }

  registerNotificationRoutes(app as unknown as FastifyInstance, {
    ...(options.notificationRepository ? { repository: options.notificationRepository } : {}),
    ...(options.botNotificationRepository ? { bots: options.botNotificationRepository } : {}),
    ...(options.notificationPreferenceRepository
      ? { preferenceRepository: options.notificationPreferenceRepository }
      : {}),
    emailEnabled: options.config.SMTP_ENABLED,
    authenticatedTenantHandlers: [authenticate, resolveTenant],
    commandHandlers: [authenticate, resolveTenant, requireIdempotencyKey],
  });
  registerMessagingRoutes(app as unknown as FastifyInstance, {
    ...(options.messagingRepository ? { repository: options.messagingRepository } : {}),
    ...(options.realtimeTicketIssuer ? { realtimeTicketIssuer: options.realtimeTicketIssuer } : {}),
    userBlockCommandsEnabled: options.config.MESSAGING_USER_BLOCK_COMMANDS_ENABLED,
    authenticatedTenantHandlers: [authenticate, resolveTenant],
    directCommandHandlers: [
      authenticate,
      authorizeDirectChat,
      resolveTenant,
      requireIdempotencyKey,
    ],
    contextualCommandHandlers: [
      authenticate,
      authorizeGamesPlayer,
      resolveTenant,
      requireIdempotencyKey,
    ],
    commandHandlers: [
      authenticate,
      authorizeMessagingCommand,
      resolveTenant,
      requireIdempotencyKey,
    ],
  });
  registerMessagingMediaRoutes(app as unknown as FastifyInstance, {
    ...(options.messagingMediaRepository ? { repository: options.messagingMediaRepository } : {}),
    ...(options.messagingMediaObjectStore
      ? { objectStore: options.messagingMediaObjectStore }
      : {}),
    ...(options.messagingRepository ? { messageRepository: options.messagingRepository } : {}),
    enabled: options.config.CHAT_MEDIA_ENABLED,
    readUrlTtlSeconds: options.config.CHAT_MEDIA_READ_URL_TTL_SECONDS,
    authenticatedTenantHandlers: [authenticate, resolveTenant],
    commandHandlers: [
      authenticate,
      authorizeMessagingCommand,
      resolveTenant,
      requireIdempotencyKey,
    ],
  });
  registerMessagingReportRoutes(app as unknown as FastifyInstance, {
    ...(options.messagingModerationRepository
      ? { repository: options.messagingModerationRepository }
      : {}),
    ...(options.messagingRepository ? { messageRepository: options.messagingRepository } : {}),
    commandHandlers: [
      authenticate,
      authorizeMessagingCommand,
      resolveTenant,
      requireIdempotencyKey,
    ],
  });
  registerCommunityRoutes(app as unknown as FastifyInstance, {
    ...(options.communityDirectory ? { service: options.communityDirectory } : {}),
    ...(pilot ? { chatPilotFor } : {}),
    ...(options.communityCreateService ? { createService: options.communityCreateService } : {}),
    ...(options.communityMembershipPinService
      ? { membershipPinService: options.communityMembershipPinService }
      : {}),
    ...(options.communityMembershipLifecycleService
      ? { membershipLifecycleService: options.communityMembershipLifecycleService }
      : {}),
    ...(options.communityReadService ? { readService: options.communityReadService } : {}),
    ...(options.communityOwnershipTransferService
      ? { ownershipTransferService: options.communityOwnershipTransferService }
      : {}),
    authenticatedTenantHandlers: [authenticate, resolveTenant],
    commandHandlers: [authenticate, resolveTenant, requireIdempotencyKey],
  });
  registerCommunityDirectInviteRoutes(app as unknown as FastifyInstance, {
    ...(options.communityDirectInviteService
      ? { service: options.communityDirectInviteService }
      : {}),
    authenticatedTenantHandlers: [authenticate, resolveTenant],
    commandHandlers: [authenticate, resolveTenant, requireIdempotencyKey],
  });
  registerCommunityContentRoutes(app as unknown as FastifyInstance, {
    ...(options.communityContentService ? { service: options.communityContentService } : {}),
    authenticatedTenantHandlers: [authenticate, resolveTenant],
    commandHandlers: [authenticate, resolveTenant, requireIdempotencyKey],
  });
  registerCommunityEventRoutes(app as unknown as FastifyInstance, {
    ...(options.communityEventRecoveryService
      ? { service: options.communityEventRecoveryService }
      : {}),
    authenticatedTenantHandlers: [authenticate, resolveTenant],
  });
  registerCommunityMediaRoutes(app as unknown as FastifyInstance, {
    ...(options.communityMediaService ? { service: options.communityMediaService } : {}),
    ...(options.communityMediaDeliveryAuthorizer
      ? { deliveryAuthorizer: options.communityMediaDeliveryAuthorizer }
      : {}),
    ...(options.communityMediaObjectStore
      ? { objectStore: options.communityMediaObjectStore }
      : {}),
    readUrlTtlSeconds: options.config.COMMUNITY_MEDIA_READ_URL_TTL_SECONDS,
    authenticatedTenantHandlers: [authenticate, resolveTenant],
    commandHandlers: [authenticate, resolveTenant, requireIdempotencyKey],
  });
  registerRealtimeRoutes(app as unknown as FastifyInstance, {
    enabled: options.config.COMMUNITIES_REALTIME_ENABLED,
    ...(options.realtimeAuthorizationRepository
      ? { repository: options.realtimeAuthorizationRepository }
      : {}),
    ...(options.realtimeTicketIssuer ? { ticketIssuer: options.realtimeTicketIssuer } : {}),
    authenticatedTenantHandlers: [authenticate, resolveTenant],
  });
  registerCommunityMembershipAdminRoutes(app as unknown as FastifyInstance, {
    ...(options.communityMembershipLifecycleService
      ? { service: options.communityMembershipLifecycleService }
      : {}),
    authenticatedTenantHandlers: [authenticateAdmin, resolveTenant],
    commandHandlers: [authenticateAdmin, resolveTenant, requireIdempotencyKey],
  });
  registerCommunityDirectInviteAdminRoutes(app as unknown as FastifyInstance, {
    ...(options.communityDirectInviteService
      ? { service: options.communityDirectInviteService }
      : {}),
    commandHandlers: [authenticateAdmin, resolveTenant, requireIdempotencyKey],
  });
  registerCommunityCreateQuotaAdminRoutes(app as unknown as FastifyInstance, {
    ...(options.communityCreateService ? { service: options.communityCreateService } : {}),
    commandHandlers: [authenticateAdmin, resolveTenant, requireIdempotencyKey],
  });
  registerCommunityContentModerationAdminRoutes(app as unknown as FastifyInstance, {
    ...(options.communityContentModerationService
      ? { service: options.communityContentModerationService }
      : {}),
    ...(options.communityMediaModerationAuthorizer
      ? { mediaAuthorizer: options.communityMediaModerationAuthorizer }
      : {}),
    ...(options.communityMediaObjectStore
      ? { mediaObjectStore: options.communityMediaObjectStore }
      : {}),
    ...(options.communityMediaOperationsRepository
      ? { mediaOperationsRepository: options.communityMediaOperationsRepository }
      : {}),
    mediaReadUrlTtlSeconds: options.config.COMMUNITY_MEDIA_READ_URL_TTL_SECONDS,
    authenticatedTenantHandlers: [authenticateAdmin, resolveTenant],
    commandHandlers: [authenticateAdmin, resolveTenant, requireIdempotencyKey],
  });
  registerUserVivaAdminRoutes(app as unknown as FastifyInstance, {
    ...(options.userVivaAdminSource ? { source: options.userVivaAdminSource } : {}),
    ...(options.resolveUserVivaClientId
      ? { resolveVivaClientId: options.resolveUserVivaClientId }
      : {}),
    authenticatedTenantHandlers: [authenticateAdmin, resolveTenant],
  });
  registerMessagingModerationAdminRoutes(app as unknown as FastifyInstance, {
    ...(options.messagingModerationRepository
      ? { repository: options.messagingModerationRepository }
      : {}),
    authenticatedTenantHandlers: [authenticateAdmin, resolveTenant],
    commandHandlers: [authenticateAdmin, resolveTenant, requireIdempotencyKey],
  });
  registerTournamentChatRoutes(app as unknown as FastifyInstance, {
    ...(options.tournamentChatOwner ? { owner: options.tournamentChatOwner } : {}),
    handlers: [authenticate, resolveTenant],
  });
  registerStationMessageRoutes(app as unknown as FastifyInstance, {
    ...(options.stationMessageOwner ? { owner: options.stationMessageOwner } : {}),
    authenticatedTenantHandlers: [authenticate, resolveTenant],
  });
  registerStationStreamRoutes(app as unknown as FastifyInstance, {
    ...(options.stationStreamOwner ? { owner: options.stationStreamOwner } : {}),
    authenticatedTenantHandlers: [authenticate, resolveTenant],
  });
  registerCommunityExperienceRoutes(app as unknown as FastifyInstance, {
    ...(options.communityReadExperienceService
      ? { service: options.communityReadExperienceService }
      : {}),
    authenticatedTenantHandlers: [authenticate, resolveTenant],
    enabled: {
      detail: userRuntimeCapabilities.communityReadDetail,
      feed: userRuntimeCapabilities.communityReadFeed,
      chat: userRuntimeCapabilities.communityReadChat,
      rating: userRuntimeCapabilities.communityReadRating,
    },
  });
  if (options.customerObserver)
    registerCustomerDisplay(app as unknown as FastifyInstance, options.customerObserver, [
      authenticate,
      resolveTenant,
      requireIdempotencyKey,
    ]);
  registerMonthlyPurchaseRoutes(app as unknown as FastifyInstance, {
    ...(options.monthlyPurchase ? { runtime: options.monthlyPurchase } : {}),
    readHandlers: [authenticate, resolveTenant],
    commandHandlers: [authenticate, resolveTenant, requireIdempotencyKey],
    launchOrigins: monthlySubscriptionLaunchOrigins(options.config),
  });
  if (
    options.gameSaleDesk?.environment === 'test' &&
    options.authService &&
    (options.config.APP_ENV === 'local' || options.config.APP_ENV === 'ci') &&
    options.config.VIVA_MODE === 'mock'
  ) {
    registerSaleDesk(app as unknown as FastifyInstance, {
      port: options.gameSaleDesk,
      audience: options.config,
      handlers: [authenticateAdmin, resolveTenant],
    });
  }
  if (
    options.gameSalePilot?.environment === 'test' &&
    options.authService &&
    (options.config.APP_ENV === 'local' || options.config.APP_ENV === 'ci') &&
    options.config.VIVA_MODE === 'mock'
  ) {
    registerSalePilot(app as unknown as FastifyInstance, {
      port: options.gameSalePilot,
      auth: options.authService,
      audience: options.config,
      readHandlers: [authenticate, authorizeGamesPlayer, resolveTenant],
      // L01 keys are validated by the V1 handler (8–128, including replay).
      commandHandlers: [authenticate, authorizeGamesPlayer, resolveTenant],
    });
  }
  registerQuarterCreateRoutes(app as unknown as FastifyInstance, {
    ...(options.gameQuarterCreate ? { runtime: options.gameQuarterCreate } : {}),
    readHandlers: [authenticate, authorizeGamesPlayer, resolveTenant],
    commandHandlers: [authenticate, authorizeGamesPlayer, resolveTenant, requireIdempotencyKey],
  });
  registerGameCreateScheduleRoutes(app as unknown as FastifyInstance, {
    ...(options.gameCreateScheduleRead ? { read: options.gameCreateScheduleRead } : {}),
    handlers: [authenticate, authorizeGamesPlayer, resolveTenant],
  });
  registerGameRoutes(app as unknown as FastifyInstance, {
    ...(options.gameTestCourtRepository
      ? { testCourtRepository: options.gameTestCourtRepository }
      : {}),
    ...(options.gameRosterRepository ? { repository: options.gameRosterRepository } : {}),
    ...(options.gameCommandRepository
      ? { managementRepository: options.gameCommandRepository }
      : {}),
    ...(options.gameCommercialJoin ? { commercialJoin: options.gameCommercialJoin } : {}),
    ...(options.gameManagedSelfLeave ? { managedSelfLeave: options.gameManagedSelfLeave } : {}),
    ...(options.gameCommercialCreate ? { commercialCreate: options.gameCommercialCreate } : {}),
    ...(options.gameWholeCourt ? { wholeCourt: options.gameWholeCourt } : {}),
    authenticatedTenantHandlers: [authenticate, authorizeGamesPlayer, resolveTenant],
    commandHandlers: [authenticate, authorizeGamesPlayer, resolveTenant, requireIdempotencyKey],
  });
  registerBookedOperationReadRoutes(app as unknown as FastifyInstance, {
    ...options.bookedOperationRead,
    authenticatedTenantHandlers: [authenticate, authorizeGamesPlayer, resolveTenant],
  });
  registerBookedOperationAdmissionRoutes(app as unknown as FastifyInstance, {
    ...options.bookedOperationAdmission,
    commandHandlers: [authenticate, authorizeGamesPlayer, resolveTenant, requireIdempotencyKey],
  });
  registerJoinableSubscriptionsRoutes(app as unknown as FastifyInstance, {
    ...(options.joinableSubscriptions ? { joinable: options.joinableSubscriptions } : {}),
    authenticatedTenantHandlers: [authenticate, authorizeGamesPlayer, resolveTenant],
  });
  registerGameJoinConditionsRoutes(app as unknown as FastifyInstance, {
    ...(options.gameJoinConditionsOwner ? { owner: options.gameJoinConditionsOwner } : {}),
    authenticatedTenantHandlers: [authenticate, authorizeGamesPlayer, resolveTenant],
  });
  registerSubscriptionRuntimeWarnRoutes(app as unknown as FastifyInstance, {
    mode: options.config.SUBSCRIPTION_RUNTIME_WARN_MODE,
    ...(options.subscriptionRuntimeActorContextRepository
      ? { actorContextRepository: options.subscriptionRuntimeActorContextRepository }
      : {}),
    ...(options.subscriptionRuntimeDelegationIssuer
      ? { delegationIssuer: options.subscriptionRuntimeDelegationIssuer }
      : {}),
    ...(options.subscriptionRuntimeQuoteClient
      ? { quoteClient: options.subscriptionRuntimeQuoteClient }
      : {}),
    commandHandlers: [authenticate, authorizeGamesPlayer, resolveTenant, requireIdempotencyKey],
  });
  registerLegacyGameRosterBridgeRoutes(app as unknown as FastifyInstance, {
    enabled: options.config.LEGACY_GAME_COMMAND_BRIDGE_ENABLED,
    ...(options.config.LEGACY_GAME_COMMAND_BRIDGE_TOKEN
      ? { integrationToken: options.config.LEGACY_GAME_COMMAND_BRIDGE_TOKEN }
      : {}),
    ...(options.legacyLkIdentityVerifier
      ? { identityVerifier: options.legacyLkIdentityVerifier }
      : {}),
    ...(options.legacyGameRosterBridgeRepository
      ? { contextRepository: options.legacyGameRosterBridgeRepository }
      : {}),
    ...(options.gameRosterRepository?.confirmPayment
      ? {
          rosterRepository: {
            join: options.gameRosterRepository.join,
            joinWaitlist: options.gameRosterRepository.joinWaitlist,
            confirmPayment: options.gameRosterRepository.confirmPayment,
            ...(options.gameRosterRepository.expireReservation
              ? { expireReservation: options.gameRosterRepository.expireReservation }
              : {}),
          },
        }
      : {}),
    commandHandlers: [resolvePublicTenant, requireIdempotencyKey],
  });
  registerOrganizerProfileLookup(app as unknown as FastifyInstance, options.organizerProfileLookup);
  registerCupPlayerLevelProjectionRoutes(app as unknown as FastifyInstance, {
    enabled: options.config.CUP_PLAYER_LEVEL_PROJECTION_ENABLED,
    ...(options.config.CUP_PLAYER_LEVEL_PROJECTION_TOKEN
      ? { integrationToken: options.config.CUP_PLAYER_LEVEL_PROJECTION_TOKEN }
      : {}),
    ...(options.config.CUP_PLAYER_LEVEL_PROJECTION_TENANT_KEY
      ? { authorizedTenantKey: options.config.CUP_PLAYER_LEVEL_PROJECTION_TENANT_KEY }
      : {}),
    ...(options.cupPlayerLevelProjectionRepository
      ? { repository: options.cupPlayerLevelProjectionRepository }
      : {}),
    commandHandlers: [resolvePublicTenant],
  });
  registerParticipationCommandRoutes(app as unknown as FastifyInstance, {
    enabled: options.config.PARTICIPATION_COMMANDS_ENABLED,
    ...(options.config.PARTICIPATION_COMMAND_TOKEN
      ? { integrationToken: options.config.PARTICIPATION_COMMAND_TOKEN }
      : {}),
    ...(options.config.PARTICIPATION_COMMAND_TENANT_KEY
      ? { authorizedTenantKey: options.config.PARTICIPATION_COMMAND_TENANT_KEY }
      : {}),
    ...(options.config.PARTICIPATION_COMMAND_PRINCIPAL_KEY
      ? { principalKey: options.config.PARTICIPATION_COMMAND_PRINCIPAL_KEY }
      : {}),
    authorizationTtlSeconds: options.config.PARTICIPATION_COMMAND_AUTHORIZATION_TTL_SECONDS,
    ...(options.participationCommandRepository
      ? { repository: options.participationCommandRepository }
      : {}),
    commandHandlers: [resolvePublicTenant, requireIdempotencyKey],
    readHandlers: [resolvePublicTenant],
  });
  registerGameResultRoutes(app as unknown as FastifyInstance, {
    ...(options.gameResultRepository ? { repository: options.gameResultRepository } : {}),
    commandHandlers: [authenticate, authorizeGamesPlayer, resolveTenant, requireIdempotencyKey],
  });
  registerLegacyDiscoveryRoute(
    app as unknown as FastifyInstance,
    options.legacyDiscovery,
    [authenticate, authorizeGamesPlayer, resolveTenant],
    options.config.LOCATION_MEDIA_ENABLED &&
      options.locationMediaStore &&
      options.locationMediaRepository
      ? options.locationRepository
      : undefined,
  );
  registerGameReadRoutes(app as unknown as FastifyInstance, {
    ...(options.gameTestCourtRepository
      ? { testCourtRepository: options.gameTestCourtRepository }
      : {}),
    ...(options.gameReadRepository ? { repository: options.gameReadRepository } : {}),
    ...(options.profilePhotoMediaRepository
      ? { photoRepository: options.profilePhotoMediaRepository }
      : {}),
    ...(options.messagingRepository ? { conversationReader: options.messagingRepository } : {}),
    publicTenantHandlers: [resolvePublicTenant],
    authenticatedTenantHandlers: [authenticate, resolveTenant],
  });
  registerTournamentSummaryRoutes(app as unknown as FastifyInstance, {
    ...(options.tournamentSummarySource ? { source: options.tournamentSummarySource } : {}),
    avatarMedia: eventAvatarMedia,
    publicTenantHandlers: [resolvePublicTenant],
    authenticatedTenantHandlers: [authenticate, authorizeGamesPlayer, resolveTenant],
  });
  registerCoachGameSummaryRoutes(app as unknown as FastifyInstance, {
    publicTenantHandlers: [resolvePublicTenant],
  });
  const bookingRecommendationAuthService = options.authService;
  registerTournamentLocalRoutes(app as unknown as FastifyInstance, {
    ...(options.tournamentLocal ? { runtime: options.tournamentLocal } : {}),
    handlers: [authenticate, authorizeGamesPlayer, resolveTenant],
  });
  registerTrainingRegistrationRoutes(app as unknown as FastifyInstance, {
    ...(options.trainingRegistration ? { runtime: options.trainingRegistration } : {}),
    handlers: [authenticate, authorizeGamesPlayer, resolveTenant, requireIdempotencyKey],
  });
  registerTrainingCatalogueRoutes(app as unknown as FastifyInstance, {
    ...(options.trainingCatalogueSource ? { source: options.trainingCatalogueSource } : {}),
    ...(options.eventCatalogSnapshotStore ? { store: options.eventCatalogSnapshotStore } : {}),
    handlers: [authenticate, authorizeGamesPlayer, resolveTenant],
  });
  registerBookingRecommendationRoutes(app as unknown as FastifyInstance, {
    ...(options.cupHomeEvents ? { homeEvents: options.cupHomeEvents } : {}),
    tournamentStations: tournamentStationBindings(options.config),
    getTrainingRoutingRevision: async (tenantId, userId, tenantKey) => {
      if (!options.config.VIVA_DIRECT_READ_ENABLED) return undefined;
      const stored = await clientRoutingPlanRepository?.get(tenantId, userId);
      return stored?.delegationReady &&
        stored.providerTenantKey === 'iSkq6G' &&
        canUseDirectViva({ config: options.config, stored, platform: 'web', tenantKey })
        ? stored.revision
        : undefined;
    },
    ...(options.gameReadRepository?.listRecommendationCardProjections
      ? {
          gameRepository: options.gameReadRepository as Pick<
            GameRepository,
            'listRecommendationCardProjections' | 'listPublicCardProjections'
          >,
        }
      : {}),
    ...(options.locationRepository ? { locationRepository: options.locationRepository } : {}),
    ...(options.bookingPreferencesRepository
      ? { preferencesRepository: options.bookingPreferencesRepository }
      : {}),
    ...(options.profileFriendshipRepository
      ? { friendshipRepository: options.profileFriendshipRepository }
      : {}),
    ...(options.bookingScreenReadJobStore
      ? { clientAssistedJobStore: options.bookingScreenReadJobStore }
      : {}),
    ...(options.eventCatalogSnapshotStore
      ? { eventCatalogSnapshotStore: options.eventCatalogSnapshotStore }
      : {}),
    ...(options.bookingScreenMappingRepository
      ? { bookingScreenMappingRepository: options.bookingScreenMappingRepository }
      : {}),
    ...(options.upcomingBookingsRepository
      ? { upcomingBookingsRepository: options.upcomingBookingsRepository }
      : {}),
    ...(options.profilePhotoMediaRepository
      ? { photoRepository: options.profilePhotoMediaRepository }
      : {}),
    ...(options.exerciseRecommendationSource
      ? { exerciseSource: options.exerciseRecommendationSource }
      : {}),
    ...(options.tournamentSummarySource
      ? { tournamentSource: options.tournamentSummarySource }
      : {}),
    ...(options.exerciseRecommendationSource && bookingRecommendationAuthService
      ? {
          getExerciseAccessToken: async (input: {
            readonly tenantKey: string;
            readonly tenantId: string;
            readonly userId: string;
            readonly sessionId: string;
            readonly correlationId: string;
          }) =>
            (
              await bookingRecommendationAuthService.issueVivaAccessToken({
                tenantKey: input.tenantKey,
                tenantId: input.tenantId,
                userId: input.userId,
                sessionId: input.sessionId,
                correlationId: input.correlationId,
              })
            ).accessToken,
        }
      : {}),
    avatarMedia: eventAvatarMedia,
    publicTenantHandlers: [resolvePublicTenant],
    authenticatedTenantHandlers: [authenticate, authorizeGamesPlayer, resolveTenant],
  });
  registerPromotionEngagementRoutes(app as unknown as FastifyInstance, {
    ...(options.promotionEngagementRepository
      ? { repository: options.promotionEngagementRepository }
      : {}),
    ...(options.promotionEngagementSink ? { sink: options.promotionEngagementSink } : {}),
    commandHandlers: [authenticate, resolveTenant, requireIdempotencyKey],
  });
  registerActivityHistoryRoutes(app as unknown as FastifyInstance, {
    ...(options.activityHistoryRepository ? { repository: options.activityHistoryRepository } : {}),
    ...(options.activityHistoryRefresher ? { refresher: options.activityHistoryRefresher } : {}),
    ...(options.bookingScreenReadJobStore
      ? { clientAssistedJobStore: options.bookingScreenReadJobStore }
      : {}),
    ...(options.activityHistoryArchive ? { readArchive: options.activityHistoryArchive } : {}),
    adminSync: options.historyAdminSync === true,
    ...(options.activityHistoryProjector ? { projector: options.activityHistoryProjector } : {}),
    ...(options.activityHistoryGameCards
      ? { viewerGameCards: options.activityHistoryGameCards }
      : {}),
    providerPageSize: options.config.ACTIVITY_HISTORY_PROVIDER_PAGE_SIZE,
    ...(options.profilePhotoMediaRepository
      ? { photoRepository: options.profilePhotoMediaRepository }
      : {}),
    authenticatedTenantHandlers: [authenticate, resolveTenant],
  });
  registerWebPushRoutes(app as unknown as FastifyInstance, {
    ...(options.notificationEndpointRepository
      ? { repository: options.notificationEndpointRepository }
      : {}),
    ...(options.notificationEndpointCipher ? { cipher: options.notificationEndpointCipher } : {}),
    ...(options.notificationReceiptSecret
      ? { receiptTokenSecret: options.notificationReceiptSecret }
      : {}),
    enabledGlobally: options.config.WEB_PUSH_ENABLED,
    maxEndpointsPerUser: options.config.WEB_PUSH_ENDPOINTS_PER_USER_MAX,
    allowedEndpointOrigins:
      options.config.WEB_PUSH_ALLOWED_ENDPOINT_ORIGINS.split(',').filter(Boolean),
    ...(options.config.WEB_PUSH_VAPID_PUBLIC_KEY
      ? { publicKey: options.config.WEB_PUSH_VAPID_PUBLIC_KEY }
      : {}),
    selector: {
      appId: options.config.WEB_PUSH_APP_ID,
      environment: options.config.WEB_PUSH_ENVIRONMENT,
    },
    authenticatedTenantHandlers: [authenticate, resolveTenant],
    commandHandlers: [authenticate, resolveTenant, requireIdempotencyKey],
  });
  registerAndroidPushRoutes(app as unknown as FastifyInstance, {
    ...(options.notificationEndpointRepository
      ? { repository: options.notificationEndpointRepository }
      : {}),
    ...(options.notificationEndpointCipher ? { cipher: options.notificationEndpointCipher } : {}),
    enabledGlobally: options.config.FCM_ENABLED,
    maxEndpointsPerUser: options.config.WEB_PUSH_ENDPOINTS_PER_USER_MAX,
    selector: {
      appId: options.config.FCM_APP_ID,
      environment: options.config.FCM_ENVIRONMENT,
      platform: 'ANDROID',
      provider: 'FCM',
    },
    authenticatedTenantHandlers: [authenticate, resolveTenant],
    commandHandlers: [authenticate, resolveTenant, requireIdempotencyKey],
  });
  registerAndroidPushRoutes(app as unknown as FastifyInstance, {
    platform: 'IOS',
    ...(options.notificationEndpointRepository
      ? { repository: options.notificationEndpointRepository }
      : {}),
    ...(options.notificationEndpointCipher ? { cipher: options.notificationEndpointCipher } : {}),
    enabledGlobally: options.config.APNS_ENABLED,
    maxEndpointsPerUser: options.config.WEB_PUSH_ENDPOINTS_PER_USER_MAX,
    selector: {
      appId: options.config.APNS_APP_ID,
      environment: options.config.APNS_ENVIRONMENT,
      platform: 'IOS',
      provider: 'APNS',
      credentialRef: options.config.APNS_CREDENTIAL_REF,
    },
    authenticatedTenantHandlers: [authenticate, resolveTenant],
    commandHandlers: [authenticate, resolveTenant, requireIdempotencyKey],
  });
  registerNotificationScenarioRoutes(app as unknown as FastifyInstance, {
    ...(options.notificationScenarioRepository
      ? { repository: options.notificationScenarioRepository }
      : {}),
    runtimeEnabled: options.config.NOTIFICATION_SCENARIOS_ENABLED,
    authenticatedTenantHandlers: [authenticateCupAdmin, authorizeNotificationAdmin, resolveTenant],
    commandHandlers: [
      authenticateCupAdmin,
      authorizeNotificationAdmin,
      resolveTenant,
      requireIdempotencyKey,
    ],
  });
  registerAdminNotificationRoutes(app as unknown as FastifyInstance, {
    ...(options.adminNotificationRepository
      ? { repository: options.adminNotificationRepository }
      : {}),
    // The CUP report names the push service behind a subscription; without the keyring it omits that.
    ...(options.notificationEndpointCipher
      ? { endpointCipher: options.notificationEndpointCipher }
      : {}),
    webPushGloballyEnabled: options.config.WEB_PUSH_ENABLED,
    webPushAppId: options.config.WEB_PUSH_APP_ID,
    webPushEnvironment: options.config.WEB_PUSH_ENVIRONMENT,
    authenticatedTenantHandlers: [authenticateCupAdmin, authorizeNotificationAdmin, resolveTenant],
    androidPush: {
      globallyEnabled: options.config.FCM_ENABLED && Boolean(options.notificationEndpointCipher),
      appId: options.config.FCM_APP_ID,
      environment: options.config.FCM_ENVIRONMENT,
    },
    iosPush: {
      appId: options.config.APNS_APP_ID,
      environment: options.config.APNS_ENVIRONMENT,
    },
    commandHandlers: [
      authenticateCupAdmin,
      authorizeNotificationAdmin,
      resolveTenant,
      requireIdempotencyKey,
    ],
  });
  registerLocationAdminRoutes(app as unknown as FastifyInstance, {
    ...(options.locationRepository ? { repository: options.locationRepository } : {}),
    authenticatedTenantHandlers: [authenticateCupAdmin, resolveTenant],
    commandHandlers: [authenticateCupAdmin, resolveTenant, requireIdempotencyKey],
  });
  registerLevelEligibilityAdminRoutes(app as unknown as FastifyInstance, {
    ...(options.levelEligibilityPolicyRepository
      ? { repository: options.levelEligibilityPolicyRepository }
      : {}),
    authenticatedTenantHandlers: [authenticateAdmin, resolveTenant],
    commandHandlers: [authenticateAdmin, resolveTenant, requireIdempotencyKey],
  });
  registerRulesRegistryAdminRoutes(app as unknown as FastifyInstance, {
    ...(options.levelEligibilityPolicyRepository
      ? { levelEligibilityRepository: options.levelEligibilityPolicyRepository }
      : {}),
    ...(options.subscriptionPolicyRegistryClient
      ? { subscriptionPolicyRegistryClient: options.subscriptionPolicyRegistryClient }
      : {}),
    authenticatedTenantHandlers: [authenticateAdmin, resolveTenant],
  });
  registerGiftCertificateAdminRoutes(app as unknown as FastifyInstance, {
    ...(options.giftCertificateCatalogRepository
      ? { repository: options.giftCertificateCatalogRepository }
      : {}),
    ...(options.giftCertificateAnalyticsRepository
      ? { analyticsRepository: options.giftCertificateAnalyticsRepository }
      : {}),
    authenticatedTenantHandlers: [authenticateCupGiftAdmin, resolveTenant],
    commandHandlers: [authenticateCupGiftAdmin, resolveTenant, requireIdempotencyKey],
  });
  registerGiftCertificateCheckRoutes(app as unknown as FastifyInstance, {
    ...(options.giftCertificateCheckRepository
      ? { repository: options.giftCertificateCheckRepository }
      : {}),
    ...(options.legacyGiftCertificateSource ? { legacy: options.legacyGiftCertificateSource } : {}),
    authenticatedTenantHandlers: [authenticateAdmin, resolveTenant],
  });
  registerLocationRoutes(app as unknown as FastifyInstance, {
    ...(options.locationRepository ? { repository: options.locationRepository } : {}),
    authenticatedTenantHandlers: [authenticate, resolveTenant],
  });
  registerStationSupportRoutes(app as unknown as FastifyInstance, {
    enabled: options.config.SUPPORT_STATIONS_ENABLED,
    tenantKey: options.config.SUPPORT_STATIONS_TENANT_KEY,
    ...(options.stationSupportProvider ? { provider: options.stationSupportProvider } : {}),
    ...(options.stationSupportRepository ? { repository: options.stationSupportRepository } : {}),
    ...(options.locationRepository ? { locationRepository: options.locationRepository } : {}),
    ...(options.stationSupportMediaStore ? { mediaStore: options.stationSupportMediaStore } : {}),
    ...(options.stationSupportMediaAllowedHosts
      ? { mediaAllowedHosts: options.stationSupportMediaAllowedHosts }
      : {}),
    authenticatedTenantHandlers: [authenticate, resolveTenant],
    commandHandlers: [
      authenticate,
      authorizeMessagingCommand,
      resolveTenant,
      requireIdempotencyKey,
    ],
  });
  registerSupportTicketRoutes(app as unknown as FastifyInstance, {
    ...(options.supportTicketRepository ? { repository: options.supportTicketRepository } : {}),
    authenticatedTenantHandlers: [authenticate, resolveTenant],
    commandHandlers: [authenticate, resolveTenant, requireIdempotencyKey],
    adminAuthenticatedTenantHandlers: [authenticateAdmin, resolveTenant],
    adminCommandHandlers: [authenticateAdmin, resolveTenant, requireIdempotencyKey],
  });
  registerGiftCertificateRoutes(app as unknown as FastifyInstance, {
    ...(options.giftCertificateCatalogRepository
      ? { repository: options.giftCertificateCatalogRepository }
      : {}),
    ...(options.giftCertificateAnalyticsRepository
      ? { analyticsRepository: options.giftCertificateAnalyticsRepository }
      : {}),
    publicTenantHandlers: [resolvePublicTenant],
    authenticatedTenantHandlers: [authenticate, resolveTenant],
  });
  registerLocationMediaRoutes(app as unknown as FastifyInstance, {
    ...(options.locationMediaRepository ? { repository: options.locationMediaRepository } : {}),
    ...(options.locationMediaStore ? { store: options.locationMediaStore } : {}),
    enabled: options.config.LOCATION_MEDIA_ENABLED,
    maxBytes: options.config.LOCATION_MEDIA_MAX_BYTES,
    parserMaxBytes: Math.max(
      options.config.LOCATION_MEDIA_MAX_BYTES,
      options.config.GIFT_CERTIFICATE_MEDIA_MAX_BYTES,
    ),
    maxDimension: options.config.LOCATION_MEDIA_MAX_DIMENSION,
    webpQuality: options.config.LOCATION_MEDIA_WEBP_QUALITY,
    authenticatedTenantHandlers: [authenticateCupAdmin, resolveTenant],
    commandHandlers: [authenticateCupAdmin, resolveTenant, requireIdempotencyKey],
    publicTenantHandlers: [resolvePublicTenant],
  });
  registerProfilePhotoMediaRoutes(app as unknown as FastifyInstance, {
    ...(options.profilePhotoMediaRepository
      ? { repository: options.profilePhotoMediaRepository }
      : {}),
    ...(options.profilePhotoMediaStore ? { store: options.profilePhotoMediaStore } : {}),
    maxBytes: options.config.PROFILE_PHOTO_MAX_BYTES,
    maxDimension: options.config.PROFILE_PHOTO_MAX_DIMENSION,
    webpQuality: options.config.PROFILE_PHOTO_WEBP_QUALITY,
    previousObjectRetentionSeconds:
      options.config.PROFILE_PHOTO_URL_TTL_SECONDS +
      options.config.HOME_PROJECTION_MAX_STALE_SECONDS +
      60,
    ownerUploadEnabled:
      options.config.PROFILE_EDITOR_ENABLED && options.config.PROFILE_AVATAR_UPLOAD_ENABLED,
    clientSyncEnabled: options.config.PROFILE_PHOTO_CLIENT_SYNC_ENABLED,
    ...(options.config.VIVA_DIRECT_READ_SCOPE === 'LOCAL_PADEL_WEB'
      ? {
          scopedSyncAllowed: async (tenantId: string, userId: string, tenantKey: string) => {
            if (
              !options.config.LOCAL_PADEL_WEB_PHOTO_SYNC_ENABLED ||
              !clientRoutingPlanRepository ||
              tenantKey !== 'local-padel'
            )
              return false;
            const stored = await clientRoutingPlanRepository.get(tenantId, userId);
            return (
              stored.delegationReady &&
              canUseDirectViva({ config: options.config, stored, tenantKey, platform: 'web' })
            );
          },
        }
      : {}),
    commandHandlers: [authenticate, resolveTenant, requireIdempotencyKey],
    grantIssuer: options.config.JWT_ISSUER,
    grantAudience: options.config.JWT_AUDIENCE,
    grantSecret: options.config.JWT_ACCESS_SECRET,
  });
  registerProfileProviderIdentityRoutes(app as unknown as FastifyInstance, {
    enabled: options.config.CUP_IDENTITY_CLIENT_PHONE_SYNC_ENABLED,
    ...(options.providerIdentityLink ? { repository: options.providerIdentityLink } : {}),
    ...(options.legacyViewerAssociationProof
      ? { associationProof: options.legacyViewerAssociationProof }
      : {}),
    commandHandlers: [authenticate, resolveTenant, requireIdempotencyKey],
  });
  registerCommunityLogoMediaRoutes(app as unknown as FastifyInstance, {
    ...(options.communityLogoMediaRepository
      ? { repository: options.communityLogoMediaRepository }
      : {}),
    ...(options.profilePhotoMediaStore ? { store: options.profilePhotoMediaStore } : {}),
  });
  registerGiftCertificateMediaRoutes(app as unknown as FastifyInstance, {
    ...(options.giftCertificateMediaRepository
      ? { repository: options.giftCertificateMediaRepository }
      : {}),
    ...(options.giftCertificateMediaStore ? { store: options.giftCertificateMediaStore } : {}),
    enabled: options.config.GIFT_CERTIFICATE_MEDIA_ENABLED,
    maxBytes: options.config.GIFT_CERTIFICATE_MEDIA_MAX_BYTES,
    maxDimension: options.config.GIFT_CERTIFICATE_MEDIA_MAX_DIMENSION,
    webpQuality: options.config.GIFT_CERTIFICATE_MEDIA_WEBP_QUALITY,
    authenticatedTenantHandlers: [authenticateAdmin, resolveTenant],
    commandHandlers: [authenticateCupGiftAdmin, resolveTenant, requireIdempotencyKey],
    publicTenantHandlers: [resolvePublicTenant],
  });
  registerGiftCertificatePurchaseJournalRoutes(app as unknown as FastifyInstance, {
    ...(options.giftCertificateIssuanceRepository
      ? { repository: options.giftCertificateIssuanceRepository }
      : {}),
    ...(options.giftCertificateArtifactStore
      ? { artifactStore: options.giftCertificateArtifactStore }
      : {}),
    artifactsEnabled: options.config.GIFT_CERTIFICATE_ISSUANCE_ENABLED,
    authenticatedTenantHandlers: [authenticateAdmin, resolveTenant],
  });
  registerGiftCertificateSaleRoutes(app as unknown as FastifyInstance, {
    ...(options.giftCertificateSaleRepository
      ? { repository: options.giftCertificateSaleRepository }
      : {}),
    ...(options.config.GIFT_CERTIFICATE_ISSUANCE_ENABLED &&
    options.giftCertificateIssuanceRepository
      ? { issuanceRepository: options.giftCertificateIssuanceRepository }
      : {}),
    ...(options.giftCertificateArtifactStore
      ? { artifactStore: options.giftCertificateArtifactStore }
      : {}),
    artifactsEnabled: options.config.GIFT_CERTIFICATE_ISSUANCE_ENABLED,
    sandboxEnabled: options.config.GIFT_CERTIFICATE_PAYMENT_MODE === 'sandbox',
    banks: giftCertificateBankTests(options.config),
    sellers: {
      TBANK_TEST: options.config.GIFT_CERTIFICATE_TBANK_TEST_SELLER,
      ALFA_TEST: options.config.GIFT_CERTIFICATE_ALFA_TEST_SELLER,
    },
    purchaseSecret: options.config.JWT_REFRESH_SECRET,
    secureCookies: options.config.AUTH_COOKIE_SECURE,
    publicTenantHandlers: [resolvePublicTenant],
    publicCommandHandlers: [resolvePublicTenant, requireIdempotencyKey],
    authenticatedTenantHandlers: [authenticate, resolveTenant],
    authenticatedCommandHandlers: [authenticate, resolveTenant, requireIdempotencyKey],
  });
  registerProfileContactRoutes(app as unknown as FastifyInstance, {
    ...(typeof options.authService?.getUserContext === 'function'
      ? { getUserContext: options.authService.getUserContext.bind(options.authService) }
      : {}),
    ...(options.profileContactReader ? { reader: options.profileContactReader } : {}),
    authenticatedTenantHandlers: [authenticate, resolveTenant],
  });
  registerProfileEditorRoutes(app as unknown as FastifyInstance, {
    ...(options.profileEditorRepository ? { repository: options.profileEditorRepository } : {}),
    enabled: options.config.PROFILE_EDITOR_ENABLED,
    mailEnabled: options.config.PROFILE_EMAIL_VERIFICATION_ENABLED,
    authenticatedTenantHandlers: [authenticate, resolveTenant],
    commandHandlers: [authenticate, resolveTenant, requireIdempotencyKey],
  });
  registerProfileOnboardingRoutes(app as unknown as FastifyInstance, {
    ...(options.profileOnboardingRepository
      ? { repository: options.profileOnboardingRepository }
      : {}),
    authenticatedTenantHandlers: [authenticate, resolveTenant],
    commandHandlers: [authenticate, resolveTenant, requireIdempotencyKey],
  });
  registerProfilePrivacyRoutes(app as unknown as FastifyInstance, {
    ...(options.profilePrivacyRepository ? { repository: options.profilePrivacyRepository } : {}),
    authenticatedTenantHandlers: [authenticate, resolveTenant],
    commandHandlers: [authenticate, resolveTenant, requireIdempotencyKey],
  });
  registerProfileFriendshipRoutes(app as unknown as FastifyInstance, {
    ...(options.profileFriendshipRepository
      ? { repository: options.profileFriendshipRepository }
      : {}),
    authenticatedTenantHandlers: [authenticate, resolveTenant],
    commandHandlers: [authenticate, resolveTenant, requireIdempotencyKey],
  });
  registerLevelChanges(
    app as unknown as FastifyInstance,
    [authenticate, resolveTenant],
    options.levelChanges,
  );
  registerProfileLevelHistoryRoutes(app as unknown as FastifyInstance, {
    ...(options.profileLevelHistoryRepository
      ? { repository: options.profileLevelHistoryRepository }
      : {}),
    authenticatedTenantHandlers: [authenticate, resolveTenant],
  });
  registerProfileProviderReadRoutes(app as unknown as FastifyInstance, {
    config: options.config,
    ...(options.profileProviderReadJobStore
      ? { jobStore: options.profileProviderReadJobStore }
      : {}),
    ...(options.profileProviderObservationRepository
      ? { observationRepository: options.profileProviderObservationRepository }
      : {}),
    ...(options.clientRoutingPlanRepository
      ? { clientRoutingPlanRepository: options.clientRoutingPlanRepository }
      : {}),
    authenticatedTenantHandlers: [authenticate, resolveTenant],
  });
  registerClientResidencyRoutes(app as unknown as FastifyInstance, {
    ...(options.clientResidencyService ? { service: options.clientResidencyService } : {}),
    ...(typeof options.authService?.getUserContext === 'function'
      ? { getUserContext: options.authService.getUserContext.bind(options.authService) }
      : {}),
    authenticatedTenantHandlers: [authenticate, resolveTenant],
  });
  registerProfileLevelRoutes(app as unknown as FastifyInstance, {
    ...(options.playerLevelRepository ? { repository: options.playerLevelRepository } : {}),
    authenticatedTenantHandlers: [authenticate, resolveTenant],
    commandHandlers: [authenticate, resolveTenant, requireIdempotencyKey],
  });
  registerBookingPreferenceRoutes(app as unknown as FastifyInstance, {
    ...(options.bookingPreferencesRepository
      ? { repository: options.bookingPreferencesRepository }
      : {}),
    authenticatedTenantHandlers: [authenticate, resolveTenant],
    commandHandlers: [authenticate, resolveTenant, requireIdempotencyKey],
  });

  app.get(
    '/user/api/v1/:tenantKey/routing-plan',
    { preHandler: [authenticate, resolveTenant] },
    async (request, reply) => {
      const tenantId = request.tenantId;
      const userId = request.padlHubClaims?.sub;
      if (!tenantId || !userId) {
        return sendApiError(request, reply, 401, 'AUTH_REQUIRED', 'Требуется авторизация.');
      }
      const stored = await clientRoutingPlanRepository?.get(tenantId, userId);
      if (!stored) {
        return sendApiError(
          request,
          reply,
          503,
          'ROUTING_PLAN_UNAVAILABLE',
          'Схема подключения временно недоступна.',
        );
      }
      const plan = buildClientRoutingPlan({
        tenantKey: (request.params as { tenantKey: string }).tenantKey,
        config: options.config,
        stored,
        platform: clientPlatform(request),
      });
      const maxAge = Math.max(0, Math.min(30, Math.floor(stored.validForSeconds / 2)));
      reply.header('Cache-Control', `private, max-age=${maxAge}`);
      return plan;
    },
  );

  app.post(
    '/user/api/v1/:tenantKey/routing-outcomes',
    { preHandler: [authenticate, resolveTenant] },
    async (request, reply) => {
      const outcome = directVivaOutcomeSchema.safeParse(request.body);
      if (!outcome.success) {
        return sendApiError(request, reply, 400, 'REQUEST_INVALID', 'Некорректный запрос.');
      }
      request.log.info({ event: 'direct_viva_read_outcome', ...outcome.data });
      return reply.status(204).send();
    },
  );

  app.get<{ Params: { tenantKey: string } }>(
    '/user/api/v1/:tenantKey/context',
    { preHandler: [authenticate, resolveTenant] },
    async (request, reply) => {
      reply.header('Cache-Control', 'no-store');
      reply.header('Pragma', 'no-cache');
      const tenantId = request.tenantId;
      const userId = request.padlHubClaims?.sub;
      if (!tenantId || !userId) {
        return sendApiError(request, reply, 401, 'AUTH_REQUIRED', 'Требуется авторизация.');
      }
      const user = options.authService
        ? await options.authService.getUserContext(tenantId, userId)
        : undefined;
      if (options.authService && !user) {
        return sendApiError(request, reply, 401, 'AUTH_SESSION_REVOKED', 'Сессия завершена.');
      }
      return {
        tenantId,
        userId,
        ...(user ? { displayName: user.displayName, phoneLast4: user.phoneLast4 } : {}),
        roles: request.padlHubClaims?.roles,
        permissions: request.padlHubClaims?.permissions,
        runtimeCapabilities: {
          ...userRuntimeCapabilities,
          ...(chatPilotFor(tenantId, userId) ? { communityReadChat: true } : {}),
          ...(cupConversationRecipient(request) ? { cupSupport: true } : {}),
        },
      };
    },
  );

  app.get(
    '/user/api/v1/:tenantKey/profile',
    { preHandler: [authenticate, resolveTenant] },
    async (request, reply) => {
      const tenantId = request.tenantId;
      const userId = request.padlHubClaims?.sub;
      if (!tenantId || !userId) {
        return sendApiError(request, reply, 401, 'AUTH_REQUIRED', 'Требуется авторизация.');
      }
      const user = options.authService
        ? await options.authService.getUserContext(tenantId, userId)
        : undefined;
      if (options.authService && !user) {
        return sendApiError(request, reply, 401, 'AUTH_SESSION_REVOKED', 'Сессия завершена.');
      }

      if (options.config.HOME_READ_MODE === 'mock') {
        reply.header('Cache-Control', 'private, max-age=15, stale-while-revalidate=45');
        return {
          ...buildMockHomeDashboard({
            tenantId,
            userId,
            displayName: user?.displayName ?? 'Игрок ПадлхАБ',
            phoneLast4: user?.phoneLast4 ?? '0000',
            roles: request.padlHubClaims?.roles ?? [],
            permissions: request.padlHubClaims?.permissions ?? [],
          }).profile,
          ...(await ownerCounters(options, request, reply, userId)),
        };
      }

      const projection = await options.homeDashboardRepository?.get(tenantId, userId);
      if (!projection) {
        // The complete Home dashboard is an all-or-nothing aggregate. Serve the
        // honest local slice instead of failing the whole profile section.
        const summary = await options.profileSummaryRepository?.get(tenantId, userId);
        const deliveryIds =
          summary && options.profilePhotoMediaRepository
            ? await options.profilePhotoMediaRepository.getPhotoDeliveryIds(tenantId, [userId])
            : new Map<string, string>();
        const level = (
          await readCupProfileLevels(options.profileSummaryRepository, tenantId, [userId])
        ).get(userId);
        // A fresh observation only adds the provider balance the local slice cannot see; a
        // transient observation read failure degrades to the local slice instead of failing it.
        // The rollout flag is the read-path kill switch as well: off means no merge at all, so an
        // immediate rollback hides an already stored observation without waiting for its age window.
        const observation =
          options.config.PROFILE_NATIVE_READ_ENABLED && options.profileProviderObservationRepository
            ? freshProviderObservation(
                await options.profileProviderObservationRepository
                  .get(tenantId, userId)
                  .catch((error: unknown) => {
                    // The local slice stays authoritative when a cache read fails; the log keeps
                    // only the error class so no provider or personal value can leak.
                    request.log.warn(
                      { errorClass: error instanceof Error ? error.name : 'UNKNOWN' },
                      'profile provider observation read failed',
                    );
                    return undefined;
                  }),
                options.config.PROFILE_OBSERVATION_MAX_AGE_SECONDS,
              )
            : undefined;
        reply.header('Cache-Control', 'private, max-age=15, stale-while-revalidate=45');
        return {
          ...(await withOwnCupLevel(
            options,
            request,
            reply,
            buildLocalHomeProfile({
              userId,
              displayName: summary?.displayName?.trim() || user?.displayName || 'Игрок ПадлхАБ',
              ...(summary
                ? {
                    avatarUrl: stableProfilePhotoUrl({
                      tenantId,
                      userId,
                      currentUrl: summary.avatarUrl,
                      deliveryIds,
                    }),
                  }
                : {}),
              ...(level ? { levelLabel: level.label, levelValue: level.value } : {}),
              ...(observation ? { observation } : {}),
            }),
          )),
          ...(await ownerCounters(options, request, reply, userId)),
        };
      }
      const parsedDashboard = homeDashboardSchema.safeParse(
        await normalizeProjectedHomeDashboard({
          payload: projection.payload,
          tenantId,
          ...(options.profileSummaryRepository
            ? { levelRepository: options.profileSummaryRepository }
            : {}),
          ...(options.profilePhotoMediaRepository
            ? { photoRepository: options.profilePhotoMediaRepository }
            : {}),
        }),
      );
      if (
        !parsedDashboard.success ||
        parsedDashboard.data.snapshot.source !== 'LOCAL_PROJECTION' ||
        parsedDashboard.data.snapshot.version !== projection.snapshotVersion ||
        parsedDashboard.data.profile.userId !== userId
      ) {
        return sendApiError(
          request,
          reply,
          503,
          'PROFILE_PROJECTION_INVALID',
          'Профиль временно недоступен.',
        );
      }
      const staleAt = Date.parse(parsedDashboard.data.snapshot.staleAt);
      if (Date.now() > staleAt + options.config.HOME_PROJECTION_MAX_STALE_SECONDS * 1_000) {
        return sendApiError(
          request,
          reply,
          503,
          'PROFILE_PROJECTION_STALE',
          'Профиль обновляется.',
        );
      }
      reply.header(
        'Cache-Control',
        Date.now() > staleAt
          ? 'private, max-age=0, stale-while-revalidate=45'
          : 'private, max-age=15, stale-while-revalidate=45',
      );
      return {
        ...(await withOwnCupLevel(options, request, reply, parsedDashboard.data.profile)),
        ...(await ownerCounters(options, request, reply, userId)),
      };
    },
  );

  app.get(
    '/user/api/v1/:tenantKey/profiles/:userId',
    { preHandler: [authenticate, resolveTenant] },
    async (request, reply) => {
      const tenantId = request.tenantId;
      const viewerUserId = request.padlHubClaims?.sub;
      const permissions = request.padlHubClaims?.permissions ?? [];
      const targetUserId = (request.params as { userId?: string }).userId;
      if (!tenantId || !viewerUserId) {
        return sendApiError(request, reply, 401, 'AUTH_REQUIRED', 'Требуется авторизация.');
      }
      if (!permissions.includes('profile.read')) {
        return sendApiError(
          request,
          reply,
          403,
          'PROFILE_READ_DENIED',
          'Нет доступа к профилям игроков.',
        );
      }
      if (!targetUserId || !UUID_PATTERN.test(targetUserId)) {
        return sendApiError(
          request,
          reply,
          400,
          'PROFILE_ID_INVALID',
          'Некорректный идентификатор профиля.',
        );
      }
      const privacyPolicy =
        targetUserId === viewerUserId
          ? undefined
          : await options.profilePrivacyRepository?.get(tenantId, targetUserId);
      const shouldResolveDirectChatRuntime =
        targetUserId !== viewerUserId &&
        permissions.includes('chat.direct.create') &&
        privacyPolicy?.chatPolicy !== 'NOBODY';
      const messagingRuntime = shouldResolveDirectChatRuntime
        ? await options.messagingRepository?.getRuntimeSettings(tenantId)
        : undefined;
      const directChatEnabled = Boolean(
        messagingRuntime?.httpEnabled && messagingRuntime.directEnabled,
      );
      // Imported legacy player rows cannot sign in, so an invite addressed to one would never be
      // seen: expose that instead of letting the client write a dead request.
      const targetReachable =
        targetUserId === viewerUserId
          ? true
          : ((await options.profileReachabilityRepository?.isReachable(tenantId, targetUserId)) ??
            true);

      if (options.config.HOME_READ_MODE === 'mock') {
        const isSelf = targetUserId === viewerUserId;
        const user =
          isSelf && options.authService
            ? await options.authService.getUserContext(tenantId, viewerUserId)
            : undefined;
        const profile = buildMockHomeDashboard({
          tenantId,
          userId: targetUserId,
          displayName: user?.displayName ?? 'Игрок ПадлхАБ',
          phoneLast4: user?.phoneLast4 ?? '0000',
          roles: request.padlHubClaims?.roles ?? [],
          permissions,
        }).profile;
        reply.header('Cache-Control', 'private, max-age=15, stale-while-revalidate=45');
        return buildPlayerProfileView({
          ...(await ownerCounters(options, request, reply, targetUserId)),
          profile,
          viewerUserId,
          permissions,
          directChatEnabled,
          reachable: targetReachable,
          ...(privacyPolicy ? { policy: privacyPolicy } : {}),
        });
      }

      const projection = await options.homeDashboardRepository?.get(tenantId, targetUserId);
      if (!projection) {
        const summary =
          targetUserId === viewerUserId
            ? undefined
            : await options.profileSummaryRepository?.get(tenantId, targetUserId);
        if (summary) {
          const level = (
            await readCupProfileLevels(options.profileSummaryRepository, tenantId, [summary.userId])
          ).get(summary.userId);
          const deliveryIds = options.profilePhotoMediaRepository
            ? await options.profilePhotoMediaRepository.getPhotoDeliveryIds(tenantId, [
                summary.userId,
              ])
            : new Map<string, string>();
          reply.header('Cache-Control', 'private, max-age=15, stale-while-revalidate=45');
          return buildPlayerProfileView({
            profile: buildLocalHomeProfile({
              userId: summary.userId,
              displayName: summary.displayName,
              avatarUrl: stableProfilePhotoUrl({
                tenantId,
                userId: summary.userId,
                currentUrl: summary.avatarUrl,
                deliveryIds,
              }),
              ...(level ? { levelLabel: level.label, levelValue: level.value } : {}),
            }),
            viewerUserId,
            permissions,
            directChatEnabled,
            reachable: targetReachable,
            ...(privacyPolicy ? { policy: privacyPolicy } : {}),
          });
        }
        return sendApiError(request, reply, 404, 'PROFILE_NOT_FOUND', 'Профиль игрока не найден.');
      }
      const parsedDashboard = homeDashboardSchema.safeParse(
        await normalizeProjectedHomeDashboard({
          payload: projection.payload,
          tenantId,
          ...(options.profileSummaryRepository
            ? { levelRepository: options.profileSummaryRepository }
            : {}),
          ...(options.profilePhotoMediaRepository
            ? { photoRepository: options.profilePhotoMediaRepository }
            : {}),
        }),
      );
      if (
        !parsedDashboard.success ||
        parsedDashboard.data.snapshot.source !== 'LOCAL_PROJECTION' ||
        parsedDashboard.data.snapshot.version !== projection.snapshotVersion ||
        parsedDashboard.data.profile.userId !== targetUserId
      ) {
        return sendApiError(
          request,
          reply,
          503,
          'PROFILE_VIEW_PROJECTION_INVALID',
          'Профиль временно недоступен.',
        );
      }
      const staleAt = Date.parse(parsedDashboard.data.snapshot.staleAt);
      if (Date.now() > staleAt + options.config.HOME_PROJECTION_MAX_STALE_SECONDS * 1_000) {
        return sendApiError(
          request,
          reply,
          503,
          'PROFILE_VIEW_PROJECTION_STALE',
          'Профиль обновляется.',
        );
      }
      reply.header(
        'Cache-Control',
        Date.now() > staleAt
          ? 'private, max-age=0, stale-while-revalidate=45'
          : 'private, max-age=15, stale-while-revalidate=45',
      );
      return buildPlayerProfileView({
        ...(await ownerCounters(options, request, reply, targetUserId)),
        profile: await withOwnCupLevel(options, request, reply, parsedDashboard.data.profile),
        viewerUserId,
        permissions,
        directChatEnabled,
        reachable: targetReachable,
        ...(privacyPolicy ? { policy: privacyPolicy } : {}),
      });
    },
  );

  app.get(
    '/user/api/v1/:tenantKey/bookings/upcoming',
    { preHandler: [authenticate, resolveTenant] },
    async (request, reply) => {
      const tenantId = request.tenantId;
      const userId = request.padlHubClaims?.sub;
      if (!tenantId || !userId) {
        return sendApiError(request, reply, 401, 'AUTH_REQUIRED', 'Требуется авторизация.');
      }
      const user = options.authService
        ? await options.authService.getUserContext(tenantId, userId)
        : undefined;
      if (options.authService && !user) {
        return sendApiError(request, reply, 401, 'AUTH_SESSION_REVOKED', 'Сессия завершена.');
      }

      if (options.config.HOME_READ_MODE === 'mock') {
        reply.header('Cache-Control', 'private, max-age=15, stale-while-revalidate=45');
        return upcomingBookingsResponse(
          buildMockHomeDashboard({
            tenantId,
            userId,
            displayName: user?.displayName ?? 'Игрок ПадлхАБ',
            phoneLast4: user?.phoneLast4 ?? '0000',
            roles: request.padlHubClaims?.roles ?? [],
            permissions: request.padlHubClaims?.permissions ?? [],
          }),
        );
      }

      if (options.upcomingBookingsRepository) {
        let projection = await options.upcomingBookingsRepository.get(tenantId, userId);
        if (
          options.gameReadRepository &&
          (!projection ||
            Date.now() >
              Date.parse(projection.staleAt) +
                options.config.HOME_PROJECTION_MAX_STALE_SECONDS * 1_000)
        ) {
          // Pending scores belong to canonical Games even when the provider's upcoming list
          // no longer contains the elapsed game or its projection is unavailable.
          const now = new Date().toISOString();
          try {
            const retained = await attachUpcomingRosters(
              {
                tenantId,
                userId,
                version: 'canonical-game-results',
                generatedAt: now,
                staleAt: now,
                updatedAt: now,
                items: [],
              },
              {
                repository: options.gameReadRepository,
                ...(options.profilePhotoMediaRepository
                  ? { photoRepository: options.profilePhotoMediaRepository }
                  : {}),
                now,
                maxStaleSeconds: options.config.HOME_PROJECTION_MAX_STALE_SECONDS,
              },
            );
            if (retained.items.length > 0) {
              reply.header('Cache-Control', 'private, no-store');
              return retained;
            }
          } catch {
            request.log.warn(
              { event: 'pending_results_read_failed' },
              'Pending game results unavailable',
            );
          }
        }
        if (
          !options.config.VIVA_DIRECT_READ_ENABLED &&
          options.userVivaAdminSource &&
          options.resolveUserVivaClientId &&
          (!projection ||
            Date.now() >
              Date.parse(projection.staleAt) +
                options.config.HOME_PROJECTION_MAX_STALE_SECONDS * 1_000)
        ) {
          try {
            const refreshed = await refreshUpcomingBookingsFromAdmin({
              tenantId,
              userId,
              repository: options.upcomingBookingsRepository,
              resolveVivaClientId: options.resolveUserVivaClientId,
              source: options.userVivaAdminSource,
              correlationId: correlationIdFromHeader(request),
            });
            if (refreshed) projection = refreshed;
          } catch {
            request.log.warn(
              { event: 'upcoming_admin_fallback_failed' },
              'Upcoming admin fallback unavailable',
            );
          }
        }
        if (!projection) {
          // No bookings projection exists in this contour. Answer with an
          // explicit unavailable state instead of failing the whole endpoint.
          reply.header('Cache-Control', 'private, no-store');
          return unavailableUpcomingBookingsResponse();
        }
        const staleAt = Date.parse(projection.staleAt);
        if (Date.now() > staleAt + options.config.HOME_PROJECTION_MAX_STALE_SECONDS * 1_000) {
          return sendApiError(
            request,
            reply,
            503,
            'BOOKINGS_PROJECTION_STALE',
            'Записи обновляются.',
          );
        }
        reply.header(
          'Cache-Control',
          Date.now() > staleAt
            ? 'private, max-age=0, stale-while-revalidate=45'
            : 'private, max-age=15, stale-while-revalidate=45',
        );
        if (options.gameReadRepository) {
          reply.header('Cache-Control', 'private, no-store');
          try {
            return await attachUpcomingRosters(projection, {
              maxStaleSeconds: options.config.HOME_PROJECTION_MAX_STALE_SECONDS,
              repository: options.gameReadRepository,
              ...(options.profilePhotoMediaRepository
                ? { photoRepository: options.profilePhotoMediaRepository }
                : {}),
              now: new Date().toISOString(),
            });
          } catch {
            request.log.warn(
              { event: 'upcoming_roster_read_failed' },
              'Upcoming roster unavailable',
            );
            return {
              state: 'READY' as const,
              version: projection.version,
              generatedAt: projection.generatedAt,
              staleAt: projection.staleAt,
              items: projection.items.map((item) => ({
                ...item,
                roster: { state: 'UNAVAILABLE' },
              })),
            };
          }
        }
        return {
          state: 'READY' as const,
          version: projection.version,
          generatedAt: projection.generatedAt,
          staleAt: projection.staleAt,
          items: projection.items,
        };
      }

      const projection = await options.homeDashboardRepository?.get(tenantId, userId);
      if (!projection) {
        // Same section-scoped fallback as the dedicated repository above: the
        // complete dashboard aggregate is absent, so bookings are unavailable
        // rather than assumed empty.
        reply.header('Cache-Control', 'private, no-store');
        return unavailableUpcomingBookingsResponse();
      }
      const parsedDashboard = homeDashboardSchema.safeParse(
        await normalizeProjectedHomeDashboard({
          payload: projection.payload,
          tenantId,
          ...(options.profileSummaryRepository
            ? { levelRepository: options.profileSummaryRepository }
            : {}),
          ...(options.profilePhotoMediaRepository
            ? { photoRepository: options.profilePhotoMediaRepository }
            : {}),
        }),
      );
      if (
        !parsedDashboard.success ||
        parsedDashboard.data.snapshot.source !== 'LOCAL_PROJECTION' ||
        parsedDashboard.data.snapshot.version !== projection.snapshotVersion ||
        Date.parse(parsedDashboard.data.snapshot.generatedAt) !==
          Date.parse(projection.generatedAt) ||
        Date.parse(parsedDashboard.data.snapshot.staleAt) !== Date.parse(projection.staleAt) ||
        parsedDashboard.data.profile.userId !== userId
      ) {
        return sendApiError(
          request,
          reply,
          503,
          'BOOKINGS_PROJECTION_INVALID',
          'Записи временно недоступны.',
        );
      }
      const staleAt = Date.parse(parsedDashboard.data.snapshot.staleAt);
      if (Date.now() > staleAt + options.config.HOME_PROJECTION_MAX_STALE_SECONDS * 1_000) {
        return sendApiError(
          request,
          reply,
          503,
          'BOOKINGS_PROJECTION_STALE',
          'Записи обновляются.',
        );
      }
      reply.header(
        'Cache-Control',
        Date.now() > staleAt
          ? 'private, max-age=0, stale-while-revalidate=45'
          : 'private, max-age=15, stale-while-revalidate=45',
      );
      return upcomingBookingsResponse(parsedDashboard.data);
    },
  );

  app.get(
    '/user/api/v1/:tenantKey/home',
    { preHandler: [authenticate, resolveTenant] },
    async (request, reply) => {
      const tenantId = request.tenantId;
      const userId = request.padlHubClaims?.sub;
      if (!tenantId || !userId) {
        return sendApiError(request, reply, 401, 'AUTH_REQUIRED', 'Требуется авторизация.');
      }
      const user = options.authService
        ? await options.authService.getUserContext(tenantId, userId)
        : undefined;
      if (options.authService && !user) {
        return sendApiError(request, reply, 401, 'AUTH_SESSION_REVOKED', 'Сессия завершена.');
      }

      if (options.config.HOME_READ_MODE === 'mock') {
        reply.header('Cache-Control', 'private, max-age=15, stale-while-revalidate=45');
        return buildMockHomeDashboard({
          tenantId,
          userId,
          displayName: user?.displayName ?? 'Игрок ПадлхАБ',
          phoneLast4: user?.phoneLast4 ?? '0000',
          roles: request.padlHubClaims?.roles ?? [],
          permissions: request.padlHubClaims?.permissions ?? [],
        });
      }

      const adminSubscriptionsFallback = async () => {
        if (
          options.config.VIVA_DIRECT_READ_ENABLED ||
          !options.userVivaAdminSource ||
          !options.resolveUserVivaClientId
        ) {
          return undefined;
        }
        let fallback;
        try {
          fallback = await buildAdminSubscriptionsHomeFallback({
            tenantId,
            userId,
            displayName: user?.displayName ?? 'Игрок ПадлхАБ',
            ...(user?.phoneLast4 ? { phoneLast4: user.phoneLast4 } : {}),
            resolveVivaClientId: options.resolveUserVivaClientId,
            source: options.userVivaAdminSource,
            correlationId: correlationIdFromHeader(request),
          });
        } catch {
          request.log.warn(
            { event: 'home_admin_subscriptions_fallback_failed' },
            'Home subscriptions admin fallback unavailable',
          );
          return undefined;
        }
        if (!fallback) return undefined;
        reply.header('Cache-Control', 'private, no-store');
        return {
          ...fallback,
          profile: await withOwnCupLevel(options, request, reply, fallback.profile),
        };
      };

      const projection = await options.homeDashboardRepository?.get(tenantId, userId);
      if (!projection) {
        const fallback = await adminSubscriptionsFallback();
        if (fallback) return fallback;
        return sendApiError(
          request,
          reply,
          503,
          'HOME_PROJECTION_NOT_READY',
          'Данные главной страницы ещё не подготовлены.',
        );
      }

      const parsedDashboard = homeDashboardSchema.safeParse(
        await normalizeProjectedHomeDashboard({
          payload: projection.payload,
          tenantId,
          ...(options.profileSummaryRepository
            ? { levelRepository: options.profileSummaryRepository }
            : {}),
          ...(options.profilePhotoMediaRepository
            ? { photoRepository: options.profilePhotoMediaRepository }
            : {}),
        }),
      );
      if (
        !parsedDashboard.success ||
        parsedDashboard.data.snapshot.source !== 'LOCAL_PROJECTION' ||
        parsedDashboard.data.snapshot.version !== projection.snapshotVersion ||
        Date.parse(parsedDashboard.data.snapshot.generatedAt) !==
          Date.parse(projection.generatedAt) ||
        Date.parse(parsedDashboard.data.snapshot.staleAt) !== Date.parse(projection.staleAt) ||
        parsedDashboard.data.profile.userId !== userId
      ) {
        request.log.error(
          {
            tenantId,
            userId,
            sourceRevision: projection.sourceRevision,
            validationIssues: parsedDashboard.success
              ? undefined
              : parsedDashboard.error.issues.map((issue) => ({
                  path: issue.path.join('.'),
                  code: issue.code,
                })),
          },
          'invalid Home projection rejected',
        );
        const fallback = await adminSubscriptionsFallback();
        if (fallback) return fallback;
        return sendApiError(
          request,
          reply,
          503,
          'HOME_PROJECTION_INVALID',
          'Данные главной страницы временно недоступны.',
        );
      }

      const staleAt = Date.parse(parsedDashboard.data.snapshot.staleAt);
      const staleGraceMs = options.config.HOME_PROJECTION_MAX_STALE_SECONDS * 1_000;
      if (Date.now() > staleAt + staleGraceMs) {
        const fallback = await adminSubscriptionsFallback();
        if (fallback) return fallback;
        return sendApiError(
          request,
          reply,
          503,
          'HOME_PROJECTION_STALE',
          'Данные главной страницы обновляются.',
        );
      }

      reply.header(
        'Cache-Control',
        Date.now() > staleAt
          ? 'private, max-age=0, stale-while-revalidate=45'
          : 'private, max-age=15, stale-while-revalidate=45',
      );
      return {
        ...parsedDashboard.data,
        profile: await withOwnCupLevel(options, request, reply, parsedDashboard.data.profile),
      };
    },
  );

  app.get(
    '/user/api/v1/:tenantKey/home/base',
    { preHandler: [authenticate, resolveTenant] },
    async (request, reply) => {
      const tenantId = request.tenantId;
      const userId = request.padlHubClaims?.sub;
      if (!tenantId || !userId) {
        return sendApiError(request, reply, 401, 'AUTH_REQUIRED', 'Требуется авторизация.');
      }
      const user = options.authService
        ? await options.authService.getUserContext(tenantId, userId)
        : undefined;
      if (options.authService && !user) {
        return sendApiError(request, reply, 401, 'AUTH_SESSION_REVOKED', 'Сессия завершена.');
      }
      let projection = await options.homeBaseRepository?.get(tenantId, userId);
      if (!projection && options.homeBaseProjector) {
        try {
          await options.homeBaseProjector({
            tenantId,
            userId,
            correlationId: correlationIdFromHeader(request),
          });
          projection = await options.homeBaseRepository?.get(tenantId, userId);
        } catch (error) {
          request.log.warn(
            { err: error, tenantId, userId },
            'on-demand HomeBase projection failed',
          );
        }
      }
      if (!projection) {
        return sendApiError(
          request,
          reply,
          503,
          'HOME_BASE_PROJECTION_NOT_READY',
          'Базовые данные главной страницы ещё не подготовлены.',
        );
      }

      let homeBase: HomeBase;
      try {
        homeBase = normalizeHomeBaseFreshness(
          projection.payload,
          new Date(),
          options.config.HOME_PROJECTION_MAX_STALE_SECONDS,
        );
      } catch (error) {
        request.log.error(
          {
            err: error,
            tenantId,
            userId,
            sourceRevision: projection.sourceRevision,
          },
          'invalid HomeBase projection rejected',
        );
        return sendApiError(
          request,
          reply,
          503,
          'HOME_BASE_PROJECTION_INVALID',
          'Базовые данные главной страницы временно недоступны.',
        );
      }
      if (
        !homeBaseSchema.safeParse(homeBase).success ||
        homeBase.snapshot.source !== 'LOCAL_PROJECTION' ||
        homeBase.snapshot.completeness !== 'PARTIAL' ||
        homeBase.snapshot.version !== projection.snapshotVersion ||
        Date.parse(homeBase.snapshot.generatedAt) !== Date.parse(projection.generatedAt) ||
        homeBase.viewerUserId !== userId
      ) {
        return sendApiError(
          request,
          reply,
          503,
          'HOME_BASE_PROJECTION_INVALID',
          'Базовые данные главной страницы временно недоступны.',
        );
      }
      reply.header('Cache-Control', 'private, no-store');
      return homeBase;
    },
  );

  app.setNotFoundHandler((request, reply) => {
    sendApiError(request, reply, 404, 'ROUTE_NOT_FOUND', 'Маршрут не найден.');
  });
  app.setErrorHandler((error, request, reply) => {
    request.log.error(
      { err: error, correlationId: correlationIdFromHeader(request) },
      'request failed',
    );
    if (reply.sent) return;
    if (error instanceof PlayerLevelProjectionConflictError) {
      sendApiError(
        request,
        reply,
        409,
        'PROFILE_LEVEL_PROJECTION_CONFLICT',
        'Данные проекции уровня требуют проверки.',
      );
      return;
    }
    if (error instanceof ProfileLevelProjectionUnavailable) {
      sendApiError(
        request,
        reply,
        503,
        'PROFILE_LEVEL_UNAVAILABLE',
        'Уровень профиля временно недоступен.',
      );
      return;
    }
    const statusCode = (error as { statusCode?: unknown }).statusCode;
    if (statusCode === 429 && (error as { code?: unknown }).code === 'RATE_LIMIT_EXCEEDED') {
      sendApiError(
        request,
        reply,
        429,
        'RATE_LIMIT_EXCEEDED',
        'Слишком много запросов. Повторите позже.',
      );
      return;
    }
    if (typeof statusCode === 'number' && statusCode >= 400 && statusCode < 500) {
      sendApiError(request, reply, statusCode, 'INVALID_REQUEST', 'Некорректный запрос.');
      return;
    }
    sendApiError(request, reply, 500, 'INTERNAL_ERROR', 'Внутренняя ошибка сервиса.');
  });

  return app;
}
