import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  loadConfig,
  monthlySubscriptionLaunchOrigins,
  loadRealtimeConfig,
  loadWorkerConfig,
  runtimeContourTargetFingerprint,
} from './index.js';

const validEnvironment = {
  APP_ENV: 'ci',
  DATABASE_URL: 'postgresql://phub:test@localhost:5432/phub',
  REDIS_URL: 'redis://localhost:6379',
  RABBITMQ_URL: 'amqp://phub:test@localhost:5672',
  JWT_ISSUER: 'phub-identity',
  JWT_AUDIENCE: 'phub-api',
  JWT_ACCESS_SECRET: 'test-access-secret-at-least-32-characters',
  JWT_REFRESH_SECRET: 'test-refresh-secret-at-least-32-characters',
} as const;

describe('loadConfig', () => {
  it('limits a local pilot to one group and one or two distinct delegated users', () => {
    const tenantId = '11111111-1111-4111-8111-111111111111',
      a = 'aaaaaaaa-2222-4222-8222-222222222222',
      b = '33333333-3333-4333-8333-333333333333';
    const groupDigest = 'a'.repeat(64),
      solo = [tenantId, a.toUpperCase(), groupDigest].join(':'),
      value = [tenantId, a, b, groupDigest].join(':');
    const config = {
      ...validEnvironment,
      COMMUNITIES_READ_MODE: 'local',
      VIVA_MODE: 'production',
      VIVA_OAUTH_ENABLED: 'true',
      VIVA_OAUTH_REDIRECT_URI: 'https://app.example.test/callback',
      VIVA_OAUTH_SUCCESS_REDIRECT_URL: 'https://app.example.test/',
      VIVA_DELEGATION_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64url'),
      COMMUNITY_CHAT_PILOT: value,
    };
    expect(loadConfig(validEnvironment).COMMUNITY_CHAT_PILOT).toBeUndefined();
    expect(loadConfig(config).COMMUNITY_CHAT_PILOT).toEqual({
      tenantId,
      userIds: [a, b],
      groupDigest,
    });
    expect(loadConfig({ ...config, COMMUNITY_CHAT_PILOT: solo }).COMMUNITY_CHAT_PILOT).toEqual({
      tenantId,
      userIds: [a],
      groupDigest,
    });
    for (const invalid of [
      '',
      tenantId + ':' + groupDigest,
      solo.replace(a.toUpperCase(), tenantId),
      solo.replace(a.toUpperCase(), ''),
      solo.replace(a.toUpperCase(), '*'),
      solo.replace(groupDigest, groupDigest.toUpperCase()),
      solo.replace(groupDigest, 'group'),
      solo.replace(groupDigest, ':' + groupDigest),
      value.replace(b, a.toUpperCase()),
      value + ':extra',
      value.replace(b, a),
      value.replace(groupDigest, 'group'),
      value.replace(a, '*'),
    ]) {
      expect(() => loadConfig({ ...config, COMMUNITY_CHAT_PILOT: invalid })).toThrow();
    }
    for (const override of [
      { COMMUNITIES_READ_MODE: 'legacy' },
      { VIVA_OAUTH_ENABLED: 'false' },
      { COMMUNITY_HOME_SYNC_ENABLED: 'true' },
      { COMMUNITIES_LEGACY_BASE_URL: 'https://example.test' },
      { VIVA_MODE: 'mock' },
    ]) {
      for (const setting of [solo, value])
        expect(() =>
          loadConfig({ ...config, COMMUNITY_CHAT_PILOT: setting, ...override }),
        ).toThrow();
    }
  });

  it('keeps editor, avatar and mail off until rollout and refuses a mail worker without SMTP', () => {
    expect(loadConfig(validEnvironment)).toMatchObject({
      PROFILE_EDITOR_ENABLED: false,
      PROFILE_AVATAR_UPLOAD_ENABLED: false,
      PROFILE_EMAIL_VERIFICATION_ENABLED: false,
    });
    expect(() =>
      loadWorkerConfig({ ...validEnvironment, PROFILE_EMAIL_VERIFICATION_ENABLED: 'true' }),
    ).toThrow('Profile verification requires SMTP on the worker');
    expect(
      loadConfig({ ...validEnvironment, PROFILE_EDITOR_ENABLED: 'true' }).PROFILE_EDITOR_ENABLED,
    ).toBe(true);
  });
  it('isolates automatic player linking from generic OTP and requires scoped server access', () => {
    expect(loadConfig(validEnvironment).VIVA_PLAYER_LINK_TENANT_KEY).toBeUndefined();
    const options = {
      ...validEnvironment,
      PUBLIC_OFFER_VERSION: '2026-07-18',
      PERSONAL_DATA_POLICY_VERSION: '2026-07-18',
      VIVA_MODE: 'production',
      TENANT_KEY: 'local-padel',
      VIVA_PLAYER_LINK_TENANT_KEY: 'local-padel',
      PLAYER_IDENTITY_LINK_ENABLED: 'true',
      VIVA_OAUTH_SUBJECT_PROVISIONING_ENABLED: 'true',
      VIVA_OAUTH_ALLOWED_PROVIDERS: 'yandex',
      VIVA_OAUTH_ENABLED: 'true',
      VIVA_OAUTH_REDIRECT_URI: 'https://app.example.test/callback',
      VIVA_OAUTH_SUCCESS_REDIRECT_URL: 'https://app.example.test/',
      VIVA_DELEGATION_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64url'),
    };
    expect(() => loadConfig(options)).toThrow(/VIVA_PLAYER_LINK_TENANT_KEY/);
    const key = 'synthetic-dedicated-player-lookup-fixture';
    const good = { ...options, VIVA_PLAYER_LOOKUP_API_KEY: key };
    const bridge = Buffer.from(Array.from({ length: 32 }, (_, i) => i)).toString('base64url');
    const viaCup = { ...options, CUP_PLAYER_LOOKUP_SECRET: bridge };
    const direct = {
      ...viaCup,
      VIVA_OAUTH_SUBJECT_PROVISIONING_ENABLED: 'false',
      VIVA_OAUTH_ALLOWED_PROVIDERS: 'vkid',
      YANDEX_OAUTH_ENABLED: 'true',
      YANDEX_OAUTH_SUBJECT_PROVISIONING_ENABLED: 'true',
      YANDEX_OAUTH_CLIENT_ID: 'fixture',
      YANDEX_OAUTH_CLIENT_SECRET: 'synthetic-only',
      YANDEX_OAUTH_REDIRECT_URI: 'https://app.example.test/yandex',
    };
    expect(loadConfig(direct).VIVA_OAUTH_SUBJECT_PROVISIONING_ENABLED).toBe(false);
    for (const delta of [
      { VIVA_OAUTH_ALLOWED_PROVIDERS: 'vkid,yandex' },
      { PUBLIC_OFFER_VERSION: 'pending' },
      { PERSONAL_DATA_POLICY_VERSION: 'pending' },
      { VIVA_OAUTH_EXISTING_SUBJECT_BOOTSTRAP_ENABLED: 'true' },
      { YANDEX_OAUTH_SUBJECT_PROVISIONING_ENABLED: 'false' },
      { YANDEX_OAUTH_ENABLED: 'false', YANDEX_OAUTH_SUBJECT_PROVISIONING_ENABLED: 'false' },
      { CUP_PLAYER_LOOKUP_SECRET: undefined, VIVA_PLAYER_LOOKUP_API_KEY: key },
      { TENANT_KEY: 'other' },
      { PLAYER_IDENTITY_LINK_ENABLED: 'false' },
    ])
      expect(() => loadConfig({ ...direct, ...delta })).toThrow(/VIVA_PLAYER_LINK_TENANT_KEY/);
    expect(JSON.stringify(loadConfig(viaCup))).not.toContain(bridge);
    for (const delta of [
      { VIVA_PLAYER_LOOKUP_API_KEY: key },
      { VIVA_PLAYER_CLIENT_ID_CLAIM: 'clientId' },
      { CUP_PLAYER_LOOKUP_SECRET: 'bad' },
      { VIVA_PLAYER_LINK_TENANT_KEY: undefined },
      { JWT_ACCESS_SECRET: bridge },
      { TENANT_KEY: 'other' },
    ])
      expect(() => loadConfig({ ...viaCup, ...delta })).toThrow(/VIVA_PLAYER_LINK_TENANT_KEY/);
    for (const load of [loadWorkerConfig, loadRealtimeConfig])
      expect(() => load(viaCup)).toThrow('API-only');
    const configured = loadConfig(good);
    expect(JSON.stringify(configured)).not.toContain(key);
    expect(configured.VIVA_API_KEY).toBeUndefined();
    expect(configured.VIVA_API_URL).toBeUndefined();
    for (const delta of [
      {
        VIVA_PLAYER_LOOKUP_API_KEY: undefined,
        VIVA_API_KEY: key,
        VIVA_API_URL: 'https://api.vivacrm.ru',
      },
      { VIVA_API_KEY: key },
      { JWT_ACCESS_SECRET: key },
      { VIVA_PLAYER_LOOKUP_API_KEY: 'invalid' },
      { VIVA_PLAYER_LINK_TENANT_KEY: undefined },
      { TENANT_KEY: 'other' },
      { VIVA_AUTH_TENANT_KEY: 'other' },
      { PLAYER_IDENTITY_LINK_ENABLED: 'false' },
      { VIVA_MODE: 'sandbox' },
    ])
      expect(() => loadConfig({ ...good, ...delta })).toThrow(/VIVA_PLAYER_LINK_TENANT_KEY/);
    for (const load of [loadWorkerConfig, loadRealtimeConfig])
      expect(() => load(good)).toThrow('API-only');
    expect(configured.VIVA_PROFILE_PHONE_LINK_ENABLED).toBe(false);
    expect(configured.VIVA_PLAYER_LINK_TENANT_KEY).toBe('local-padel');
  });
  it('requires explicit nonempty, unique Node-RED approvals for local-padel without Mongo', () => {
    const studioId = '00000000-0000-4000-8000-000000000002';
    const approval = {
      id: 'game',
      exerciseId: '00000000-0000-4000-8000-000000000001',
      studioId,
      studioName: 'Club',
      roomName: 'T1',
      startsAt: '2030-01-01T11:00:00Z',
      endsAt: '2030-01-01T12:00:00Z',
      participants: 1,
      waitlist: 0,
      ratingGame: false,
      capacity: 4,
      joinPrice: '2000',
    };
    const settings = {
      ...validEnvironment,
      GAMES_READ_ENABLED: 'true',
      LK1_DISCOVERY_ENABLED: 'true',
      LK1_DISCOVERY_TARGET_TENANT: 'local-padel',
      LK1_DISCOVERY_NODE_RED_APPROVALS: JSON.stringify([approval]),
      LK1_DISCOVERY_STATIONS: JSON.stringify({
        [studioId]: {
          stationId: '00000000-0000-4000-8000-000000000003',
          timeZone: 'Europe/Moscow',
        },
      }),
    };
    expect(loadConfig(settings).LK1_DISCOVERY_NODE_RED_APPROVALS).toEqual([approval]);
    const studio = { studioId, studioName: 'Club', slug: 'club' };
    const policy = { mode: 'MAPPED_PUBLIC', studios: [studio] };
    expect(
      loadConfig({ ...settings, LK1_DISCOVERY_NODE_RED_APPROVALS: JSON.stringify(policy) })
        .LK1_DISCOVERY_NODE_RED_APPROVALS,
    ).toEqual(policy);
    for (const studios of [
      [],
      [studio, studio],
      [{ ...studio, studioId: approval.exerciseId }],
      [{ ...studio, slug: '' }],
    ]) {
      expect(() =>
        loadConfig({
          ...settings,
          LK1_DISCOVERY_NODE_RED_APPROVALS: JSON.stringify({ ...policy, studios }),
        }),
      ).toThrow(/discovery|LK1_DISCOVERY/u);
    }
    for (const delta of [
      { LK1_DISCOVERY_TARGET_TENANT: 'other' },
      { LK1_DISCOVERY_STATIONS: undefined },
      { GAMES_READ_ENABLED: 'false' },
      { LK1_DISCOVERY_SOURCE_TENANT: 'other' },
      { LK1_DISCOVERY_MONGO_URI: 'mongodb://localhost' },
      ...[
        [],
        [approval, approval],
        [approval, { ...approval, id: 'other' }],
        [{ ...approval, id: '*' }],
        [{ ...approval, studioId: approval.exerciseId }],
        [{ ...approval, endsAt: approval.startsAt }],
      ].map((rows) => ({ LK1_DISCOVERY_NODE_RED_APPROVALS: JSON.stringify(rows) })),
    ])
      expect(() => loadConfig({ ...settings, ...delta })).toThrow(/discovery|LK1_DISCOVERY/u);
  });

  it('pins the optional discovery reader to the producer tenant and a unique station map', () => {
    const stationId = '4b2fe49a-1503-4107-8bee-39420abc0001';
    const station = { stationId, timeZone: 'Europe/Moscow' };
    const settings = {
      ...validEnvironment,
      GAMES_READ_ENABLED: 'true',
      LK1_DISCOVERY_ENABLED: 'true',
      LK1_DISCOVERY_MONGO_URI: 'mongodb://127.0.0.1:1',
      LK1_DISCOVERY_SOURCE_TENANT: 'Source_Fixture',
      LK1_DISCOVERY_TARGET_TENANT: 'fixture-target',
      LK1_DISCOVERY_STATIONS: JSON.stringify({ fixture: station }),
    };
    expect(loadConfig(validEnvironment).LK1_DISCOVERY_ENABLED).toBe(false);
    expect(loadConfig(settings)).toMatchObject({
      LK1_DISCOVERY_SOURCE_TENANT: 'Source_Fixture',
      LK1_DISCOVERY_STATIONS: { fixture: station },
    });
    expect(() => loadConfig({ ...settings, LK1_DISCOVERY_STATIONS: undefined })).toThrow(
      /station map/,
    );
    expect(() =>
      loadConfig({
        ...settings,
        LK1_DISCOVERY_STATIONS: JSON.stringify({ fixture: station, duplicate: station }),
      }),
    ).toThrow(/LK1_DISCOVERY_STATIONS/);
    expect(() =>
      loadConfig({
        ...settings,
        LK1_DISCOVERY_STATIONS: JSON.stringify({
          fixture: { ...station, timeZone: 'Unknown/Zone' },
        }),
      }),
    ).toThrow(/LK1_DISCOVERY_STATIONS/);
  });

  it('refuses an auto-confirm duration that diverges from the shared 12-hour deadline', () => {
    expect(loadConfig(validEnvironment).GAME_RESULT_AUTO_CONFIRM_WINDOW_HOURS).toBe(12);
    expect(() =>
      loadConfig({ ...validEnvironment, GAME_RESULT_AUTO_CONFIRM_WINDOW_HOURS: '24' }),
    ).toThrow();
  });

  it('keeps the ЦУП delegation off by default and refuses half of it at boot', () => {
    expect(loadConfig(validEnvironment).CUP_ADMIN_DELEGATION_ENABLED).toBe(false);
    const enabled = {
      ...validEnvironment,
      CUP_ADMIN_DELEGATION_ENABLED: 'true',
      CUP_ADMIN_DELEGATION_TOKEN: 'cup-admin-delegation-token-at-least-32-chars',
      CUP_ADMIN_DELEGATION_ACTOR_ID: '49d4e88c-7d52-4c1c-8f80-2fc99b42f9ca',
      CUP_ADMIN_DELEGATION_TENANT_KEYS: 'local-padel',
    };
    expect(loadConfig(enabled).CUP_ADMIN_DELEGATION_MAX_AGE_SECONDS).toBe(120);
    // Each partial configuration must fail at boot instead of starting an API that cannot serve the
    // only operator console or that would accept an unscoped credential.
    expect(() => loadConfig({ ...enabled, CUP_ADMIN_DELEGATION_TOKEN: undefined })).toThrow(
      'CUP_ADMIN_DELEGATION_ENABLED requires CUP_ADMIN_DELEGATION_TOKEN',
    );
    expect(() => loadConfig({ ...enabled, CUP_ADMIN_DELEGATION_ACTOR_ID: undefined })).toThrow(
      'CUP_ADMIN_DELEGATION_ENABLED requires CUP_ADMIN_DELEGATION_ACTOR_ID',
    );
    expect(() => loadConfig({ ...enabled, CUP_ADMIN_DELEGATION_TENANT_KEYS: ' , ' })).toThrow(
      'CUP_ADMIN_DELEGATION_ENABLED requires CUP_ADMIN_DELEGATION_TENANT_KEYS',
    );
    // One actor id cannot live in two tenants: the audited write carries a composite FK.
    expect(() =>
      loadConfig({ ...enabled, CUP_ADMIN_DELEGATION_TENANT_KEYS: 'local-padel,second-padel' }),
    ).toThrow('supports exactly one CUP_ADMIN_DELEGATION_TENANT_KEYS entry');
  });

  it('keeps the Viva subscription mapping sync off and requires Admin credentials to enable it', () => {
    expect(loadConfig(validEnvironment).VIVA_SUBSCRIPTION_MAPPING_SYNC_ENABLED).toBe(false);
    const enabled = { ...validEnvironment, VIVA_SUBSCRIPTION_MAPPING_SYNC_ENABLED: 'true' };
    expect(() => loadConfig({ ...enabled, VIVA_MODE: 'mock' })).toThrow(
      'VIVA_SUBSCRIPTION_MAPPING_SYNC_ENABLED requires VIVA_MODE=sandbox or production',
    );
    expect(() => loadConfig({ ...enabled, VIVA_MODE: 'sandbox' })).toThrow(
      'VIVA_SUBSCRIPTION_MAPPING_SYNC_ENABLED requires VIVA_API_URL and VIVA_API_KEY',
    );
    expect(
      loadConfig({
        ...enabled,
        VIVA_MODE: 'sandbox',
        VIVA_API_URL: 'https://api.vivacrm.example',
        VIVA_API_KEY: 'synthetic-admin-key',
      }).VIVA_SUBSCRIPTION_MAPPING_SYNC_ENABLED,
    ).toBe(true);
  });

  it('keeps CREATE binding off and requires dedicated references only for its worker', () => {
    expect(loadWorkerConfig(validEnvironment).GAME_CREATE_LOCATION_BINDING_SYNC_ENABLED).toBe(
      false,
    );
    const enabled = { ...validEnvironment, GAME_CREATE_LOCATION_BINDING_SYNC_ENABLED: 'true' };
    expect(() => loadWorkerConfig(enabled)).toThrow('CREATE location binding worker requires');
    // API parsing does not require a worker credential mount.
    expect(loadConfig(enabled).GAME_CREATE_LOCATION_BINDING_SYNC_ENABLED).toBe(true);
    expect(
      loadWorkerConfig({
        ...enabled,
        GAME_CREATE_LOCATION_BINDING_TENANT_ID: '00000000-0000-4000-8000-000000000001',
        GAME_CREATE_LOCATION_BINDING_ADMIN_CREDENTIAL_FILE: '/synthetic/create-location.json',
        LEGACY_GAMES_MONGODB_URI: 'mongodb://synthetic.invalid/fixture',
      }),
    ).toMatchObject({
      GAME_CREATE_LOCATION_BINDING_SYNC_ENABLED: true,
      LEGACY_GAMES_ROSTER_SYNC_ENABLED: false,
    });
    expect(() =>
      loadWorkerConfig({
        ...enabled,
        GAME_CREATE_LOCATION_BINDING_TENANT_ID: '00000000-0000-4000-8000-000000000001',
        GAME_CREATE_LOCATION_BINDING_ADMIN_CREDENTIAL_FILE: 'relative.json',
        LEGACY_GAMES_MONGODB_URI: 'mongodb://synthetic.invalid/fixture',
      }),
    ).toThrow('CREATE location binding worker requires');
  });

  it('enables test courts only in staging with Games commands, and defaults to disabled', () => {
    expect(loadConfig(validEnvironment).GAMES_TEST_COURTS_ENABLED).toBe(false);
    const enabled = {
      ...validEnvironment,
      GAMES_TEST_COURTS_ENABLED: 'true',
      GAMES_READ_ENABLED: 'true',
      GAMES_COMMANDS_ENABLED: 'true',
    };
    expect(loadConfig({ ...enabled, APP_ENV: 'staging' }).GAMES_TEST_COURTS_ENABLED).toBe(true);
    for (const APP_ENV of ['local', 'ci', 'production']) {
      expect(() => loadConfig({ ...enabled, APP_ENV })).toThrow();
    }
    expect(() =>
      loadConfig({ ...enabled, APP_ENV: 'staging', GAMES_COMMANDS_ENABLED: 'false' }),
    ).toThrow('GAMES_TEST_COURTS_ENABLED requires');
  });
  it('parses safe defaults', () => {
    expect(loadConfig(validEnvironment)).toMatchObject({
      APP_ENV: 'ci',
      OUTBOX_PUBLISH_MODE: 'transactional',
      OUTBOX_BATCH_SIZE: 50,
      OUTBOX_CLAIM_TTL_MS: 60_000,
      OUTBOX_CONFIRM_TIMEOUT_MS: 10_000,
      OUTBOX_FAILURE_BACKOFF_MS: 5_000,
      DATABASE_POOL_MAX: 20,
      DATABASE_POOL_WARM_CONNECTIONS: 1,
      REALTIME_MAX_CONNECTIONS: 10_000,
      REALTIME_DATABASE_POOL_MAX: 10,
      REALTIME_DATABASE_POOL_WARM_CONNECTIONS: 2,
      REALTIME_MAX_SUBSCRIPTIONS_PER_CONNECTION: 100,
      REALTIME_MAX_SOCKET_BUFFER_BYTES: 512 * 1_024,
      REALTIME_HEARTBEAT_INTERVAL_MS: 30_000,
      BOOKING_REMINDER_SCHEDULER_ENABLED: false,
      BOOKING_REMINDER_POLL_INTERVAL_MS: 1_000,
      BOOKING_REMINDER_BATCH_SIZE: 20,
      BOOKING_REMINDER_CLAIM_TTL_MS: 60_000,
      BOOKING_REMINDER_DATABASE_TIMEOUT_MS: 5_000,
      BOOKING_REMINDER_HOURS_24_MAX_LATENESS_MS: 21_600_000,
      BOOKING_REMINDER_HOURS_2_MAX_LATENESS_MS: 1_800_000,
      LOCAL_RUNTIME_CONTOUR_ATTESTATION: false,
      VIVA_MODE: 'mock',
      HOME_READ_MODE: 'mock',
      GAMES_READ_ENABLED: false,
      GAMES_COMMANDS_ENABLED: false,
      SUBSCRIPTION_RUNTIME_WARN_MODE: 'OFF',
      SUBSCRIPTION_RUNTIME_TIMEOUT_MS: 3_000,
      SUBSCRIPTION_RUNTIME_DELEGATION_TTL_SECONDS: 30,
      GAMES_RESULTS_WRITE_MODE: 'disabled',
      CUP_RATING_CONSUMER_ENABLED: false,
      LK1_RESULT_BRIDGE_ENABLED: false,
      CUP_PLAYER_LEVEL_PROJECTION_ENABLED: false,
      PARTICIPATION_COMMANDS_ENABLED: false,
      PARTICIPATION_COMMAND_AUTHORIZATION_TTL_SECONDS: 300,
      PARTICIPATION_COMMAND_EXPIRY_WORKER_ENABLED: false,
      PARTICIPATION_COMMAND_EXPIRY_INTERVAL_MS: 60_000,
      PARTICIPATION_COMMAND_EXPIRY_BATCH_SIZE: 100,
      ACTIVITY_HISTORY_GAME_BACKFILL_ENABLED: false,
      LEGACY_GAMES_ROSTER_SYNC_ENABLED: false,
      LEGACY_GAME_COMMAND_BRIDGE_ENABLED: false,
      LEGACY_GAME_IDENTITY_VERIFY_TIMEOUT_MS: 5_000,
      LEGACY_GAMES_ROSTER_SYNC_INTERVAL_MS: 120_000,
      LEGACY_GAME_REMINDERS_SOURCE_ENABLED: false,
      LEGACY_GAME_REMINDERS_MAX_SOURCE_AGE_MS: 600_000,
      LEGACY_GAMES_ROSTER_SYNC_LOOKBACK_DAYS: 1,
      LEGACY_GAMES_ROSTER_SYNC_LOOKAHEAD_DAYS: 42,
      LEGACY_GAMES_ROSTER_SYNC_LIMIT: 200,
      LEGACY_GAMES_PROFILE_PHOTO_SYNC_LOOKBACK_DAYS: 30,
      HOME_PROJECTION_TTL_SECONDS: 300,
      HOME_BASE_SYNC_ENABLED: false,
      HOME_BASE_SYNC_INTERVAL_MS: 120_000,
      HOME_BASE_SYNC_BATCH_SIZE: 20,
      HOME_VIVA_SYNC_ENABLED: false,
      HOME_VIVA_LEGACY_GAME_BRIDGE_ENABLED: false,
      HOME_VIVA_SYNC_INTERVAL_MS: 120_000,
      HOME_VIVA_SYNC_FAILURE_BACKOFF_MS: 300_000,
      COMMUNITY_HOME_SYNC_ENABLED: false,
      COMMUNITY_HOME_SYNC_INTERVAL_MS: 120_000,
      COMMUNITY_HOME_SYNC_BATCH_SIZE: 20,
      PLATFORM_HOME_SYNC_ENABLED: false,
      PLATFORM_HOME_SYNC_INTERVAL_MS: 120_000,
      PLATFORM_HOME_SYNC_BATCH_SIZE: 20,
      COMMUNITIES_READ_MODE: 'mock',
      COMMUNITY_LEGACY_READ_DETAIL_ENABLED: false,
      COMMUNITY_LEGACY_READ_FEED_ENABLED: false,
      COMMUNITY_LEGACY_READ_CHAT_ENABLED: false,
      COMMUNITY_LEGACY_READ_RATING_ENABLED: false,
      COMMUNITY_INVITES_ENABLED: false,
      COMMUNITIES_REALTIME_ENABLED: false,
      COMMUNITY_MEDIA_ENABLED: false,
      COMMUNITY_MEDIA_SCAN_MODE: 'mock',
      COMMUNITY_MEDIA_CLAMAV_PORT: 3310,
      COMMUNITY_MEDIA_CLAMAV_TIMEOUT_MS: 30_000,
      COMMUNITY_MEDIA_POLL_INTERVAL_MS: 2_000,
      COMMUNITY_MEDIA_BATCH_SIZE: 10,
      COMMUNITY_MEDIA_SCAN_MAX_ATTEMPTS: 8,
      COMMUNITY_MEDIA_GC_MAX_ATTEMPTS: 8,
      COMMUNITY_MEDIA_READ_URL_TTL_SECONDS: 300,
      COMMUNITIES_LEGACY_TIMEOUT_MS: 10_000,
      COMMUNITIES_LEGACY_MAX_ATTEMPTS: 2,
      COMMUNITIES_LEGACY_CACHE_TTL_MS: 30_000,
      COMMUNITIES_LEGACY_STALE_TTL_MS: 300_000,
      COMMUNITY_LOGO_MAX_BYTES: 5 * 1_024 * 1_024,
      COMMUNITY_LOGO_MAX_DIMENSION: 512,
      COMMUNITY_LOGO_WEBP_QUALITY: 82,
      COMMUNITY_LOGO_STABLE_DELIVERY_ENABLED: false,
      COMMUNITY_LOGO_COMPATIBILITY_BACKFILL_ENABLED: false,
      PROMOTIONS_READ_MODE: 'mock',
      PROMOTIONS_HERO_PLACEMENT: 'cabinet_home',
      PROMOTIONS_STANDARD_PLACEMENT: 'cabinet_home',
      PROMOTIONS_SYNC_INTERVAL_MS: 120_000,
      PROMOTIONS_SYNC_BATCH_SIZE: 20,
      PROMOTIONS_RECOMMENDATION_TIMER_PAYLOAD_ENABLED: false,
      PROMOTION_ROTATION_INTERVAL_SECONDS: 6,
      PROMOTION_IMAGE_PRIVATE_HTTP_HOSTS: '',
      PROMOTION_IMAGE_MOBILE_WIDTH: 750,
      PROMOTION_IMAGE_MOBILE_HEIGHT: 480,
      PROMOTION_IMAGE_WEBP_QUALITY: 80,
      LOCATION_MEDIA_ENABLED: false,
      GIFT_CERTIFICATE_MEDIA_ENABLED: false,
      GIFT_CERTIFICATE_PAYMENT_MODE: 'disabled',
      GIFT_CERTIFICATE_ISSUANCE_ENABLED: false,
      GIFT_CERTIFICATE_DELIVERY_MODE: 'disabled',
      S3_FORCE_PATH_STYLE: true,
      S3_AUTO_CREATE_BUCKET: false,
      PROFILE_PHOTO_WEBP_QUALITY: 82,
      WEB_PUSH_ENABLED: false,
      WEB_PUSH_ENVIRONMENT: 'SANDBOX',
      WEB_PUSH_ALLOWED_ENDPOINT_ORIGINS: '',
      WEB_PUSH_BATCH_SIZE: 1,
      WEB_PUSH_ENDPOINTS_PER_USER_MAX: 5,
      WEB_PUSH_MAX_ATTEMPTS: 5,
      WEB_PUSH_CIRCUIT_FAILURE_THRESHOLD: 5,
      WEB_PUSH_CIRCUIT_RESET_MS: 30_000,
      MESSAGING_USER_BLOCK_COMMANDS_ENABLED: false,
      REALTIME_EXPECTED_REPLICAS: 1,
      CUP_DEV_AUTH_ENABLED: false,
      AUTH_PHONE_SUBJECT_LINK_ENABLED: false,
      VIVA_OAUTH_EXISTING_SUBJECT_BOOTSTRAP_ENABLED: false,
    });
  });

  it('requires a server token and exact tenant scope when CUP player level projection ingestion is enabled', () => {
    expect(() =>
      loadConfig({ ...validEnvironment, CUP_PLAYER_LEVEL_PROJECTION_ENABLED: 'true' }),
    ).toThrow('requires CUP_PLAYER_LEVEL_PROJECTION_TOKEN');
    expect(() =>
      loadConfig({
        ...validEnvironment,
        CUP_PLAYER_LEVEL_PROJECTION_ENABLED: 'true',
        CUP_PLAYER_LEVEL_PROJECTION_TOKEN: 'x'.repeat(32),
      }),
    ).toThrow('CUP_PLAYER_LEVEL_PROJECTION_TENANT_KEY');
    expect(
      loadConfig({
        ...validEnvironment,
        CUP_PLAYER_LEVEL_PROJECTION_ENABLED: 'true',
        CUP_PLAYER_LEVEL_PROJECTION_TOKEN: 'x'.repeat(32),
        CUP_PLAYER_LEVEL_PROJECTION_TENANT_KEY: 'local-padel',
      }),
    ).toMatchObject({
      CUP_PLAYER_LEVEL_PROJECTION_ENABLED: true,
      CUP_PLAYER_LEVEL_PROJECTION_TENANT_KEY: 'local-padel',
    });
  });

  it('keeps participation commands default-off and requires an exact server boundary', () => {
    expect(() =>
      loadConfig({
        ...validEnvironment,
        APP_ENV: 'staging',
        PARTICIPATION_COMMANDS_ENABLED: 'true',
      }),
    ).toThrow('requires token, tenant key, and principal key');
    expect(() =>
      loadConfig({
        ...validEnvironment,
        APP_ENV: 'staging',
        PARTICIPATION_COMMANDS_ENABLED: 'true',
        PARTICIPATION_COMMAND_TOKEN: 'x'.repeat(32),
        PARTICIPATION_COMMAND_TENANT_KEY: 'local-padel',
      }),
    ).toThrow('principal key');
    expect(
      loadConfig({
        ...validEnvironment,
        APP_ENV: 'staging',
        PARTICIPATION_COMMANDS_ENABLED: 'true',
        PARTICIPATION_COMMAND_TOKEN: 'x'.repeat(32),
        PARTICIPATION_COMMAND_TENANT_KEY: 'local-padel',
        PARTICIPATION_COMMAND_PRINCIPAL_KEY: 'legacy-lk-writer',
      }),
    ).toMatchObject({
      PARTICIPATION_COMMANDS_ENABLED: true,
      PARTICIPATION_COMMAND_TENANT_KEY: 'local-padel',
      PARTICIPATION_COMMAND_PRINCIPAL_KEY: 'legacy-lk-writer',
    });
    expect(() =>
      loadConfig({
        ...validEnvironment,
        APP_ENV: 'production',
        PARTICIPATION_COMMANDS_ENABLED: 'true',
        PARTICIPATION_COMMAND_TOKEN: 'x'.repeat(32),
        PARTICIPATION_COMMAND_TENANT_KEY: 'local-padel',
        PARTICIPATION_COMMAND_PRINCIPAL_KEY: 'legacy-lk-writer',
      }),
    ).not.toThrow('allowed only in local or staging'); // first-version mode: no APP_ENV feature lock
  });

  it('provides a credential-free target fingerprint and keeps attestation local-only', () => {
    expect(
      runtimeContourTargetFingerprint(
        'postgresql://runtime:secret@127.0.0.1:55432/padlhub_chat_verify',
      ),
    ).toBe(
      runtimeContourTargetFingerprint(
        'postgresql://another:credential@127.0.0.1:55432/padlhub_chat_verify',
      ),
    );
    expect(() =>
      runtimeContourTargetFingerprint(
        'postgresql://runtime:secret@127.0.0.1:55432/padlhub_chat_verify?host=remote',
      ),
    ).toThrow('Runtime contour attestation requires query-free dependency URLs');
    expect(() =>
      runtimeContourTargetFingerprint(
        'postgresql://runtime@127.0.0.1:55432/padlhub_chat_verify?password=secret',
      ),
    ).toThrow('Runtime contour attestation requires query-free dependency URLs');
    expect(() =>
      loadConfig({
        ...validEnvironment,
        LOCAL_RUNTIME_CONTOUR_ATTESTATION: 'true',
        DATABASE_URL: 'postgresql://runtime@127.0.0.1:55432/padlhub_chat_verify?password=secret',
      }),
    ).toThrow('Runtime contour attestation requires query-free dependency URLs');
    expect(() =>
      loadConfig({
        ...validEnvironment,
        APP_ENV: 'staging',
        LOCAL_RUNTIME_CONTOUR_ATTESTATION: 'true',
      }),
    ).toThrow('LOCAL_RUNTIME_CONTOUR_ATTESTATION is allowed only in local or ci');
  });

  it('bounds the declared realtime replica count used by monitoring', () => {
    expect(
      loadConfig({ ...validEnvironment, REALTIME_EXPECTED_REPLICAS: '3' })
        .REALTIME_EXPECTED_REPLICAS,
    ).toBe(3);
    expect(() => loadConfig({ ...validEnvironment, REALTIME_EXPECTED_REPLICAS: '0' })).toThrow(
      'Invalid application configuration',
    );
    expect(() => loadConfig({ ...validEnvironment, REALTIME_EXPECTED_REPLICAS: '101' })).toThrow(
      'Invalid application configuration',
    );
  });

  it('requires an explicit replica target for deployed realtime processes', () => {
    expect(() =>
      loadConfig({ ...validEnvironment, APP_ENV: 'staging' }, { realtimeReplicaMonitoring: true }),
    ).toThrow('REALTIME_EXPECTED_REPLICAS must be explicit for deployed realtime');
    expect(
      loadConfig(
        { ...validEnvironment, APP_ENV: 'staging', REALTIME_EXPECTED_REPLICAS: '2' },
        { realtimeReplicaMonitoring: true },
      ).REALTIME_EXPECTED_REPLICAS,
    ).toBe(2);
  });

  it('keeps legacy community experience sections default-off and legacy-only', () => {
    expect(
      loadConfig({
        ...validEnvironment,
        COMMUNITIES_READ_MODE: 'legacy',
        COMMUNITY_LEGACY_READ_DETAIL_ENABLED: 'true',
      }),
    ).toMatchObject({
      COMMUNITY_LEGACY_READ_DETAIL_ENABLED: true,
      COMMUNITY_LEGACY_READ_FEED_ENABLED: false,
    });
    expect(() =>
      loadConfig({
        ...validEnvironment,
        COMMUNITIES_READ_MODE: 'local',
        COMMUNITY_LEGACY_READ_DETAIL_ENABLED: 'true',
      }),
    ).toThrow('COMMUNITY_LEGACY_READ_*_ENABLED requires COMMUNITIES_READ_MODE=legacy');
  });

  it('gates Community Home projection independently from retired Viva Home reads', () => {
    expect(() =>
      loadConfig({
        ...validEnvironment,
        COMMUNITY_HOME_SYNC_ENABLED: 'true',
      }),
    ).toThrow('requires COMMUNITIES_READ_MODE=legacy or local');
    expect(() =>
      loadConfig({
        ...validEnvironment,
        COMMUNITY_HOME_SYNC_ENABLED: 'true',
        COMMUNITIES_READ_MODE: 'local',
      }),
    ).toThrow('COMMUNITY_HOME_SYNC_ENABLED requires media storage');
    expect(
      loadConfig({
        ...validEnvironment,
        COMMUNITY_HOME_SYNC_ENABLED: 'true',
        COMMUNITIES_READ_MODE: 'local',
        S3_ENDPOINT: 'http://minio:9000',
        S3_PUBLIC_ENDPOINT: 'https://media.example.test',
        S3_BUCKET: 'phub-media',
        S3_ACCESS_KEY: 'access',
        S3_SECRET_KEY: 'secret',
      }),
    ).toMatchObject({
      COMMUNITY_HOME_SYNC_ENABLED: true,
      HOME_VIVA_SYNC_ENABLED: false,
      PLATFORM_HOME_SYNC_ENABLED: false,
    });
  });

  it('keeps Communities realtime behind its own flag', () => {
    expect(
      loadConfig({
        ...validEnvironment,
        APP_ENV: 'staging',
        COMMUNITIES_READ_MODE: 'local',
        JWT_REALTIME_SECRET: 'staging-realtime-secret-at-least-32-characters',
        COMMUNITIES_REALTIME_ENABLED: 'true',
      }),
    ).toMatchObject({ COMMUNITIES_REALTIME_ENABLED: true });
    expect(() =>
      loadConfig({
        ...validEnvironment,
        APP_ENV: 'production',
        VIVA_MODE: 'production',
        AUTH_COOKIE_SECURE: 'true',
        TRUSTED_PROXY_CIDRS: '10.0.0.0/24',
        JWT_ACCESS_SECRET: 'prod-access-secret-very-long-and-random-123',
        JWT_REALTIME_SECRET: 'prod-realtime-secret-very-long-and-random-789',
        JWT_REFRESH_SECRET: 'prod-refresh-secret-very-long-and-random-456',
        HOME_READ_MODE: 'projection',
        PUBLIC_OFFER_VERSION: '2026-07-18',
        PERSONAL_DATA_POLICY_VERSION: '2026-07-18',
        COMMUNITIES_READ_MODE: 'local',
        PROMOTIONS_READ_MODE: 'legacy',
        COMMUNITIES_REALTIME_ENABLED: 'true',
      }),
    ).not.toThrow('COMMUNITIES_REALTIME_ENABLED is staging-only'); // first-version mode: no APP_ENV feature lock
    expect(() =>
      loadConfig({
        ...validEnvironment,
        APP_ENV: 'staging',
        COMMUNITIES_READ_MODE: 'local',
        COMMUNITIES_REALTIME_ENABLED: 'true',
      }),
    ).toThrow('COMMUNITIES_REALTIME_ENABLED requires JWT_REALTIME_SECRET');
    expect(() =>
      loadConfig({
        ...validEnvironment,
        APP_ENV: 'staging',
        COMMUNITIES_READ_MODE: 'local',
        COMMUNITIES_REALTIME_ENABLED: 'true',
        JWT_REALTIME_SECRET: validEnvironment.JWT_ACCESS_SECRET,
      }),
    ).toThrow('JWT_REALTIME_SECRET must be distinct');
  });

  it('keeps API and refresh signing secrets out of an enabled staging realtime runtime', () => {
    expect(() =>
      loadRealtimeConfig({
        ...validEnvironment,
        APP_ENV: 'staging',
        COMMUNITIES_READ_MODE: 'local',
        JWT_REALTIME_SECRET: 'staging-realtime-secret-at-least-32-characters',
        COMMUNITIES_REALTIME_ENABLED: 'true',
      }),
    ).toThrow('Realtime runtime must not receive JWT_ACCESS_SECRET or JWT_REFRESH_SECRET');

    expect(() =>
      loadRealtimeConfig({
        ...validEnvironment,
        APP_ENV: 'staging',
        COMMUNITIES_READ_MODE: 'local',
        JWT_ACCESS_SECRET: undefined,
        JWT_REFRESH_SECRET: undefined,
        JWT_REALTIME_SECRET: 'staging-realtime-secret-at-least-32-characters',
        COMMUNITIES_REALTIME_ENABLED: 'true',
      }),
    ).toThrow('REALTIME_EXPECTED_REPLICAS must be explicit for deployed realtime');

    expect(
      loadRealtimeConfig({
        ...validEnvironment,
        APP_ENV: 'staging',
        COMMUNITIES_READ_MODE: 'local',
        JWT_ACCESS_SECRET: undefined,
        JWT_REFRESH_SECRET: undefined,
        JWT_REALTIME_SECRET: 'staging-realtime-secret-at-least-32-characters',
        COMMUNITIES_REALTIME_ENABLED: 'true',
        REALTIME_EXPECTED_REPLICAS: '2',
      }),
    ).toMatchObject({ COMMUNITIES_REALTIME_ENABLED: true, REALTIME_EXPECTED_REPLICAS: 2 });

    expect(() =>
      loadRealtimeConfig({
        ...validEnvironment,
        APP_ENV: 'ci',
        JWT_REALTIME_SECRET: undefined,
        COMMUNITIES_REALTIME_ENABLED: 'false',
      }),
    ).toThrow('Realtime runtime requires JWT_REALTIME_SECRET');
  });

  it('loads a deployed worker without exposing API signing secrets', () => {
    const deployedWorkerEnvironment = {
      ...validEnvironment,
      APP_ENV: 'staging',
      JWT_ACCESS_SECRET: undefined,
      JWT_REFRESH_SECRET: undefined,
      WORKER_RUNTIME_SECRET_ISOLATION_REQUIRED: 'true',
      OUTBOX_PUBLISH_MODE: 'leased',
    };
    const config = loadWorkerConfig(deployedWorkerEnvironment);

    expect(config).toMatchObject({ APP_ENV: 'staging', OUTBOX_PUBLISH_MODE: 'leased' });
    expect(config).not.toHaveProperty('JWT_ACCESS_SECRET');
    expect(config).not.toHaveProperty('JWT_REFRESH_SECRET');
  });

  it('fails closed when a deployed worker receives signing secrets or loses isolation', () => {
    expect(() =>
      loadWorkerConfig({
        ...validEnvironment,
        APP_ENV: 'staging',
        WORKER_RUNTIME_SECRET_ISOLATION_REQUIRED: 'true',
      }),
    ).toThrow('Worker runtime must not receive JWT_ACCESS_SECRET or JWT_REFRESH_SECRET');

    expect(() =>
      loadWorkerConfig({
        ...validEnvironment,
        APP_ENV: 'staging',
        JWT_ACCESS_SECRET: undefined,
        JWT_REFRESH_SECRET: undefined,
      }),
    ).toThrow('Worker runtime requires WORKER_RUNTIME_SECRET_ISOLATION_REQUIRED=true');
  });

  it('requires versioned media dependencies and a real scanner outside local/ci', () => {
    expect(() =>
      loadConfig({
        ...validEnvironment,
        COMMUNITY_MEDIA_ENABLED: 'true',
      }),
    ).toThrow('COMMUNITY_MEDIA_ENABLED requires COMMUNITIES_READ_MODE=local');
    expect(() =>
      loadConfig({
        ...validEnvironment,
        COMMUNITIES_READ_MODE: 'local',
        COMMUNITY_MEDIA_ENABLED: 'true',
      }),
    ).toThrow('COMMUNITY_MEDIA_ENABLED requires versioned media storage');

    const storage = {
      S3_ENDPOINT: 'http://minio:9000',
      S3_PUBLIC_ENDPOINT: 'http://localhost:9000',
      S3_BUCKET: 'phub-media',
      S3_ACCESS_KEY: 'access',
      S3_SECRET_KEY: 'secret',
    } as const;
    expect(
      loadConfig({
        ...validEnvironment,
        ...storage,
        COMMUNITIES_READ_MODE: 'local',
        COMMUNITY_MEDIA_ENABLED: 'true',
      }),
    ).toMatchObject({ COMMUNITY_MEDIA_ENABLED: true, COMMUNITY_MEDIA_SCAN_MODE: 'mock' });
    expect(() =>
      loadConfig({
        ...validEnvironment,
        ...storage,
        APP_ENV: 'staging',
        COMMUNITIES_READ_MODE: 'local',
        COMMUNITY_MEDIA_ENABLED: 'true',
      }),
    ).toThrow('COMMUNITY_MEDIA_ENABLED requires an HTTPS S3_PUBLIC_ENDPOINT origin');
    const stagingStorage = { ...storage, S3_PUBLIC_ENDPOINT: 'https://media.staging.padlhub.test' };
    expect(() =>
      loadConfig({
        ...validEnvironment,
        ...stagingStorage,
        APP_ENV: 'staging',
        COMMUNITIES_READ_MODE: 'local',
        COMMUNITY_MEDIA_ENABLED: 'true',
      }),
    ).toThrow('COMMUNITY_MEDIA_ENABLED requires COMMUNITY_MEDIA_SCAN_MODE=clamav');
    expect(() =>
      loadConfig({
        ...validEnvironment,
        ...stagingStorage,
        APP_ENV: 'staging',
        COMMUNITIES_READ_MODE: 'local',
        COMMUNITY_MEDIA_ENABLED: 'true',
        COMMUNITY_MEDIA_SCAN_MODE: 'clamav',
      }),
    ).toThrow('COMMUNITY_MEDIA_SCAN_MODE=clamav requires COMMUNITY_MEDIA_CLAMAV_HOST');
    expect(
      loadConfig({
        ...validEnvironment,
        ...stagingStorage,
        APP_ENV: 'staging',
        COMMUNITIES_READ_MODE: 'local',
        COMMUNITY_MEDIA_ENABLED: 'true',
        COMMUNITY_MEDIA_SCAN_MODE: 'clamav',
        COMMUNITY_MEDIA_CLAMAV_HOST: 'clamav',
      }),
    ).toMatchObject({
      COMMUNITY_MEDIA_ENABLED: true,
      COMMUNITY_MEDIA_SCAN_MODE: 'clamav',
      COMMUNITY_MEDIA_CLAMAV_HOST: 'clamav',
    });
  });

  it('requires the startup pool warmup to fit inside the configured pool', () => {
    expect(
      loadConfig({
        ...validEnvironment,
        DATABASE_POOL_MAX: '20',
        DATABASE_POOL_WARM_CONNECTIONS: '20',
      }),
    ).toMatchObject({ DATABASE_POOL_MAX: 20, DATABASE_POOL_WARM_CONNECTIONS: 20 });
    expect(() =>
      loadConfig({
        ...validEnvironment,
        DATABASE_POOL_MAX: '10',
        DATABASE_POOL_WARM_CONNECTIONS: '11',
      }),
    ).toThrow('DATABASE_POOL_WARM_CONNECTIONS must not exceed DATABASE_POOL_MAX');
    expect(() =>
      loadConfig({
        ...validEnvironment,
        REALTIME_DATABASE_POOL_MAX: '4',
        REALTIME_DATABASE_POOL_WARM_CONNECTIONS: '5',
      }),
    ).toThrow('REALTIME_DATABASE_POOL_WARM_CONNECTIONS must not exceed REALTIME_DATABASE_POOL_MAX');
  });

  it('keeps leased outbox publication explicit and lease-safe', () => {
    expect(
      loadConfig({
        ...validEnvironment,
        APP_ENV: 'staging',
        OUTBOX_PUBLISH_MODE: 'leased',
      }),
    ).toMatchObject({ OUTBOX_PUBLISH_MODE: 'leased' });
    expect(() =>
      loadConfig({
        ...validEnvironment,
        APP_ENV: 'production',
        OUTBOX_PUBLISH_MODE: 'leased',
      }),
    ).not.toThrow('OUTBOX_PUBLISH_MODE=leased is staging-only'); // first-version mode: no APP_ENV feature lock
    expect(() =>
      loadConfig({
        ...validEnvironment,
        OUTBOX_PUBLISH_MODE: 'leased',
        OUTBOX_CLAIM_TTL_MS: '14000',
        OUTBOX_CONFIRM_TIMEOUT_MS: '10000',
      }),
    ).toThrow('OUTBOX_CLAIM_TTL_MS must exceed OUTBOX_CONFIRM_TIMEOUT_MS by at least 5000ms');
  });

  it('keeps booking reminders off and requires explicit lateness on deployed enablement', () => {
    expect(loadConfig(validEnvironment)).toMatchObject({
      BOOKING_REMINDER_SCHEDULER_ENABLED: false,
      BOOKING_REMINDER_HOURS_24_MAX_LATENESS_MS: 21_600_000,
      BOOKING_REMINDER_HOURS_2_MAX_LATENESS_MS: 1_800_000,
    });
    expect(() =>
      loadConfig({
        ...validEnvironment,
        APP_ENV: 'staging',
        BOOKING_REMINDER_SCHEDULER_ENABLED: 'true',
      }),
    ).toThrow('requires explicit max lateness for HOURS_24 and HOURS_2');
    expect(
      loadConfig({
        ...validEnvironment,
        APP_ENV: 'staging',
        BOOKING_REMINDER_SCHEDULER_ENABLED: 'true',
        BOOKING_REMINDER_HOURS_24_MAX_LATENESS_MS: '7200000',
        BOOKING_REMINDER_HOURS_2_MAX_LATENESS_MS: '900000',
      }),
    ).toMatchObject({
      BOOKING_REMINDER_SCHEDULER_ENABLED: true,
      BOOKING_REMINDER_HOURS_24_MAX_LATENESS_MS: 7_200_000,
      BOOKING_REMINDER_HOURS_2_MAX_LATENESS_MS: 900_000,
    });
    expect(() =>
      loadConfig({
        ...validEnvironment,
        BOOKING_REMINDER_CLAIM_TTL_MS: '10000',
        BOOKING_REMINDER_DATABASE_TIMEOUT_MS: '6000',
      }),
    ).toThrow(
      'BOOKING_REMINDER_CLAIM_TTL_MS must exceed BOOKING_REMINDER_DATABASE_TIMEOUT_MS by at least 5000ms',
    );
  });

  it('gates the result writer and requires a complete worker-only CUP boundary', () => {
    expect(
      loadConfig({
        ...validEnvironment,
        APP_ENV: 'staging',
        GAMES_READ_ENABLED: 'true',
        GAMES_COMMANDS_ENABLED: 'true',
        GAMES_RESULTS_WRITE_MODE: 'local_primary',
      }),
    ).toMatchObject({ GAMES_RESULTS_WRITE_MODE: 'local_primary' });
    expect(() =>
      loadConfig({ ...validEnvironment, GAMES_RESULTS_WRITE_MODE: 'local_primary' }),
    ).toThrow('requires GAMES_COMMANDS_ENABLED=true');
    expect(() =>
      loadConfig({
        ...validEnvironment,
        CUP_RATING_CONSUMER_ENABLED: 'true',
        CUP_RATING_API_URL: 'https://cup.internal',
      }),
    ).toThrow('requires CUP_RATING_API_URL and CUP_RATING_SERVICE_TOKEN');
    expect(() =>
      loadConfig({
        ...validEnvironment,
        LK1_RESULT_BRIDGE_ENABLED: 'true',
        LK1_RESULT_BRIDGE_URL: 'https://padlhub.su',
      }),
    ).toThrow('requires LK1_RESULT_BRIDGE_URL and LK1_RESULT_BRIDGE_TOKEN');
    expect(
      loadConfig({
        ...validEnvironment,
        CUP_RATING_CONSUMER_ENABLED: 'true',
        CUP_RATING_API_URL: 'https://cup.internal',
        CUP_RATING_SERVICE_TOKEN: 'x'.repeat(32),
      }),
    ).toMatchObject({ CUP_RATING_CONSUMER_ENABLED: true });
  });

  it('keeps certificate payment sandbox local and requires complete private media storage', () => {
    expect(
      loadConfig({
        ...validEnvironment,
        APP_ENV: 'local',
        GIFT_CERTIFICATE_PAYMENT_MODE: 'sandbox',
      }),
    ).toMatchObject({ GIFT_CERTIFICATE_PAYMENT_MODE: 'sandbox' });
    expect(() =>
      loadConfig({
        ...validEnvironment,
        APP_ENV: 'staging',
        GIFT_CERTIFICATE_PAYMENT_MODE: 'sandbox',
      }),
    ).toThrow('GIFT_CERTIFICATE_PAYMENT_MODE=sandbox is allowed only in local or ci');
    expect(() =>
      loadConfig({ ...validEnvironment, GIFT_CERTIFICATE_MEDIA_ENABLED: 'true' }),
    ).toThrow('GIFT_CERTIFICATE_MEDIA_ENABLED requires media storage');
    expect(
      loadConfig({
        ...validEnvironment,
        GIFT_CERTIFICATE_MEDIA_ENABLED: 'true',
        S3_ENDPOINT: 'http://minio:9000',
        S3_PUBLIC_ENDPOINT: 'http://localhost:9000',
        S3_BUCKET: 'padlhub-media',
        S3_ACCESS_KEY: 'padlhub',
        S3_SECRET_KEY: 'test-secret',
      }),
    ).toMatchObject({ GIFT_CERTIFICATE_MEDIA_ENABLED: true });
  });

  it('requires complete private S3 delivery when location uploads are enabled', () => {
    expect(() => loadConfig({ ...validEnvironment, LOCATION_MEDIA_ENABLED: 'true' })).toThrow(
      'LOCATION_MEDIA_ENABLED requires media storage',
    );
    expect(
      loadConfig({
        ...validEnvironment,
        LOCATION_MEDIA_ENABLED: 'true',
        S3_ENDPOINT: 'http://minio:9000',
        S3_PUBLIC_ENDPOINT: 'http://localhost:9000',
        S3_BUCKET: 'padlhub-media',
        S3_ACCESS_KEY: 'padlhub',
        S3_SECRET_KEY: 'test-secret',
      }),
    ).toMatchObject({ LOCATION_MEDIA_ENABLED: true });
  });

  it('requires a private artifact store and secret for certificate issuance', () => {
    expect(() =>
      loadConfig({ ...validEnvironment, GIFT_CERTIFICATE_ISSUANCE_ENABLED: 'true' }),
    ).toThrow('GIFT_CERTIFICATE_ISSUANCE_ENABLED requires private artifacts');
    expect(
      loadConfig({
        ...validEnvironment,
        APP_ENV: 'local',
        GIFT_CERTIFICATE_ISSUANCE_ENABLED: 'true',
        GIFT_CERTIFICATE_ACTIVATION_HMAC_SECRET: 'test-gift-certificate-activation-secret',
        GIFT_CERTIFICATE_DELIVERY_MODE: 'sandbox',
        S3_ENDPOINT: 'http://minio:9000',
        S3_PUBLIC_ENDPOINT: 'http://localhost:9000',
        S3_BUCKET: 'padlhub-media',
        S3_ACCESS_KEY: 'padlhub',
        S3_SECRET_KEY: 'test-secret',
      }),
    ).toMatchObject({
      GIFT_CERTIFICATE_ISSUANCE_ENABLED: true,
      GIFT_CERTIFICATE_DELIVERY_MODE: 'sandbox',
    });
    expect(() =>
      loadConfig({
        ...validEnvironment,
        APP_ENV: 'staging',
        GIFT_CERTIFICATE_DELIVERY_MODE: 'sandbox',
      }),
    ).toThrow('GIFT_CERTIFICATE_DELIVERY_MODE=sandbox is allowed only in local or ci');
  });

  it('keeps station support dialogs default-off and requires an explicit provider URL', () => {
    expect(loadConfig(validEnvironment)).toMatchObject({
      SUPPORT_STATIONS_ENABLED: false,
      SUPPORT_LEGACY_TIMEOUT_MS: 8_000,
      SUPPORT_LEGACY_MAX_ATTEMPTS: 2,
    });
    expect(() => loadConfig({ ...validEnvironment, SUPPORT_STATIONS_ENABLED: 'true' })).toThrow(
      'SUPPORT_STATIONS_ENABLED requires SUPPORT_LEGACY_BASE_URL',
    );
    expect(() =>
      loadConfig({
        ...validEnvironment,
        SUPPORT_STATIONS_ENABLED: 'true',
        SUPPORT_LEGACY_BASE_URL: 'https://support.padlhub.test/lk/support',
      }),
    ).toThrow('Station chats require');
    for (const token of [validEnvironment.JWT_ACCESS_SECRET, validEnvironment.JWT_REFRESH_SECRET]) {
      expect(() => loadConfig({ ...validEnvironment, SUPPORT_STATIONS_TOKEN: token })).toThrow(
        'must be dedicated',
      );
    }
    for (const name of [
      'JWT_REALTIME_SECRET',
      'S3_SECRET_KEY',
      'LK1_RESULT_BRIDGE_TOKEN',
      'PROMOTIONS_ENGAGEMENT_SECRET',
    ]) {
      const token = 'synthetic-station-credential-reuse-test';
      expect(() =>
        loadConfig({ ...validEnvironment, [name]: token, SUPPORT_STATIONS_TOKEN: token }),
      ).toThrow('must be dedicated');
    }
    for (const host of [
      '.example.test',
      '*.example.test',
      '127.0.0.1',
      'https://media.example.test',
    ]) {
      expect(() =>
        loadConfig({ ...validEnvironment, SUPPORT_STATIONS_MEDIA_HOST: host }),
      ).toThrow();
    }
    // An insecure contour is accepted only for a loopback host, so the documented staging value
    // cannot pass validation and then throw at client construction inside the API process.
    expect(
      loadConfig({
        ...validEnvironment,
        APP_ENV: 'staging',
        SUPPORT_STATIONS_ENABLED: 'true',
        SUPPORT_STATIONS_TOKEN: 'x'.repeat(32),
        SUPPORT_STATIONS_TENANT_KEY: 'local-padel',
        SUPPORT_LEGACY_BASE_URL: 'http://localhost:3000/support/lk2',
      }),
    ).toMatchObject({ SUPPORT_STATIONS_ENABLED: true });
    expect(() =>
      loadConfig({
        ...validEnvironment,
        APP_ENV: 'staging',
        SUPPORT_STATIONS_ENABLED: 'true',
        SUPPORT_LEGACY_BASE_URL: 'http://support.internal/lk/support',
      }),
    ).toThrow('SUPPORT_LEGACY_BASE_URL must use https outside localhost');
    expect(
      loadConfig({
        ...validEnvironment,
        APP_ENV: 'ci',
        SUPPORT_STATIONS_ENABLED: 'true',
        SUPPORT_STATIONS_TOKEN: 'x'.repeat(32),
        SUPPORT_STATIONS_TENANT_KEY: 'local-padel',
        SUPPORT_LEGACY_BASE_URL: 'https://support.padlhub.test/support/lk2',
        SUPPORT_STATIONS_MEDIA_HOST: 'photos.example.test',
      }),
    ).toMatchObject({ SUPPORT_STATIONS_ENABLED: true });
  });

  it('keeps Games reads off by default', () => {
    expect(
      loadConfig({ ...validEnvironment, APP_ENV: 'staging', GAMES_READ_ENABLED: 'true' }),
    ).toMatchObject({ GAMES_READ_ENABLED: true });
    expect(() =>
      loadConfig({ ...validEnvironment, APP_ENV: 'production', GAMES_READ_ENABLED: 'true' }),
    ).not.toThrow('GAMES_READ_ENABLED is staging-only'); // first-version mode: no APP_ENV feature lock
  });

  it('keeps Games commands off by default', () => {
    expect(
      loadConfig({
        ...validEnvironment,
        APP_ENV: 'staging',
        GAMES_READ_ENABLED: 'true',
        GAMES_COMMANDS_ENABLED: 'true',
      }),
    ).toMatchObject({ GAMES_COMMANDS_ENABLED: true });
    expect(() =>
      loadConfig({
        ...validEnvironment,
        APP_ENV: 'staging',
        GAMES_READ_ENABLED: 'false',
        GAMES_COMMANDS_ENABLED: 'true',
      }),
    ).toThrow('GAMES_COMMANDS_ENABLED requires GAMES_READ_ENABLED=true');
    expect(() =>
      loadConfig({
        ...validEnvironment,
        APP_ENV: 'production',
        GAMES_COMMANDS_ENABLED: 'true',
      }),
    ).not.toThrow('GAMES_COMMANDS_ENABLED is staging-only'); // first-version mode: no APP_ENV feature lock
  });

  it('keeps the managed commercial CREATE contour default-off and WARN-only', () => {
    expect(loadConfig(validEnvironment)).toMatchObject({
      GAME_COMMERCIAL_CREATE_ENABLED: false,
      GAME_COMMERCIAL_CREATE_OWNER_TRANSPORT: 'ADVISORY',
      GAME_COMMERCIAL_CREATE_OWNER_TIMEOUT_MS: 3_000,
    });
    expect(
      loadConfig({
        ...validEnvironment,
        APP_ENV: 'staging',
        GAMES_READ_ENABLED: 'true',
        GAMES_COMMANDS_ENABLED: 'true',
        GAME_COMMERCIAL_CREATE_ENABLED: 'true',
      }),
    ).toMatchObject({ GAME_COMMERCIAL_CREATE_ENABLED: true });
    expect(() =>
      loadConfig({
        ...validEnvironment,
        APP_ENV: 'production',
        GAME_COMMERCIAL_CREATE_ENABLED: 'true',
      }),
    ).not.toThrow('allowed only in local, ci or staging'); // first-version mode: no APP_ENV feature lock
    expect(() =>
      loadConfig({
        ...validEnvironment,
        APP_ENV: 'staging',
        GAME_COMMERCIAL_CREATE_ENABLED: 'true',
      }),
    ).toThrow('requires GAMES_READ_ENABLED and GAMES_COMMANDS_ENABLED');
    expect(() =>
      loadConfig({
        ...validEnvironment,
        APP_ENV: 'staging',
        GAMES_READ_ENABLED: 'true',
        GAMES_COMMANDS_ENABLED: 'true',
        GAME_COMMERCIAL_CREATE_ENABLED: 'true',
        GAME_COMMERCIAL_CREATE_OWNER_TRANSPORT: 'BOOKED_OPERATION',
      }),
    ).toThrow('requires GAME_COMMERCIAL_CREATE_OWNER_BASE_URL');
    expect(() =>
      loadConfig({
        ...validEnvironment,
        APP_ENV: 'staging',
        GAMES_READ_ENABLED: 'true',
        GAMES_COMMANDS_ENABLED: 'true',
        GAME_COMMERCIAL_CREATE_ENABLED: 'true',
        GAME_COMMERCIAL_CREATE_OWNER_TRANSPORT: 'BOOKED_OPERATION',
        GAME_COMMERCIAL_CREATE_OWNER_BASE_URL: 'https://ph-admin.example.test',
      }),
    ).toThrow('not available before the LK1 reserve/confirm approval');
    expect(() =>
      loadConfig({
        ...validEnvironment,
        APP_ENV: 'local',
        GAME_COMMERCIAL_CREATE_OWNER_TRANSPORT: 'BOOKED_OPERATION',
      }),
    ).toThrow('requires GAME_COMMERCIAL_CREATE_ENABLED=true');
    for (const value of ['1', 'TRUE', 'yes', '']) {
      expect(() =>
        loadConfig({ ...validEnvironment, GAME_COMMERCIAL_CREATE_ENABLED: value }),
      ).toThrow('Invalid application configuration');
    }
    expect(() =>
      loadConfig({
        ...validEnvironment,
        GAME_COMMERCIAL_CREATE_OWNER_TRANSPORT: 'MANAGED_SUBSCRIPTION',
      }),
    ).toThrow('Invalid application configuration');
  });

  it('keeps the legacy command bridge default-off and requires both server trust boundaries', () => {
    expect(() =>
      loadConfig({
        ...validEnvironment,
        APP_ENV: 'staging',
        GAMES_READ_ENABLED: 'true',
        GAMES_COMMANDS_ENABLED: 'true',
        LEGACY_GAME_COMMAND_BRIDGE_ENABLED: 'true',
      }),
    ).toThrow('requires bridge and identity-verifier configuration');
    expect(
      loadConfig({
        ...validEnvironment,
        APP_ENV: 'staging',
        GAMES_READ_ENABLED: 'true',
        GAMES_COMMANDS_ENABLED: 'true',
        LEGACY_GAME_COMMAND_BRIDGE_ENABLED: 'true',
        LEGACY_GAME_COMMAND_BRIDGE_TOKEN: 'node-red-bridge-token-at-least-32-characters',
        LEGACY_GAME_IDENTITY_VERIFY_URL: 'https://cup.example.test/api/internal/lk/identity/verify',
        LEGACY_GAME_IDENTITY_VERIFY_TOKEN: 'cup-verifier-token-at-least-32-characters',
      }),
    ).toMatchObject({
      LEGACY_GAME_COMMAND_BRIDGE_ENABLED: true,
      LEGACY_GAME_IDENTITY_VERIFY_TIMEOUT_MS: 5_000,
    });
    expect(() =>
      loadConfig({
        ...validEnvironment,
        APP_ENV: 'production',
        GAMES_READ_ENABLED: 'true',
        GAMES_COMMANDS_ENABLED: 'true',
        LEGACY_GAME_COMMAND_BRIDGE_ENABLED: 'true',
        LEGACY_GAME_COMMAND_BRIDGE_TOKEN: 'node-red-bridge-token-at-least-32-characters',
        LEGACY_GAME_IDENTITY_VERIFY_URL: 'https://cup.example.test/api/internal/lk/identity/verify',
        LEGACY_GAME_IDENTITY_VERIFY_TOKEN: 'cup-verifier-token-at-least-32-characters',
      }),
    ).not.toThrow('GAMES_READ_ENABLED is staging-only'); // first-version mode: no APP_ENV feature lock
  });

  it('permits the anonymized public roster bridge in read-only local and staging runtimes', () => {
    expect(() =>
      loadConfig({
        ...validEnvironment,
        LEGACY_GAMES_ROSTER_SYNC_ENABLED: 'true',
      }),
    ).not.toThrow('allowed only in local or staging'); // first-version mode: no APP_ENV feature lock
    expect(() =>
      loadConfig({
        ...validEnvironment,
        APP_ENV: 'local',
        GAMES_READ_ENABLED: 'true',
        LEGACY_GAMES_ROSTER_SYNC_ENABLED: 'true',
      }),
    ).toThrow('Local legacy roster sync requires the public anonymized source');
    expect(
      loadConfig({
        ...validEnvironment,
        APP_ENV: 'local',
        GAMES_READ_ENABLED: 'true',
        LEGACY_GAMES_ROSTER_SYNC_ENABLED: 'true',
        LEGACY_GAMES_ROSTER_SYNC_SOURCE: 'public',
        LEGACY_GAMES_ROSTER_SYNC_TENANT_KEY: 'local-padel',
      }),
    ).toMatchObject({
      LEGACY_GAMES_ROSTER_SYNC_ENABLED: true,
      LEGACY_GAMES_ROSTER_SYNC_SOURCE: 'public',
    });
    expect(() =>
      loadConfig({
        ...validEnvironment,
        APP_ENV: 'staging',
        LEGACY_GAMES_ROSTER_SYNC_ENABLED: 'true',
      }),
    ).toThrow('LEGACY_GAMES_ROSTER_SYNC_ENABLED requires GAMES_READ_ENABLED=true');
    expect(() =>
      loadConfig({
        ...validEnvironment,
        APP_ENV: 'staging',
        GAMES_READ_ENABLED: 'true',
        LEGACY_GAMES_ROSTER_SYNC_ENABLED: 'true',
        LEGACY_GAMES_ROSTER_SYNC_SOURCE: 'mongo',
      }),
    ).toThrow('LEGACY_GAMES_ROSTER_SYNC_ENABLED requires LEGACY_GAMES_MONGODB_URI');
    expect(
      loadConfig({
        ...validEnvironment,
        APP_ENV: 'staging',
        GAMES_READ_ENABLED: 'true',
        LEGACY_GAMES_ROSTER_SYNC_ENABLED: 'true',
        LEGACY_GAMES_ROSTER_SYNC_SOURCE: 'mongo',
        LEGACY_GAMES_MONGODB_URI: 'mongodb://readonly:secret@mongo.test/games',
        LEGACY_GAMES_ROSTER_SYNC_TENANT_KEY: 'staging-padel',
      }),
    ).toMatchObject({
      LEGACY_GAMES_ROSTER_SYNC_ENABLED: true,
      LEGACY_GAMES_ROSTER_SYNC_SOURCE: 'mongo',
    });
    expect(
      loadConfig({
        ...validEnvironment,
        APP_ENV: 'staging',
        GAMES_READ_ENABLED: 'true',
        GAMES_COMMANDS_ENABLED: 'false',
        LEGACY_GAMES_ROSTER_SYNC_ENABLED: 'true',
        LEGACY_GAMES_ROSTER_SYNC_SOURCE: 'public',
        LEGACY_GAMES_ROSTER_SYNC_TENANT_KEY: 'staging-padel',
      }),
    ).toMatchObject({
      LEGACY_GAMES_ROSTER_SYNC_ENABLED: true,
      LEGACY_GAMES_ROSTER_SYNC_SOURCE: 'public',
      GAMES_COMMANDS_ENABLED: false,
    });
    expect(() =>
      loadConfig({
        ...validEnvironment,
        APP_ENV: 'staging',
        GAMES_READ_ENABLED: 'true',
        GAMES_COMMANDS_ENABLED: 'true',
        LEGACY_GAMES_ROSTER_SYNC_ENABLED: 'true',
        LEGACY_GAMES_ROSTER_SYNC_SOURCE: 'public',
        LEGACY_GAMES_ROSTER_SYNC_TENANT_KEY: 'staging-padel',
      }),
    ).toThrow('Staging public legacy roster sync requires GAMES_COMMANDS_ENABLED=false');
  });

  it('gates LK1 archive reads independently of legacy game writes', () => {
    const env = {
      ...validEnvironment,
      APP_ENV: 'local',
      VIVA_MODE: 'sandbox',
      VIVA_OAUTH_ENABLED: 'true',
      VIVA_OAUTH_REDIRECT_URI: 'https://lk.padlhub.test/oauth/callback',
      VIVA_OAUTH_SUCCESS_REDIRECT_URL: 'https://lk.padlhub.test/',
      VIVA_DELEGATION_ENCRYPTION_KEY: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
      ACTIVITY_HISTORY_ENABLED: 'true',
      ACTIVITY_HISTORY_SYNC_ENABLED: 'true',
    };
    expect(loadConfig(env).ACTIVITY_HISTORY_LK1_RESULTS_ENABLED).toBe(false);
    expect(loadConfig(env).ACTIVITY_HISTORY_ADMIN_SYNC_ENABLED).toBe(false);
    const admin = {
      ...env,
      ACTIVITY_HISTORY_ADMIN_SYNC_ENABLED: 'true',
      VIVA_API_URL: 'https://admin.example.test',
      VIVA_API_KEY: 'synthetic',
    };
    expect(loadConfig(admin).ACTIVITY_HISTORY_ADMIN_SYNC_ENABLED).toBe(true);
    expect(loadConfig(admin).VIVA_PROFILE_RECOVERY_ENABLED).toBe(false);
    const recovery = {
      ...admin,
      APP_ENV: 'production',
      JWT_ACCESS_SECRET: 'a'.repeat(48),
      JWT_REFRESH_SECRET: 'b'.repeat(48),
      AUTH_COOKIE_SECURE: 'true',
      TRUSTED_PROXY_CIDRS: '10.0.0.0/24',
      HOME_READ_MODE: 'projection',
      COMMUNITIES_READ_MODE: 'local',
      PROMOTIONS_READ_MODE: 'legacy',
      PUBLIC_OFFER_VERSION: '2026-07-18',
      PERSONAL_DATA_POLICY_VERSION: '2026-07-18',
      VIVA_MODE: 'production',
      VIVA_API_URL: 'https://api.vivacrm.ru',
      SUBSCRIPTION_RUNTIME_DELEGATION_PRIVATE_KEYS: '{}',
      SUBSCRIPTION_RUNTIME_DELEGATION_ACTIVE_KEY_ID: 'test-key',
      SUBSCRIPTION_RUNTIME_DELEGATION_ISSUER: 'test-api',
      SUBSCRIPTION_RUNTIME_DELEGATION_AUDIENCE: 'test-lk1',
      VIVA_PROFILE_PHONE_LINK_ENABLED: 'true',
      VIVA_PROFILE_RECOVERY_ENABLED: 'true',
    };
    expect(loadConfig(recovery)).toMatchObject({
      VIVA_PROFILE_RECOVERY_ENABLED: true,
      ACTIVITY_HISTORY_GAME_BACKFILL_ENABLED: false,
      GAMES_READ_ENABLED: false,
    });
    for (const delta of [
      { ACTIVITY_HISTORY_ADMIN_SYNC_ENABLED: 'false' },
      { VIVA_PROFILE_PHONE_LINK_ENABLED: 'false' },
      { SUBSCRIPTION_RUNTIME_DELEGATION_PRIVATE_KEYS: undefined },
      { SUBSCRIPTION_RUNTIME_DELEGATION_ACTIVE_KEY_ID: undefined },
      { SUBSCRIPTION_RUNTIME_DELEGATION_ISSUER: undefined },
      { SUBSCRIPTION_RUNTIME_DELEGATION_AUDIENCE: undefined },
      { VIVA_API_URL: 'https://other.invalid' },
      { VIVA_MODE: 'sandbox' },
      { APP_ENV: 'staging' },
      { VIVA_TIMEOUT_MS: '30000' },
    ]) {
      expect(() => loadConfig({ ...recovery, ...delta })).toThrow('VIVA_PROFILE_RECOVERY_ENABLED');
    }
    for (const delta of [
      { ACTIVITY_HISTORY_SYNC_ENABLED: 'false' },
      { VIVA_AUTH_TENANT_KEY: 'other' },
      { VIVA_API_KEY: '' },
    ]) {
      expect(() => loadConfig({ ...admin, ...delta })).toThrow(
        'ACTIVITY_HISTORY_ADMIN_SYNC_ENABLED',
      );
    }
    const active = { ...env, ACTIVITY_HISTORY_LK1_RESULTS_ENABLED: 'true' };
    expect(loadConfig(active)).toMatchObject({
      ACTIVITY_HISTORY_LK1_RESULTS_ENABLED: true,
      ACTIVITY_HISTORY_GAME_BACKFILL_ENABLED: false,
    });
    for (const delta of [{ ACTIVITY_HISTORY_SYNC_ENABLED: 'false' }]) {
      expect(() => loadConfig({ ...active, ...delta })).toThrow(
        'ACTIVITY_HISTORY_LK1_RESULTS_ENABLED',
      );
    }
  });

  it('enables activity history game backfill independently from continuous roster sync', () => {
    const configured = loadConfig({
      ...validEnvironment,
      APP_ENV: 'local',
      VIVA_MODE: 'sandbox',
      VIVA_OAUTH_ENABLED: 'true',
      VIVA_OAUTH_REDIRECT_URI: 'https://lk.padlhub.test/oauth/callback',
      VIVA_OAUTH_SUCCESS_REDIRECT_URL: 'https://lk.padlhub.test/',
      VIVA_DELEGATION_ENCRYPTION_KEY: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
      GAMES_READ_ENABLED: 'true',
      ACTIVITY_HISTORY_ENABLED: 'true',
      ACTIVITY_HISTORY_SYNC_ENABLED: 'true',
      ACTIVITY_HISTORY_GAME_BACKFILL_ENABLED: 'true',
      LEGACY_GAMES_ROSTER_SYNC_SOURCE: 'public',
      LEGACY_GAMES_ROSTER_SYNC_TENANT_KEY: 'local-padel',
    });
    expect(configured).toMatchObject({
      ACTIVITY_HISTORY_GAME_BACKFILL_ENABLED: true,
      LEGACY_GAMES_ROSTER_SYNC_ENABLED: false,
    });
    expect(() =>
      loadConfig({
        ...validEnvironment,
        APP_ENV: 'local',
        GAMES_READ_ENABLED: 'true',
        ACTIVITY_HISTORY_ENABLED: 'true',
        ACTIVITY_HISTORY_GAME_BACKFILL_ENABLED: 'true',
        LEGACY_GAMES_ROSTER_SYNC_SOURCE: 'public',
        LEGACY_GAMES_ROSTER_SYNC_TENANT_KEY: 'local-padel',
      }),
    ).toThrow('ACTIVITY_HISTORY_GAME_BACKFILL_ENABLED requires ACTIVITY_HISTORY_SYNC_ENABLED=true');
  });

  it('accepts the provider viewer phone from the client only over a certified Viva OAuth transport', () => {
    expect(() =>
      loadConfig({ ...validEnvironment, CUP_IDENTITY_CLIENT_PHONE_SYNC_ENABLED: 'true' }),
    ).toThrow(
      'CUP_IDENTITY_CLIENT_PHONE_SYNC_ENABLED requires Viva OAuth and VIVA_MODE=sandbox or production',
    );
    expect(
      loadConfig({
        ...validEnvironment,
        APP_ENV: 'staging',
        VIVA_MODE: 'sandbox',
        VIVA_OAUTH_ENABLED: 'true',
        VIVA_OAUTH_REDIRECT_URI: 'https://lk.padlhub.test/oauth/callback',
        VIVA_OAUTH_SUCCESS_REDIRECT_URL: 'https://lk.padlhub.test/',
        VIVA_DELEGATION_ENCRYPTION_KEY: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
        CUP_IDENTITY_CLIENT_PHONE_SYNC_ENABLED: 'true',
      }),
    ).toMatchObject({
      CUP_IDENTITY_CLIENT_PHONE_SYNC_ENABLED: true,
    });
  });

  it('keeps authenticated subject linking off unless the real Viva OTP transport is selected', () => {
    expect(() =>
      loadConfig({ ...validEnvironment, AUTH_PHONE_SUBJECT_LINK_ENABLED: 'true' }),
    ).toThrow('AUTH_PHONE_SUBJECT_LINK_ENABLED requires VIVA_MODE=sandbox or production');
    expect(
      loadConfig({
        ...validEnvironment,
        VIVA_MODE: 'sandbox',
        AUTH_PHONE_SUBJECT_LINK_ENABLED: 'true',
      }),
    ).toMatchObject({ AUTH_PHONE_SUBJECT_LINK_ENABLED: true });
  });

  it('gates the targeted Viva Home Game bridge independently from continuous roster sync', () => {
    expect(() =>
      loadConfig({
        ...validEnvironment,
        APP_ENV: 'local',
        HOME_VIVA_LEGACY_GAME_BRIDGE_ENABLED: 'true',
      }),
    ).toThrow('requires HOME_VIVA_SYNC_ENABLED=true');
    expect(() =>
      loadConfig({
        ...validEnvironment,
        APP_ENV: 'local',
        HOME_VIVA_SYNC_ENABLED: 'true',
        HOME_VIVA_LEGACY_GAME_BRIDGE_ENABLED: 'true',
      }),
    ).toThrow('requires GAMES_READ_ENABLED=true');
    expect(() =>
      loadConfig({
        ...validEnvironment,
        APP_ENV: 'local',
        VIVA_MODE: 'sandbox',
        VIVA_OAUTH_ENABLED: 'true',
        VIVA_OAUTH_REDIRECT_URI: 'https://lk.padlhub.test/oauth/callback',
        VIVA_OAUTH_SUCCESS_REDIRECT_URL: 'https://lk.padlhub.test/',
        VIVA_DELEGATION_ENCRYPTION_KEY: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
        HOME_VIVA_SYNC_ENABLED: 'true',
        HOME_VIVA_LEGACY_GAME_BRIDGE_ENABLED: 'true',
        GAMES_READ_ENABLED: 'true',
        LEGACY_GAMES_ROSTER_SYNC_ENABLED: 'false',
        LEGACY_GAMES_ROSTER_SYNC_SOURCE: 'public',
        LEGACY_GAMES_ROSTER_SYNC_TENANT_KEY: 'local-padel',
      }),
    ).toThrow('HOME_VIVA_SYNC_ENABLED is retired');
    expect(() =>
      loadConfig({
        ...validEnvironment,
        APP_ENV: 'ci',
        HOME_VIVA_SYNC_ENABLED: 'true',
        HOME_VIVA_LEGACY_GAME_BRIDGE_ENABLED: 'true',
        GAMES_READ_ENABLED: 'true',
        LEGACY_GAMES_ROSTER_SYNC_SOURCE: 'public',
        LEGACY_GAMES_ROSTER_SYNC_TENANT_KEY: 'ci-padel',
      }),
    ).not.toThrow('allowed only in local or staging'); // first-version mode: no APP_ENV feature lock
  });

  it('keeps the dedicated legacy reminder source off by default and requires exact dependencies', () => {
    expect(loadConfig(validEnvironment).LEGACY_GAME_REMINDERS_SOURCE_ENABLED).toBe(false);
    expect(() =>
      loadConfig({ ...validEnvironment, LEGACY_GAME_REMINDERS_SOURCE_ENABLED: 'true' }),
    ).toThrow('requires notification scenarios');
    expect(() =>
      loadConfig({
        ...validEnvironment,
        LEGACY_GAME_REMINDERS_SOURCE_ENABLED: 'true',
        NOTIFICATION_SCENARIOS_ENABLED: 'true',
      }),
    ).toThrow('requires dedicated Mongo URI and tenant key');
    expect(
      loadConfig({
        ...validEnvironment,
        APP_ENV: 'staging',
        LEGACY_GAME_REMINDERS_SOURCE_ENABLED: 'true',
        NOTIFICATION_SCENARIOS_ENABLED: 'true',
        LEGACY_GAME_REMINDERS_MONGODB_URI: 'mongodb://example.invalid/games',
        LEGACY_GAME_REMINDERS_TENANT_KEY: 'padel',
      }),
    ).toMatchObject({
      LEGACY_GAME_REMINDERS_SOURCE_ENABLED: true,
      LEGACY_GAMES_ROSTER_SYNC_ENABLED: false,
    });
  });

  it('allows the synthetic CUP operator code only in a fully explicit local runtime', () => {
    expect(() =>
      loadConfig({
        ...validEnvironment,
        CUP_DEV_AUTH_ENABLED: 'true',
        CUP_DEV_AUTH_PHONE_E164: '+79990000001',
        CUP_DEV_AUTH_OTP_CODE: '0000',
      }),
    ).toThrow('CUP_DEV_AUTH_ENABLED is allowed only in APP_ENV=local');
    expect(() =>
      loadConfig({
        ...validEnvironment,
        APP_ENV: 'local',
        CUP_DEV_AUTH_ENABLED: 'true',
      }),
    ).toThrow('CUP dev auth requires an explicit phone and OTP code');
    expect(
      loadConfig({
        ...validEnvironment,
        APP_ENV: 'local',
        CUP_DEV_AUTH_ENABLED: 'true',
        CUP_DEV_AUTH_PHONE_E164: '+79990000001',
        CUP_DEV_AUTH_OTP_CODE: '0000',
      }),
    ).toMatchObject({
      CUP_DEV_AUTH_ENABLED: true,
      CUP_DEV_AUTH_PHONE_E164: '+79990000001',
      CUP_DEV_AUTH_OTP_CODE: '0000',
    });
  });

  it('rejects the retired real Viva Home server synchronization gate', () => {
    expect(() =>
      loadConfig({
        ...validEnvironment,
        VIVA_MODE: 'sandbox',
        HOME_VIVA_SYNC_ENABLED: 'true',
      }),
    ).toThrow('HOME_VIVA_SYNC_ENABLED is retired');
  });

  it.each(['CUP_IDENTITY_CLIENT_PHONE_SYNC_ENABLED', 'CUP_IDENTITY_PROFILE_LINK_ENABLED'])(
    'refuses %s in the scoped Web rollout',
    (flag) => {
      expect(() =>
        loadConfig({
          ...validEnvironment,
          VIVA_DIRECT_READ_SCOPE: 'LOCAL_PADEL_WEB',
          [flag]: 'true',
        }),
      ).toThrow('LOCAL_PADEL_WEB requires');
    },
  );

  it('refuses scoped photo sync without the Web scope and both enabling gates', () => {
    for (const overrides of [
      {},
      { VIVA_DIRECT_READ_SCOPE: 'LOCAL_PADEL_WEB', VIVA_DIRECT_READ_ENABLED: 'true' },
      { VIVA_DIRECT_READ_SCOPE: 'LOCAL_PADEL_WEB', PROFILE_PHOTO_CLIENT_SYNC_ENABLED: 'true' },
    ]) {
      expect(() =>
        loadConfig({
          ...validEnvironment,
          LOCAL_PADEL_WEB_PHOTO_SYNC_ENABLED: 'true',
          ...overrides,
        }),
      ).toThrow('LOCAL_PADEL_WEB_PHOTO_SYNC_ENABLED requires');
    }
  });

  it('keeps browser Viva reads behind both the real provider and OAuth delegation gates', () => {
    expect(() => loadConfig({ ...validEnvironment, VIVA_DIRECT_READ_ENABLED: 'true' })).toThrow(
      'VIVA_DIRECT_READ_ENABLED requires VIVA_MODE=sandbox or production',
    );
    expect(() =>
      loadConfig({
        ...validEnvironment,
        VIVA_MODE: 'sandbox',
        VIVA_DIRECT_READ_ENABLED: 'true',
      }),
    ).toThrow('VIVA_DIRECT_READ_ENABLED requires VIVA_OAUTH_ENABLED=true');
  });

  it('gates existing-subject OAuth bootstrap independently from browser Viva reads', () => {
    expect(() =>
      loadConfig({
        ...validEnvironment,
        VIVA_OAUTH_EXISTING_SUBJECT_BOOTSTRAP_ENABLED: 'true',
      }),
    ).toThrow(
      'VIVA_OAUTH_EXISTING_SUBJECT_BOOTSTRAP_ENABLED requires VIVA_MODE=sandbox or production',
    );
    expect(() =>
      loadConfig({
        ...validEnvironment,
        VIVA_MODE: 'sandbox',
        VIVA_OAUTH_EXISTING_SUBJECT_BOOTSTRAP_ENABLED: 'true',
      }),
    ).toThrow('VIVA_OAUTH_EXISTING_SUBJECT_BOOTSTRAP_ENABLED requires VIVA_OAUTH_ENABLED=true');
    expect(
      loadConfig({
        ...validEnvironment,
        VIVA_MODE: 'sandbox',
        VIVA_OAUTH_ENABLED: 'true',
        VIVA_OAUTH_REDIRECT_URI:
          'https://api.example.test/user/api/v1/local-padel/auth/viva/callback',
        VIVA_OAUTH_SUCCESS_REDIRECT_URL: 'https://app.example.test/',
        VIVA_DELEGATION_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64url'),
        VIVA_OAUTH_EXISTING_SUBJECT_BOOTSTRAP_ENABLED: 'true',
      }),
    ).toMatchObject({
      VIVA_DIRECT_READ_ENABLED: false,
      VIVA_OAUTH_EXISTING_SUBJECT_BOOTSTRAP_ENABLED: true,
    });
  });

  it('gates Yandex-only subject provisioning behind an explicit real-provider contour', () => {
    expect(() =>
      loadConfig({
        ...validEnvironment,
        VIVA_OAUTH_SUBJECT_PROVISIONING_ENABLED: 'true',
      }),
    ).toThrow('VIVA_OAUTH_SUBJECT_PROVISIONING_ENABLED requires VIVA_MODE=sandbox or production');
    expect(() =>
      loadConfig({
        ...validEnvironment,
        VIVA_MODE: 'sandbox',
        VIVA_OAUTH_SUBJECT_PROVISIONING_ENABLED: 'true',
      }),
    ).toThrow('VIVA_OAUTH_SUBJECT_PROVISIONING_ENABLED requires VIVA_OAUTH_ENABLED=true');
    expect(() =>
      loadConfig({
        ...validEnvironment,
        VIVA_MODE: 'sandbox',
        VIVA_OAUTH_ENABLED: 'true',
        VIVA_OAUTH_REDIRECT_URI:
          'https://api.example.test/user/api/v1/local-padel/auth/viva/callback',
        VIVA_OAUTH_SUCCESS_REDIRECT_URL: 'https://app.example.test/',
        VIVA_DELEGATION_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64url'),
        VIVA_OAUTH_SUBJECT_PROVISIONING_ENABLED: 'true',
        PUBLIC_OFFER_VERSION: '2026-07-18',
        PERSONAL_DATA_POLICY_VERSION: '2026-07-18',
      }),
    ).toThrow(
      'VIVA_OAUTH_SUBJECT_PROVISIONING_ENABLED requires VIVA_OAUTH_ALLOWED_PROVIDERS=yandex',
    );
    expect(() =>
      loadConfig({
        ...validEnvironment,
        VIVA_MODE: 'sandbox',
        VIVA_OAUTH_ENABLED: 'true',
        VIVA_OAUTH_ALLOWED_PROVIDERS: 'yandex',
        VIVA_OAUTH_REDIRECT_URI:
          'https://api.example.test/user/api/v1/local-padel/auth/viva/callback',
        VIVA_OAUTH_SUCCESS_REDIRECT_URL: 'https://app.example.test/',
        VIVA_DELEGATION_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64url'),
        VIVA_OAUTH_SUBJECT_PROVISIONING_ENABLED: 'true',
      }),
    ).toThrow('Published legal document versions are required for OAuth subject provisioning');
    expect(
      loadConfig({
        ...validEnvironment,
        VIVA_MODE: 'sandbox',
        VIVA_OAUTH_ENABLED: 'true',
        VIVA_OAUTH_ALLOWED_PROVIDERS: 'yandex',
        VIVA_OAUTH_REDIRECT_URI:
          'https://api.example.test/user/api/v1/local-padel/auth/viva/callback',
        VIVA_OAUTH_SUCCESS_REDIRECT_URL: 'https://app.example.test/',
        VIVA_DELEGATION_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64url'),
        VIVA_OAUTH_SUBJECT_PROVISIONING_ENABLED: 'true',
        PUBLIC_OFFER_VERSION: '2026-07-18',
        PERSONAL_DATA_POLICY_VERSION: '2026-07-18',
      }),
    ).toMatchObject({
      VIVA_OAUTH_ALLOWED_PROVIDERS: 'yandex',
      VIVA_OAUTH_SUBJECT_PROVISIONING_ENABLED: true,
      VIVA_OAUTH_EXISTING_SUBJECT_BOOTSTRAP_ENABLED: false,
    });
  });

  it('requires complete VAPID and endpoint encryption secrets when Web Push is enabled', () => {
    expect(() => loadConfig({ ...validEnvironment, WEB_PUSH_ENABLED: 'true' })).toThrow(
      'WEB_PUSH_ENABLED requires runtime secrets',
    );
    expect(() =>
      loadConfig({
        ...validEnvironment,
        WEB_PUSH_ENABLED: 'true',
        WEB_PUSH_VAPID_SUBJECT: 'mailto:ops@padlhub.test',
        WEB_PUSH_VAPID_PUBLIC_KEY: 'public-vapid-key',
        WEB_PUSH_VAPID_PRIVATE_KEY: 'private-vapid-key',
        NOTIFICATION_ENDPOINT_ENCRYPTION_KEYS: JSON.stringify({
          v1: Buffer.alloc(32, 7).toString('base64'),
        }),
      }),
    ).toThrow('WEB_PUSH_ENABLED requires WEB_PUSH_ALLOWED_ENDPOINT_ORIGINS');
    expect(
      loadConfig({
        ...validEnvironment,
        WEB_PUSH_ENABLED: 'true',
        WEB_PUSH_VAPID_SUBJECT: 'mailto:ops@padlhub.test',
        WEB_PUSH_VAPID_PUBLIC_KEY: 'public-vapid-key',
        WEB_PUSH_VAPID_PRIVATE_KEY: 'private-vapid-key',
        WEB_PUSH_ALLOWED_ENDPOINT_ORIGINS:
          'https://push.example.test, https://fcm.googleapis.com:443',
        NOTIFICATION_ENDPOINT_ENCRYPTION_KEYS: JSON.stringify({
          v1: Buffer.alloc(32, 7).toString('base64'),
        }),
      }),
    ).toMatchObject({
      WEB_PUSH_ENABLED: true,
      WEB_PUSH_ALLOWED_ENDPOINT_ORIGINS: 'https://push.example.test,https://fcm.googleapis.com',
      NOTIFICATION_ENDPOINT_ACTIVE_KEY_ID: 'v1',
    });
    expect(() =>
      loadConfig({
        ...validEnvironment,
        WEB_PUSH_ENABLED: 'true',
        WEB_PUSH_VAPID_SUBJECT: 'mailto:ops@padlhub.test',
        WEB_PUSH_VAPID_PUBLIC_KEY: 'public-vapid-key',
        WEB_PUSH_VAPID_PRIVATE_KEY: 'private-vapid-key',
        WEB_PUSH_ALLOWED_ENDPOINT_ORIGINS: 'https://127.0.0.1',
        NOTIFICATION_ENDPOINT_ENCRYPTION_KEYS: JSON.stringify({
          v1: Buffer.alloc(32, 7).toString('base64'),
        }),
      }),
    ).toThrow('public credential-free HTTPS origins on port 443 only');
    expect(() =>
      loadConfig({
        ...validEnvironment,
        WEB_PUSH_ALLOWED_ENDPOINT_ORIGINS: 'https://[::1]',
      }),
    ).toThrow('public credential-free HTTPS origins on port 443 only');
    expect(() =>
      loadConfig({
        ...validEnvironment,
        WEB_PUSH_ALLOWED_ENDPOINT_ORIGINS: 'https://push.example.test:8443',
      }),
    ).toThrow('port 443 only');
    expect(() =>
      loadConfig({
        ...validEnvironment,
        WEB_PUSH_ALLOWED_ENDPOINT_ORIGINS: 'https://*.example.test',
      }),
    ).toThrow('port 443 only');
    expect(() =>
      loadConfig({
        ...validEnvironment,
        WEB_PUSH_BATCH_SIZE: '101',
      }),
    ).toThrow('Invalid application configuration');
    expect(
      loadConfig({
        ...validEnvironment,
        WEB_PUSH_ENDPOINTS_PER_USER_MAX: '20',
      }).WEB_PUSH_ENDPOINTS_PER_USER_MAX,
    ).toBe(20);
    expect(() =>
      loadConfig({
        ...validEnvironment,
        WEB_PUSH_ENDPOINTS_PER_USER_MAX: '21',
      }),
    ).toThrow('Invalid application configuration');
  });

  it('keeps FCM disabled by default and requires server-side configuration before enabling it', () => {
    expect(loadConfig(validEnvironment).FCM_ENABLED).toBe(false);
    expect(() => loadConfig({ ...validEnvironment, FCM_ENABLED: 'true' })).toThrow(
      'FCM_ENABLED requires runtime configuration',
    );
  });

  it('loads private Web Push material from mounted secret files', () => {
    const directory = mkdtempSync(join(tmpdir(), 'phub-web-push-config-'));
    const privateKeyPath = join(directory, 'vapid-private-key');
    const endpointKeyringPath = join(directory, 'endpoint-keyring.json');
    writeFileSync(privateKeyPath, 'private-vapid-key\n', { mode: 0o600 });
    writeFileSync(
      endpointKeyringPath,
      JSON.stringify({ v1: Buffer.alloc(32, 8).toString('base64') }),
      { mode: 0o600 },
    );
    try {
      expect(
        loadConfig({
          ...validEnvironment,
          WEB_PUSH_ENABLED: 'true',
          WEB_PUSH_VAPID_SUBJECT: 'mailto:ops@padlhub.test',
          WEB_PUSH_VAPID_PUBLIC_KEY: 'public-vapid-key',
          WEB_PUSH_ALLOWED_ENDPOINT_ORIGINS: 'https://push.example.test',
          WEB_PUSH_VAPID_PRIVATE_KEY_FILE: privateKeyPath,
          NOTIFICATION_ENDPOINT_ENCRYPTION_KEYS_FILE: endpointKeyringPath,
        }),
      ).toMatchObject({
        WEB_PUSH_ENABLED: true,
        WEB_PUSH_VAPID_PRIVATE_KEY: 'private-vapid-key',
        NOTIFICATION_ENDPOINT_ACTIVE_KEY_ID: 'v1',
      });
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('rejects retired Home sync before evaluating its former storage requirements', () => {
    expect(() =>
      loadConfig(
        {
          ...validEnvironment,
          VIVA_MODE: 'sandbox',
          VIVA_OAUTH_ENABLED: 'true',
          VIVA_OAUTH_REDIRECT_URI: 'https://lk.padlhub.test/oauth/callback',
          VIVA_OAUTH_SUCCESS_REDIRECT_URL: 'https://lk.padlhub.test/',
          VIVA_DELEGATION_ENCRYPTION_KEY: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
          HOME_VIVA_SYNC_ENABLED: 'true',
        },
        { profilePhotoStorage: true },
      ),
    ).toThrow('HOME_VIVA_SYNC_ENABLED is retired');
  });

  it('requires media storage when client-assisted profile photo writes are enabled', () => {
    expect(() =>
      loadConfig({
        ...validEnvironment,
        PROFILE_PHOTO_CLIENT_SYNC_ENABLED: 'true',
      }),
    ).toThrow('PROFILE_PHOTO_CLIENT_SYNC_ENABLED requires media storage');
  });

  it('requires worker media storage when profile photo maintenance is enabled', () => {
    expect(() =>
      loadConfig(
        {
          ...validEnvironment,
          PROFILE_PHOTO_MAINTENANCE_ENABLED: 'true',
        },
        { profilePhotoStorage: true },
      ),
    ).toThrow('PROFILE_PHOTO_MAINTENANCE_ENABLED requires media storage');
  });

  it('requires worker media storage for community-logo rollback backfill', () => {
    expect(() =>
      loadConfig(
        {
          ...validEnvironment,
          COMMUNITY_LOGO_COMPATIBILITY_BACKFILL_ENABLED: 'true',
        },
        { profilePhotoStorage: true },
      ),
    ).toThrow('COMMUNITY_LOGO_COMPATIBILITY_BACKFILL_ENABLED requires media storage');
  });

  it('rejects simultaneous stable delivery and rollback backfill', () => {
    expect(() =>
      loadConfig({
        ...validEnvironment,
        COMMUNITY_LOGO_STABLE_DELIVERY_ENABLED: 'true',
        COMMUNITY_LOGO_COMPATIBILITY_BACKFILL_ENABLED: 'true',
        S3_ENDPOINT: 'http://minio:9000',
        S3_PUBLIC_ENDPOINT: 'https://media.padlhub.test',
        S3_BUCKET: 'phub-media',
        S3_ACCESS_KEY: 'test-access',
        S3_SECRET_KEY: 'test-secret',
      }),
    ).toThrow('requires stable delivery disabled');
  });

  it('requires media storage before stable community-logo delivery can be enabled', () => {
    expect(() =>
      loadConfig({
        ...validEnvironment,
        COMMUNITY_LOGO_STABLE_DELIVERY_ENABLED: 'true',
      }),
    ).toThrow('COMMUNITY_LOGO_STABLE_DELIVERY_ENABLED requires media storage');
  });

  it('rejects the retired server-side Viva Home synchronization path', () => {
    expect(() =>
      loadConfig({
        ...validEnvironment,
        VIVA_MODE: 'sandbox',
        VIVA_OAUTH_ENABLED: 'true',
        VIVA_OAUTH_REDIRECT_URI: 'https://lk.padlhub.test/oauth/callback',
        VIVA_OAUTH_SUCCESS_REDIRECT_URL: 'https://lk.padlhub.test/',
        VIVA_DELEGATION_ENCRYPTION_KEY: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
        HOME_VIVA_SYNC_ENABLED: 'true',
      }),
    ).toThrow('HOME_VIVA_SYNC_ENABLED is retired');
  });

  it('rejects a Viva delegation key that is not 32-byte base64url', () => {
    expect(() =>
      loadConfig({
        ...validEnvironment,
        VIVA_MODE: 'sandbox',
        VIVA_OAUTH_ENABLED: 'true',
        VIVA_OAUTH_REDIRECT_URI: 'https://lk.padlhub.test/oauth/callback',
        VIVA_OAUTH_SUCCESS_REDIRECT_URL: 'https://lk.padlhub.test/',
        VIVA_DELEGATION_ENCRYPTION_KEY: 'not-a-valid-key',
      }),
    ).toThrow('Viva delegation encryption key must be 32-byte base64url');
  });

  it('requires private responsive-media storage when legacy CUP promotions are enabled', () => {
    expect(() =>
      loadConfig(
        { ...validEnvironment, PROMOTIONS_READ_MODE: 'legacy' },
        { profilePhotoStorage: true },
      ),
    ).toThrow('PROMOTIONS_READ_MODE=legacy requires media storage');
  });

  it('keeps CUP Block 2 as the explicit Home promotion source', () => {
    expect(
      loadConfig({
        ...validEnvironment,
        PROMOTIONS_HERO_PLACEMENT: 'cabinet_home',
        PROMOTIONS_STANDARD_PLACEMENT: 'cabinet_home',
      }),
    ).toMatchObject({
      PROMOTIONS_HERO_PLACEMENT: 'cabinet_home',
      PROMOTIONS_STANDARD_PLACEMENT: 'cabinet_home',
    });
  });

  it('keeps private HTTP promotion media staging-only', () => {
    expect(
      loadConfig({
        ...validEnvironment,
        APP_ENV: 'staging',
        PROMOTION_IMAGE_PRIVATE_HTTP_HOSTS: 'phab-showcase',
      }),
    ).toMatchObject({ PROMOTION_IMAGE_PRIVATE_HTTP_HOSTS: 'phab-showcase' });
    expect(() =>
      loadConfig({
        ...validEnvironment,
        APP_ENV: 'production',
        VIVA_MODE: 'production',
        AUTH_COOKIE_SECURE: 'true',
        TRUSTED_PROXY_CIDRS: '10.0.0.0/24',
        JWT_ACCESS_SECRET: 'prod-access-secret-very-long-and-random-123',
        JWT_REFRESH_SECRET: 'prod-refresh-secret-very-long-and-random-456',
        HOME_READ_MODE: 'projection',
        PUBLIC_OFFER_VERSION: '2026-07-18',
        PERSONAL_DATA_POLICY_VERSION: '2026-07-18',
        COMMUNITIES_READ_MODE: 'legacy',
        PROMOTIONS_READ_MODE: 'legacy',
        PROMOTION_IMAGE_PRIVATE_HTTP_HOSTS: 'phab-showcase',
      }),
    ).toThrow('PROMOTION_IMAGE_PRIVATE_HTTP_HOSTS is forbidden in production');
  });

  it('rejects incomplete secrets', () => {
    expect(() => loadConfig({ ...validEnvironment, JWT_ACCESS_SECRET: 'short' })).toThrow(
      'Invalid application configuration',
    );
  });

  it('parses mock-only extra dev phones and rejects them elsewhere', () => {
    expect(
      loadConfig({
        ...validEnvironment,
        AUTH_DEV_EXTRA_PHONES_E164: ' +79990000002, +79990000003 ',
      }).AUTH_DEV_EXTRA_PHONES_E164,
    ).toEqual(['+79990000002', '+79990000003']);
    expect(loadConfig(validEnvironment).AUTH_DEV_EXTRA_PHONES_E164).toEqual([]);
    expect(() =>
      loadConfig({ ...validEnvironment, AUTH_DEV_EXTRA_PHONES_E164: '89990000002' }),
    ).toThrow('Invalid application configuration');
    expect(() =>
      loadConfig({ ...validEnvironment, AUTH_DEV_EXTRA_PHONES_E164: '+79990000001' }),
    ).toThrow('AUTH_DEV_EXTRA_PHONES_E164 must not repeat');
    expect(() =>
      loadConfig({
        ...validEnvironment,
        AUTH_DEV_EXTRA_PHONES_E164: '+79990000002,+79990000002',
      }),
    ).toThrow('AUTH_DEV_EXTRA_PHONES_E164 must not repeat');
    expect(() =>
      loadConfig({
        ...validEnvironment,
        VIVA_MODE: 'disabled',
        AUTH_DEV_EXTRA_PHONES_E164: '+79990000002',
      }),
    ).toThrow('AUTH_DEV_EXTRA_PHONES_E164 requires VIVA_MODE=mock');
  });

  it('forbids mock Viva in production', () => {
    expect(() => loadConfig({ ...validEnvironment, APP_ENV: 'production' })).toThrow(
      'VIVA_MODE=mock is forbidden in production',
    );
  });

  it('requires a secure session cookie in production', () => {
    expect(() =>
      loadConfig({ ...validEnvironment, APP_ENV: 'production', VIVA_MODE: 'production' }),
    ).toThrow('AUTH_COOKIE_SECURE=true is required in production');
  });

  it('requires an explicit trusted proxy boundary in production', () => {
    expect(() =>
      loadConfig({
        ...validEnvironment,
        APP_ENV: 'production',
        VIVA_MODE: 'production',
        AUTH_COOKIE_SECURE: 'true',
      }),
    ).toThrow('TRUSTED_PROXY_CIDRS is required in production');
  });

  it('rejects placeholder JWT secrets in production', () => {
    expect(() =>
      loadConfig({
        ...validEnvironment,
        APP_ENV: 'production',
        VIVA_MODE: 'production',
        AUTH_COOKIE_SECURE: 'true',
        TRUSTED_PROXY_CIDRS: '10.0.0.0/24',
      }),
    ).toThrow('Production JWT secrets must be distinct non-placeholder values');
  });

  it('requires the persisted Home projection in production', () => {
    expect(() =>
      loadConfig({
        ...validEnvironment,
        APP_ENV: 'production',
        VIVA_MODE: 'production',
        AUTH_COOKIE_SECURE: 'true',
        TRUSTED_PROXY_CIDRS: '10.0.0.0/24',
        JWT_ACCESS_SECRET: 'prod-access-secret-very-long-and-random-123',
        JWT_REFRESH_SECRET: 'prod-refresh-secret-very-long-and-random-456',
      }),
    ).toThrow('HOME_READ_MODE=projection is required in production');
  });

  it('requires published legal document versions in production', () => {
    expect(() =>
      loadConfig({
        ...validEnvironment,
        APP_ENV: 'production',
        VIVA_MODE: 'production',
        AUTH_COOKIE_SECURE: 'true',
        TRUSTED_PROXY_CIDRS: '10.0.0.0/24',
        JWT_ACCESS_SECRET: 'prod-access-secret-very-long-and-random-123',
        JWT_REFRESH_SECRET: 'prod-refresh-secret-very-long-and-random-456',
        HOME_READ_MODE: 'projection',
      }),
    ).toThrow('Published legal document versions are required in production');
  });

  it('forbids synthetic community memberships in production', () => {
    expect(() =>
      loadConfig({
        ...validEnvironment,
        APP_ENV: 'production',
        VIVA_MODE: 'production',
        AUTH_COOKIE_SECURE: 'true',
        TRUSTED_PROXY_CIDRS: '10.0.0.0/24',
        JWT_ACCESS_SECRET: 'prod-access-secret-very-long-and-random-123',
        JWT_REFRESH_SECRET: 'prod-refresh-secret-very-long-and-random-456',
        HOME_READ_MODE: 'projection',
        PUBLIC_OFFER_VERSION: '2026-07-18',
        PERSONAL_DATA_POLICY_VERSION: '2026-07-18',
      }),
    ).toThrow('COMMUNITIES_READ_MODE=mock is forbidden in production');
  });

  it('keeps the CUP policy registry default-off and requires complete config', () => {
    expect(loadConfig(validEnvironment)).toMatchObject({
      SUBSCRIPTION_POLICY_REGISTRY_ENABLED: false,
    });
    expect(() =>
      loadConfig({ ...validEnvironment, SUBSCRIPTION_POLICY_REGISTRY_ENABLED: 'true' }),
    ).toThrow('requires base URL and integration token');
    const enabled = {
      ...validEnvironment,
      APP_ENV: 'staging',
      SUBSCRIPTION_POLICY_REGISTRY_ENABLED: 'true',
      SUBSCRIPTION_POLICY_REGISTRY_BASE_URL: 'https://ph-admin.example.test',
      SUBSCRIPTION_POLICY_REGISTRY_INTEGRATION_TOKEN: 'x'.repeat(32),
    } as const;
    expect(loadConfig(enabled)).toMatchObject({
      SUBSCRIPTION_POLICY_REGISTRY_ENABLED: true,
      SUBSCRIPTION_POLICY_REGISTRY_TIMEOUT_MS: 3_000,
    });
    expect(() => loadConfig({ ...enabled, APP_ENV: 'production' })).not.toThrow(
      'not activated for production',
    );
  });

  it('keeps subscription-runtime WARN default-off and rejects non-WARN modes', () => {
    expect(loadConfig(validEnvironment)).toMatchObject({ SUBSCRIPTION_RUNTIME_WARN_MODE: 'OFF' });
    expect(() =>
      loadConfig({ ...validEnvironment, SUBSCRIPTION_RUNTIME_WARN_MODE: 'ENFORCE' }),
    ).toThrow('Invalid application configuration');
  });

  it('requires a complete local or staging WARN boundary configuration', () => {
    expect(() =>
      loadConfig({
        ...validEnvironment,
        APP_ENV: 'local',
        SUBSCRIPTION_RUNTIME_WARN_MODE: 'WARN',
      }),
    ).toThrow('requires complete boundary configuration');

    const warnEnvironment = {
      ...validEnvironment,
      APP_ENV: 'staging',
      SUBSCRIPTION_RUNTIME_WARN_MODE: 'WARN',
      SUBSCRIPTION_RUNTIME_BASE_URL: 'https://ph-admin.example.test',
      SUBSCRIPTION_RUNTIME_INTEGRATION_TOKEN: 'x'.repeat(32),
      SUBSCRIPTION_RUNTIME_DELEGATION_PRIVATE_KEYS: JSON.stringify({
        'test-key': [
          ['-----BEGIN', 'PRIVATE KEY-----'].join(' '),
          'source-only-fixture',
          ['-----END', 'PRIVATE KEY-----'].join(' '),
        ].join('\n'),
      }),
      SUBSCRIPTION_RUNTIME_DELEGATION_ACTIVE_KEY_ID: 'test-key',
      SUBSCRIPTION_RUNTIME_DELEGATION_ISSUER: 'https://api.padlhub.test',
      SUBSCRIPTION_RUNTIME_DELEGATION_AUDIENCE: 'ph-admin-subscription-runtime',
    } as const;
    expect(loadConfig(warnEnvironment)).toMatchObject({
      SUBSCRIPTION_RUNTIME_WARN_MODE: 'WARN',
      SUBSCRIPTION_RUNTIME_CIRCUIT_FAILURE_THRESHOLD: 3,
      SUBSCRIPTION_RUNTIME_CIRCUIT_RESET_MS: 30_000,
      SUBSCRIPTION_RUNTIME_DELEGATION_ACTIVE_KEY_ID: 'test-key',
    });
    expect(() => loadConfig({ ...warnEnvironment, APP_ENV: 'ci' })).toThrow(
      'allowed only in local or staging',
    );
    expect(() => loadConfig({ ...warnEnvironment, APP_ENV: 'production' })).toThrow(
      'allowed only in local or staging',
    );
    expect(() =>
      loadConfig({
        ...warnEnvironment,
        SUBSCRIPTION_RUNTIME_DELEGATION_ACTIVE_KEY_ID: 'missing-key',
      }),
    ).toThrow('must select a PKCS8 private key');
    expect(() =>
      loadConfig({
        ...warnEnvironment,
        SUBSCRIPTION_RUNTIME_CIRCUIT_FAILURE_THRESHOLD: '0',
      }),
    ).toThrow('Invalid application configuration');
    expect(() =>
      loadConfig({
        ...warnEnvironment,
        SUBSCRIPTION_RUNTIME_CIRCUIT_RESET_MS: '999',
      }),
    ).toThrow('Invalid application configuration');
  });

  it('requires a dedicated secret when community invites are enabled', () => {
    expect(() =>
      loadConfig({
        ...validEnvironment,
        COMMUNITY_INVITES_ENABLED: 'true',
      }),
    ).toThrow('COMMUNITY_INVITES_ENABLED requires COMMUNITIES_READ_MODE=local');

    expect(() =>
      loadConfig({
        ...validEnvironment,
        COMMUNITIES_READ_MODE: 'local',
        COMMUNITY_INVITES_ENABLED: 'true',
      }),
    ).toThrow(
      'COMMUNITY_INVITES_ENABLED requires COMMUNITY_INVITE_TOKEN_KEYS and COMMUNITY_INVITE_ACTIVE_KEY_ID',
    );

    expect(() =>
      loadConfig({
        ...validEnvironment,
        COMMUNITIES_READ_MODE: 'local',
        COMMUNITY_INVITES_ENABLED: 'true',
        COMMUNITY_INVITE_TOKEN_KEYS: JSON.stringify({
          current: Buffer.alloc(32, 7).toString('base64'),
        }),
        COMMUNITY_INVITE_ACTIVE_KEY_ID: 'missing',
      }),
    ).toThrow('COMMUNITY_INVITE_ACTIVE_KEY_ID must select a configured token key');

    expect(
      loadConfig({
        ...validEnvironment,
        COMMUNITIES_READ_MODE: 'local',
        COMMUNITY_INVITES_ENABLED: 'true',
        COMMUNITY_INVITE_TOKEN_KEYS: JSON.stringify({
          current: Buffer.alloc(32, 7).toString('base64'),
        }),
        COMMUNITY_INVITE_ACTIVE_KEY_ID: 'current',
      }),
    ).toMatchObject({ COMMUNITY_INVITES_ENABLED: true, COMMUNITY_INVITE_ACTIVE_KEY_ID: 'current' });
  });
});

describe('independent training registration composition', () => {
  const training = {
    ...validEnvironment,
    APP_ENV: 'local',
    VIVA_MODE: 'sandbox',
    TRAINING_REGISTRATION_ENABLED: 'true',
    VIVA_OAUTH_ENABLED: 'true',
    VIVA_AUTH_TENANT_KEY: 'iSkq6G',
    VIVA_OAUTH_REDIRECT_URI: 'https://lk.padlhub.test/oauth/callback',
    VIVA_OAUTH_SUCCESS_REDIRECT_URL: 'https://lk.padlhub.test/',
    VIVA_DELEGATION_ENCRYPTION_KEY: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
    GAME_COMMERCIAL_JOIN_OWNER_BASE_URL: 'https://padlhub.su',
    SUBSCRIPTION_RUNTIME_DELEGATION_PRIVATE_KEYS: JSON.stringify({
      'fixture-key': [
        ['-----BEGIN', 'PRIVATE KEY-----'].join(' '),
        'source-only-fixture',
        ['-----END', 'PRIVATE KEY-----'].join(' '),
      ].join('\n'),
    }),
    SUBSCRIPTION_RUNTIME_DELEGATION_ACTIVE_KEY_ID: 'fixture-key',
    SUBSCRIPTION_RUNTIME_DELEGATION_ISSUER: 'https://api.padlhub.test',
    SUBSCRIPTION_RUNTIME_DELEGATION_AUDIENCE: 'lk-booked-operation-owner',
  };
  it('defaults off, permits complete independent composition, never enables WARN/game commands', () => {
    expect(loadConfig(validEnvironment).TRAINING_REGISTRATION_ENABLED).toBe(false);
    expect(loadConfig(training)).toMatchObject({
      TRAINING_REGISTRATION_ENABLED: true,
      SUBSCRIPTION_RUNTIME_WARN_MODE: 'OFF',
      GAMES_COMMANDS_ENABLED: false,
    });
  });
  it('refuses missing signer/actor/malformed keys and untrusted origin', () => {
    for (const delta of [
      { SUBSCRIPTION_RUNTIME_DELEGATION_PRIVATE_KEYS: undefined },
      { VIVA_OAUTH_ENABLED: 'false' },
      { VIVA_AUTH_TENANT_KEY: 'foreign' },
      { VIVA_MODE: 'mock' },
      { SUBSCRIPTION_RUNTIME_DELEGATION_PRIVATE_KEYS: '[]' },
      { SUBSCRIPTION_RUNTIME_DELEGATION_ACTIVE_KEY_ID: 'missing' },
      { GAME_COMMERCIAL_JOIN_OWNER_BASE_URL: 'https://padlhub.su/other' },
      { GAME_COMMERCIAL_JOIN_OWNER_BASE_URL: 'http://foreign.invalid' },
    ])
      expect(() => loadConfig({ ...training, ...delta })).toThrow();
  });
});

it('monthly purchase admission remains default-off and requires a complete dedicated owner contract', () => {
  expect(loadConfig(validEnvironment).MONTHLY_SUBSCRIPTION_PURCHASE_ENABLED).toBe(false);
  expect(loadConfig(validEnvironment).MONTHLY_SUBSCRIPTION_OWNER_TIMEOUT_MS).toBe(10000);
  expect(() =>
    loadConfig({ ...validEnvironment, MONTHLY_SUBSCRIPTION_PURCHASE_ENABLED: 'true' }),
  ).toThrow('MONTHLY_SUBSCRIPTION_PURCHASE_ENABLED requires');
  for (const timeout of ['99', '10001'])
    expect(() =>
      loadConfig({ ...validEnvironment, MONTHLY_SUBSCRIPTION_OWNER_TIMEOUT_MS: timeout }),
    ).toThrow();
});

it('monthly payment launch origins default to the reviewed lk2 set and accept only exact HTTPS origins', () => {
  const base = loadConfig(validEnvironment);
  expect(base.MONTHLY_SUBSCRIPTION_LAUNCH_ORIGINS).toBe('');
  expect(monthlySubscriptionLaunchOrigins(base)).toEqual(
    base.APP_ENV === 'production'
      ? ['https://lk2.padlhub.su']
      : ['https://lk2.padlhub.su', 'https://lk.nano.padlhub.su'],
  );
  expect(
    monthlySubscriptionLaunchOrigins({
      APP_ENV: 'production',
      MONTHLY_SUBSCRIPTION_LAUNCH_ORIGINS: '',
    }),
  ).toEqual(['https://lk2.padlhub.su']);
  expect(
    monthlySubscriptionLaunchOrigins({
      APP_ENV: 'staging',
      MONTHLY_SUBSCRIPTION_LAUNCH_ORIGINS: '',
    }),
  ).toEqual(['https://lk2.padlhub.su', 'https://lk.nano.padlhub.su']);
  const configured = loadConfig({
    ...validEnvironment,
    MONTHLY_SUBSCRIPTION_LAUNCH_ORIGINS:
      ' https://lk2.padlhub.su , https://test.lk2.padlhub.su,https://lk2.padlhub.su ',
  });
  expect(configured.MONTHLY_SUBSCRIPTION_LAUNCH_ORIGINS).toBe(
    'https://lk2.padlhub.su,https://test.lk2.padlhub.su',
  );
  expect(monthlySubscriptionLaunchOrigins(configured)).toEqual([
    'https://lk2.padlhub.su',
    'https://test.lk2.padlhub.su',
  ]);
  // Browsers send the ASCII (punycode) form; only that exact spelling is accepted.
  expect(
    loadConfig({
      ...validEnvironment,
      MONTHLY_SUBSCRIPTION_LAUNCH_ORIGINS: 'https://xn--e1aybc.lk2.padlhub.su',
    }).MONTHLY_SUBSCRIPTION_LAUNCH_ORIGINS,
  ).toBe('https://xn--e1aybc.lk2.padlhub.su');
  for (const origins of [
    'http://test.lk2.padlhub.su',
    'https://test.lk2.padlhub.su/',
    'https://test.lk2.padlhub.su/user',
    'https://*.lk2.padlhub.su',
    'https://user:pass@test.lk2.padlhub.su',
    'https://TEST.lk2.padlhub.su',
    'https://test.lk2.padlhub.su:443',
    'https://test.lk2.padlhub.su:8443',
    'https://test.lk2.padlhub.su.',
    'https://тест.lk2.padlhub.su',
    'https://127.0.0.1',
    'https://localhost',
    'https://stand.localhost',
    'https://intranet',
    'test.lk2.padlhub.su',
    'https://lk2.padlhub.su,ftp://test.lk2.padlhub.su',
  ])
    expect(
      () => loadConfig({ ...validEnvironment, MONTHLY_SUBSCRIPTION_LAUNCH_ORIGINS: origins }),
      origins,
    ).toThrow('MONTHLY_SUBSCRIPTION_LAUNCH_ORIGINS must contain exact public HTTPS origins only');
});

it('keeps residency product configuration explicit and never enables a mock fallback', () => {
  expect(loadConfig(validEnvironment).VIVA_RESIDENCY_PRODUCT_ID).toBe('');
  const productId = '0f2a7c4e-1b3d-4e5f-8a90-123456789abc';
  const configured = {
    ...validEnvironment,
    VIVA_MODE: 'sandbox',
    VIVA_API_URL: 'https://api.vivacrm.test',
    VIVA_API_KEY: 'synthetic-server-key',
    VIVA_RESIDENCY_PRODUCT_ID: productId,
  };
  expect(loadConfig(configured).VIVA_RESIDENCY_PRODUCT_ID).toBe(productId);
  expect(() => loadConfig({ ...configured, VIVA_MODE: 'mock' })).toThrow(
    'VIVA_RESIDENCY_PRODUCT_ID requires VIVA_MODE=sandbox or production',
  );
  expect(() => loadConfig({ ...configured, VIVA_API_URL: '' })).toThrow(
    'VIVA_RESIDENCY_PRODUCT_ID requires VIVA_API_URL and VIVA_API_KEY',
  );
  expect(() => loadConfig({ ...configured, VIVA_API_KEY: undefined })).toThrow(
    'VIVA_RESIDENCY_PRODUCT_ID requires VIVA_API_URL and VIVA_API_KEY',
  );
  expect(() => loadConfig({ ...configured, VIVA_RESIDENCY_PRODUCT_ID: 'invented-id' })).toThrow();
});

describe('profile native read configuration', () => {
  it('keeps the Android profile read disabled by default with a bounded freshness window', () => {
    const parsed = loadConfig(validEnvironment);
    expect(parsed.PROFILE_NATIVE_READ_ENABLED).toBe(false);
    expect(parsed.PROFILE_OBSERVATION_MAX_AGE_SECONDS).toBe(900);

    expect(
      loadConfig({ ...validEnvironment, PROFILE_NATIVE_READ_ENABLED: 'true' })
        .PROFILE_NATIVE_READ_ENABLED,
    ).toBe(true);
    expect(
      loadConfig({ ...validEnvironment, PROFILE_OBSERVATION_MAX_AGE_SECONDS: '60' })
        .PROFILE_OBSERVATION_MAX_AGE_SECONDS,
    ).toBe(60);
    for (const invalid of ['29', '3601', 'not-a-number']) {
      expect(() =>
        loadConfig({ ...validEnvironment, PROFILE_OBSERVATION_MAX_AGE_SECONDS: invalid }),
      ).toThrow();
    }
  });
});
