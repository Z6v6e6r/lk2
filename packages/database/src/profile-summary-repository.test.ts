import { describe, expect, it, vi } from 'vitest';

import {
  createProfileSummaryRepository,
  ProfilePhotoGrantStaleError,
  ProfilePhotoIdempotencyConflictError,
} from './profile-summary-repository.js';

const tenantId = '86afbe01-0318-4dd2-bc25-303b7bf0d430';
const firstUserId = '49d4e88c-7d52-4c1c-8f80-2fc99b42f9ca';
const secondUserId = 'bd35543d-c565-443a-bd3d-eea68eb2fbe6';

describe('profile summary repository', () => {
  it('returns the current stable photo delivery state without exposing its source URL', async () => {
    const query = vi.fn((text: string, values?: readonly unknown[]) => {
      if (
        text === 'begin' ||
        text === 'commit' ||
        text === 'rollback' ||
        text.includes("set_config('app.tenant_id'")
      ) {
        return Promise.resolve({ rows: [], rowCount: 0 });
      }
      if (text.includes('select delivery_id, synced_at')) {
        expect(values).toEqual([tenantId, firstUserId]);
        expect(text).not.toContain('source_url');
        return Promise.resolve({
          rows: [
            {
              delivery_id: '33333333-3333-4333-8333-333333333333',
              synced_at: '2026-08-14T10:00:00.000Z',
            },
          ],
          rowCount: 1,
        });
      }
      throw new Error(`Unexpected query: ${text}`);
    });
    const repository = createProfileSummaryRepository({
      connect: vi.fn().mockResolvedValue({ query, release: vi.fn() }),
    } as never);

    await expect(repository.getPhotoDeliveryState(tenantId, firstUserId)).resolves.toEqual({
      deliveryId: '33333333-3333-4333-8333-333333333333',
      syncedAt: '2026-08-14T10:00:00.000Z',
    });
  });

  it('rejects an old browser grant after a newer provider removal tombstone', async () => {
    const query = vi.fn((text: string) => {
      if (
        text === 'begin' ||
        text === 'rollback' ||
        text.includes("set_config('app.tenant_id'") ||
        text.includes('pg_advisory_xact_lock')
      ) {
        return Promise.resolve({ rows: [], rowCount: 0 });
      }
      if (text.includes('from integration.profile_photo_client_commands')) {
        return Promise.resolve({ rows: [], rowCount: 0 });
      }
      if (text.includes('from integration.user_profile_photo_sync')) {
        return Promise.resolve({ rows: [], rowCount: 0 });
      }
      if (text.includes('from integration.profile_photo_observation_watermarks')) {
        return Promise.resolve({
          rows: [{ observed_at: '2026-08-14T10:00:00.000Z' }],
          rowCount: 1,
        });
      }
      throw new Error(`Unexpected query: ${text}`);
    });
    const repository = createProfileSummaryRepository({
      connect: vi.fn().mockResolvedValue({ query, release: vi.fn() }),
    } as never);

    await expect(
      repository.reserveClientAssistedPhoto?.({
        tenantId,
        userId: firstUserId,
        objectKey: `profile-photos/${tenantId}/${firstUserId}/${'a'.repeat(64)}.webp`,
        contentSha256: 'a'.repeat(64),
        requestSha256: 'b'.repeat(64),
        idempotencyKey: 'stale-after-removal',
        grantId: '33333333-3333-4333-8333-333333333333',
        grantIssuedAt: '2026-08-14T09:59:00.000Z',
        expiresAt: '2026-08-14T11:00:00.000Z',
      }),
    ).rejects.toBeInstanceOf(ProfilePhotoGrantStaleError);
  });

  it('rejects a delayed null observation made under an older grant than the current mapping', async () => {
    const objectKey = `profile-photos/${tenantId}/${firstUserId}/${'a'.repeat(64)}.webp`;
    const query = vi.fn((text: string) => {
      if (
        text === 'begin' ||
        text === 'commit' ||
        text === 'rollback' ||
        text.includes("set_config('app.tenant_id'") ||
        text.includes('pg_advisory_xact_lock')
      ) {
        return Promise.resolve({ rows: [], rowCount: 0 });
      }
      if (text.includes('from integration.profile_photo_client_commands')) {
        return Promise.resolve({ rows: [], rowCount: 0 });
      }
      if (text.includes('select delivery_id, object_key, content_sha256')) {
        return Promise.resolve({
          rows: [
            {
              delivery_id: '33333333-3333-4333-8333-333333333333',
              object_key: objectKey,
              content_sha256: 'a'.repeat(64),
              source_url: null,
              synced_at: '2026-08-14T10:00:00.500Z',
              client_grant_issued_at: '2026-08-14T10:00:00.500Z',
            },
          ],
          rowCount: 1,
        });
      }
      if (text.includes('from integration.profile_photo_observation_watermarks')) {
        return Promise.resolve({ rows: [], rowCount: 0 });
      }
      throw new Error(`Unexpected query: ${text}`);
    });
    const repository = createProfileSummaryRepository({
      connect: vi.fn().mockResolvedValue({ query, release: vi.fn() }),
    } as never);

    await expect(
      repository.removeClientAssistedPhoto?.({
        tenantId,
        userId: firstUserId,
        idempotencyKey: 'delayed-profile-photo-delete',
        grantId: '33333333-3333-4333-8333-333333333333',
        grantIssuedAt: '2026-08-14T10:00:00.000Z',
        observedAt: '2026-08-14T10:00:01.000Z',
        expiresAt: '2026-08-14T11:00:00.000Z',
        previousObjectRetentionSeconds: 3_600,
        correlationId: 'delayed-profile-photo-delete',
      }),
    ).rejects.toBeInstanceOf(ProfilePhotoGrantStaleError);
    expect(
      query.mock.calls.some(([text]) =>
        String(text).includes('delete from integration.user_profile_photo_sync'),
      ),
    ).toBe(false);
  });

  it('accepts a null observation with a newer grant and stores the signed grant watermark', async () => {
    const objectKey = `profile-photos/${tenantId}/${firstUserId}/${'a'.repeat(64)}.webp`;
    const query = vi.fn((text: string, values?: readonly unknown[]) => {
      if (
        text === 'begin' ||
        text === 'commit' ||
        text === 'rollback' ||
        text.includes("set_config('app.tenant_id'") ||
        text.includes('pg_advisory_xact_lock') ||
        text.includes('insert into audit.audit_log')
      ) {
        return Promise.resolve({ rows: [], rowCount: 0 });
      }
      if (text.includes('from integration.profile_photo_client_commands')) {
        return Promise.resolve({ rows: [], rowCount: 0 });
      }
      if (text.includes('select delivery_id, object_key, content_sha256')) {
        return Promise.resolve({
          rows: [
            {
              delivery_id: '33333333-3333-4333-8333-333333333333',
              object_key: objectKey,
              content_sha256: 'a'.repeat(64),
              source_url: null,
              synced_at: '2026-08-14T10:00:00.500Z',
              client_grant_issued_at: '2026-08-14T10:00:00.500Z',
            },
          ],
          rowCount: 1,
        });
      }
      if (text.includes('from integration.profile_photo_observation_watermarks')) {
        return Promise.resolve({ rows: [], rowCount: 0 });
      }
      if (text.includes('update profile.user_summaries')) {
        expect(values).toEqual([tenantId, firstUserId]);
        expect(text).toContain('photo_url = null');
        return Promise.resolve({ rows: [], rowCount: 1 });
      }
      if (text.includes('delete from integration.user_profile_photo_sync')) {
        expect(values).toEqual([tenantId, firstUserId]);
        return Promise.resolve({ rows: [], rowCount: 1 });
      }
      if (text.includes('insert into integration.profile_photo_observation_watermarks')) {
        expect(values?.[2]).toBe('2026-08-14T10:00:02.000Z');
        return Promise.resolve({ rows: [], rowCount: 1 });
      }
      if (text.includes('insert into integration.profile_photo_object_gc')) {
        expect(values?.[1]).toBe(objectKey);
        return Promise.resolve({ rows: [], rowCount: 1 });
      }
      if (text.includes('insert into integration.profile_photo_client_commands')) {
        expect(text).toContain("'DELETE'");
        return Promise.resolve({ rows: [], rowCount: 1 });
      }
      throw new Error(`Unexpected query: ${text}`);
    });
    const repository = createProfileSummaryRepository({
      connect: vi.fn().mockResolvedValue({ query, release: vi.fn() }),
    } as never);

    await expect(
      repository.removeClientAssistedPhoto?.({
        tenantId,
        userId: firstUserId,
        idempotencyKey: 'profile-photo-client-delete-test',
        grantId: '33333333-3333-4333-8333-333333333333',
        grantIssuedAt: '2026-08-14T10:00:02.000Z',
        observedAt: '2026-08-14T10:00:03.000Z',
        expiresAt: '2026-08-14T11:00:00.000Z',
        previousObjectRetentionSeconds: 3_600,
        correlationId: 'profile-photo-client-delete-test',
      }),
    ).resolves.toEqual({ removed: true, replayed: false });
    expect(
      query.mock.calls.some(([text]) => String(text).includes('profile_photo_object_gc')),
    ).toBe(true);
  });

  it('activates a client-assisted WebP without persisting its provider URL', async () => {
    const objectKey = `profile-photos/${tenantId}/${firstUserId}/${'a'.repeat(64)}.webp`;
    let commandReads = 0;
    const query = vi.fn((text: string, values?: readonly unknown[]) => {
      if (
        text === 'begin' ||
        text === 'commit' ||
        text === 'rollback' ||
        text.includes("set_config('app.tenant_id'") ||
        text.includes('pg_advisory_xact_lock') ||
        text.includes('delete from integration.profile_photo_object_gc') ||
        text.includes('insert into audit.audit_log')
      ) {
        return Promise.resolve({ rows: [], rowCount: 0 });
      }
      if (text.includes('select delivery_id, object_key, content_sha256')) {
        return Promise.resolve({ rows: [], rowCount: 0 });
      }
      if (text.includes('from integration.profile_photo_observation_watermarks')) {
        return Promise.resolve({ rows: [], rowCount: 0 });
      }
      if (text.includes('from integration.profile_photo_client_commands')) {
        commandReads += 1;
        return Promise.resolve({
          rows:
            commandReads === 1
              ? []
              : [
                  {
                    command_kind: 'UPSERT',
                    idempotency_key: 'profile-photo-client-sync-test',
                    grant_id: '33333333-3333-4333-8333-333333333333',
                    request_sha256: 'b'.repeat(64),
                    content_sha256: 'a'.repeat(64),
                    object_key: objectKey,
                    grant_issued_at: '2026-08-14T09:59:00.000Z',
                    avatar_url: null,
                  },
                ],
          rowCount: commandReads === 1 ? 0 : 1,
        });
      }
      if (text.includes('update profile.user_summaries')) {
        expect(values?.[0]).toBe(tenantId);
        expect(values?.[1]).toBe(firstUserId);
        return Promise.resolve({ rows: [], rowCount: 1 });
      }
      if (text.includes('insert into integration.user_profile_photo_sync')) {
        expect(text).toContain('values ($1, $2, $3, null, null, null, $4, $5, $6, $7, $8)');
        expect(values?.[7]).toBe(false);
        return Promise.resolve({ rows: [], rowCount: 1 });
      }
      if (text.includes('insert into integration.profile_photo_observation_watermarks')) {
        expect(values?.[2]).toBe('2026-08-14T09:59:00.000Z');
        return Promise.resolve({ rows: [], rowCount: 1 });
      }
      if (
        text.includes('insert into integration.profile_photo_client_commands') ||
        text.includes('insert into integration.profile_photo_object_gc') ||
        text.includes('update integration.profile_photo_client_commands')
      ) {
        return Promise.resolve({ rows: [], rowCount: 1 });
      }
      throw new Error(`Unexpected query: ${text}`);
    });
    const pool = {
      connect: vi.fn().mockResolvedValue({ query, release: vi.fn() }),
    };
    const repository = createProfileSummaryRepository(pool as never);

    const command = {
      tenantId,
      userId: firstUserId,
      objectKey,
      contentSha256: 'a'.repeat(64),
      requestSha256: 'b'.repeat(64),
      idempotencyKey: 'profile-photo-client-sync-test',
      grantId: '33333333-3333-4333-8333-333333333333',
      grantIssuedAt: '2026-08-14T09:59:00.000Z',
    } as const;
    await expect(
      repository.reserveClientAssistedPhoto?.({
        ...command,
        expiresAt: '2026-08-14T11:00:00.000Z',
      }),
    ).resolves.toEqual({ replayed: false });
    const result = await repository.finalizeClientAssistedPhoto?.({
      ...command,
      syncedAt: '2026-08-14T10:00:00.000Z',
      previousObjectRetentionSeconds: 3_600,
      correlationId: 'profile-photo-client-sync-test',
    });
    expect(result?.avatarUrl).toMatch(
      new RegExp(`^/public/api/v1/media/profile-photos/${tenantId}/[0-9a-f-]{36}$`),
    );
    expect(result?.replayed).toBe(false);
  });

  it('replays only the exact idempotency key, grant, and request digest', async () => {
    const avatarUrl = `/public/api/v1/media/profile-photos/${tenantId}/33333333-3333-4333-8333-333333333333`;
    const query = vi.fn((text: string) => {
      if (
        text === 'begin' ||
        text === 'commit' ||
        text.includes("set_config('app.tenant_id'") ||
        text.includes('pg_advisory_xact_lock')
      ) {
        return Promise.resolve({ rows: [], rowCount: 0 });
      }
      if (text.includes('from integration.profile_photo_client_commands')) {
        return Promise.resolve({
          rows: [
            {
              command_kind: 'UPSERT',
              idempotency_key: 'profile-photo-client-sync-replay',
              grant_id: '33333333-3333-4333-8333-333333333333',
              request_sha256: 'b'.repeat(64),
              content_sha256: 'a'.repeat(64),
              object_key: `profile-photos/${tenantId}/${firstUserId}/${'a'.repeat(64)}.webp`,
              grant_issued_at: '2026-08-14T09:59:00.000Z',
              avatar_url: avatarUrl,
            },
          ],
          rowCount: 1,
        });
      }
      throw new Error(`Unexpected query: ${text}`);
    });
    const repository = createProfileSummaryRepository({
      connect: vi.fn().mockResolvedValue({ query, release: vi.fn() }),
    } as never);

    await expect(
      repository.reserveClientAssistedPhoto?.({
        tenantId,
        userId: firstUserId,
        objectKey: `profile-photos/${tenantId}/${firstUserId}/${'a'.repeat(64)}.webp`,
        contentSha256: 'a'.repeat(64),
        requestSha256: 'b'.repeat(64),
        idempotencyKey: 'profile-photo-client-sync-replay',
        grantId: '33333333-3333-4333-8333-333333333333',
        grantIssuedAt: '2026-08-14T09:59:00.000Z',
        expiresAt: '2026-08-14T11:00:00.000Z',
      }),
    ).resolves.toEqual({ avatarUrl, replayed: true });
    expect(
      query.mock.calls.some(([text]) => String(text).includes('user_profile_photo_sync')),
    ).toBe(false);
  });

  it('replays a command whose stored grant timestamp is a driver Date with milliseconds', async () => {
    const avatarUrl = `/public/api/v1/media/profile-photos/${tenantId}/33333333-3333-4333-8333-333333333333`;
    const objectKey = `profile-photos/${tenantId}/${firstUserId}/${'a'.repeat(64)}.webp`;
    const query = vi.fn((text: string) => {
      if (
        text === 'begin' ||
        text === 'commit' ||
        text.includes("set_config('app.tenant_id'") ||
        text.includes('pg_advisory_xact_lock')
      ) {
        return Promise.resolve({ rows: [], rowCount: 0 });
      }
      if (text.includes('from integration.profile_photo_client_commands')) {
        return Promise.resolve({
          rows: [
            {
              command_kind: 'UPSERT',
              idempotency_key: 'profile-photo-client-sync-ms',
              grant_id: '33333333-3333-4333-8333-333333333333',
              request_sha256: 'b'.repeat(64),
              content_sha256: 'a'.repeat(64),
              object_key: objectKey,
              // `pg` returns timestamptz as Date, and Date.toString() drops milliseconds.
              grant_issued_at: new Date('2026-08-14T09:59:00.123Z'),
              avatar_url: avatarUrl,
            },
          ],
          rowCount: 1,
        });
      }
      throw new Error(`Unexpected query: ${text}`);
    });
    const repository = createProfileSummaryRepository({
      connect: vi.fn().mockResolvedValue({ query, release: vi.fn() }),
    } as never);

    await expect(
      repository.reserveClientAssistedPhoto?.({
        tenantId,
        userId: firstUserId,
        objectKey,
        contentSha256: 'a'.repeat(64),
        requestSha256: 'b'.repeat(64),
        idempotencyKey: 'profile-photo-client-sync-ms',
        grantId: '33333333-3333-4333-8333-333333333333',
        grantIssuedAt: '2026-08-14T09:59:00.123Z',
        expiresAt: '2026-08-14T11:00:00.000Z',
      }),
    ).resolves.toEqual({ avatarUrl, replayed: true });
  });

  it('finalizes an upload whose stored grant timestamp is a driver Date with milliseconds', async () => {
    const objectKey = `profile-photos/${tenantId}/${firstUserId}/${'a'.repeat(64)}.webp`;
    let commandReads = 0;
    const query = vi.fn((text: string, values?: readonly unknown[]) => {
      if (
        text === 'begin' ||
        text === 'commit' ||
        text === 'rollback' ||
        text.includes("set_config('app.tenant_id'") ||
        text.includes('pg_advisory_xact_lock') ||
        text.includes('delete from integration.profile_photo_object_gc') ||
        text.includes('insert into audit.audit_log')
      ) {
        return Promise.resolve({ rows: [], rowCount: 0 });
      }
      if (text.includes('select delivery_id, object_key, content_sha256')) {
        return Promise.resolve({ rows: [], rowCount: 0 });
      }
      if (text.includes('from integration.profile_photo_observation_watermarks')) {
        return Promise.resolve({ rows: [], rowCount: 0 });
      }
      if (text.includes('from integration.profile_photo_client_commands')) {
        commandReads += 1;
        return Promise.resolve({
          rows:
            commandReads === 1
              ? []
              : [
                  {
                    command_kind: 'UPSERT',
                    idempotency_key: 'profile-photo-client-sync-ms',
                    grant_id: '33333333-3333-4333-8333-333333333333',
                    request_sha256: 'b'.repeat(64),
                    content_sha256: 'a'.repeat(64),
                    object_key: objectKey,
                    // `pg` returns timestamptz as Date, and Date.toString() drops milliseconds.
                    grant_issued_at: new Date('2026-08-14T09:59:00.123Z'),
                    avatar_url: null,
                  },
                ],
          rowCount: commandReads === 1 ? 0 : 1,
        });
      }
      if (text.includes('update profile.user_summaries')) {
        expect(values?.[0]).toBe(tenantId);
        expect(values?.[1]).toBe(firstUserId);
        return Promise.resolve({ rows: [], rowCount: 1 });
      }
      if (text.includes('insert into integration.user_profile_photo_sync')) {
        return Promise.resolve({ rows: [], rowCount: 1 });
      }
      if (text.includes('insert into integration.profile_photo_observation_watermarks')) {
        expect(values?.[2]).toBe('2026-08-14T09:59:00.123Z');
        return Promise.resolve({ rows: [], rowCount: 1 });
      }
      if (
        text.includes('insert into integration.profile_photo_client_commands') ||
        text.includes('insert into integration.profile_photo_object_gc') ||
        text.includes('update integration.profile_photo_client_commands')
      ) {
        return Promise.resolve({ rows: [], rowCount: 1 });
      }
      throw new Error(`Unexpected query: ${text}`);
    });
    const repository = createProfileSummaryRepository({
      connect: vi.fn().mockResolvedValue({ query, release: vi.fn() }),
    } as never);

    const command = {
      tenantId,
      userId: firstUserId,
      objectKey,
      contentSha256: 'a'.repeat(64),
      requestSha256: 'b'.repeat(64),
      idempotencyKey: 'profile-photo-client-sync-ms',
      grantId: '33333333-3333-4333-8333-333333333333',
      grantIssuedAt: '2026-08-14T09:59:00.123Z',
    } as const;
    await expect(
      repository.reserveClientAssistedPhoto?.({
        ...command,
        expiresAt: '2026-08-14T11:00:00.000Z',
      }),
    ).resolves.toEqual({ replayed: false });
    await expect(
      repository.finalizeClientAssistedPhoto?.({
        ...command,
        syncedAt: '2026-08-14T10:00:00.000Z',
        previousObjectRetentionSeconds: 3_600,
        correlationId: 'profile-photo-client-sync-ms',
      }),
    ).resolves.toMatchObject({ replayed: false });
  });

  it('reports a command under an already consumed grant as a stale grant', async () => {
    const query = vi.fn((text: string) => {
      if (
        text === 'begin' ||
        text === 'rollback' ||
        text.includes("set_config('app.tenant_id'") ||
        text.includes('pg_advisory_xact_lock')
      ) {
        return Promise.resolve({ rows: [], rowCount: 0 });
      }
      if (text.includes('from integration.profile_photo_client_commands')) {
        return Promise.resolve({
          rows: [
            {
              command_kind: 'UPSERT',
              idempotency_key: 'original-key',
              grant_id: '33333333-3333-4333-8333-333333333333',
              request_sha256: 'b'.repeat(64),
              content_sha256: 'a'.repeat(64),
              object_key: `profile-photos/${tenantId}/${firstUserId}/${'a'.repeat(64)}.webp`,
              grant_issued_at: '2026-08-14T09:59:00.000Z',
              avatar_url: '/public/api/v1/media/profile-photos/example',
            },
          ],
          rowCount: 1,
        });
      }
      throw new Error(`Unexpected query: ${text}`);
    });
    const repository = createProfileSummaryRepository({
      connect: vi.fn().mockResolvedValue({ query, release: vi.fn() }),
    } as never);

    await expect(
      repository.reserveClientAssistedPhoto?.({
        tenantId,
        userId: firstUserId,
        objectKey: `profile-photos/${tenantId}/${firstUserId}/${'a'.repeat(64)}.webp`,
        contentSha256: 'a'.repeat(64),
        requestSha256: 'b'.repeat(64),
        idempotencyKey: 'different-key',
        grantId: '33333333-3333-4333-8333-333333333333',
        grantIssuedAt: '2026-08-14T09:59:00.000Z',
        expiresAt: '2026-08-14T11:00:00.000Z',
      }),
    ).rejects.toBeInstanceOf(ProfilePhotoGrantStaleError);
  });

  it('reports a tombstone consumed under the same grant as a stale grant for the next upload', async () => {
    const query = vi.fn((text: string) => {
      if (
        text === 'begin' ||
        text === 'rollback' ||
        text.includes("set_config('app.tenant_id'") ||
        text.includes('pg_advisory_xact_lock')
      ) {
        return Promise.resolve({ rows: [], rowCount: 0 });
      }
      if (text.includes('from integration.profile_photo_client_commands')) {
        return Promise.resolve({
          rows: [
            {
              command_kind: 'DELETE',
              idempotency_key: 'profile-photo-delete-key',
              grant_id: '33333333-3333-4333-8333-333333333333',
              request_sha256: null,
              content_sha256: null,
              object_key: null,
              grant_issued_at: '2026-08-14T09:59:00.000Z',
              avatar_url: null,
            },
          ],
          rowCount: 1,
        });
      }
      throw new Error(`Unexpected query: ${text}`);
    });
    const repository = createProfileSummaryRepository({
      connect: vi.fn().mockResolvedValue({ query, release: vi.fn() }),
    } as never);

    await expect(
      repository.reserveClientAssistedPhoto?.({
        tenantId,
        userId: firstUserId,
        objectKey: `profile-photos/${tenantId}/${firstUserId}/${'a'.repeat(64)}.webp`,
        contentSha256: 'a'.repeat(64),
        requestSha256: 'b'.repeat(64),
        idempotencyKey: 'profile-photo-upload-key',
        grantId: '33333333-3333-4333-8333-333333333333',
        grantIssuedAt: '2026-08-14T09:59:00.000Z',
        expiresAt: '2026-08-14T11:00:00.000Z',
      }),
    ).rejects.toBeInstanceOf(ProfilePhotoGrantStaleError);
  });

  it('keeps rejecting the same command key reused under another grant', async () => {
    const query = vi.fn((text: string) => {
      if (
        text === 'begin' ||
        text === 'rollback' ||
        text.includes("set_config('app.tenant_id'") ||
        text.includes('pg_advisory_xact_lock')
      ) {
        return Promise.resolve({ rows: [], rowCount: 0 });
      }
      if (text.includes('from integration.profile_photo_client_commands')) {
        return Promise.resolve({
          rows: [
            {
              command_kind: 'UPSERT',
              idempotency_key: 'shared-key',
              grant_id: '44444444-4444-4444-8444-444444444444',
              request_sha256: 'b'.repeat(64),
              content_sha256: 'a'.repeat(64),
              object_key: `profile-photos/${tenantId}/${firstUserId}/${'a'.repeat(64)}.webp`,
              grant_issued_at: '2026-08-14T09:58:00.000Z',
              avatar_url: null,
            },
          ],
          rowCount: 1,
        });
      }
      throw new Error(`Unexpected query: ${text}`);
    });
    const repository = createProfileSummaryRepository({
      connect: vi.fn().mockResolvedValue({ query, release: vi.fn() }),
    } as never);

    await expect(
      repository.reserveClientAssistedPhoto?.({
        tenantId,
        userId: firstUserId,
        objectKey: `profile-photos/${tenantId}/${firstUserId}/${'a'.repeat(64)}.webp`,
        contentSha256: 'a'.repeat(64),
        requestSha256: 'b'.repeat(64),
        idempotencyKey: 'shared-key',
        grantId: '33333333-3333-4333-8333-333333333333',
        grantIssuedAt: '2026-08-14T09:59:00.000Z',
        expiresAt: '2026-08-14T11:00:00.000Z',
      }),
    ).rejects.toBeInstanceOf(ProfilePhotoIdempotencyConflictError);
  });

  it('keeps rejecting a reused command key whose payload changed under the same grant', async () => {
    const query = vi.fn((text: string) => {
      if (
        text === 'begin' ||
        text === 'rollback' ||
        text.includes("set_config('app.tenant_id'") ||
        text.includes('pg_advisory_xact_lock')
      ) {
        return Promise.resolve({ rows: [], rowCount: 0 });
      }
      if (text.includes('from integration.profile_photo_client_commands')) {
        return Promise.resolve({
          rows: [
            {
              command_kind: 'UPSERT',
              idempotency_key: 'shared-key',
              grant_id: '33333333-3333-4333-8333-333333333333',
              request_sha256: 'b'.repeat(64),
              content_sha256: 'c'.repeat(64),
              object_key: `profile-photos/${tenantId}/${firstUserId}/${'c'.repeat(64)}.webp`,
              grant_issued_at: '2026-08-14T09:59:00.000Z',
              avatar_url: null,
            },
          ],
          rowCount: 1,
        });
      }
      throw new Error(`Unexpected query: ${text}`);
    });
    const repository = createProfileSummaryRepository({
      connect: vi.fn().mockResolvedValue({ query, release: vi.fn() }),
    } as never);

    await expect(
      repository.reserveClientAssistedPhoto?.({
        tenantId,
        userId: firstUserId,
        objectKey: `profile-photos/${tenantId}/${firstUserId}/${'a'.repeat(64)}.webp`,
        contentSha256: 'a'.repeat(64),
        requestSha256: 'b'.repeat(64),
        idempotencyKey: 'shared-key',
        grantId: '33333333-3333-4333-8333-333333333333',
        grantIssuedAt: '2026-08-14T09:59:00.000Z',
        expiresAt: '2026-08-14T11:00:00.000Z',
      }),
    ).rejects.toBeInstanceOf(ProfilePhotoIdempotencyConflictError);
  });

  it('reports a stale grant when a tombstone reuses a consumed upload grant', async () => {
    const query = vi.fn((text: string) => {
      if (
        text === 'begin' ||
        text === 'rollback' ||
        text.includes("set_config('app.tenant_id'") ||
        text.includes('pg_advisory_xact_lock')
      ) {
        return Promise.resolve({ rows: [], rowCount: 0 });
      }
      if (text.includes('from integration.profile_photo_client_commands')) {
        return Promise.resolve({
          rows: [
            {
              command_kind: 'UPSERT',
              idempotency_key: 'profile-photo-upload-key',
              grant_id: '33333333-3333-4333-8333-333333333333',
              request_sha256: 'b'.repeat(64),
              content_sha256: 'a'.repeat(64),
              object_key: `profile-photos/${tenantId}/${firstUserId}/${'a'.repeat(64)}.webp`,
              grant_issued_at: '2026-08-14T09:59:00.000Z',
              avatar_url: null,
            },
          ],
          rowCount: 1,
        });
      }
      throw new Error(`Unexpected query: ${text}`);
    });
    const repository = createProfileSummaryRepository({
      connect: vi.fn().mockResolvedValue({ query, release: vi.fn() }),
    } as never);

    await expect(
      repository.removeClientAssistedPhoto?.({
        tenantId,
        userId: firstUserId,
        idempotencyKey: 'profile-photo-delete-key',
        grantId: '33333333-3333-4333-8333-333333333333',
        grantIssuedAt: '2026-08-14T09:59:00.000Z',
        observedAt: '2026-08-14T10:00:00.000Z',
        expiresAt: '2026-08-14T11:00:00.000Z',
        previousObjectRetentionSeconds: 3_600,
        correlationId: 'profile-photo-delete-key',
      }),
    ).rejects.toBeInstanceOf(ProfilePhotoGrantStaleError);
  });

  it('loads current display names for game-card initials in one batch', async () => {
    const query = vi.fn((text: string) => {
      if (text.includes('select user_id, display_name')) {
        return Promise.resolve({
          rows: [
            { user_id: firstUserId, display_name: 'Мария Шмакина' },
            { user_id: secondUserId, display_name: 'Артур Ситдиков' },
          ],
        });
      }
      return Promise.resolve({ rows: [], rowCount: 0 });
    });
    const pool = {
      connect: vi.fn().mockResolvedValue({ query, release: vi.fn() }),
    };
    const repository = createProfileSummaryRepository(pool as never);

    await expect(
      repository.getDisplayNames(tenantId, [firstUserId, secondUserId]),
    ).resolves.toEqual(
      new Map([
        [firstUserId, 'Мария Шмакина'],
        [secondUserId, 'Артур Ситдиков'],
      ]),
    );
    expect(
      query.mock.calls.some(([text]) => String(text).includes('select user_id, display_name')),
    ).toBe(true);
  });

  it('loads normalized CUP level values for game-card progress rings', async () => {
    const query = vi.fn((text: string) => {
      if (text.includes('from eligibility.cup_player_level_projections cup')) {
        return Promise.resolve({
          rows: [
            { user_id: firstUserId, level_label: 'C', level_value: '3.43844' },
            { user_id: secondUserId, level_label: 'B+', level_value: 4.82 },
          ],
        });
      }
      return Promise.resolve({ rows: [], rowCount: 0 });
    });
    const pool = {
      connect: vi.fn().mockResolvedValue({ query, release: vi.fn() }),
    };
    const repository = createProfileSummaryRepository(pool as never);

    await expect(
      repository.getCupProjectedLevels(tenantId, [firstUserId, secondUserId]),
    ).resolves.toEqual(
      new Map([
        [firstUserId, { label: 'C', value: 3.43844 }],
        [secondUserId, { label: 'B+', value: 4.82 }],
      ]),
    );
    expect(
      query.mock.calls.some(([text]) => String(text).includes("cup.sport_code = 'PADEL'")),
    ).toBe(true);
  });
});
