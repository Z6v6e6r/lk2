import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { isIP } from 'node:net';

import { z } from 'zod';

const booleanFromEnvironment = z
  .enum(['true', 'false'])
  .default('false')
  .transform((value) => value === 'true');

const booleanFromEnvironmentDefaultTrue = z
  .enum(['true', 'false'])
  .default('true')
  .transform((value) => value === 'true');
const pkcs8PrivateKeyHeader = ['-----BEGIN', 'PRIVATE KEY-----'].join(' ');

export const giftCertificateLegacyBitrixWebhookBaseSchema = z
  .string()
  .regex(/^https:\/\/[a-z\d][a-z\d-]*\.bitrix24\.ru\/rest\/\d+\/[A-Za-z0-9_-]+\/$/i);

// One tenant and group. Both formats keep the actor allowlist explicit and non-empty.
const pilotId = z.string().uuid().toLowerCase();
const pilotDigest = z.string().regex(/^[0-9a-f]{64}$/);
const communityChatPilot = z
  .string()
  .max(180)
  .transform((value) => value.split(':'))
  .pipe(
    z.union([
      z.tuple([pilotId, pilotId, pilotDigest]),
      z.tuple([pilotId, pilotId, pilotId, pilotDigest]),
    ]),
  )
  .transform((parts) => ({
    tenantId: parts[0],
    userIds: parts.slice(1, -1),
    groupDigest: parts.length === 3 ? parts[2] : parts[3],
  }))
  .refine(({ tenantId, userIds }) => new Set([tenantId, ...userIds]).size === userIds.length + 1);

const approvedPublicGames = z
  .array(
    z.strictObject({
      id: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,199}$/u),
      exerciseId: z.uuid(),
      studioId: z.uuid(),
      studioName: z.string().trim().min(1).max(160),
      roomName: z.string().trim().min(1).max(160),
      startsAt: z.iso.datetime({ offset: true }),
      endsAt: z.iso.datetime({ offset: true }),
      participants: z.int().min(0).max(32),
      waitlist: z.int().nonnegative(),
      ratingGame: z.boolean(),
      capacity: z.int().min(1).max(32),
      joinPrice: z.string().min(1).max(64),
    }),
  )
  .min(1)
  .max(500)
  .refine(
    (rows) =>
      rows.every((row) => Date.parse(row.startsAt) < Date.parse(row.endsAt)) &&
      new Set(rows.map((row) => row.id)).size === rows.length &&
      new Set(rows.map((row) => row.exerciseId.toLowerCase())).size === rows.length,
  );

const nodeRedAdmission = z.union([
  approvedPublicGames,
  z.strictObject({
    mode: z.literal('MAPPED_PUBLIC'),
    studios: z
      .array(
        z.strictObject({
          studioId: z.uuid(),
          studioName: z.string().trim().min(1).max(160),
          slug: z.string().regex(/^[a-z0-9][a-z0-9-]{1,78}$/u),
        }),
      )
      .min(1)
      .max(100)
      .refine(
        (rows) =>
          new Set(rows.map((row) => row.studioId.toLowerCase())).size === rows.length &&
          new Set(rows.map((row) => row.slug)).size === rows.length,
      ),
  }),
]);

const discoveryStationMap = z
  .record(
    z.string().regex(/^[a-z0-9][a-z0-9._:-]{0,199}$/iu),
    z.strictObject({
      stationId: z
        .string()
        .uuid()
        .transform((value) => value.toLowerCase()),
      timeZone: z.string().refine((value) => {
        try {
          new Intl.DateTimeFormat('ru-RU', { timeZone: value });
          return /^[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+)+$/u.test(value);
        } catch {
          return false;
        }
      }),
    }),
  )
  .refine((map) => {
    const stations = Object.values(map);
    return (
      stations.length > 0 &&
      stations.length <= 100 &&
      new Set(stations.map(({ stationId }) => stationId.toLowerCase())).size === stations.length
    );
  });

const environmentSchema = z.object({
  APP_ENV: z.enum(['local', 'ci', 'staging', 'production']).default('local'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  API_HOST: z.string().default('0.0.0.0'),
  API_PORT: z.coerce.number().int().positive().default(3000),
  REALTIME_HOST: z.string().default('0.0.0.0'),
  REALTIME_PORT: z.coerce.number().int().positive().default(3001),
  REALTIME_DATABASE_POOL_MAX: z.coerce.number().int().min(1).max(100).default(10),
  REALTIME_DATABASE_POOL_WARM_CONNECTIONS: z.coerce.number().int().min(1).max(100).default(2),
  REALTIME_MAX_CONNECTIONS: z.coerce.number().int().min(100).max(100_000).default(10_000),
  REALTIME_MAX_SUBSCRIPTIONS_PER_CONNECTION: z.coerce.number().int().min(1).max(500).default(100),
  REALTIME_MAX_SOCKET_BUFFER_BYTES: z.coerce
    .number()
    .int()
    .min(64 * 1_024)
    .max(8 * 1_024 * 1_024)
    .default(512 * 1_024),
  REALTIME_HEARTBEAT_INTERVAL_MS: z.coerce.number().int().min(5_000).max(120_000).default(30_000),
  WORKER_HEALTH_PORT: z.coerce.number().int().positive().default(3002),
  OUTBOX_POLL_INTERVAL_MS: z.coerce.number().int().positive().max(60_000).default(1000),
  OUTBOX_PUBLISH_MODE: z.enum(['transactional', 'leased']).default('transactional'),
  OUTBOX_BATCH_SIZE: z.coerce.number().int().min(1).max(500).default(50),
  OUTBOX_CLAIM_TTL_MS: z.coerce.number().int().min(10_000).max(300_000).default(60_000),
  OUTBOX_CONFIRM_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(60_000).default(10_000),
  OUTBOX_FAILURE_BACKOFF_MS: z.coerce.number().int().min(1_000).max(60_000).default(5_000),
  BOOKING_REMINDER_SCHEDULER_ENABLED: booleanFromEnvironment,
  BOOKING_REMINDER_POLL_INTERVAL_MS: z.coerce.number().int().min(250).max(60_000).default(1_000),
  GAME_RESULT_AUTO_CONFIRM_ENABLED: booleanFromEnvironment,
  GAME_RESULT_AUTO_CONFIRM_POLL_INTERVAL_MS: z.coerce
    .number()
    .int()
    .min(1_000)
    .max(3_600_000)
    .default(300_000),
  GAME_RESULT_AUTO_CONFIRM_BATCH_SIZE: z.coerce.number().int().min(1).max(100).default(20),
  GAME_RESULT_AUTO_CONFIRM_WINDOW_HOURS: z.coerce.number().pipe(z.literal(12)).default(12),
  BOOKING_REMINDER_BATCH_SIZE: z.coerce.number().int().min(1).max(100).default(20),
  BOOKING_REMINDER_CLAIM_TTL_MS: z.coerce.number().int().min(10_000).max(300_000).default(60_000),
  BOOKING_REMINDER_DATABASE_TIMEOUT_MS: z.coerce.number().int().min(500).max(30_000).default(5_000),
  BOOKING_REMINDER_HOURS_24_MAX_LATENESS_MS: z.coerce
    .number()
    .int()
    .min(60_000)
    .max(86_400_000)
    .default(21_600_000),
  BOOKING_REMINDER_HOURS_2_MAX_LATENESS_MS: z.coerce
    .number()
    .int()
    .min(60_000)
    .max(7_200_000)
    .default(1_800_000),
  CORS_ORIGINS: z.string().default('http://localhost:5173,http://127.0.0.1:5173'),
  TRUSTED_PROXY_CIDRS: z.string().default(''),
  DATABASE_URL: z.string().url(),
  DATABASE_POOL_MAX: z.coerce.number().int().min(1).max(100).default(20),
  DATABASE_POOL_WARM_CONNECTIONS: z.coerce.number().int().min(1).max(100).default(1),
  REDIS_URL: z.string().url(),
  RABBITMQ_URL: z.string().url(),
  S3_ENDPOINT: z.string().url().optional(),
  S3_PUBLIC_ENDPOINT: z.string().url().optional(),
  S3_REGION: z.string().min(1).default('us-east-1'),
  S3_BUCKET: z
    .string()
    .regex(/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/)
    .optional(),
  S3_ACCESS_KEY: z.string().min(1).optional(),
  S3_SECRET_KEY: z.string().min(1).optional(),
  S3_FORCE_PATH_STYLE: booleanFromEnvironmentDefaultTrue,
  S3_AUTO_CREATE_BUCKET: booleanFromEnvironment,
  PROFILE_PHOTO_ALLOWED_HOSTS: z.string().min(1).default('.selcdn.ru,.selstorage.ru'),
  PROFILE_PHOTO_CLIENT_SYNC_ENABLED: booleanFromEnvironment,
  PROFILE_PHOTO_MAINTENANCE_ENABLED: booleanFromEnvironment,
  /**
   * Android profile.read endpoint exception (ADR-0023/0020). The flag gates only creation of the
   * short-lived provider-read job; an already accepted observation keeps being republished for a
   * bounded freshness window so disabling the flag never invents data.
   */
  PROFILE_NATIVE_READ_ENABLED: booleanFromEnvironment,
  PROFILE_OBSERVATION_MAX_AGE_SECONDS: z.coerce.number().int().min(30).max(3_600).default(900),
  PROFILE_PHOTO_MAX_BYTES: z.coerce
    .number()
    .int()
    .min(64 * 1_024)
    .max(20 * 1_024 * 1_024)
    .default(8 * 1_024 * 1_024),
  PROFILE_PHOTO_MAX_DIMENSION: z.coerce.number().int().min(128).max(2_048).default(1_024),
  PROFILE_PHOTO_WEBP_QUALITY: z.coerce.number().int().min(40).max(95).default(82),
  PROFILE_PHOTO_URL_TTL_SECONDS: z.coerce.number().int().min(600).max(86_400).default(3_600),
  PROFILE_PHOTO_GC_BATCH_SIZE: z.coerce.number().int().min(1).max(100).default(20),
  JWT_ISSUER: z.string().min(1),
  JWT_AUDIENCE: z.string().min(1),
  JWT_ADMIN_AUDIENCE: z.string().min(1).default('phub-admin'),
  JWT_REALTIME_AUDIENCE: z.string().min(1).default('phub-realtime'),
  JWT_ACCESS_SECRET: z.string().min(32),
  JWT_REALTIME_SECRET: z.string().min(32).optional(),
  JWT_REFRESH_SECRET: z.string().min(32),
  /**
   * ЦУП operator delegation for the notification and station-card admin APIs.
   *
   * The CUP console (`ph-admin`) authenticates its own operator and calls those two admin route
   * groups server-to-server with this credential instead of asking for a separate PadlHub operator
   * session. Scope stays narrow on purpose: only the notification/location admin routes accept it,
   * only for the tenant keys listed here, and only while the switch is on. Off by default.
   */
  CUP_ADMIN_DELEGATION_ENABLED: booleanFromEnvironment,
  CUP_ADMIN_DELEGATION_TOKEN: z.string().min(32).optional(),
  // Separate credential for the four certificate-catalog routes. Unset keeps gift delegation off.
  CUP_GIFT_CATALOG_DELEGATION_TOKEN: z.string().trim().min(32).optional(),
  CUP_ADMIN_DELEGATION_ACTOR_ID: z.string().uuid().optional(),
  CUP_ADMIN_DELEGATION_TENANT_KEYS: z.string().default(''),
  /**
   * Replay window for the ЦУП delegation assertion. The console signs the current timestamp with
   * `CUP_ADMIN_DELEGATION_TOKEN`; anything older (or further in the future) than this is refused, so a
   * captured request stops working almost immediately instead of living as long as the secret.
   */
  CUP_ADMIN_DELEGATION_MAX_AGE_SECONDS: z.coerce.number().int().min(30).max(900).default(120),
  AUTH_ACCESS_TTL_SECONDS: z.coerce.number().int().min(60).max(3600).default(600),
  AUTH_REFRESH_TTL_SECONDS: z.coerce.number().int().min(3600).max(5_184_000).default(2_592_000),
  AUTH_CHALLENGE_TTL_SECONDS: z.coerce.number().int().min(60).max(900).default(300),
  AUTH_CHALLENGE_RESEND_SECONDS: z.coerce.number().int().min(10).max(300).default(60),
  AUTH_CHALLENGE_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(10).default(5),
  AUTH_COOKIE_SECURE: booleanFromEnvironment,
  /**
   * Вход через ботов МАКС и Телеграм. Выключено по умолчанию; активация — отдельное
   * эксплуатационное решение. При выключении ранее созданные identity-связи не удаляются.
   */
  BOT_AUTH_ENABLED: booleanFromEnvironment,
  BOT_AUTH_TELEGRAM_BOT_URL: z.string().url().optional().or(z.literal('')),
  BOT_AUTH_MAX_BOT_URL: z.string().url().optional().or(z.literal('')),
  BOT_AUTH_CUP_INTEGRATION_TOKEN: z.string().trim().min(32).optional(),
  BOT_AUTH_ATTEMPT_TTL_SECONDS: z.coerce.number().int().min(120).max(900).default(300),
  BOT_AUTH_PRESENCE_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(10).default(5),
  BOT_AUTH_COMPLETION_CODE_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(10).default(5),
  /**
   * Closed-beta testing switch: every client access token additionally carries
   * `FULL_CLIENT_PERMISSIONS`, and issuing a client token converges the stored
   * `identity.user_access_profiles` row with the same catalog. Owner: LK2 beta testing. Remove once
   * the beta is over. While the switch is on it is the automatic path for accounts registered after
   * the last backfill; turning it off stops that convergence, so the durable grants must then be kept
   * current with `scripts/grant-beta-full-client-access.ts`.
   */
  BETA_FULL_CLIENT_ACCESS_ENABLED: booleanFromEnvironment,
  AUTH_DEV_PHONE_E164: z
    .string()
    .regex(/^\+7\d{10}$/)
    .default('+79990000001'),
  AUTH_DEV_OTP_CODE: z
    .string()
    .regex(/^\d{4}$/)
    .default('0000'),
  /**
   * Extra synthetic phones accepted by the VIVA_MODE=mock identity provider (comma-separated, same
   * code as AUTH_DEV_PHONE_E164), so a disposable stand can test journeys with several players.
   * Rejected unless VIVA_MODE=mock; mock itself is forbidden in production.
   */
  AUTH_DEV_EXTRA_PHONES_E164: z
    .string()
    .default('')
    .transform((value) =>
      value
        .split(',')
        .map((phone) => phone.trim())
        .filter(Boolean),
    )
    .pipe(z.array(z.string().regex(/^\+7\d{10}$/)).max(9)),
  /**
   * Links the provider-asserted phone that keys viewer-scoped legacy (CUP) reads to the account that
   * just authenticated. The phone stays in integration custody: it is not a PadlHub login key and not
   * proof for payment, participation or activity-history guards.
   */
  CUP_IDENTITY_PROFILE_LINK_ENABLED: booleanFromEnvironment,
  /**
   * ADR 0029 D5: after a successful Viva OTP login, an unmapped user gets the canonical
   * `VIVA/viva_profile` mapping from a server Viva Admin lookup by the verified phone (exactly one
   * active exact match). Owner: LK2 product owner. Purpose: paid JOIN/CREATE and server Viva reads
   * need the mapping that OTP login never wrote. Activation: test-stand readback of one MATCHED
   * login. Review: 2027-02-09, or remove once every active user is mapped.
   */
  VIVA_PROFILE_PHONE_LINK_ENABLED: booleanFromEnvironment,
  /**
   * ADR 0029 D5: after a Viva OTP login of a user with a synced `VIVA/viva_profile` mapping, write
   * `VIVA/subscription` mappings bound to that user from one complete server Viva Admin read of the
   * client's subscriptions. Owner: LK2 product owner. Purpose: paid JOIN by subscription needs the
   * mapping that lk2 never had. Activation: test-stand readback of one synced login after
   * `VIVA_PROFILE_PHONE_LINK_ENABLED`. Review: 2027-02-09, or replace with the D2 projection refresh.
   */
  VIVA_SUBSCRIPTION_MAPPING_SYNC_ENABLED: booleanFromEnvironment,
  /**
   * Accepts the provider-asserted viewer phone from our own client, which reads the provider profile
   * over the only transport the provider certifies for end users. The value is linked in integration
   * custody and never becomes a PadlHub login key.
   */
  CUP_IDENTITY_CLIENT_PHONE_SYNC_ENABLED: booleanFromEnvironment,
  /** Authenticated self-service Viva subject linking. Default-off until schema and runtime gates pass. */
  AUTH_PHONE_SUBJECT_LINK_ENABLED: booleanFromEnvironment,
  PLAYER_IDENTITY_LINK_ENABLED: booleanFromEnvironment,
  /** Auth team: enable per reviewed Viva tenant after verifying the CRM claim and Admin key scope.
   * Remove or revise after the first integration rollout and revocation drill. */
  VIVA_PLAYER_CLIENT_ID_CLAIM: z.enum(['viva_client_id', 'vivaClientId', 'clientId']).optional(),
  VIVA_PLAYER_LINK_TENANT_KEY: z
    .string()
    .regex(/^[a-z0-9][a-z0-9-]{1,62}$/)
    .optional(),
  CUP_DEV_AUTH_ENABLED: booleanFromEnvironment,
  CUP_DEV_AUTH_PHONE_E164: z
    .string()
    .regex(/^\+7\d{10}$/)
    .optional(),
  CUP_DEV_AUTH_OTP_CODE: z
    .string()
    .regex(/^\d{4}$/)
    .optional(),
  VIVA_MODE: z.enum(['mock', 'sandbox', 'production', 'disabled']).default('mock'),
  HOME_READ_MODE: z.enum(['mock', 'projection']).default('mock'),
  GAMES_READ_ENABLED: booleanFromEnvironment,
  LK1_DISCOVERY_ENABLED: booleanFromEnvironment,
  LK1_DISCOVERY_NODE_RED_APPROVALS: z
    .string()
    .transform((value, context) => {
      try {
        const result = nodeRedAdmission.safeParse(JSON.parse(value));
        if (result.success) return result.data;
      } catch {
        // Keep operator inputs and parse errors out of logs.
      }
      context.addIssue({
        code: 'custom',
        message: 'Expected approved public games or explicit mapped studios',
      });
      return z.NEVER;
    })
    .optional(),
  LK1_DISCOVERY_MONGO_URI: z
    .string()
    .regex(/^mongodb(?:\+srv)?:\/\//u)
    .optional(),
  LK1_DISCOVERY_SOURCE_TENANT: z
    .string()
    .regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/u)
    .optional(),
  LK1_DISCOVERY_TARGET_TENANT: z
    .string()
    .regex(/^[a-z0-9-]{1,60}$/u)
    .optional(),
  LK1_DISCOVERY_STATIONS: z
    .string()
    .transform((value, context) => {
      try {
        const result = discoveryStationMap.safeParse(JSON.parse(value));
        if (result.success) return result.data;
      } catch {
        // Report only the setting name and shape.
      }
      context.addIssue({
        code: 'custom',
        message: 'Expected a station-to-LK2 UUID and IANA time zone map',
      });
      return z.NEVER;
    })
    .optional(),
  GAMES_COMMANDS_ENABLED: booleanFromEnvironment,
  GAMES_TEST_COURTS_ENABLED: booleanFromEnvironment,
  TRAINING_REGISTRATION_ENABLED: booleanFromEnvironment,
  MONTHLY_SUBSCRIPTION_PURCHASE_ENABLED: booleanFromEnvironment,
  MONTHLY_SUBSCRIPTION_OWNER_BASE_URL: z.string().url().optional(),
  MONTHLY_SUBSCRIPTION_OWNER_TIMEOUT_MS: z.coerce
    .number()
    .int()
    .min(100)
    .max(10_000)
    .default(10_000),
  // Exact HTTPS origins whose same-origin landing page may consume a one-use payment launch code.
  // Empty keeps the reviewed default (lk2, plus lk.nano outside production). Owner: subscriptions.
  MONTHLY_SUBSCRIPTION_LAUNCH_ORIGINS: z.string().default(''),
  SUBSCRIPTION_RUNTIME_WARN_MODE: z.enum(['OFF', 'WARN']).default('OFF'),
  SUBSCRIPTION_RUNTIME_BASE_URL: z.string().url().optional(),
  SUBSCRIPTION_RUNTIME_INTEGRATION_TOKEN: z.string().min(32).optional(),
  SUBSCRIPTION_RUNTIME_TIMEOUT_MS: z.coerce.number().int().min(100).max(10_000).default(3_000),
  SUBSCRIPTION_RUNTIME_CIRCUIT_FAILURE_THRESHOLD: z.coerce
    .number()
    .int()
    .min(1)
    .max(100)
    .default(3),
  SUBSCRIPTION_RUNTIME_CIRCUIT_RESET_MS: z.coerce
    .number()
    .int()
    .min(1_000)
    .max(300_000)
    .default(30_000),
  SUBSCRIPTION_RUNTIME_DELEGATION_PRIVATE_KEYS: z.string().min(1).optional(),
  SUBSCRIPTION_RUNTIME_DELEGATION_ACTIVE_KEY_ID: z
    .string()
    .regex(/^[A-Za-z0-9._:-]{3,64}$/)
    .optional(),
  SUBSCRIPTION_RUNTIME_DELEGATION_ISSUER: z.string().min(1).max(512).optional(),
  SUBSCRIPTION_RUNTIME_DELEGATION_AUDIENCE: z.string().min(1).max(256).optional(),
  SUBSCRIPTION_POLICY_REGISTRY_ENABLED: booleanFromEnvironment,
  SUBSCRIPTION_POLICY_REGISTRY_BASE_URL: z.string().url().optional(),
  SUBSCRIPTION_POLICY_REGISTRY_INTEGRATION_TOKEN: z.string().min(32).optional(),
  SUBSCRIPTION_POLICY_REGISTRY_TIMEOUT_MS: z.coerce
    .number()
    .int()
    .min(100)
    .max(10_000)
    .default(3_000),
  SUBSCRIPTION_RUNTIME_DELEGATION_TTL_SECONDS: z.coerce.number().int().min(10).max(60).default(30),
  MESSAGING_USER_BLOCK_COMMANDS_ENABLED: booleanFromEnvironment,
  GAMES_RESULTS_WRITE_MODE: z
    .enum(['disabled', 'shadow_compare', 'local_primary'])
    .default('disabled'),
  CUP_RATING_CONSUMER_ENABLED: booleanFromEnvironment,
  CUP_RATING_API_URL: z.string().url().optional(),
  CUP_RATING_SERVICE_TOKEN: z.string().min(32).optional(),
  CUP_RATING_TIMEOUT_MS: z.coerce.number().int().min(500).max(30_000).default(5_000),
  /**
   * Publishes a confirmed LK2 result to LK1 for imported games, so the legacy cabinet shows the
   * score and recalculates its own rating. Disabled by default: it writes to another live system.
   */
  LK1_RESULT_BRIDGE_ENABLED: booleanFromEnvironment,
  LK1_RESULT_BRIDGE_URL: z.string().url().optional(),
  LK1_RESULT_BRIDGE_TOKEN: z.string().min(32).optional(),
  LK1_RESULT_BRIDGE_TIMEOUT_MS: z.coerce.number().int().min(500).max(30_000).default(8_000),
  CUP_PLAYER_LEVEL_PROJECTION_ENABLED: booleanFromEnvironment,
  CUP_PLAYER_LEVEL_PROJECTION_TOKEN: z.string().min(32).optional(),
  CUP_PLAYER_LEVEL_PROJECTION_TENANT_KEY: z
    .string()
    .regex(/^[a-z0-9][a-z0-9-]{1,62}$/)
    .optional(),
  PARTICIPATION_COMMANDS_ENABLED: booleanFromEnvironment,
  PARTICIPATION_COMMAND_TOKEN: z.string().min(32).optional(),
  PARTICIPATION_COMMAND_TENANT_KEY: z
    .string()
    .regex(/^[a-z0-9][a-z0-9-]{1,62}$/)
    .optional(),
  PARTICIPATION_COMMAND_PRINCIPAL_KEY: z
    .string()
    .regex(/^[a-z0-9][a-z0-9._:-]{2,127}$/)
    .optional(),
  PARTICIPATION_COMMAND_AUTHORIZATION_TTL_SECONDS: z.coerce
    .number()
    .int()
    .min(30)
    .max(900)
    .default(300),
  PARTICIPATION_COMMAND_EXPIRY_WORKER_ENABLED: booleanFromEnvironment,
  PARTICIPATION_COMMAND_EXPIRY_INTERVAL_MS: z.coerce
    .number()
    .int()
    .min(10_000)
    .max(3_600_000)
    .default(60_000),
  PARTICIPATION_COMMAND_EXPIRY_BATCH_SIZE: z.coerce.number().int().min(1).max(500).default(100),
  // Commercial paid CREATE/JOIN through the existing owner of booking/entitlement.
  // Owner: C1 commercial server path. Purpose: compose the owner adapter for the paid JOIN slice.
  // Activation: only with the existing delegation material and a join-conditions owner present;
  // otherwise the runtime factory returns undefined and the route stays fail-closed.
  // Removal/review condition: replace when a dedicated booked-operation owner adapter lands, and
  // review this flag no later than the next delivery batch.
  GAME_MANAGED_SELF_LEAVE_ENABLED: booleanFromEnvironment,
  // Owner: R1 station communities. Coherent owner/writers/producer/delivery acceptance before activation;
  // review/remove after full migration. No live flag or signer is provisioned by source defaults.
  LK_STATION_MEMBERSHIP_LIFETIME_ENABLED: booleanFromEnvironment,
  LK2_STATION_MEMBERSHIP_DELEGATION_AUDIENCE: z.string().min(1).max(256).optional(),
  GAME_COMMERCIAL_JOIN_ENABLED: booleanFromEnvironment,
  GAME_COMMERCIAL_JOIN_OWNER_BASE_URL: z.string().url().optional(),
  GAME_COMMERCIAL_JOIN_OWNER_TIMEOUT_MS: z.coerce.number().int().min(100).max(5_000).default(3_000),
  // Managed commercial CREATE (WARN contour, docs/contracts/game-commercial-create.md).
  // Owner: P0 commercial CREATE. Purpose: replace the blanket GAME_PAYMENT_REQUIRED create refusal
  // with a server-owned quote, a local PROVISIONING create and an advisory owner, without a charge,
  // booking or provider call. Activation: local/ci/staging only; production is rejected until the
  // LK1 reserve/confirm/release contract has its own approval. BOOKED_OPERATION transport stays
  // rejected until then. ADVISORY remains the WARN path; explicit QUARTER_OWNER supports
  // the reviewed quarter owner in non-production environments with all existing gates.
  // Removal/review condition: replace or extend when the ENFORCE owner transport is approved, and
  // review this flag no later than the next delivery batch.
  GAME_COMMERCIAL_CREATE_ENABLED: booleanFromEnvironment,
  // Owner: games/LK1 integration. Opt in for read-only QA; review after contract acceptance.
  GAME_CREATE_SCHEDULE_LK1_URL: z.string().url().optional(),
  GAME_CREATE_SCHEDULE_QA_LOOPBACK: booleanFromEnvironment,
  GAME_WHOLE_COURT_CHECKOUT_PILOT: z.string().min(2).max(2048).optional(),
  GAME_WHOLE_COURT_CHECKOUT_OWNER_URL: z.string().url().optional(),
  GAME_WHOLE_COURT_CHECKOUT_TIMEOUT_MS: z.coerce
    .number()
    .int()
    .min(100)
    .max(30_000)
    .default(25_000),
  GAME_COMMERCIAL_CREATE_OWNER_BASE_URL: z.string().url().optional(),
  GAME_COMMERCIAL_CREATE_OWNER_TIMEOUT_MS: z.coerce
    .number()
    .int()
    .min(100)
    .max(5_000)
    .default(3_000),
  GAME_COMMERCIAL_CREATE_OWNER_TRANSPORT: z
    .enum(['ADVISORY', 'BOOKED_OPERATION', 'QUARTER_OWNER'])
    .default('ADVISORY'),
  ACTIVITY_HISTORY_ENABLED: booleanFromEnvironment,
  ACTIVITY_HISTORY_SYNC_ENABLED: booleanFromEnvironment,
  ACTIVITY_HISTORY_ADMIN_SYNC_ENABLED: booleanFromEnvironment,
  VIVA_PROFILE_RECOVERY_ENABLED: booleanFromEnvironment,
  ACTIVITY_HISTORY_GAME_BACKFILL_ENABLED: booleanFromEnvironment,
  ACTIVITY_HISTORY_LK1_RESULTS_ENABLED: booleanFromEnvironment,
  ACTIVITY_HISTORY_FRESH_SECONDS: z.coerce.number().int().min(30).max(86_400).default(300),
  ACTIVITY_HISTORY_PROVIDER_PAGE_SIZE: z.coerce.number().int().min(1).max(100).default(50),
  // The old LK can supply roster changes through either a safe local public clone or the staged
  // Mongo migration mirror. Source selection is process-only and is never exposed to clients.
  // Dedicated CREATE identity evidence only. Never enables roster writes or CREATE commands.
  GAME_CREATE_LOCATION_BINDING_SYNC_ENABLED: booleanFromEnvironment,
  GAME_CREATE_LOCATION_BINDING_TENANT_ID: z.string().uuid().optional(),
  GAME_CREATE_LOCATION_BINDING_ADMIN_CREDENTIAL_FILE: z.string().min(1).optional(),
  LEGACY_GAMES_ROSTER_SYNC_ENABLED: booleanFromEnvironment,
  LEGACY_GAME_COMMAND_BRIDGE_ENABLED: booleanFromEnvironment,
  TOURNAMENT_LOCAL_COMMANDS_ENABLED: booleanFromEnvironment,
  TOURNAMENT_CHAT_ENABLED: booleanFromEnvironment,
  TOURNAMENT_CHAT_OWNER_BASE_URL: z.string().url().optional(),
  TOURNAMENT_CHAT_TENANT_ID: z.string().uuid().optional(),
  TOURNAMENT_CHAT_TENANT_KEY: z
    .string()
    .regex(/^[a-z0-9][a-z0-9_-]{0,62}$/)
    .optional(),
  TOURNAMENT_CHAT_ACTOR_ISSUER: z.string().min(1).max(200).optional(),
  TOURNAMENT_CHAT_ACTOR_KEY_ID: z
    .string()
    .regex(/^[A-Za-z0-9_-]{1,64}$/)
    .optional(),
  TOURNAMENT_CHAT_ACTOR_PRIVATE_KEY_FILE: z.string().min(1).optional(),
  // Dedicated readonly CUP profile lookup; never reuses subscription or client credentials.
  TOURNAMENT_ORGANIZER_LOOKUP_ENABLED: booleanFromEnvironment,
  TOURNAMENT_ORGANIZER_LOOKUP_PUBLIC_KEYS_FILE: z.string().min(1).optional(),
  TOURNAMENT_ORGANIZER_LOOKUP_ISSUER: z.string().min(1).max(200).optional(),
  TOURNAMENT_ORGANIZER_LOOKUP_AUDIENCE: z.string().min(1).max(200).optional(),
  TOURNAMENT_ORGANIZER_LOOKUP_SUBJECT: z.string().min(1).max(200).optional(),
  TOURNAMENT_ORGANIZER_LOOKUP_TENANT_ID: z.string().uuid().optional(),
  TOURNAMENT_ORGANIZER_LOOKUP_TENANT_KEY: z
    .string()
    .regex(/^[a-z0-9][a-z0-9_-]{0,62}$/)
    .optional(),
  LEGACY_GAME_COMMAND_BRIDGE_TOKEN: z.string().min(32).optional(),
  LEGACY_GAME_IDENTITY_VERIFY_URL: z.string().url().optional(),
  LEGACY_GAME_IDENTITY_VERIFY_TOKEN: z.string().min(32).optional(),
  LEGACY_GAME_IDENTITY_VERIFY_TIMEOUT_MS: z.coerce
    .number()
    .int()
    .min(500)
    .max(15_000)
    .default(5_000),
  LEGACY_GAMES_ROSTER_SYNC_SOURCE: z.enum(['public', 'mongo']).default('mongo'),
  LEGACY_GAMES_MONGODB_URI: z.string().min(1).optional(),
  LEGACY_GAMES_PUBLIC_BASE_URL: z.string().url().default('https://padlhub.su'),
  LEGACY_GAMES_ROSTER_SYNC_TENANT_KEY: z.string().min(1).optional(),
  LEGACY_GAMES_ROSTER_SYNC_INTERVAL_MS: z.coerce
    .number()
    .int()
    .min(30_000)
    .max(3_600_000)
    .default(120_000),
  LEGACY_GAMES_ROSTER_SYNC_LOOKBACK_DAYS: z.coerce.number().int().min(0).max(30).default(1),
  LEGACY_GAMES_ROSTER_SYNC_LOOKAHEAD_DAYS: z.coerce.number().int().min(1).max(90).default(42),
  LEGACY_GAMES_ROSTER_SYNC_LIMIT: z.coerce.number().int().min(1).max(500).default(200),
  LEGACY_GAMES_PROFILE_PHOTO_SYNC_LOOKBACK_DAYS: z.coerce.number().int().min(1).max(90).default(30),
  // Dedicated read-only legacy source profile for participant reminders. It never enables the
  // general public roster bridge and defaults off in every environment.
  LEGACY_GAME_REMINDERS_SOURCE_ENABLED: booleanFromEnvironment,
  LEGACY_GAME_REMINDERS_MONGODB_URI: z.string().min(1).optional(),
  LEGACY_GAME_REMINDERS_TENANT_KEY: z.string().min(1).optional(),
  LEGACY_GAME_REMINDERS_INTERVAL_MS: z.coerce
    .number()
    .int()
    .min(30_000)
    .max(3_600_000)
    .default(120_000),
  LEGACY_GAME_REMINDERS_LOOKAHEAD_DAYS: z.coerce.number().int().min(1).max(30).default(7),
  LEGACY_GAME_REMINDERS_LIMIT: z.coerce.number().int().min(1).max(500).default(200),
  LEGACY_GAME_REMINDERS_MAX_SOURCE_AGE_MS: z.coerce
    .number()
    .int()
    .min(60_000)
    .max(3_600_000)
    .default(600_000),
  HOME_PROJECTION_MAX_STALE_SECONDS: z.coerce.number().int().nonnegative().max(86_400).default(300),
  HOME_PROJECTION_TTL_SECONDS: z.coerce.number().int().min(30).max(86_400).default(300),
  HOME_BASE_SYNC_ENABLED: booleanFromEnvironment,
  HOME_BASE_SYNC_INTERVAL_MS: z.coerce.number().int().min(30_000).max(3_600_000).default(120_000),
  HOME_BASE_SYNC_BATCH_SIZE: z.coerce.number().int().min(1).max(100).default(20),
  HOME_VIVA_SYNC_ENABLED: booleanFromEnvironment,
  HOME_VIVA_LEGACY_GAME_BRIDGE_ENABLED: booleanFromEnvironment,
  HOME_VIVA_SYNC_INTERVAL_MS: z.coerce.number().int().min(30_000).max(3_600_000).default(120_000),
  HOME_VIVA_SYNC_BATCH_SIZE: z.coerce.number().int().min(1).max(100).default(20),
  HOME_VIVA_SYNC_FAILURE_BACKOFF_MS: z.coerce
    .number()
    .int()
    .min(30_000)
    .max(86_400_000)
    .default(300_000),
  COMMUNITY_HOME_SYNC_ENABLED: booleanFromEnvironment,
  COMMUNITY_HOME_SYNC_INTERVAL_MS: z.coerce
    .number()
    .int()
    .min(30_000)
    .max(3_600_000)
    .default(120_000),
  COMMUNITY_HOME_SYNC_BATCH_SIZE: z.coerce.number().int().min(1).max(100).default(20),
  PLATFORM_HOME_SYNC_ENABLED: booleanFromEnvironment,
  PLATFORM_HOME_SYNC_INTERVAL_MS: z.coerce
    .number()
    .int()
    .min(30_000)
    .max(3_600_000)
    .default(120_000),
  PLATFORM_HOME_SYNC_BATCH_SIZE: z.coerce.number().int().min(1).max(100).default(20),
  COMMUNITIES_READ_MODE: z.enum(['mock', 'legacy', 'local']).default('mock'),
  COMMUNITY_CHAT_PILOT: communityChatPilot.optional(),
  COMMUNITY_LEGACY_READ_DETAIL_ENABLED: booleanFromEnvironment,
  COMMUNITY_LEGACY_READ_FEED_ENABLED: booleanFromEnvironment,
  COMMUNITY_LEGACY_READ_CHAT_ENABLED: booleanFromEnvironment,
  COMMUNITY_LEGACY_READ_RATING_ENABLED: booleanFromEnvironment,
  COMMUNITY_INVITES_ENABLED: booleanFromEnvironment,
  COMMUNITIES_REALTIME_ENABLED: booleanFromEnvironment,
  COMMUNITY_MEDIA_ENABLED: booleanFromEnvironment,
  COMMUNITY_MEDIA_SCAN_MODE: z.enum(['mock', 'clamav']).default('mock'),
  COMMUNITY_MEDIA_CLAMAV_HOST: z.string().min(1).optional(),
  COMMUNITY_MEDIA_CLAMAV_PORT: z.coerce.number().int().min(1).max(65_535).default(3310),
  COMMUNITY_MEDIA_CLAMAV_TIMEOUT_MS: z.coerce
    .number()
    .int()
    .min(1_000)
    .max(120_000)
    .default(30_000),
  COMMUNITY_MEDIA_POLL_INTERVAL_MS: z.coerce.number().int().min(250).max(60_000).default(2_000),
  COMMUNITY_MEDIA_BATCH_SIZE: z.coerce.number().int().min(1).max(100).default(10),
  COMMUNITY_MEDIA_SCAN_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(100).default(8),
  COMMUNITY_MEDIA_GC_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(100).default(8),
  COMMUNITY_MEDIA_READ_URL_TTL_SECONDS: z.coerce.number().int().min(60).max(900).default(300),
  /**
   * Chat attachments. Owner: chats vertical. Purpose: roll out photo/file messages behind the same
   * quarantine-and-scan contour as community media. Activation criterion: beta verified end to end.
   * Removal/review condition: drop the flag once attachments are the default and no rollback is
   * expected.
   */
  CHAT_MEDIA_ENABLED: booleanFromEnvironment,
  CHAT_MEDIA_SCAN_MODE: z.enum(['mock', 'clamav']).default('mock'),
  CHAT_MEDIA_CLAMAV_HOST: z.string().min(1).optional(),
  CHAT_MEDIA_CLAMAV_PORT: z.coerce.number().int().min(1).max(65_535).default(3310),
  CHAT_MEDIA_CLAMAV_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(120_000).default(30_000),
  CHAT_MEDIA_POLL_INTERVAL_MS: z.coerce.number().int().min(250).max(60_000).default(2_000),
  CHAT_MEDIA_BATCH_SIZE: z.coerce.number().int().min(1).max(100).default(10),
  CHAT_MEDIA_SCAN_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(100).default(8),
  CHAT_MEDIA_GC_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(100).default(8),
  CHAT_MEDIA_READ_URL_TTL_SECONDS: z.coerce.number().int().min(60).max(900).default(300),
  /**
   * Station support dialogs. Owner: chats vertical. Purpose: bridge the station dialogs that CUP
   * operators already answer in the LK1 support contour into the Chats «Станции» tab behind one
   * PadlHub API boundary, so the browser never calls the legacy support API directly.
   * Activation criterion: SUPPORT_LEGACY_BASE_URL points at the authenticated CUP /support/lk2 endpoint and the
   * slice is verified end to end. Removal/review condition: drop the flag when station dialogs move
   * to the native PadlHub SUPPORT conversation kind.
   */
  SUPPORT_STATIONS_ENABLED: booleanFromEnvironment,
  SUPPORT_STATIONS_TENANT_KEY: z.string().trim().min(1).optional(),
  SUPPORT_STATIONS_MEDIA_HOST: z
    .string()
    .trim()
    .max(253)
    .regex(/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i)
    .optional(),
  SUPPORT_STATIONS_TOKEN: z.string().trim().min(32).optional(),
  SUPPORT_LEGACY_BASE_URL: z.string().url().optional(),
  SUPPORT_LEGACY_TIMEOUT_MS: z.coerce.number().int().min(500).max(30_000).default(8_000),
  SUPPORT_LEGACY_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(2).default(2),
  SUPPORT_LEGACY_CIRCUIT_FAILURE_THRESHOLD: z.coerce.number().int().min(1).max(20).default(3),
  SUPPORT_LEGACY_CIRCUIT_RESET_MS: z.coerce
    .number()
    .int()
    .min(1_000)
    .max(3_600_000)
    .default(30_000),
  COMMUNITY_INVITE_TOKEN_KEYS: z.string().optional(),
  COMMUNITY_INVITE_ACTIVE_KEY_ID: z.string().min(1).max(64).optional(),
  COMMUNITIES_LEGACY_BASE_URL: z.string().url().default('https://padlhub.su'),
  COMMUNITIES_LEGACY_TIMEOUT_MS: z.coerce.number().int().min(500).max(30_000).default(10_000),
  COMMUNITIES_LEGACY_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(2).default(2),
  COMMUNITIES_LEGACY_CIRCUIT_FAILURE_THRESHOLD: z.coerce.number().int().min(1).max(20).default(3),
  COMMUNITIES_LEGACY_CIRCUIT_RESET_MS: z.coerce
    .number()
    .int()
    .min(1_000)
    .max(3_600_000)
    .default(30_000),
  COMMUNITIES_LEGACY_CACHE_TTL_MS: z.coerce.number().int().min(0).max(300_000).default(30_000),
  /**
   * How long a stale member directory may still answer while it is revalidated in the background.
   * The legacy projection answers in seconds, so a plain TTL made every cold reader wait for it
   * again; within this window the previous page is served immediately and refreshed out of band.
   * `0` keeps the previous behaviour (an expired entry blocks the next reader).
   */
  COMMUNITIES_LEGACY_STALE_TTL_MS: z.coerce.number().int().min(0).max(3_600_000).default(300_000),
  COMMUNITY_LOGO_ALLOWED_HOSTS: z
    .string()
    .min(1)
    .default('padlhub.su,lk-reserve.89-108-64-209.sslip.io'),
  COMMUNITY_LOGO_STABLE_DELIVERY_ENABLED: booleanFromEnvironment,
  COMMUNITY_LOGO_COMPATIBILITY_BACKFILL_ENABLED: booleanFromEnvironment,
  COMMUNITY_LOGO_MAX_BYTES: z.coerce
    .number()
    .int()
    .min(64 * 1_024)
    .max(20 * 1_024 * 1_024)
    .default(5 * 1_024 * 1_024),
  COMMUNITY_LOGO_MAX_DIMENSION: z.coerce.number().int().min(128).max(1_024).default(512),
  COMMUNITY_LOGO_WEBP_QUALITY: z.coerce.number().int().min(40).max(95).default(82),
  COMMUNITY_LOGO_GC_BATCH_SIZE: z.coerce.number().int().min(1).max(100).default(20),
  PROMOTIONS_READ_MODE: z.enum(['mock', 'legacy']).default('mock'),
  PROMOTIONS_LEGACY_BASE_URL: z.string().url().default('https://padlhub.su'),
  PROMOTIONS_HERO_PLACEMENT: z.enum(['cabinet_home', 'cabinet_home_top']).default('cabinet_home'),
  PROMOTIONS_STANDARD_PLACEMENT: z
    .enum(['cabinet_home', 'cabinet_home_top'])
    .default('cabinet_home'),
  PROMOTIONS_RECOMMENDATION_STRIP_PLACEMENT: z
    .literal('cabinet_for_me_strip')
    .default('cabinet_for_me_strip'),
  PROMOTIONS_RECOMMENDATION_CARD_PLACEMENT: z
    .literal('cabinet_for_me_card')
    .default('cabinet_for_me_card'),
  PROMOTIONS_LEGACY_TIMEOUT_MS: z.coerce.number().int().min(500).max(30_000).default(5_000),
  PROMOTIONS_LEGACY_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(2).default(2),
  PROMOTIONS_LEGACY_CIRCUIT_FAILURE_THRESHOLD: z.coerce.number().int().min(1).max(20).default(3),
  PROMOTIONS_LEGACY_CIRCUIT_RESET_MS: z.coerce
    .number()
    .int()
    .min(1_000)
    .max(3_600_000)
    .default(30_000),
  PROMOTIONS_ENGAGEMENT_SECRET: z.string().min(32).optional(),
  PROMOTIONS_SYNC_INTERVAL_MS: z.coerce.number().int().min(30_000).max(3_600_000).default(120_000),
  PROMOTIONS_SYNC_BATCH_SIZE: z.coerce.number().int().min(1).max(100).default(20),
  PROMOTIONS_RECOMMENDATION_TIMER_PAYLOAD_ENABLED: booleanFromEnvironment,
  PROMOTION_ROTATION_INTERVAL_SECONDS: z.coerce.number().int().min(3).max(30).default(6),
  PROMOTION_IMAGE_ALLOWED_HOSTS: z.string().min(1).default('padlhub.su'),
  PROMOTION_IMAGE_PRIVATE_HTTP_HOSTS: z.string().default(''),
  PROMOTION_IMAGE_MAX_BYTES: z.coerce
    .number()
    .int()
    .min(64 * 1_024)
    .max(20 * 1_024 * 1_024)
    .default(10 * 1_024 * 1_024),
  PROMOTION_IMAGE_DESKTOP_MAX_WIDTH: z.coerce.number().int().min(375).max(2_048).default(1_600),
  PROMOTION_IMAGE_DESKTOP_MAX_HEIGHT: z.coerce.number().int().min(240).max(2_048).default(900),
  PROMOTION_IMAGE_MOBILE_WIDTH: z.coerce.number().int().min(375).max(1_200).default(750),
  PROMOTION_IMAGE_MOBILE_HEIGHT: z.coerce.number().int().min(240).max(1_200).default(480),
  PROMOTION_IMAGE_WEBP_QUALITY: z.coerce.number().int().min(40).max(95).default(80),
  PROMOTION_MEDIA_GC_BATCH_SIZE: z.coerce.number().int().min(1).max(100).default(20),
  LOCATION_MEDIA_ENABLED: booleanFromEnvironment,
  LOCATION_MEDIA_MAX_BYTES: z.coerce
    .number()
    .int()
    .min(64 * 1_024)
    .max(8 * 1_024 * 1_024)
    .default(8 * 1_024 * 1_024),
  LOCATION_MEDIA_MAX_DIMENSION: z.coerce.number().int().min(512).max(2_048).default(1_600),
  LOCATION_MEDIA_WEBP_QUALITY: z.coerce.number().int().min(60).max(95).default(84),
  LOCATION_MEDIA_URL_TTL_SECONDS: z.coerce.number().int().min(60).max(86_400).default(3_600),
  LOCATION_MEDIA_STORAGE_TIMEOUT_MS: z.coerce.number().int().min(500).max(30_000).default(5_000),
  GIFT_CERTIFICATE_MEDIA_ENABLED: booleanFromEnvironment,
  GIFT_CERTIFICATE_MEDIA_MAX_BYTES: z.coerce
    .number()
    .int()
    .min(64 * 1_024)
    .max(8 * 1_024 * 1_024)
    .default(5 * 1_024 * 1_024),
  GIFT_CERTIFICATE_MEDIA_MAX_DIMENSION: z.coerce.number().int().min(512).max(2_048).default(1_600),
  GIFT_CERTIFICATE_MEDIA_WEBP_QUALITY: z.coerce.number().int().min(60).max(95).default(84),
  GIFT_CERTIFICATE_MEDIA_URL_TTL_SECONDS: z.coerce
    .number()
    .int()
    .min(60)
    .max(86_400)
    .default(3_600),
  GIFT_CERTIFICATE_MEDIA_STORAGE_TIMEOUT_MS: z.coerce
    .number()
    .int()
    .min(500)
    .max(30_000)
    .default(5_000),
  GIFT_CERTIFICATE_PAYMENT_MODE: z.enum(['disabled', 'sandbox']).default('disabled'),
  GIFT_CERTIFICATE_TBANK_TEST_TERMINAL: z
    .string()
    .regex(/^[A-Za-z0-9_-]{1,64}$/)
    .optional(),
  GIFT_CERTIFICATE_TBANK_TEST_PASSWORD: z.string().min(1).optional(),
  GIFT_CERTIFICATE_ALFA_TEST_USER: z.string().min(1).optional(),
  GIFT_CERTIFICATE_ALFA_TEST_PASSWORD: z.string().min(1).optional(),
  GIFT_CERTIFICATE_TBANK_TEST_SELLER: z.string().trim().min(1).max(200).optional(),
  GIFT_CERTIFICATE_ALFA_TEST_SELLER: z.string().trim().min(1).max(200).optional(),
  GIFT_CERTIFICATE_BANK_TEST_EGRESS_SOCKET: z
    .literal('/run/padlhub-gift-preview-bank.sock')
    .optional(),
  GIFT_CERTIFICATE_ISSUANCE_ENABLED: booleanFromEnvironment,
  GIFT_CERTIFICATE_LEGACY_TENANT_ID: z.string().uuid().optional(),
  GIFT_CERTIFICATE_LEGACY_SHEET_ID: z
    .string()
    .regex(/^[A-Za-z0-9_-]{30,70}$/)
    .optional(),
  GIFT_CERTIFICATE_LEGACY_GOOGLE_ACCOUNT_FILE: z.string().min(1).optional(),
  GIFT_CERTIFICATE_LEGACY_BITRIX_WEBHOOK_BASE:
    giftCertificateLegacyBitrixWebhookBaseSchema.optional(),
  GIFT_CERTIFICATE_LEGACY_BITRIX_CATEGORY_IDS: z
    .string()
    .regex(/^\d{1,8}(?:,\d{1,8}){0,7}$/)
    .optional(),
  GIFT_CERTIFICATE_ACTIVATION_HMAC_SECRET: z.string().min(32).optional(),
  GIFT_CERTIFICATE_ARTIFACT_STORAGE_TIMEOUT_MS: z.coerce
    .number()
    .int()
    .min(500)
    .max(30_000)
    .default(5_000),
  GIFT_CERTIFICATE_DELIVERY_MODE: z.enum(['disabled', 'sandbox']).default('disabled'),
  GIFT_CERTIFICATE_DELIVERY_POLL_INTERVAL_MS: z.coerce
    .number()
    .int()
    .min(250)
    .max(60_000)
    .default(1_000),
  GIFT_CERTIFICATE_DELIVERY_BATCH_SIZE: z.coerce.number().int().min(1).max(100).default(20),
  GIFT_CERTIFICATE_DELIVERY_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(20).default(5),
  GIFT_CERTIFICATE_DELIVERY_RETRY_BASE_MS: z.coerce
    .number()
    .int()
    .min(1_000)
    .max(3_600_000)
    .default(5_000),
  // Notifications owner: enable after scenario migration/rehearsal; review after first pilot.
  NOTIFICATION_SCENARIOS_ENABLED: booleanFromEnvironment,
  // Notifications owner; enable only after 0101 rehearsal and provider/consent pilot. Review after pilot.
  NOTIFICATION_LIFECYCLE_VIVA_ENABLED: booleanFromEnvironment,
  NOTIFICATION_VIVA_TENANT_ID: z.string().uuid().optional(),
  NOTIFICATION_VIVA_ADMIN_CREDENTIAL_FILE: z.string().min(1).max(1024).optional(),
  NOTIFICATION_TRAINING_TYPE_IDS: z.string().default(''),
  NOTIFICATION_TRAINING_STUDIO_IDS: z.string().default(''),
  NOTIFICATION_STAFF_TASKS_ENABLED: booleanFromEnvironment,
  APNS_ENABLED: booleanFromEnvironment,
  APNS_APP_ID: z.string().min(1).max(300).default('ru.padlhub.app'),
  APNS_ENVIRONMENT: z.enum(['SANDBOX', 'PRODUCTION']).default('SANDBOX'),
  APNS_CREDENTIAL_FILE: z.string().min(1).max(1024).optional(),
  APNS_CREDENTIAL_REF: z.string().min(1).max(300).default('notification-apns'),
  // Profile team: enable after the editor schema and compatible clients are live. Review after pilot.
  PROFILE_EDITOR_ENABLED: booleanFromEnvironment,
  // Profile team: enable on API and SMTP worker together after migration and delivery rehearsal.
  // Review once the first verification pilot completes.
  PROFILE_EMAIL_VERIFICATION_ENABLED: booleanFromEnvironment,
  // Profile team: enable after all photo writers preserve owner selection. Review after rollout.
  PROFILE_AVATAR_UPLOAD_ENABLED: booleanFromEnvironment,
  SMTP_ENABLED: booleanFromEnvironment,
  SMTP_APP_ID: z.string().min(1).max(300).default('padlhub-email'),
  SMTP_ENVIRONMENT: z.enum(['SANDBOX', 'PRODUCTION']).default('SANDBOX'),
  SMTP_CREDENTIAL_FILE: z.string().min(1).max(1024).optional(),
  SMTP_CREDENTIAL_REF: z.string().min(1).max(300).default('notification-yandex-smtp'),

  WEB_PUSH_ENABLED: booleanFromEnvironment,
  WEB_PUSH_ENVIRONMENT: z.enum(['SANDBOX', 'PRODUCTION']).default('SANDBOX'),
  WEB_PUSH_APP_ID: z.string().min(1).max(300).default('padlhub-web'),
  WEB_PUSH_ALLOWED_ENDPOINT_ORIGINS: z.string().default(''),
  WEB_PUSH_VAPID_SUBJECT: z.string().optional(),
  WEB_PUSH_VAPID_PUBLIC_KEY: z.string().optional(),
  WEB_PUSH_VAPID_PRIVATE_KEY: z.string().optional(),
  WEB_PUSH_TTL_SECONDS: z.coerce.number().int().min(0).max(2_419_200).default(300),
  WEB_PUSH_TIMEOUT_MS: z.coerce.number().int().min(500).max(30_000).default(5_000),
  WEB_PUSH_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(20).default(5),
  WEB_PUSH_RETRY_BASE_MS: z.coerce.number().int().min(1_000).max(3_600_000).default(5_000),
  WEB_PUSH_POLL_INTERVAL_MS: z.coerce.number().int().min(250).max(60_000).default(1_000),
  WEB_PUSH_BATCH_SIZE: z.coerce.number().int().min(1).max(100).default(1),
  WEB_PUSH_ENDPOINTS_PER_USER_MAX: z.coerce.number().int().min(1).max(20).default(5),
  WEB_PUSH_CIRCUIT_FAILURE_THRESHOLD: z.coerce.number().int().min(1).max(100).default(5),
  WEB_PUSH_CIRCUIT_RESET_MS: z.coerce.number().int().min(1_000).max(3_600_000).default(30_000),
  // Owner: Engagement/R1. Activate only with enrolled sources, query purpose, 0114 and provider/device acceptance.
  // Review/remove after the R1 controlled rollout; never auto-enroll sources.
  TOURNAMENT_CHAT_NOTIFICATION_DELIVERY_ENABLED: booleanFromEnvironment,
  STATION_NOTIFICATIONS_ENABLED: booleanFromEnvironment,
  STATION_NOTIFICATION_OWNER_ORIGIN: z.string().url().optional(),
  STATION_NOTIFICATION_TENANT_ID: z.string().uuid().optional(),
  STATION_NOTIFICATION_ISSUER: z.string().min(1).max(300).optional(),
  STATION_NOTIFICATION_AUDIENCE: z.string().min(1).max(300).optional(),
  STATION_NOTIFICATION_KEY_ID: z.string().min(1).max(100).optional(),
  STATION_NOTIFICATION_PRIVATE_KEY_FILE: z.string().min(1).max(1024).optional(),
  FCM_ENABLED: booleanFromEnvironment,
  FCM_APP_ID: z.string().min(1).max(300).default('ru.padlhub.app'),
  FCM_PROJECT_ID: z.string().min(1).max(300).optional(),
  FCM_ENVIRONMENT: z.enum(['SANDBOX', 'PRODUCTION']).default('SANDBOX'),
  /** Mounted server-only reference. The process never accepts credential material from clients. */
  FCM_CREDENTIAL_FILE: z.string().min(1).max(1_024).optional(),
  FCM_TIMEOUT_MS: z.coerce.number().int().min(500).max(30_000).default(5_000),
  FCM_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(20).default(5),
  FCM_RETRY_BASE_MS: z.coerce.number().int().min(1_000).max(3_600_000).default(5_000),
  FCM_POLL_INTERVAL_MS: z.coerce.number().int().min(250).max(60_000).default(1_000),
  FCM_BATCH_SIZE: z.coerce.number().int().min(1).max(100).default(1),
  NOTIFICATION_ENDPOINT_ENCRYPTION_KEYS: z.string().optional(),
  NOTIFICATION_ENDPOINT_ACTIVE_KEY_ID: z.string().min(1).max(64).default('v1'),
  VIVA_API_URL: z.string().url().optional().or(z.literal('')),
  VIVA_API_KEY: z.string().optional(),
  /** Renewing Viva service-account auth for the Admin phone lookup; values stay server-only. */
  VIVA_SERVICE_TOKEN_URL: z.string().url().optional().or(z.literal('')),
  VIVA_SERVICE_CLIENT_ID: z.string().optional(),
  VIVA_SERVICE_USERNAME: z.string().optional(),
  VIVA_SERVICE_PASSWORD: z.string().optional(),
  VIVA_TIMEOUT_MS: z.coerce.number().int().positive().max(30_000).default(3000),
  VIVA_DIRECT_READ_ENABLED: booleanFromEnvironment,
  LOCAL_PADEL_WEB_PHOTO_SYNC_ENABLED: booleanFromEnvironment,
  VIVA_DIRECT_READ_SCOPE: z.enum(['STANDARD', 'LOCAL_PADEL_WEB']).default('STANDARD'),
  VIVA_AUTH_BASE_URL: z.string().url().default('https://kc.vivacrm.ru'),
  VIVA_END_USER_API_URL: z.string().url().default('https://api.vivacrm.ru/end-user/api'),
  VIVA_AUTH_REALM: z.string().min(1).default('clients'),
  VIVA_AUTH_CLIENT_ID: z.string().min(1).default('widget'),
  VIVA_AUTH_TENANT_KEY: z.string().min(1).default('iSkq6G'),
  VIVA_AUTH_CHANNEL: z.string().min(1).default('cascade'),
  VIVA_OAUTH_ENABLED: booleanFromEnvironment,
  VIVA_OAUTH_ALLOWED_PROVIDERS: z
    .string()
    .regex(/^(?:vkid|yandex)(?:,(?:vkid|yandex))*$/)
    .default('vkid,yandex'),
  VIVA_OAUTH_EXISTING_SUBJECT_BOOTSTRAP_ENABLED: booleanFromEnvironment,
  VIVA_OAUTH_SUBJECT_PROVISIONING_ENABLED: booleanFromEnvironment,
  VIVA_OAUTH_REDIRECT_URI: z.string().url().optional().or(z.literal('')),
  VIVA_OAUTH_SUCCESS_REDIRECT_URL: z.string().url().optional().or(z.literal('')),
  VIVA_OAUTH_SCOPES: z.string().min(1).default('openid'),
  YANDEX_OAUTH_ENABLED: booleanFromEnvironment,
  YANDEX_OAUTH_CLIENT_ID: z.string().min(1).optional(),
  YANDEX_OAUTH_CLIENT_SECRET: z.string().min(1).optional(),
  YANDEX_OAUTH_REDIRECT_URI: z.string().url().optional().or(z.literal('')),
  YANDEX_OAUTH_SCOPES: z.string().default('login:default_phone'),
  YANDEX_OAUTH_TIMEOUT_MS: z.coerce.number().int().positive().max(30_000).default(3000),
  YANDEX_OAUTH_SUBJECT_PROVISIONING_ENABLED: booleanFromEnvironment,
  VIVA_DELEGATION_ENCRYPTION_KEY: z.string().optional(),
  VIVA_DELEGATION_KEY_VERSION: z.string().min(1).default('v1'),
  /** Exact Viva subscription product the operator created for client residency. */
  VIVA_RESIDENCY_PRODUCT_ID: z.string().trim().uuid().or(z.literal('')).default(''),
  PUBLIC_OFFER_VERSION: z.string().min(1).default('pending'),
  PERSONAL_DATA_POLICY_VERSION: z.string().min(1).default('pending'),
  OTEL_SERVICE_NAMESPACE: z.string().default('phub'),
  OTEL_SERVICE_INSTANCE_ID: z.string().min(1).max(255).optional().or(z.literal('')),
  REALTIME_EXPECTED_REPLICAS: z.coerce.number().int().min(1).max(100).default(1),
  LOCAL_RUNTIME_CONTOUR_ATTESTATION: booleanFromEnvironment,
  OTEL_EXPORTER_OTLP_ENDPOINT: z.string().url().optional().or(z.literal('')),
  SENTRY_DSN: z.string().url().optional().or(z.literal('')),
});

export type AppConfig = z.infer<typeof environmentSchema>;
export type WorkerConfig = Omit<AppConfig, 'JWT_ACCESS_SECRET' | 'JWT_REFRESH_SECRET'>;

export interface ConfigRequirements {
  readonly profilePhotoStorage?: boolean;
  readonly realtimeReplicaMonitoring?: boolean;
}

export interface RuntimeContourAttestation {
  readonly database?: string;
  readonly redis?: string;
  readonly rabbitmq?: string;
}

/**
 * Normalized allowlist of tenant keys the ЦУП operators' delegation credential may act for. An empty
 * list means the credential can act for no tenant at all; the loader treats that as a
 * misconfiguration while the switch is on, so a typo can only fail closed.
 */
export function cupAdminDelegationTenantKeys(raw: string | undefined): readonly string[] {
  return Array.from(
    new Set(
      String(raw ?? '')
        .split(',')
        .map((part) => part.trim())
        .filter((part) => /^[a-z0-9][a-z0-9-]{1,62}$/.test(part)),
    ),
  );
}

export function runtimeContourTargetFingerprint(value: string): string {
  const url = new URL(value);
  if (url.search.length > 0 || url.hash.length > 0) {
    throw new Error('Runtime contour attestation requires query-free dependency URLs');
  }
  url.username = '';
  url.password = '';
  return createHash('sha256').update(url.toString()).digest('hex');
}

function materializeFileSecret(
  environment: NodeJS.ProcessEnv,
  valueName: string,
  fileName: string,
): string | undefined {
  const directValue = environment[valueName];
  if (directValue?.trim()) return directValue;
  const path = environment[fileName]?.trim();
  if (!path) return directValue;
  let value: string;
  try {
    value = readFileSync(path, 'utf8').trim();
  } catch {
    throw new Error(`${fileName} could not be read`);
  }
  if (!value) throw new Error(`${fileName} points to an empty secret`);
  return value;
}

export const DEFAULT_MONTHLY_SUBSCRIPTION_LAUNCH_ORIGIN = 'https://lk2.padlhub.su';
export const DEBUG_MONTHLY_SUBSCRIPTION_LAUNCH_ORIGIN = 'https://lk.nano.padlhub.su';

function normalizeMonthlySubscriptionLaunchOrigins(serialized: string): string {
  const normalized = new Set<string>();
  for (const candidate of serialized.split(',')) {
    const value = candidate.trim();
    if (!value) continue;
    let url: URL | undefined;
    try {
      url = new URL(value);
    } catch {
      url = undefined;
    }
    const hostname = url?.hostname ?? '';
    if (
      !url ||
      url.protocol !== 'https:' ||
      url.origin !== value ||
      url.port !== '' ||
      hostname.endsWith('.') ||
      value.includes('*') ||
      isIP(hostname.replace(/^\[|\]$/g, '')) !== 0 ||
      hostname === 'localhost' ||
      hostname.endsWith('.localhost') ||
      !hostname.includes('.')
    )
      throw new Error(
        'MONTHLY_SUBSCRIPTION_LAUNCH_ORIGINS must contain exact public HTTPS origins only',
      );
    normalized.add(value);
  }
  return [...normalized].join(',');
}

/** The exact origins allowed to consume a payment launch code; never empty. */
export function monthlySubscriptionLaunchOrigins(
  config: Pick<AppConfig, 'APP_ENV' | 'MONTHLY_SUBSCRIPTION_LAUNCH_ORIGINS'>,
): readonly string[] {
  const configured = config.MONTHLY_SUBSCRIPTION_LAUNCH_ORIGINS.split(',').filter(Boolean);
  if (configured.length) return configured;
  return config.APP_ENV === 'production'
    ? [DEFAULT_MONTHLY_SUBSCRIPTION_LAUNCH_ORIGIN]
    : [DEFAULT_MONTHLY_SUBSCRIPTION_LAUNCH_ORIGIN, DEBUG_MONTHLY_SUBSCRIPTION_LAUNCH_ORIGIN];
}

function normalizeWebPushAllowedOrigins(serialized: string): string {
  const normalized = new Set<string>();
  for (const candidate of serialized.split(',')) {
    const value = candidate.trim();
    if (!value) continue;
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      throw new Error('WEB_PUSH_ALLOWED_ENDPOINT_ORIGINS must contain valid HTTPS origins');
    }
    const hostname = url.hostname.toLowerCase();
    const addressCandidate =
      hostname.startsWith('[') && hostname.endsWith(']') ? hostname.slice(1, -1) : hostname;
    if (
      url.protocol !== 'https:' ||
      (url.port.length > 0 && url.port !== '443') ||
      url.username.length > 0 ||
      url.password.length > 0 ||
      url.pathname !== '/' ||
      url.search.length > 0 ||
      url.hash.length > 0 ||
      isIP(addressCandidate) !== 0 ||
      hostname.includes('*') ||
      hostname === 'localhost' ||
      hostname.endsWith('.localhost') ||
      hostname.endsWith('.local') ||
      hostname.endsWith('.internal')
    ) {
      throw new Error(
        'WEB_PUSH_ALLOWED_ENDPOINT_ORIGINS must contain public credential-free HTTPS origins on port 443 only',
      );
    }
    normalized.add(url.origin);
  }
  return [...normalized].join(',');
}

export function loadConfig(
  environment: NodeJS.ProcessEnv = process.env,
  requirements: ConfigRequirements = {},
): AppConfig {
  const resolvedEnvironment: NodeJS.ProcessEnv = {
    ...environment,
    WEB_PUSH_VAPID_PRIVATE_KEY: materializeFileSecret(
      environment,
      'WEB_PUSH_VAPID_PRIVATE_KEY',
      'WEB_PUSH_VAPID_PRIVATE_KEY_FILE',
    ),
    NOTIFICATION_ENDPOINT_ENCRYPTION_KEYS: materializeFileSecret(
      environment,
      'NOTIFICATION_ENDPOINT_ENCRYPTION_KEYS',
      'NOTIFICATION_ENDPOINT_ENCRYPTION_KEYS_FILE',
    ),
    SUPPORT_STATIONS_TOKEN: materializeFileSecret(
      environment,
      'SUPPORT_STATIONS_TOKEN',
      'SUPPORT_STATIONS_TOKEN_FILE',
    ),
    CUP_RATING_SERVICE_TOKEN: materializeFileSecret(
      environment,
      'CUP_RATING_SERVICE_TOKEN',
      'CUP_RATING_SERVICE_TOKEN_FILE',
    ),
    LK1_RESULT_BRIDGE_TOKEN: materializeFileSecret(
      environment,
      'LK1_RESULT_BRIDGE_TOKEN',
      'LK1_RESULT_BRIDGE_TOKEN_FILE',
    ),
    CUP_PLAYER_LEVEL_PROJECTION_TOKEN: materializeFileSecret(
      environment,
      'CUP_PLAYER_LEVEL_PROJECTION_TOKEN',
      'CUP_PLAYER_LEVEL_PROJECTION_TOKEN_FILE',
    ),
    PARTICIPATION_COMMAND_TOKEN: materializeFileSecret(
      environment,
      'PARTICIPATION_COMMAND_TOKEN',
      'PARTICIPATION_COMMAND_TOKEN_FILE',
    ),
    LEGACY_GAME_COMMAND_BRIDGE_TOKEN: materializeFileSecret(
      environment,
      'LEGACY_GAME_COMMAND_BRIDGE_TOKEN',
      'LEGACY_GAME_COMMAND_BRIDGE_TOKEN_FILE',
    ),
    LEGACY_GAME_IDENTITY_VERIFY_TOKEN: materializeFileSecret(
      environment,
      'LEGACY_GAME_IDENTITY_VERIFY_TOKEN',
      'LEGACY_GAME_IDENTITY_VERIFY_TOKEN_FILE',
    ),
    SUBSCRIPTION_RUNTIME_INTEGRATION_TOKEN: materializeFileSecret(
      environment,
      'SUBSCRIPTION_RUNTIME_INTEGRATION_TOKEN',
      'SUBSCRIPTION_RUNTIME_INTEGRATION_TOKEN_FILE',
    ),
    SUBSCRIPTION_RUNTIME_DELEGATION_PRIVATE_KEYS: materializeFileSecret(
      environment,
      'SUBSCRIPTION_RUNTIME_DELEGATION_PRIVATE_KEYS',
      'SUBSCRIPTION_RUNTIME_DELEGATION_PRIVATE_KEYS_FILE',
    ),
  };
  const parsed = environmentSchema.safeParse(resolvedEnvironment);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid application configuration: ${issues}`);
  }
  if (parsed.data.DATABASE_POOL_WARM_CONNECTIONS > parsed.data.DATABASE_POOL_MAX) {
    throw new Error('DATABASE_POOL_WARM_CONNECTIONS must not exceed DATABASE_POOL_MAX');
  }
  if (
    parsed.data.REALTIME_DATABASE_POOL_WARM_CONNECTIONS > parsed.data.REALTIME_DATABASE_POOL_MAX
  ) {
    throw new Error(
      'REALTIME_DATABASE_POOL_WARM_CONNECTIONS must not exceed REALTIME_DATABASE_POOL_MAX',
    );
  }
  if (parsed.data.CUP_ADMIN_DELEGATION_ENABLED) {
    // Fail closed at boot: a half-configured delegation switch must never start an API that
    // silently answers 401 to the only operator console, or accepts an unscoped credential.
    if (!parsed.data.CUP_ADMIN_DELEGATION_TOKEN?.trim()) {
      throw new Error('CUP_ADMIN_DELEGATION_ENABLED requires CUP_ADMIN_DELEGATION_TOKEN');
    }
    if (
      parsed.data.CUP_GIFT_CATALOG_DELEGATION_TOKEN ===
      parsed.data.CUP_ADMIN_DELEGATION_TOKEN?.trim()
    ) {
      throw new Error(
        'CUP_GIFT_CATALOG_DELEGATION_TOKEN must differ from CUP_ADMIN_DELEGATION_TOKEN',
      );
    }
    if (!parsed.data.CUP_ADMIN_DELEGATION_ACTOR_ID) {
      throw new Error('CUP_ADMIN_DELEGATION_ENABLED requires CUP_ADMIN_DELEGATION_ACTOR_ID');
    }
    const delegationTenantKeys = cupAdminDelegationTenantKeys(
      parsed.data.CUP_ADMIN_DELEGATION_TENANT_KEYS,
    );
    if (delegationTenantKeys.length === 0) {
      throw new Error('CUP_ADMIN_DELEGATION_ENABLED requires CUP_ADMIN_DELEGATION_TENANT_KEYS');
    }
    if (delegationTenantKeys.length > 1) {
      // One actor id cannot exist in two tenants (`identity.users` is tenant-scoped and every audited
      // write carries the composite FK), so a multi-tenant credential could only fail at write time.
      throw new Error(
        'CUP_ADMIN_DELEGATION_ENABLED supports exactly one CUP_ADMIN_DELEGATION_TENANT_KEYS entry',
      );
    }
  }

  if (
    requirements.realtimeReplicaMonitoring &&
    (parsed.data.APP_ENV === 'staging' || parsed.data.APP_ENV === 'production') &&
    !environment.REALTIME_EXPECTED_REPLICAS?.trim()
  ) {
    throw new Error('REALTIME_EXPECTED_REPLICAS must be explicit for deployed realtime');
  }
  if (parsed.data.LOCAL_RUNTIME_CONTOUR_ATTESTATION) {
    if (parsed.data.APP_ENV !== 'local' && parsed.data.APP_ENV !== 'ci') {
      throw new Error('LOCAL_RUNTIME_CONTOUR_ATTESTATION is allowed only in local or ci');
    }
    for (const target of [
      parsed.data.DATABASE_URL,
      parsed.data.REDIS_URL,
      parsed.data.RABBITMQ_URL,
    ]) {
      runtimeContourTargetFingerprint(target);
    }
  }

  const webPushAllowedEndpointOrigins = normalizeWebPushAllowedOrigins(
    parsed.data.WEB_PUSH_ALLOWED_ENDPOINT_ORIGINS,
  );
  const monthlySubscriptionLaunchOriginList = normalizeMonthlySubscriptionLaunchOrigins(
    parsed.data.MONTHLY_SUBSCRIPTION_LAUNCH_ORIGINS,
  );

  if (
    parsed.data.GAMES_TEST_COURTS_ENABLED &&
    (parsed.data.APP_ENV !== 'staging' || !parsed.data.GAMES_COMMANDS_ENABLED)
  ) {
    throw new Error('GAMES_TEST_COURTS_ENABLED requires staging and GAMES_COMMANDS_ENABLED=true');
  }
  if (parsed.data.GAME_COMMERCIAL_CREATE_ENABLED) {
    if (!parsed.data.GAMES_READ_ENABLED || !parsed.data.GAMES_COMMANDS_ENABLED) {
      throw new Error(
        'GAME_COMMERCIAL_CREATE_ENABLED requires GAMES_READ_ENABLED and GAMES_COMMANDS_ENABLED',
      );
    }
  }
  if (parsed.data.GAME_COMMERCIAL_CREATE_OWNER_TRANSPORT === 'BOOKED_OPERATION') {
    if (!parsed.data.GAME_COMMERCIAL_CREATE_ENABLED) {
      throw new Error(
        'GAME_COMMERCIAL_CREATE_OWNER_TRANSPORT=BOOKED_OPERATION requires GAME_COMMERCIAL_CREATE_ENABLED=true',
      );
    }
    if (!parsed.data.GAME_COMMERCIAL_CREATE_OWNER_BASE_URL) {
      throw new Error(
        'GAME_COMMERCIAL_CREATE_OWNER_TRANSPORT=BOOKED_OPERATION requires GAME_COMMERCIAL_CREATE_OWNER_BASE_URL',
      );
    }
    // The LK1 reserve/confirm/release receiver for CREATE is not implemented yet. The managed
    // contour is WARN-only (advisory owner); a real owner transport needs its own approval.
    throw new Error(
      'GAME_COMMERCIAL_CREATE_OWNER_TRANSPORT=BOOKED_OPERATION is not available before the LK1 reserve/confirm approval',
    );
  }
  if (parsed.data.GAMES_COMMANDS_ENABLED && !parsed.data.GAMES_READ_ENABLED) {
    throw new Error('GAMES_COMMANDS_ENABLED requires GAMES_READ_ENABLED=true');
  }
  if (parsed.data.SUBSCRIPTION_RUNTIME_WARN_MODE === 'WARN') {
    if (parsed.data.APP_ENV !== 'local' && parsed.data.APP_ENV !== 'staging') {
      throw new Error('SUBSCRIPTION_RUNTIME_WARN_MODE=WARN is allowed only in local or staging');
    }
    if (
      !parsed.data.SUBSCRIPTION_RUNTIME_BASE_URL ||
      !parsed.data.SUBSCRIPTION_RUNTIME_INTEGRATION_TOKEN ||
      !parsed.data.SUBSCRIPTION_RUNTIME_DELEGATION_PRIVATE_KEYS ||
      !parsed.data.SUBSCRIPTION_RUNTIME_DELEGATION_ACTIVE_KEY_ID ||
      !parsed.data.SUBSCRIPTION_RUNTIME_DELEGATION_ISSUER ||
      !parsed.data.SUBSCRIPTION_RUNTIME_DELEGATION_AUDIENCE
    ) {
      throw new Error(
        'SUBSCRIPTION_RUNTIME_WARN_MODE=WARN requires complete boundary configuration',
      );
    }
    let privateKeys: Record<string, unknown>;
    try {
      const candidate: unknown = JSON.parse(
        parsed.data.SUBSCRIPTION_RUNTIME_DELEGATION_PRIVATE_KEYS,
      );
      if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate))
        throw new Error();
      privateKeys = candidate as Record<string, unknown>;
    } catch {
      throw new Error('SUBSCRIPTION_RUNTIME_DELEGATION_PRIVATE_KEYS must be a JSON object');
    }
    const activePrivateKey = privateKeys[parsed.data.SUBSCRIPTION_RUNTIME_DELEGATION_ACTIVE_KEY_ID];
    if (
      typeof activePrivateKey !== 'string' ||
      !activePrivateKey.startsWith(pkcs8PrivateKeyHeader)
    ) {
      throw new Error(
        'SUBSCRIPTION_RUNTIME_DELEGATION_ACTIVE_KEY_ID must select a PKCS8 private key',
      );
    }
  }
  if (parsed.data.GAME_COMMERCIAL_CREATE_OWNER_TRANSPORT === 'QUARTER_OWNER') {
    if (
      !parsed.data.GAME_COMMERCIAL_CREATE_ENABLED ||
      !parsed.data.GAME_COMMERCIAL_CREATE_OWNER_BASE_URL ||
      !parsed.data.VIVA_OAUTH_ENABLED ||
      parsed.data.VIVA_AUTH_TENANT_KEY !== 'iSkq6G' ||
      !['sandbox', 'production'].includes(parsed.data.VIVA_MODE) ||
      !parsed.data.SUBSCRIPTION_RUNTIME_DELEGATION_PRIVATE_KEYS ||
      !parsed.data.SUBSCRIPTION_RUNTIME_DELEGATION_ACTIVE_KEY_ID ||
      !parsed.data.SUBSCRIPTION_RUNTIME_DELEGATION_ISSUER ||
      !parsed.data.SUBSCRIPTION_RUNTIME_DELEGATION_AUDIENCE
    )
      throw new Error(
        'GAME_COMMERCIAL_CREATE_OWNER_TRANSPORT=QUARTER_OWNER requires complete owner and actor signing configuration',
      );
    const owner = new URL(parsed.data.GAME_COMMERCIAL_CREATE_OWNER_BASE_URL);
    if (
      owner.username ||
      owner.password ||
      owner.search ||
      owner.hash ||
      owner.pathname !== '/' ||
      (parsed.data.APP_ENV === 'production'
        ? owner.href !== 'https://padlhub.su/'
        : owner.protocol !== 'https:' &&
          !(
            owner.protocol === 'http:' &&
            ['localhost', '127.0.0.1', '[::1]'].includes(owner.hostname)
          ))
    )
      throw new Error('GAME_QUARTER_CREATE_OWNER_URL_INVALID');
    let keys: Record<string, unknown>;
    try {
      const raw: unknown = JSON.parse(parsed.data.SUBSCRIPTION_RUNTIME_DELEGATION_PRIVATE_KEYS);
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error();
      keys = raw as Record<string, unknown>;
    } catch {
      throw new Error('SUBSCRIPTION_RUNTIME_DELEGATION_PRIVATE_KEYS must be a JSON object');
    }
    const key = keys[parsed.data.SUBSCRIPTION_RUNTIME_DELEGATION_ACTIVE_KEY_ID];
    if (typeof key !== 'string' || !key.startsWith(pkcs8PrivateKeyHeader))
      throw new Error(
        'SUBSCRIPTION_RUNTIME_DELEGATION_ACTIVE_KEY_ID must select a PKCS8 private key',
      );
  }
  if (parsed.data.MONTHLY_SUBSCRIPTION_PURCHASE_ENABLED) {
    if (
      !parsed.data.MONTHLY_SUBSCRIPTION_OWNER_BASE_URL ||
      !parsed.data.VIVA_OAUTH_ENABLED ||
      parsed.data.VIVA_AUTH_TENANT_KEY !== 'iSkq6G' ||
      !['sandbox', 'production'].includes(parsed.data.VIVA_MODE) ||
      !parsed.data.SUBSCRIPTION_RUNTIME_DELEGATION_PRIVATE_KEYS ||
      !parsed.data.SUBSCRIPTION_RUNTIME_DELEGATION_ACTIVE_KEY_ID ||
      !parsed.data.SUBSCRIPTION_RUNTIME_DELEGATION_ISSUER ||
      !parsed.data.SUBSCRIPTION_RUNTIME_DELEGATION_AUDIENCE
    )
      throw new Error(
        'MONTHLY_SUBSCRIPTION_PURCHASE_ENABLED requires complete owner and actor signing configuration',
      );
    const owner = new URL(parsed.data.MONTHLY_SUBSCRIPTION_OWNER_BASE_URL);
    if (
      owner.username ||
      owner.password ||
      owner.search ||
      owner.hash ||
      owner.pathname !== '/' ||
      (parsed.data.APP_ENV === 'production'
        ? owner.href !== 'https://padlhub.su/'
        : owner.protocol !== 'https:' &&
          !(
            owner.protocol === 'http:' &&
            ['localhost', '127.0.0.1', '[::1]'].includes(owner.hostname)
          ))
    )
      throw new Error('MONTHLY_SUBSCRIPTION_OWNER_URL_INVALID');
    let keys: Record<string, unknown>;
    try {
      const raw: unknown = JSON.parse(parsed.data.SUBSCRIPTION_RUNTIME_DELEGATION_PRIVATE_KEYS);
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error();
      keys = raw as Record<string, unknown>;
    } catch {
      throw new Error('SUBSCRIPTION_RUNTIME_DELEGATION_PRIVATE_KEYS must be a JSON object');
    }
    const key = keys[parsed.data.SUBSCRIPTION_RUNTIME_DELEGATION_ACTIVE_KEY_ID];
    if (typeof key !== 'string' || !key.startsWith(pkcs8PrivateKeyHeader))
      throw new Error(
        'SUBSCRIPTION_RUNTIME_DELEGATION_ACTIVE_KEY_ID must select a PKCS8 private key',
      );
  }
  if (parsed.data.TRAINING_REGISTRATION_ENABLED) {
    if (
      !parsed.data.GAME_COMMERCIAL_JOIN_OWNER_BASE_URL ||
      !parsed.data.VIVA_OAUTH_ENABLED ||
      parsed.data.VIVA_AUTH_TENANT_KEY !== 'iSkq6G' ||
      !['sandbox', 'production'].includes(parsed.data.VIVA_MODE) ||
      !parsed.data.SUBSCRIPTION_RUNTIME_DELEGATION_PRIVATE_KEYS ||
      !parsed.data.SUBSCRIPTION_RUNTIME_DELEGATION_ACTIVE_KEY_ID ||
      !parsed.data.SUBSCRIPTION_RUNTIME_DELEGATION_ISSUER ||
      !parsed.data.SUBSCRIPTION_RUNTIME_DELEGATION_AUDIENCE
    )
      throw new Error(
        'TRAINING_REGISTRATION_ENABLED requires complete owner and actor signing configuration',
      );
    const owner = new URL(parsed.data.GAME_COMMERCIAL_JOIN_OWNER_BASE_URL);
    if (
      owner.username ||
      owner.password ||
      owner.search ||
      owner.hash ||
      owner.pathname !== '/' ||
      (parsed.data.APP_ENV === 'production'
        ? owner.href !== 'https://padlhub.su/'
        : owner.protocol !== 'https:' &&
          !(
            owner.protocol === 'http:' &&
            ['localhost', '127.0.0.1', '[::1]'].includes(owner.hostname)
          ))
    )
      throw new Error('TRAINING_REGISTRATION_OWNER_URL_INVALID');
    let keys: Record<string, unknown>;
    try {
      const raw: unknown = JSON.parse(parsed.data.SUBSCRIPTION_RUNTIME_DELEGATION_PRIVATE_KEYS);
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error();
      keys = raw as Record<string, unknown>;
    } catch {
      throw new Error('SUBSCRIPTION_RUNTIME_DELEGATION_PRIVATE_KEYS must be a JSON object');
    }
    const key = keys[parsed.data.SUBSCRIPTION_RUNTIME_DELEGATION_ACTIVE_KEY_ID];
    if (typeof key !== 'string' || !key.startsWith(pkcs8PrivateKeyHeader))
      throw new Error(
        'SUBSCRIPTION_RUNTIME_DELEGATION_ACTIVE_KEY_ID must select a PKCS8 private key',
      );
  }
  if (parsed.data.SUBSCRIPTION_POLICY_REGISTRY_ENABLED) {
    if (
      !parsed.data.SUBSCRIPTION_POLICY_REGISTRY_BASE_URL ||
      !parsed.data.SUBSCRIPTION_POLICY_REGISTRY_INTEGRATION_TOKEN
    ) {
      throw new Error(
        'SUBSCRIPTION_POLICY_REGISTRY_ENABLED requires base URL and integration token',
      );
    }
  }
  if (parsed.data.LEGACY_GAME_COMMAND_BRIDGE_ENABLED) {
    if (!parsed.data.GAMES_COMMANDS_ENABLED || !parsed.data.GAMES_READ_ENABLED) {
      throw new Error(
        'LEGACY_GAME_COMMAND_BRIDGE_ENABLED requires GAMES_COMMANDS_ENABLED and GAMES_READ_ENABLED',
      );
    }
    if (
      !parsed.data.LEGACY_GAME_COMMAND_BRIDGE_TOKEN ||
      !parsed.data.LEGACY_GAME_IDENTITY_VERIFY_URL ||
      !parsed.data.LEGACY_GAME_IDENTITY_VERIFY_TOKEN
    ) {
      throw new Error(
        'LEGACY_GAME_COMMAND_BRIDGE_ENABLED requires bridge and identity-verifier configuration',
      );
    }
  }
  if (
    parsed.data.TOURNAMENT_CHAT_ENABLED &&
    (!parsed.data.TOURNAMENT_CHAT_OWNER_BASE_URL ||
      !parsed.data.TOURNAMENT_CHAT_TENANT_ID ||
      !parsed.data.TOURNAMENT_CHAT_TENANT_KEY ||
      !parsed.data.TOURNAMENT_CHAT_ACTOR_ISSUER ||
      !parsed.data.TOURNAMENT_CHAT_ACTOR_KEY_ID ||
      !parsed.data.TOURNAMENT_CHAT_ACTOR_PRIVATE_KEY_FILE)
  )
    throw new Error(
      'TOURNAMENT_CHAT_ENABLED requires dedicated owner and actor signing configuration',
    );
  if (
    parsed.data.TOURNAMENT_LOCAL_COMMANDS_ENABLED &&
    (!parsed.data.LEGACY_GAME_IDENTITY_VERIFY_URL ||
      !parsed.data.LEGACY_GAME_IDENTITY_VERIFY_TOKEN ||
      !parsed.data.GAMES_READ_ENABLED ||
      !parsed.data.VIVA_OAUTH_ENABLED)
  )
    throw new Error(
      'TOURNAMENT_LOCAL_COMMANDS_ENABLED requires discovery and trusted actor identity',
    );
  const approvals = parsed.data.LK1_DISCOVERY_NODE_RED_APPROVALS;
  const stations = parsed.data.LK1_DISCOVERY_STATIONS;
  if (
    approvals &&
    (parsed.data.LK1_DISCOVERY_MONGO_URI ||
      parsed.data.LK1_DISCOVERY_SOURCE_TENANT ||
      parsed.data.LK1_DISCOVERY_TARGET_TENANT !== 'local-padel' ||
      !stations ||
      (Array.isArray(approvals) ? approvals : approvals.studios).some(
        (row) =>
          !Object.hasOwn(stations, row.studioId) ||
          stations[row.studioId]?.stationId === row.studioId.toLowerCase(),
      ))
  ) {
    throw new Error(
      'Node-RED discovery requires only local-padel and a complete station map without Mongo settings',
    );
  }
  if (
    parsed.data.LK1_DISCOVERY_ENABLED &&
    (!parsed.data.GAMES_READ_ENABLED ||
      !stations ||
      !parsed.data.LK1_DISCOVERY_TARGET_TENANT ||
      (!approvals &&
        (!parsed.data.LK1_DISCOVERY_MONGO_URI || !parsed.data.LK1_DISCOVERY_SOURCE_TENANT)))
  ) {
    throw new Error(
      'LK1 discovery requires one approved source, target tenant, station map and GAMES_READ_ENABLED',
    );
  }
  if (
    parsed.data.GAMES_RESULTS_WRITE_MODE === 'local_primary' &&
    !parsed.data.GAMES_COMMANDS_ENABLED
  ) {
    throw new Error('GAMES_RESULTS_WRITE_MODE=local_primary requires GAMES_COMMANDS_ENABLED=true');
  }
  if (
    parsed.data.CUP_RATING_CONSUMER_ENABLED &&
    (!parsed.data.CUP_RATING_API_URL || !parsed.data.CUP_RATING_SERVICE_TOKEN)
  ) {
    throw new Error(
      'CUP_RATING_CONSUMER_ENABLED requires CUP_RATING_API_URL and CUP_RATING_SERVICE_TOKEN',
    );
  }
  if (
    parsed.data.LK1_RESULT_BRIDGE_ENABLED &&
    (!parsed.data.LK1_RESULT_BRIDGE_URL || !parsed.data.LK1_RESULT_BRIDGE_TOKEN)
  ) {
    throw new Error(
      'LK1_RESULT_BRIDGE_ENABLED requires LK1_RESULT_BRIDGE_URL and LK1_RESULT_BRIDGE_TOKEN',
    );
  }
  if (
    parsed.data.CUP_PLAYER_LEVEL_PROJECTION_ENABLED &&
    (!parsed.data.CUP_PLAYER_LEVEL_PROJECTION_TOKEN ||
      !parsed.data.CUP_PLAYER_LEVEL_PROJECTION_TENANT_KEY)
  ) {
    throw new Error(
      'CUP_PLAYER_LEVEL_PROJECTION_ENABLED requires CUP_PLAYER_LEVEL_PROJECTION_TOKEN and CUP_PLAYER_LEVEL_PROJECTION_TENANT_KEY',
    );
  }
  if (parsed.data.PARTICIPATION_COMMANDS_ENABLED) {
    if (
      !parsed.data.PARTICIPATION_COMMAND_TOKEN ||
      !parsed.data.PARTICIPATION_COMMAND_TENANT_KEY ||
      !parsed.data.PARTICIPATION_COMMAND_PRINCIPAL_KEY
    ) {
      throw new Error(
        'PARTICIPATION_COMMANDS_ENABLED requires token, tenant key, and principal key',
      );
    }
  }
  if (parsed.data.ACTIVITY_HISTORY_SYNC_ENABLED && !parsed.data.ACTIVITY_HISTORY_ENABLED) {
    throw new Error('ACTIVITY_HISTORY_SYNC_ENABLED requires ACTIVITY_HISTORY_ENABLED=true');
  }
  if (
    parsed.data.ACTIVITY_HISTORY_SYNC_ENABLED &&
    (!parsed.data.VIVA_OAUTH_ENABLED ||
      parsed.data.VIVA_MODE === 'mock' ||
      parsed.data.VIVA_MODE === 'disabled')
  ) {
    throw new Error(
      'ACTIVITY_HISTORY_SYNC_ENABLED requires Viva OAuth and VIVA_MODE=sandbox or production',
    );
  }
  if (
    parsed.data.ACTIVITY_HISTORY_ADMIN_SYNC_ENABLED &&
    (!parsed.data.ACTIVITY_HISTORY_SYNC_ENABLED ||
      !parsed.data.VIVA_API_URL ||
      parsed.data.VIVA_AUTH_TENANT_KEY !== 'iSkq6G' ||
      !(
        parsed.data.VIVA_API_KEY ||
        (parsed.data.VIVA_SERVICE_TOKEN_URL &&
          parsed.data.VIVA_SERVICE_CLIENT_ID &&
          parsed.data.VIVA_SERVICE_USERNAME &&
          parsed.data.VIVA_SERVICE_PASSWORD)
      ))
  )
    throw new Error(
      'ACTIVITY_HISTORY_ADMIN_SYNC_ENABLED requires history sync and bound Viva Admin credentials',
    );
  if (
    parsed.data.VIVA_PROFILE_RECOVERY_ENABLED &&
    ((parsed.data.APP_ENV === 'production' && parsed.data.VIVA_MODE !== 'production') ||
      parsed.data.VIVA_TIMEOUT_MS > 5000 ||
      !parsed.data.ACTIVITY_HISTORY_ADMIN_SYNC_ENABLED ||
      !parsed.data.VIVA_PROFILE_PHONE_LINK_ENABLED ||
      !parsed.data.ACTIVITY_HISTORY_GAME_BACKFILL_ENABLED ||
      parsed.data.LEGACY_GAMES_ROSTER_SYNC_TENANT_KEY !== 'local-padel' ||
      (parsed.data.LEGACY_GAMES_ROSTER_SYNC_SOURCE === 'public' &&
        parsed.data.LEGACY_GAMES_PUBLIC_BASE_URL !== 'https://padlhub.su') ||
      (parsed.data.VIVA_MODE === 'production' &&
        parsed.data.VIVA_API_URL !== 'https://api.vivacrm.ru'))
  )
    throw new Error(
      'VIVA_PROFILE_RECOVERY_ENABLED requires bound Viva Admin, verified phone linking and LK1 history',
    );
  if (
    parsed.data.ACTIVITY_HISTORY_LK1_RESULTS_ENABLED &&
    !parsed.data.ACTIVITY_HISTORY_SYNC_ENABLED
  ) {
    throw new Error('ACTIVITY_HISTORY_LK1_RESULTS_ENABLED requires history sync');
  }
  if (parsed.data.ACTIVITY_HISTORY_GAME_BACKFILL_ENABLED) {
    if (!parsed.data.ACTIVITY_HISTORY_SYNC_ENABLED) {
      throw new Error(
        'ACTIVITY_HISTORY_GAME_BACKFILL_ENABLED requires ACTIVITY_HISTORY_SYNC_ENABLED=true',
      );
    }
    if (!parsed.data.GAMES_READ_ENABLED) {
      throw new Error('ACTIVITY_HISTORY_GAME_BACKFILL_ENABLED requires GAMES_READ_ENABLED=true');
    }
    if (
      parsed.data.APP_ENV === 'local' &&
      parsed.data.LEGACY_GAMES_ROSTER_SYNC_SOURCE !== 'public'
    ) {
      throw new Error('Local activity history game backfill requires the public CUP source');
    }
    if (
      parsed.data.APP_ENV === 'staging' &&
      parsed.data.LEGACY_GAMES_ROSTER_SYNC_SOURCE !== 'mongo'
    ) {
      throw new Error('Staging activity history game backfill requires the CUP Mongo mirror');
    }
    if (
      parsed.data.LEGACY_GAMES_ROSTER_SYNC_SOURCE === 'mongo' &&
      !parsed.data.LEGACY_GAMES_MONGODB_URI
    ) {
      throw new Error('ACTIVITY_HISTORY_GAME_BACKFILL_ENABLED requires LEGACY_GAMES_MONGODB_URI');
    }
    if (!parsed.data.LEGACY_GAMES_ROSTER_SYNC_TENANT_KEY) {
      throw new Error(
        'ACTIVITY_HISTORY_GAME_BACKFILL_ENABLED requires LEGACY_GAMES_ROSTER_SYNC_TENANT_KEY',
      );
    }
  }
  if (parsed.data.LEGACY_GAMES_ROSTER_SYNC_ENABLED) {
    if (!parsed.data.GAMES_READ_ENABLED) {
      throw new Error('LEGACY_GAMES_ROSTER_SYNC_ENABLED requires GAMES_READ_ENABLED=true');
    }
    if (
      parsed.data.APP_ENV === 'local' &&
      parsed.data.LEGACY_GAMES_ROSTER_SYNC_SOURCE !== 'public'
    ) {
      throw new Error('Local legacy roster sync requires the public anonymized source');
    }
    if (
      parsed.data.APP_ENV === 'staging' &&
      parsed.data.LEGACY_GAMES_ROSTER_SYNC_SOURCE === 'public' &&
      parsed.data.GAMES_COMMANDS_ENABLED
    ) {
      throw new Error('Staging public legacy roster sync requires GAMES_COMMANDS_ENABLED=false');
    }
    if (
      parsed.data.LEGACY_GAMES_ROSTER_SYNC_SOURCE === 'mongo' &&
      !parsed.data.LEGACY_GAMES_MONGODB_URI
    ) {
      throw new Error('LEGACY_GAMES_ROSTER_SYNC_ENABLED requires LEGACY_GAMES_MONGODB_URI');
    }
    if (!parsed.data.LEGACY_GAMES_ROSTER_SYNC_TENANT_KEY) {
      throw new Error(
        'LEGACY_GAMES_ROSTER_SYNC_ENABLED requires LEGACY_GAMES_ROSTER_SYNC_TENANT_KEY',
      );
    }
  }
  if (parsed.data.LEGACY_GAME_REMINDERS_SOURCE_ENABLED) {
    if (!parsed.data.NOTIFICATION_SCENARIOS_ENABLED) {
      throw new Error('LEGACY_GAME_REMINDERS_SOURCE_ENABLED requires notification scenarios');
    }
    if (
      !parsed.data.LEGACY_GAME_REMINDERS_MONGODB_URI ||
      !parsed.data.LEGACY_GAME_REMINDERS_TENANT_KEY
    ) {
      throw new Error(
        'LEGACY_GAME_REMINDERS_SOURCE_ENABLED requires dedicated Mongo URI and tenant key',
      );
    }
  }
  if (parsed.data.HOME_VIVA_LEGACY_GAME_BRIDGE_ENABLED) {
    if (!parsed.data.HOME_VIVA_SYNC_ENABLED) {
      throw new Error('HOME_VIVA_LEGACY_GAME_BRIDGE_ENABLED requires HOME_VIVA_SYNC_ENABLED=true');
    }
    if (!parsed.data.GAMES_READ_ENABLED) {
      throw new Error('HOME_VIVA_LEGACY_GAME_BRIDGE_ENABLED requires GAMES_READ_ENABLED=true');
    }
    if (
      parsed.data.APP_ENV === 'local' &&
      parsed.data.LEGACY_GAMES_ROSTER_SYNC_SOURCE !== 'public'
    ) {
      throw new Error('Local Viva Home Game bridge requires the public anonymized source');
    }
    if (
      parsed.data.APP_ENV === 'staging' &&
      parsed.data.LEGACY_GAMES_ROSTER_SYNC_SOURCE === 'public' &&
      parsed.data.GAMES_COMMANDS_ENABLED
    ) {
      throw new Error('Staging public Viva Home Game bridge requires GAMES_COMMANDS_ENABLED=false');
    }
    if (
      parsed.data.LEGACY_GAMES_ROSTER_SYNC_SOURCE === 'mongo' &&
      !parsed.data.LEGACY_GAMES_MONGODB_URI
    ) {
      throw new Error('HOME_VIVA_LEGACY_GAME_BRIDGE_ENABLED requires LEGACY_GAMES_MONGODB_URI');
    }
    if (!parsed.data.LEGACY_GAMES_ROSTER_SYNC_TENANT_KEY) {
      throw new Error(
        'HOME_VIVA_LEGACY_GAME_BRIDGE_ENABLED requires LEGACY_GAMES_ROSTER_SYNC_TENANT_KEY',
      );
    }
  }
  if (
    parsed.data.OUTBOX_PUBLISH_MODE === 'leased' &&
    parsed.data.OUTBOX_CLAIM_TTL_MS - parsed.data.OUTBOX_CONFIRM_TIMEOUT_MS < 5_000
  ) {
    throw new Error('OUTBOX_CLAIM_TTL_MS must exceed OUTBOX_CONFIRM_TIMEOUT_MS by at least 5000ms');
  }
  if (
    parsed.data.BOOKING_REMINDER_SCHEDULER_ENABLED &&
    (parsed.data.APP_ENV === 'staging' || parsed.data.APP_ENV === 'production') &&
    (!environment.BOOKING_REMINDER_HOURS_24_MAX_LATENESS_MS?.trim() ||
      !environment.BOOKING_REMINDER_HOURS_2_MAX_LATENESS_MS?.trim())
  ) {
    throw new Error(
      'Deployed booking reminder scheduler requires explicit max lateness for HOURS_24 and HOURS_2',
    );
  }
  if (
    parsed.data.BOOKING_REMINDER_CLAIM_TTL_MS - parsed.data.BOOKING_REMINDER_DATABASE_TIMEOUT_MS <
    5_000
  ) {
    throw new Error(
      'BOOKING_REMINDER_CLAIM_TTL_MS must exceed BOOKING_REMINDER_DATABASE_TIMEOUT_MS by at least 5000ms',
    );
  }
  if (parsed.data.APP_ENV === 'production' && parsed.data.VIVA_MODE === 'mock') {
    throw new Error('VIVA_MODE=mock is forbidden in production');
  }
  if (parsed.data.AUTH_DEV_EXTRA_PHONES_E164.length > 0) {
    if (parsed.data.VIVA_MODE !== 'mock') {
      throw new Error('AUTH_DEV_EXTRA_PHONES_E164 requires VIVA_MODE=mock');
    }
    const phones = [parsed.data.AUTH_DEV_PHONE_E164, ...parsed.data.AUTH_DEV_EXTRA_PHONES_E164];
    if (new Set(phones).size !== phones.length) {
      throw new Error('AUTH_DEV_EXTRA_PHONES_E164 must not repeat AUTH_DEV_PHONE_E164 or itself');
    }
  }
  if (parsed.data.APP_ENV === 'production' && !parsed.data.AUTH_COOKIE_SECURE) {
    throw new Error('AUTH_COOKIE_SECURE=true is required in production');
  }
  if (parsed.data.APP_ENV === 'production' && !parsed.data.TRUSTED_PROXY_CIDRS.trim()) {
    throw new Error('TRUSTED_PROXY_CIDRS is required in production');
  }
  if (
    parsed.data.LOCAL_PADEL_WEB_PHOTO_SYNC_ENABLED &&
    (parsed.data.VIVA_DIRECT_READ_SCOPE !== 'LOCAL_PADEL_WEB' ||
      !parsed.data.VIVA_DIRECT_READ_ENABLED ||
      !parsed.data.PROFILE_PHOTO_CLIENT_SYNC_ENABLED)
  ) {
    throw new Error(
      'LOCAL_PADEL_WEB_PHOTO_SYNC_ENABLED requires scoped Web reads and profile photo sync',
    );
  }
  if (
    parsed.data.VIVA_DIRECT_READ_SCOPE === 'LOCAL_PADEL_WEB' &&
    (parsed.data.CUP_IDENTITY_PROFILE_LINK_ENABLED ||
      parsed.data.CUP_IDENTITY_CLIENT_PHONE_SYNC_ENABLED)
  ) {
    throw new Error('LOCAL_PADEL_WEB requires both CUP phone link and sync to remain disabled');
  }
  if (
    parsed.data.CUP_IDENTITY_PROFILE_LINK_ENABLED &&
    (!parsed.data.VIVA_OAUTH_ENABLED ||
      parsed.data.VIVA_MODE === 'mock' ||
      parsed.data.VIVA_MODE === 'disabled')
  ) {
    throw new Error(
      'CUP_IDENTITY_PROFILE_LINK_ENABLED requires Viva OAuth and VIVA_MODE=sandbox or production',
    );
  }
  if (
    parsed.data.CUP_IDENTITY_CLIENT_PHONE_SYNC_ENABLED &&
    (!parsed.data.VIVA_OAUTH_ENABLED ||
      parsed.data.VIVA_MODE === 'mock' ||
      parsed.data.VIVA_MODE === 'disabled')
  ) {
    throw new Error(
      'CUP_IDENTITY_CLIENT_PHONE_SYNC_ENABLED requires Viva OAuth and VIVA_MODE=sandbox or production',
    );
  }
  if (
    (parsed.data.AUTH_PHONE_SUBJECT_LINK_ENABLED || parsed.data.PLAYER_IDENTITY_LINK_ENABLED) &&
    (parsed.data.VIVA_MODE === 'mock' || parsed.data.VIVA_MODE === 'disabled')
  ) {
    throw new Error(
      (parsed.data.PLAYER_IDENTITY_LINK_ENABLED
        ? 'PLAYER_IDENTITY_LINK_ENABLED'
        : 'AUTH_PHONE_SUBJECT_LINK_ENABLED') + ' requires VIVA_MODE=sandbox or production',
    );
  }
  if (parsed.data.CUP_DEV_AUTH_ENABLED) {
    if (parsed.data.APP_ENV !== 'local') {
      throw new Error('CUP_DEV_AUTH_ENABLED is allowed only in APP_ENV=local');
    }
    if (!parsed.data.CUP_DEV_AUTH_PHONE_E164 || !parsed.data.CUP_DEV_AUTH_OTP_CODE) {
      throw new Error('CUP dev auth requires an explicit phone and OTP code');
    }
  }
  if (parsed.data.VIVA_OAUTH_ENABLED) {
    if (!parsed.data.VIVA_OAUTH_REDIRECT_URI || !parsed.data.VIVA_OAUTH_SUCCESS_REDIRECT_URL) {
      throw new Error('Viva OAuth redirect URLs are required when VIVA_OAUTH_ENABLED=true');
    }
    if (!parsed.data.VIVA_DELEGATION_ENCRYPTION_KEY) {
      throw new Error('Viva delegation encryption key is required when VIVA_OAUTH_ENABLED=true');
    }
    if (!/^[A-Za-z0-9_-]{43}$/.test(parsed.data.VIVA_DELEGATION_ENCRYPTION_KEY)) {
      throw new Error('Viva delegation encryption key must be 32-byte base64url');
    }
  }
  if (parsed.data.YANDEX_OAUTH_ENABLED) {
    if (
      !parsed.data.YANDEX_OAUTH_CLIENT_ID ||
      !parsed.data.YANDEX_OAUTH_CLIENT_SECRET ||
      !parsed.data.YANDEX_OAUTH_REDIRECT_URI ||
      !parsed.data.VIVA_OAUTH_SUCCESS_REDIRECT_URL
    ) {
      throw new Error(
        'Yandex OAuth client, redirect URI and success redirect URL are required when YANDEX_OAUTH_ENABLED=true',
      );
    }
  }
  if (parsed.data.YANDEX_OAUTH_SUBJECT_PROVISIONING_ENABLED && !parsed.data.YANDEX_OAUTH_ENABLED) {
    throw new Error('YANDEX_OAUTH_SUBJECT_PROVISIONING_ENABLED requires YANDEX_OAUTH_ENABLED=true');
  }
  if (parsed.data.BOT_AUTH_ENABLED) {
    if (
      !parsed.data.BOT_AUTH_TELEGRAM_BOT_URL ||
      !parsed.data.BOT_AUTH_MAX_BOT_URL ||
      !parsed.data.BOT_AUTH_CUP_INTEGRATION_TOKEN
    ) {
      throw new Error('BOT_AUTH_ENABLED requires both bot URLs and BOT_AUTH_CUP_INTEGRATION_TOKEN');
    }
    if (
      [parsed.data.JWT_ACCESS_SECRET, parsed.data.JWT_REFRESH_SECRET].some(
        (credential) => credential && parsed.data.BOT_AUTH_CUP_INTEGRATION_TOKEN === credential,
      )
    ) {
      throw new Error('BOT_AUTH_CUP_INTEGRATION_TOKEN must be distinct from JWT secrets');
    }
  }
  if (parsed.data.HOME_VIVA_SYNC_ENABLED) {
    throw new Error(
      'HOME_VIVA_SYNC_ENABLED is retired because Viva End User reads require client-assisted browser transport',
    );
  }
  if (parsed.data.COMMUNITY_HOME_SYNC_ENABLED) {
    if (parsed.data.COMMUNITIES_READ_MODE === 'mock') {
      throw new Error('COMMUNITY_HOME_SYNC_ENABLED requires COMMUNITIES_READ_MODE=legacy or local');
    }
    const missingStorage = [
      ['S3_ENDPOINT', parsed.data.S3_ENDPOINT],
      ['S3_PUBLIC_ENDPOINT', parsed.data.S3_PUBLIC_ENDPOINT],
      ['S3_BUCKET', parsed.data.S3_BUCKET],
      ['S3_ACCESS_KEY', parsed.data.S3_ACCESS_KEY],
      ['S3_SECRET_KEY', parsed.data.S3_SECRET_KEY],
    ]
      .filter(([, value]) => !value)
      .map(([name]) => name);
    if (missingStorage.length > 0) {
      throw new Error(
        `COMMUNITY_HOME_SYNC_ENABLED requires media storage: ${missingStorage.join(', ')}`,
      );
    }
  }
  if (parsed.data.PROFILE_PHOTO_CLIENT_SYNC_ENABLED) {
    const missingStorage = [
      ['S3_ENDPOINT', parsed.data.S3_ENDPOINT],
      ['S3_PUBLIC_ENDPOINT', parsed.data.S3_PUBLIC_ENDPOINT],
      ['S3_BUCKET', parsed.data.S3_BUCKET],
      ['S3_ACCESS_KEY', parsed.data.S3_ACCESS_KEY],
      ['S3_SECRET_KEY', parsed.data.S3_SECRET_KEY],
    ]
      .filter(([, value]) => !value)
      .map(([name]) => name);
    if (missingStorage.length > 0) {
      throw new Error(
        `PROFILE_PHOTO_CLIENT_SYNC_ENABLED requires media storage: ${missingStorage.join(', ')}`,
      );
    }
  }
  if (parsed.data.PROFILE_PHOTO_MAINTENANCE_ENABLED && requirements.profilePhotoStorage) {
    const missingStorage = [
      ['S3_ENDPOINT', parsed.data.S3_ENDPOINT],
      ['S3_PUBLIC_ENDPOINT', parsed.data.S3_PUBLIC_ENDPOINT],
      ['S3_BUCKET', parsed.data.S3_BUCKET],
      ['S3_ACCESS_KEY', parsed.data.S3_ACCESS_KEY],
      ['S3_SECRET_KEY', parsed.data.S3_SECRET_KEY],
    ]
      .filter(([, value]) => !value)
      .map(([name]) => name);
    if (missingStorage.length > 0) {
      throw new Error(
        `PROFILE_PHOTO_MAINTENANCE_ENABLED requires media storage: ${missingStorage.join(', ')}`,
      );
    }
  }
  if (
    parsed.data.COMMUNITY_LOGO_COMPATIBILITY_BACKFILL_ENABLED &&
    requirements.profilePhotoStorage
  ) {
    const missingStorage = [
      ['S3_ENDPOINT', parsed.data.S3_ENDPOINT],
      ['S3_PUBLIC_ENDPOINT', parsed.data.S3_PUBLIC_ENDPOINT],
      ['S3_BUCKET', parsed.data.S3_BUCKET],
      ['S3_ACCESS_KEY', parsed.data.S3_ACCESS_KEY],
      ['S3_SECRET_KEY', parsed.data.S3_SECRET_KEY],
    ]
      .filter(([, value]) => !value)
      .map(([name]) => name);
    if (missingStorage.length > 0) {
      throw new Error(
        `COMMUNITY_LOGO_COMPATIBILITY_BACKFILL_ENABLED requires media storage: ${missingStorage.join(', ')}`,
      );
    }
  }
  if (parsed.data.COMMUNITY_LOGO_STABLE_DELIVERY_ENABLED) {
    const missingStorage = [
      ['S3_ENDPOINT', parsed.data.S3_ENDPOINT],
      ['S3_PUBLIC_ENDPOINT', parsed.data.S3_PUBLIC_ENDPOINT],
      ['S3_BUCKET', parsed.data.S3_BUCKET],
      ['S3_ACCESS_KEY', parsed.data.S3_ACCESS_KEY],
      ['S3_SECRET_KEY', parsed.data.S3_SECRET_KEY],
    ]
      .filter(([, value]) => !value)
      .map(([name]) => name);
    if (missingStorage.length > 0) {
      throw new Error(
        `COMMUNITY_LOGO_STABLE_DELIVERY_ENABLED requires media storage: ${missingStorage.join(', ')}`,
      );
    }
  }
  if (
    parsed.data.COMMUNITY_LOGO_STABLE_DELIVERY_ENABLED &&
    parsed.data.COMMUNITY_LOGO_COMPATIBILITY_BACKFILL_ENABLED
  ) {
    throw new Error(
      'COMMUNITY_LOGO_COMPATIBILITY_BACKFILL_ENABLED requires stable delivery disabled',
    );
  }
  if (parsed.data.PROMOTIONS_READ_MODE === 'legacy' && requirements.profilePhotoStorage) {
    const missingStorage = [
      ['S3_ENDPOINT', parsed.data.S3_ENDPOINT],
      ['S3_PUBLIC_ENDPOINT', parsed.data.S3_PUBLIC_ENDPOINT],
      ['S3_BUCKET', parsed.data.S3_BUCKET],
      ['S3_ACCESS_KEY', parsed.data.S3_ACCESS_KEY],
      ['S3_SECRET_KEY', parsed.data.S3_SECRET_KEY],
    ]
      .filter(([, value]) => !value)
      .map(([name]) => name);
    if (missingStorage.length > 0) {
      throw new Error(
        `PROMOTIONS_READ_MODE=legacy requires media storage: ${missingStorage.join(', ')}`,
      );
    }
  }
  if (
    parsed.data.GIFT_CERTIFICATE_PAYMENT_MODE === 'sandbox' &&
    parsed.data.APP_ENV !== 'local' &&
    parsed.data.APP_ENV !== 'ci'
  ) {
    throw new Error('GIFT_CERTIFICATE_PAYMENT_MODE=sandbox is allowed only in local or ci');
  }
  const bankTest = parsed.data;
  const legacyGiftConfig = [
    parsed.data.GIFT_CERTIFICATE_LEGACY_TENANT_ID,
    parsed.data.GIFT_CERTIFICATE_LEGACY_SHEET_ID,
    parsed.data.GIFT_CERTIFICATE_LEGACY_GOOGLE_ACCOUNT_FILE,
    parsed.data.GIFT_CERTIFICATE_LEGACY_BITRIX_WEBHOOK_BASE,
    parsed.data.GIFT_CERTIFICATE_LEGACY_BITRIX_CATEGORY_IDS,
  ];
  if (legacyGiftConfig.some(Boolean) && !legacyGiftConfig.every(Boolean)) {
    throw new Error('Incomplete legacy gift certificate source configuration');
  }
  if (
    Boolean(bankTest.GIFT_CERTIFICATE_TBANK_TEST_TERMINAL) !==
      Boolean(bankTest.GIFT_CERTIFICATE_TBANK_TEST_PASSWORD) ||
    Boolean(bankTest.GIFT_CERTIFICATE_ALFA_TEST_USER) !==
      Boolean(bankTest.GIFT_CERTIFICATE_ALFA_TEST_PASSWORD) ||
    (bankTest.GIFT_CERTIFICATE_TBANK_TEST_TERMINAL &&
      !bankTest.GIFT_CERTIFICATE_TBANK_TEST_TERMINAL.endsWith('DEMO')) ||
    ((bankTest.GIFT_CERTIFICATE_TBANK_TEST_TERMINAL || bankTest.GIFT_CERTIFICATE_ALFA_TEST_USER) &&
      (!bankTest.GIFT_CERTIFICATE_BANK_TEST_EGRESS_SOCKET ||
        bankTest.GIFT_CERTIFICATE_PAYMENT_MODE !== 'sandbox' ||
        !bankTest.GIFT_CERTIFICATE_ISSUANCE_ENABLED ||
        !bankTest.AUTH_COOKIE_SECURE))
  ) {
    throw new Error('Invalid gift certificate bank test configuration');
  }
  if (parsed.data.GIFT_CERTIFICATE_MEDIA_ENABLED) {
    const missingStorage = [
      ['S3_ENDPOINT', parsed.data.S3_ENDPOINT],
      ['S3_PUBLIC_ENDPOINT', parsed.data.S3_PUBLIC_ENDPOINT],
      ['S3_BUCKET', parsed.data.S3_BUCKET],
      ['S3_ACCESS_KEY', parsed.data.S3_ACCESS_KEY],
      ['S3_SECRET_KEY', parsed.data.S3_SECRET_KEY],
    ]
      .filter(([, value]) => !value)
      .map(([name]) => name);
    if (missingStorage.length > 0) {
      throw new Error(
        `GIFT_CERTIFICATE_MEDIA_ENABLED requires media storage: ${missingStorage.join(', ')}`,
      );
    }
  }
  if (parsed.data.LOCATION_MEDIA_ENABLED) {
    const missingStorage = [
      ['S3_ENDPOINT', parsed.data.S3_ENDPOINT],
      ['S3_PUBLIC_ENDPOINT', parsed.data.S3_PUBLIC_ENDPOINT],
      ['S3_BUCKET', parsed.data.S3_BUCKET],
      ['S3_ACCESS_KEY', parsed.data.S3_ACCESS_KEY],
      ['S3_SECRET_KEY', parsed.data.S3_SECRET_KEY],
    ]
      .filter(([, value]) => !value)
      .map(([name]) => name);
    if (missingStorage.length > 0) {
      throw new Error(
        `LOCATION_MEDIA_ENABLED requires media storage: ${missingStorage.join(', ')}`,
      );
    }
  }
  if (
    parsed.data.GIFT_CERTIFICATE_DELIVERY_MODE === 'sandbox' &&
    parsed.data.APP_ENV !== 'local' &&
    parsed.data.APP_ENV !== 'ci'
  ) {
    throw new Error('GIFT_CERTIFICATE_DELIVERY_MODE=sandbox is allowed only in local or ci');
  }
  if (parsed.data.GIFT_CERTIFICATE_ISSUANCE_ENABLED) {
    const missingIssuance = [
      [
        'GIFT_CERTIFICATE_ACTIVATION_HMAC_SECRET',
        parsed.data.GIFT_CERTIFICATE_ACTIVATION_HMAC_SECRET,
      ],
      ['S3_ENDPOINT', parsed.data.S3_ENDPOINT],
      ['S3_BUCKET', parsed.data.S3_BUCKET],
      ['S3_ACCESS_KEY', parsed.data.S3_ACCESS_KEY],
      ['S3_SECRET_KEY', parsed.data.S3_SECRET_KEY],
    ]
      .filter(([, value]) => !value)
      .map(([name]) => name);
    if (missingIssuance.length > 0) {
      throw new Error(
        `GIFT_CERTIFICATE_ISSUANCE_ENABLED requires private artifacts: ${missingIssuance.join(', ')}`,
      );
    }
  }
  if (
    parsed.data.GIFT_CERTIFICATE_DELIVERY_MODE !== 'disabled' &&
    !parsed.data.GIFT_CERTIFICATE_ISSUANCE_ENABLED
  ) {
    throw new Error('GIFT_CERTIFICATE_DELIVERY_MODE requires GIFT_CERTIFICATE_ISSUANCE_ENABLED');
  }
  if (
    parsed.data.VIVA_DIRECT_READ_ENABLED &&
    (parsed.data.VIVA_MODE === 'mock' || parsed.data.VIVA_MODE === 'disabled')
  ) {
    throw new Error('VIVA_DIRECT_READ_ENABLED requires VIVA_MODE=sandbox or production');
  }
  if (parsed.data.VIVA_DIRECT_READ_ENABLED && !parsed.data.VIVA_OAUTH_ENABLED) {
    throw new Error('VIVA_DIRECT_READ_ENABLED requires VIVA_OAUTH_ENABLED=true');
  }
  // Keep the lookup credential out of the shared AppConfig passed to other services.
  // Only the API bootstrap gives it to the dedicated client-search adapter.
  const cupSecret = environment.CUP_PLAYER_LOOKUP_SECRET;
  const lookupName =
    cupSecret === undefined ? 'VIVA_PLAYER_LOOKUP_API_KEY' : 'CUP_PLAYER_LOOKUP_SECRET';
  const lookupKey = environment[lookupName];
  if (parsed.data.VIVA_PLAYER_LINK_TENANT_KEY !== undefined || lookupKey !== undefined) {
    if (
      !parsed.data.PLAYER_IDENTITY_LINK_ENABLED ||
      (!parsed.data.VIVA_OAUTH_SUBJECT_PROVISIONING_ENABLED &&
        !(
          cupSecret &&
          parsed.data.VIVA_OAUTH_ALLOWED_PROVIDERS === 'vkid' &&
          !parsed.data.VIVA_OAUTH_EXISTING_SUBJECT_BOOTSTRAP_ENABLED &&
          parsed.data.PUBLIC_OFFER_VERSION !== 'pending' &&
          parsed.data.PERSONAL_DATA_POLICY_VERSION !== 'pending' &&
          parsed.data.YANDEX_OAUTH_ENABLED &&
          parsed.data.YANDEX_OAUTH_SUBJECT_PROVISIONING_ENABLED
        )) ||
      !parsed.data.VIVA_OAUTH_ENABLED ||
      parsed.data.VIVA_MODE !== 'production' ||
      parsed.data.VIVA_AUTH_TENANT_KEY !== 'iSkq6G' ||
      parsed.data.VIVA_PLAYER_LINK_TENANT_KEY !== 'local-padel' ||
      environment.TENANT_KEY !== 'local-padel' ||
      (cupSecret !== undefined &&
        (environment.VIVA_PLAYER_LOOKUP_API_KEY !== undefined ||
          parsed.data.VIVA_PLAYER_CLIENT_ID_CLAIM !== undefined ||
          !/^[\w-]{43}$/u.test(cupSecret) ||
          Buffer.from(cupSecret, 'base64url').toString('base64url') !== cupSecret)) ||
      !lookupKey ||
      new Set(lookupKey).size < 12 ||
      !/^[A-Za-z0-9._~+/-]{32,8192}={0,2}$/u.test(lookupKey) ||
      Object.entries(environment).some(
        ([name, value]) => name !== lookupName && value === lookupKey,
      )
    )
      throw new Error(
        'VIVA_PLAYER_LINK_TENANT_KEY requires an isolated player lookup credential and matching tenant',
      );
  }
  if (parsed.data.VIVA_PROFILE_PHONE_LINK_ENABLED) {
    if (parsed.data.VIVA_MODE !== 'sandbox' && parsed.data.VIVA_MODE !== 'production') {
      throw new Error('VIVA_PROFILE_PHONE_LINK_ENABLED requires VIVA_MODE=sandbox or production');
    }
    const serviceCredentials = [
      parsed.data.VIVA_SERVICE_TOKEN_URL,
      parsed.data.VIVA_SERVICE_CLIENT_ID,
      parsed.data.VIVA_SERVICE_USERNAME,
      parsed.data.VIVA_SERVICE_PASSWORD,
    ];
    const someServiceCredentials = serviceCredentials.some(Boolean);
    const completeServiceCredentials = serviceCredentials.every(Boolean);
    if (someServiceCredentials && !completeServiceCredentials) {
      throw new Error('VIVA_SERVICE_* credentials must be complete');
    }
    if (!parsed.data.VIVA_API_URL || (!parsed.data.VIVA_API_KEY && !completeServiceCredentials)) {
      throw new Error(
        'VIVA_PROFILE_PHONE_LINK_ENABLED requires VIVA_API_URL and VIVA_API_KEY or VIVA_SERVICE_* credentials',
      );
    }
  }
  if (parsed.data.VIVA_SUBSCRIPTION_MAPPING_SYNC_ENABLED) {
    if (parsed.data.VIVA_MODE !== 'sandbox' && parsed.data.VIVA_MODE !== 'production') {
      throw new Error(
        'VIVA_SUBSCRIPTION_MAPPING_SYNC_ENABLED requires VIVA_MODE=sandbox or production',
      );
    }
    if (!parsed.data.VIVA_API_URL || !parsed.data.VIVA_API_KEY) {
      throw new Error(
        'VIVA_SUBSCRIPTION_MAPPING_SYNC_ENABLED requires VIVA_API_URL and VIVA_API_KEY',
      );
    }
  }
  if (parsed.data.VIVA_RESIDENCY_PRODUCT_ID) {
    if (parsed.data.VIVA_MODE !== 'sandbox' && parsed.data.VIVA_MODE !== 'production') {
      throw new Error('VIVA_RESIDENCY_PRODUCT_ID requires VIVA_MODE=sandbox or production');
    }
    if (!parsed.data.VIVA_API_URL || !parsed.data.VIVA_API_KEY) {
      throw new Error('VIVA_RESIDENCY_PRODUCT_ID requires VIVA_API_URL and VIVA_API_KEY');
    }
  }
  if (
    parsed.data.VIVA_OAUTH_EXISTING_SUBJECT_BOOTSTRAP_ENABLED &&
    (parsed.data.VIVA_MODE === 'mock' || parsed.data.VIVA_MODE === 'disabled')
  ) {
    throw new Error(
      'VIVA_OAUTH_EXISTING_SUBJECT_BOOTSTRAP_ENABLED requires VIVA_MODE=sandbox or production',
    );
  }
  if (
    parsed.data.VIVA_OAUTH_EXISTING_SUBJECT_BOOTSTRAP_ENABLED &&
    !parsed.data.VIVA_OAUTH_ENABLED
  ) {
    throw new Error(
      'VIVA_OAUTH_EXISTING_SUBJECT_BOOTSTRAP_ENABLED requires VIVA_OAUTH_ENABLED=true',
    );
  }
  if (
    parsed.data.VIVA_OAUTH_SUBJECT_PROVISIONING_ENABLED &&
    (parsed.data.VIVA_MODE === 'mock' || parsed.data.VIVA_MODE === 'disabled')
  ) {
    throw new Error(
      'VIVA_OAUTH_SUBJECT_PROVISIONING_ENABLED requires VIVA_MODE=sandbox or production',
    );
  }
  if (parsed.data.VIVA_OAUTH_SUBJECT_PROVISIONING_ENABLED && !parsed.data.VIVA_OAUTH_ENABLED) {
    throw new Error('VIVA_OAUTH_SUBJECT_PROVISIONING_ENABLED requires VIVA_OAUTH_ENABLED=true');
  }
  if (
    parsed.data.VIVA_OAUTH_SUBJECT_PROVISIONING_ENABLED &&
    parsed.data.VIVA_OAUTH_ALLOWED_PROVIDERS !== 'yandex'
  ) {
    throw new Error(
      'VIVA_OAUTH_SUBJECT_PROVISIONING_ENABLED requires VIVA_OAUTH_ALLOWED_PROVIDERS=yandex',
    );
  }
  if (
    parsed.data.VIVA_OAUTH_SUBJECT_PROVISIONING_ENABLED &&
    parsed.data.VIVA_OAUTH_EXISTING_SUBJECT_BOOTSTRAP_ENABLED
  ) {
    throw new Error(
      'VIVA OAuth subject provisioning and existing-subject bootstrap are mutually exclusive',
    );
  }
  if (
    parsed.data.VIVA_OAUTH_SUBJECT_PROVISIONING_ENABLED &&
    (parsed.data.PUBLIC_OFFER_VERSION === 'pending' ||
      parsed.data.PERSONAL_DATA_POLICY_VERSION === 'pending')
  ) {
    throw new Error(
      'Published legal document versions are required for OAuth subject provisioning',
    );
  }
  if (parsed.data.WEB_PUSH_ENABLED) {
    const missingWebPush = [
      ['WEB_PUSH_VAPID_SUBJECT', parsed.data.WEB_PUSH_VAPID_SUBJECT],
      ['WEB_PUSH_VAPID_PUBLIC_KEY', parsed.data.WEB_PUSH_VAPID_PUBLIC_KEY],
      ['WEB_PUSH_VAPID_PRIVATE_KEY', parsed.data.WEB_PUSH_VAPID_PRIVATE_KEY],
      ['NOTIFICATION_ENDPOINT_ENCRYPTION_KEYS', parsed.data.NOTIFICATION_ENDPOINT_ENCRYPTION_KEYS],
    ]
      .filter(([, value]) => !value)
      .map(([name]) => name);
    if (missingWebPush.length > 0) {
      throw new Error(`WEB_PUSH_ENABLED requires runtime secrets: ${missingWebPush.join(', ')}`);
    }
    if (!webPushAllowedEndpointOrigins) {
      throw new Error('WEB_PUSH_ENABLED requires WEB_PUSH_ALLOWED_ENDPOINT_ORIGINS');
    }
    if (
      !parsed.data.WEB_PUSH_VAPID_SUBJECT?.startsWith('mailto:') &&
      !parsed.data.WEB_PUSH_VAPID_SUBJECT?.startsWith('https://')
    ) {
      throw new Error('WEB_PUSH_VAPID_SUBJECT must use mailto: or https:');
    }
    let endpointKeys: unknown;
    try {
      endpointKeys = JSON.parse(parsed.data.NOTIFICATION_ENDPOINT_ENCRYPTION_KEYS as string);
    } catch {
      throw new Error('NOTIFICATION_ENDPOINT_ENCRYPTION_KEYS must be a JSON object');
    }
    if (!endpointKeys || typeof endpointKeys !== 'object' || Array.isArray(endpointKeys)) {
      throw new Error('NOTIFICATION_ENDPOINT_ENCRYPTION_KEYS must be a JSON object');
    }
    const activeKey = (endpointKeys as Record<string, unknown>)[
      parsed.data.NOTIFICATION_ENDPOINT_ACTIVE_KEY_ID
    ];
    if (
      typeof activeKey !== 'string' ||
      Buffer.from(activeKey, 'base64').length !== 32 ||
      Buffer.from(activeKey, 'base64').toString('base64').replace(/=+$/, '') !==
        activeKey.replace(/=+$/, '')
    ) {
      throw new Error('Active notification endpoint encryption key must be 32-byte base64');
    }
  }
  for (const kind of ['APNS', 'SMTP'] as const) {
    if (
      parsed.data[`${kind}_ENABLED`] &&
      (!parsed.data.NOTIFICATION_SCENARIOS_ENABLED ||
        !parsed.data[`${kind}_CREDENTIAL_FILE`] ||
        !parsed.data.NOTIFICATION_ENDPOINT_ENCRYPTION_KEYS)
    )
      throw new Error(`${kind}_ENABLED requires scenarios, credential file and endpoint keyring`);
  }
  if (
    parsed.data.NOTIFICATION_LIFECYCLE_VIVA_ENABLED &&
    (!parsed.data.NOTIFICATION_SCENARIOS_ENABLED ||
      !parsed.data.NOTIFICATION_VIVA_TENANT_ID ||
      !parsed.data.VIVA_DELEGATION_ENCRYPTION_KEY ||
      !['sandbox', 'production'].includes(parsed.data.VIVA_MODE) ||
      parsed.data.VIVA_AUTH_TENANT_KEY !== 'iSkq6G')
  )
    throw new Error(
      'Notification lifecycle requires scenarios, explicit tenant, live Viva and delegation key',
    );
  if (
    parsed.data.NOTIFICATION_VIVA_ADMIN_CREDENTIAL_FILE &&
    (!parsed.data.NOTIFICATION_LIFECYCLE_VIVA_ENABLED ||
      !parsed.data.NOTIFICATION_TRAINING_TYPE_IDS ||
      !parsed.data.NOTIFICATION_TRAINING_STUDIO_IDS)
  )
    throw new Error(
      'Notification attendance requires lifecycle and explicit training type/studio allowlists',
    );
  if (parsed.data.STATION_NOTIFICATIONS_ENABLED) {
    for (const key of [
      'STATION_NOTIFICATION_OWNER_ORIGIN',
      'STATION_NOTIFICATION_TENANT_ID',
      'STATION_NOTIFICATION_ISSUER',
      'STATION_NOTIFICATION_AUDIENCE',
      'STATION_NOTIFICATION_KEY_ID',
      'STATION_NOTIFICATION_PRIVATE_KEY_FILE',
    ] as const)
      if (!parsed.data[key]) throw new Error('STATION_NOTIFICATION_CONFIGURATION_REQUIRED');
    const origin = new URL(parsed.data.STATION_NOTIFICATION_OWNER_ORIGIN!);
    if (
      origin.protocol !== 'https:' ||
      origin.username ||
      origin.password ||
      origin.search ||
      origin.hash ||
      origin.pathname !== '/'
    )
      throw new Error('STATION_NOTIFICATION_ORIGIN_INVALID');
  }
  if (parsed.data.FCM_ENABLED) {
    const missingFcm = [
      ['FCM_PROJECT_ID', parsed.data.FCM_PROJECT_ID],
      ['FCM_CREDENTIAL_FILE', parsed.data.FCM_CREDENTIAL_FILE],
      ['NOTIFICATION_ENDPOINT_ENCRYPTION_KEYS', parsed.data.NOTIFICATION_ENDPOINT_ENCRYPTION_KEYS],
    ]
      .filter(([, value]) => !value)
      .map(([name]) => name);
    if (missingFcm.length > 0) {
      throw new Error(`FCM_ENABLED requires runtime configuration: ${missingFcm.join(', ')}`);
    }
  }
  if (
    parsed.data.APP_ENV === 'production' &&
    (parsed.data.JWT_ACCESS_SECRET === parsed.data.JWT_REFRESH_SECRET ||
      /replace|change|local|test|example|ci-/i.test(parsed.data.JWT_ACCESS_SECRET) ||
      /replace|change|local|test|example|ci-/i.test(parsed.data.JWT_REFRESH_SECRET))
  ) {
    throw new Error('Production JWT secrets must be distinct non-placeholder values');
  }
  if (parsed.data.APP_ENV === 'production' && parsed.data.HOME_READ_MODE !== 'projection') {
    throw new Error('HOME_READ_MODE=projection is required in production');
  }
  if (
    parsed.data.APP_ENV === 'production' &&
    (parsed.data.PUBLIC_OFFER_VERSION === 'pending' ||
      parsed.data.PERSONAL_DATA_POLICY_VERSION === 'pending')
  ) {
    throw new Error('Published legal document versions are required in production');
  }
  if (
    parsed.data.COMMUNITY_CHAT_PILOT &&
    (parsed.data.COMMUNITIES_READ_MODE !== 'local' ||
      !parsed.data.VIVA_OAUTH_ENABLED ||
      parsed.data.VIVA_MODE !== 'production' ||
      parsed.data.COMMUNITY_HOME_SYNC_ENABLED ||
      parsed.data.COMMUNITIES_LEGACY_BASE_URL !== 'https://padlhub.su')
  )
    throw new Error(
      'COMMUNITY_CHAT_PILOT requires local mode, Viva, the LK1 owner and Home sync off',
    );
  if (parsed.data.APP_ENV === 'production' && parsed.data.COMMUNITIES_READ_MODE === 'mock') {
    throw new Error('COMMUNITIES_READ_MODE=mock is forbidden in production');
  }
  if (
    (parsed.data.COMMUNITY_LEGACY_READ_DETAIL_ENABLED ||
      parsed.data.COMMUNITY_LEGACY_READ_FEED_ENABLED ||
      parsed.data.COMMUNITY_LEGACY_READ_CHAT_ENABLED ||
      parsed.data.COMMUNITY_LEGACY_READ_RATING_ENABLED) &&
    parsed.data.COMMUNITIES_READ_MODE !== 'legacy'
  ) {
    throw new Error('COMMUNITY_LEGACY_READ_*_ENABLED requires COMMUNITIES_READ_MODE=legacy');
  }
  if (parsed.data.COMMUNITIES_REALTIME_ENABLED) {
    if (parsed.data.COMMUNITIES_READ_MODE !== 'local') {
      throw new Error('COMMUNITIES_REALTIME_ENABLED requires COMMUNITIES_READ_MODE=local');
    }
    if (!parsed.data.JWT_REALTIME_SECRET) {
      throw new Error('COMMUNITIES_REALTIME_ENABLED requires JWT_REALTIME_SECRET');
    }
    if (
      parsed.data.JWT_REALTIME_SECRET === parsed.data.JWT_ACCESS_SECRET ||
      parsed.data.JWT_REALTIME_SECRET === parsed.data.JWT_REFRESH_SECRET
    ) {
      throw new Error('JWT_REALTIME_SECRET must be distinct from API and refresh secrets');
    }
  }
  if (parsed.data.COMMUNITY_MEDIA_ENABLED) {
    if (parsed.data.COMMUNITIES_READ_MODE !== 'local') {
      throw new Error('COMMUNITY_MEDIA_ENABLED requires COMMUNITIES_READ_MODE=local');
    }
    const missingStorage = [
      ['S3_ENDPOINT', parsed.data.S3_ENDPOINT],
      ['S3_PUBLIC_ENDPOINT', parsed.data.S3_PUBLIC_ENDPOINT],
      ['S3_BUCKET', parsed.data.S3_BUCKET],
      ['S3_ACCESS_KEY', parsed.data.S3_ACCESS_KEY],
      ['S3_SECRET_KEY', parsed.data.S3_SECRET_KEY],
    ]
      .filter(([, value]) => !value)
      .map(([name]) => name);
    if (missingStorage.length > 0) {
      throw new Error(
        `COMMUNITY_MEDIA_ENABLED requires versioned media storage: ${missingStorage.join(', ')}`,
      );
    }
    if (parsed.data.APP_ENV !== 'local' && parsed.data.APP_ENV !== 'ci') {
      let publicEndpoint: URL;
      try {
        publicEndpoint = new URL(parsed.data.S3_PUBLIC_ENDPOINT as string);
      } catch {
        throw new Error('COMMUNITY_MEDIA_ENABLED requires a valid S3_PUBLIC_ENDPOINT URL');
      }
      if (
        publicEndpoint.protocol !== 'https:' ||
        publicEndpoint.username ||
        publicEndpoint.password ||
        publicEndpoint.pathname !== '/' ||
        publicEndpoint.search ||
        publicEndpoint.hash
      ) {
        throw new Error(
          'COMMUNITY_MEDIA_ENABLED requires an HTTPS S3_PUBLIC_ENDPOINT origin outside local/ci',
        );
      }
    }
    if (
      parsed.data.APP_ENV !== 'local' &&
      parsed.data.APP_ENV !== 'ci' &&
      parsed.data.COMMUNITY_MEDIA_SCAN_MODE !== 'clamav'
    ) {
      throw new Error(
        'COMMUNITY_MEDIA_ENABLED requires COMMUNITY_MEDIA_SCAN_MODE=clamav outside local/ci',
      );
    }
    if (
      parsed.data.COMMUNITY_MEDIA_SCAN_MODE === 'clamav' &&
      !parsed.data.COMMUNITY_MEDIA_CLAMAV_HOST
    ) {
      throw new Error('COMMUNITY_MEDIA_SCAN_MODE=clamav requires COMMUNITY_MEDIA_CLAMAV_HOST');
    }
  }
  if (parsed.data.CHAT_MEDIA_ENABLED) {
    const missingStorage = [
      ['S3_ENDPOINT', parsed.data.S3_ENDPOINT],
      ['S3_PUBLIC_ENDPOINT', parsed.data.S3_PUBLIC_ENDPOINT],
      ['S3_BUCKET', parsed.data.S3_BUCKET],
      ['S3_ACCESS_KEY', parsed.data.S3_ACCESS_KEY],
      ['S3_SECRET_KEY', parsed.data.S3_SECRET_KEY],
    ]
      .filter(([, value]) => !value)
      .map(([name]) => name);
    if (missingStorage.length > 0) {
      throw new Error(
        `CHAT_MEDIA_ENABLED requires versioned media storage: ${missingStorage.join(', ')}`,
      );
    }
    if (
      parsed.data.APP_ENV !== 'local' &&
      parsed.data.APP_ENV !== 'ci' &&
      parsed.data.CHAT_MEDIA_SCAN_MODE !== 'clamav'
    ) {
      throw new Error('CHAT_MEDIA_ENABLED requires CHAT_MEDIA_SCAN_MODE=clamav outside local/ci');
    }
    if (parsed.data.CHAT_MEDIA_SCAN_MODE === 'clamav' && !parsed.data.CHAT_MEDIA_CLAMAV_HOST) {
      throw new Error('CHAT_MEDIA_SCAN_MODE=clamav requires CHAT_MEDIA_CLAMAV_HOST');
    }
  }
  if (parsed.data.COMMUNITY_INVITES_ENABLED) {
    if (parsed.data.COMMUNITIES_READ_MODE !== 'local') {
      throw new Error('COMMUNITY_INVITES_ENABLED requires COMMUNITIES_READ_MODE=local');
    }
    if (!parsed.data.COMMUNITY_INVITE_TOKEN_KEYS || !parsed.data.COMMUNITY_INVITE_ACTIVE_KEY_ID) {
      throw new Error(
        'COMMUNITY_INVITES_ENABLED requires COMMUNITY_INVITE_TOKEN_KEYS and COMMUNITY_INVITE_ACTIVE_KEY_ID',
      );
    }
    let inviteTokenKeys: unknown;
    try {
      inviteTokenKeys = JSON.parse(parsed.data.COMMUNITY_INVITE_TOKEN_KEYS);
    } catch {
      throw new Error('COMMUNITY_INVITE_TOKEN_KEYS must be a JSON object');
    }
    if (
      !inviteTokenKeys ||
      typeof inviteTokenKeys !== 'object' ||
      Array.isArray(inviteTokenKeys) ||
      Object.keys(inviteTokenKeys).length === 0
    ) {
      throw new Error('COMMUNITY_INVITE_TOKEN_KEYS must be a non-empty JSON object');
    }
    for (const value of Object.values(inviteTokenKeys as Record<string, unknown>)) {
      if (
        typeof value !== 'string' ||
        Buffer.from(value, 'base64').length !== 32 ||
        Buffer.from(value, 'base64').toString('base64').replace(/=+$/, '') !==
          value.replace(/=+$/, '')
      ) {
        throw new Error('Community invite token keys must be 32-byte base64 values');
      }
    }
    if (!(parsed.data.COMMUNITY_INVITE_ACTIVE_KEY_ID in inviteTokenKeys)) {
      throw new Error('COMMUNITY_INVITE_ACTIVE_KEY_ID must select a configured token key');
    }
  }
  if (
    parsed.data.SUPPORT_STATIONS_TOKEN &&
    Object.entries(parsed.data).some(
      ([name, value]) =>
        name !== 'SUPPORT_STATIONS_TOKEN' &&
        /_(TOKEN|SECRET|PASSWORD|API_KEY|SECRET_KEY|PRIVATE_KEY|ENCRYPTION_KEY|ACCESS_KEY)$/.test(
          name,
        ) &&
        typeof value === 'string' &&
        value.trim() === parsed.data.SUPPORT_STATIONS_TOKEN,
    )
  ) {
    throw new Error('SUPPORT_STATIONS_TOKEN must be dedicated to station chats');
  }
  if (parsed.data.SUPPORT_STATIONS_ENABLED && !parsed.data.SUPPORT_LEGACY_BASE_URL) {
    throw new Error('SUPPORT_STATIONS_ENABLED requires SUPPORT_LEGACY_BASE_URL');
  }
  if (parsed.data.SUPPORT_LEGACY_BASE_URL) {
    const supportUrl = new URL(parsed.data.SUPPORT_LEGACY_BASE_URL);
    const supportLocalHost =
      supportUrl.hostname === 'localhost' || supportUrl.hostname === '127.0.0.1';
    if (supportUrl.protocol !== 'https:' && !supportLocalHost) {
      throw new Error('SUPPORT_LEGACY_BASE_URL must use https outside localhost');
    }
    if (
      parsed.data.SUPPORT_STATIONS_ENABLED &&
      (!parsed.data.SUPPORT_STATIONS_TOKEN ||
        !parsed.data.SUPPORT_STATIONS_TENANT_KEY ||
        !supportUrl.pathname.endsWith('/support/lk2'))
    ) {
      throw new Error(
        'Station chats require a tenant, dedicated token and CUP /support/lk2 endpoint',
      );
    }
  }
  if (parsed.data.APP_ENV === 'production' && parsed.data.PROMOTIONS_READ_MODE === 'mock') {
    throw new Error('PROMOTIONS_READ_MODE=mock is forbidden in production');
  }
  if (
    parsed.data.APP_ENV === 'production' &&
    new URL(parsed.data.PROMOTIONS_LEGACY_BASE_URL).protocol !== 'https:'
  ) {
    throw new Error('PROMOTIONS_LEGACY_BASE_URL must use https in production');
  }
  if (
    parsed.data.APP_ENV === 'production' &&
    parsed.data.PROMOTION_IMAGE_PRIVATE_HTTP_HOSTS.trim()
  ) {
    throw new Error('PROMOTION_IMAGE_PRIVATE_HTTP_HOSTS is forbidden in production');
  }

  return {
    ...parsed.data,
    WEB_PUSH_ALLOWED_ENDPOINT_ORIGINS: webPushAllowedEndpointOrigins,
    MONTHLY_SUBSCRIPTION_LAUNCH_ORIGINS: monthlySubscriptionLaunchOriginList,
  };
}

const REALTIME_ACCESS_SECRET_SENTINEL = 'x'.repeat(32);
const REALTIME_REFRESH_SECRET_SENTINEL = 'y'.repeat(32);
const WORKER_ACCESS_SECRET_SENTINEL = 'w'.repeat(32);
const WORKER_REFRESH_SECRET_SENTINEL = 'v'.repeat(32);

/**
 * Realtime validates tickets with its dedicated key and must not receive API or refresh signing
 * secrets when the Communities gate is enabled outside local/CI. Sentinels satisfy the shared
 * config shape but are never accepted by an API process and are not read by the gateway.
 */
export function loadRealtimeConfig(environment: NodeJS.ProcessEnv = process.env): AppConfig {
  if (
    environment.VIVA_PLAYER_LOOKUP_API_KEY !== undefined ||
    environment.CUP_PLAYER_LOOKUP_SECRET !== undefined
  )
    throw new Error('Player lookup is API-only');
  if (!environment.JWT_REALTIME_SECRET) {
    throw new Error('Realtime runtime requires JWT_REALTIME_SECRET');
  }
  if (
    environment.APP_ENV !== 'local' &&
    environment.APP_ENV !== 'ci' &&
    (environment.JWT_ACCESS_SECRET || environment.JWT_REFRESH_SECRET)
  ) {
    throw new Error('Realtime runtime must not receive JWT_ACCESS_SECRET or JWT_REFRESH_SECRET');
  }
  return loadConfig(
    {
      ...environment,
      JWT_ACCESS_SECRET: REALTIME_ACCESS_SECRET_SENTINEL,
      JWT_REFRESH_SECRET: REALTIME_REFRESH_SECRET_SENTINEL,
    },
    { realtimeReplicaMonitoring: true },
  );
}

/**
 * Worker publishes outbox events but does not issue or refresh API sessions. Deployed workers must
 * use the isolated runtime contract and must never receive API signing secrets. Distinct internal
 * sentinels satisfy the shared config shape without widening the worker secret surface.
 */
export function loadWorkerConfig(environment: NodeJS.ProcessEnv = process.env): WorkerConfig {
  if (
    environment.VIVA_PLAYER_LOOKUP_API_KEY !== undefined ||
    environment.CUP_PLAYER_LOOKUP_SECRET !== undefined
  )
    throw new Error('Player lookup is API-only');
  const deployed = environment.APP_ENV !== 'local' && environment.APP_ENV !== 'ci';
  if (
    deployed &&
    (environment.JWT_ACCESS_SECRET !== undefined || environment.JWT_REFRESH_SECRET !== undefined)
  ) {
    throw new Error('Worker runtime must not receive JWT_ACCESS_SECRET or JWT_REFRESH_SECRET');
  }
  if (deployed && environment.WORKER_RUNTIME_SECRET_ISOLATION_REQUIRED !== 'true') {
    throw new Error('Worker runtime requires WORKER_RUNTIME_SECRET_ISOLATION_REQUIRED=true');
  }
  const config = loadConfig(
    {
      ...environment,
      JWT_ACCESS_SECRET: WORKER_ACCESS_SECRET_SENTINEL,
      JWT_REFRESH_SECRET: WORKER_REFRESH_SECRET_SENTINEL,
    },
    { profilePhotoStorage: true },
  );
  if (
    config.GAME_CREATE_LOCATION_BINDING_SYNC_ENABLED &&
    (!config.GAME_CREATE_LOCATION_BINDING_TENANT_ID ||
      !config.LEGACY_GAMES_MONGODB_URI ||
      !config.GAME_CREATE_LOCATION_BINDING_ADMIN_CREDENTIAL_FILE?.startsWith('/'))
  ) {
    throw new Error(
      'CREATE location binding worker requires tenant, Mongo source and absolute dedicated credential reference',
    );
  }
  if (config.PROFILE_EMAIL_VERIFICATION_ENABLED && !config.SMTP_ENABLED)
    throw new Error('Profile verification requires SMTP on the worker');
  const { JWT_ACCESS_SECRET, JWT_REFRESH_SECRET, ...workerConfig } = config;
  void JWT_ACCESS_SECRET;
  void JWT_REFRESH_SECRET;
  return workerConfig;
}
