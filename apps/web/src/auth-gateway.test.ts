// @vitest-environment jsdom

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PadlHubApiClient } from '@phub/api-sdk';
import { DEFAULT_PROFILE_PRIVACY_SETTINGS } from '@phub/domain';

import { createBrowserAuthGateway } from './auth-gateway.js';
import type { GameCommandResult } from './auth-gateway.js';

function requestUrl(input: Parameters<typeof fetch>[0]): string {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

function requestAbortError(signal: AbortSignal | null | undefined): Error {
  const reason: unknown = signal?.reason;
  return reason instanceof Error ? reason : new DOMException('aborted', 'AbortError');
}

const PROFILE_PHOTO_USER_ID = '00000000-0000-4000-8000-000000000001';
const PROFILE_PHOTO_TENANT_ID = '00000000-0000-4000-8000-000000000002';

function profilePhotoSession() {
  return {
    accessToken: 'short-lived-padlhub-token',
    tokenType: 'Bearer',
    expiresAt: '2099-07-11T12:10:00.000Z',
    user: { id: PROFILE_PHOTO_USER_ID, displayName: 'Анна' },
    context: {
      userId: PROFILE_PHOTO_USER_ID,
      tenantId: PROFILE_PHOTO_TENANT_ID,
      displayName: 'Анна',
      phoneLast4: '0001',
      roles: ['client'],
      permissions: ['profile.read'],
    },
  };
}

function profilePhotoRoutingPlan(now: number, revision: string) {
  return {
    revision,
    mode: 'MIXED_END_USER_READS',
    issuedAt: new Date(now).toISOString(),
    expiresAt: '2099-07-11T12:10:00.000Z',
    operations: [
      'profile.read',
      'bookings.read',
      'bookings.details.read',
      'bookings.history.read',
      'subscriptions.read',
      'schedule.read',
    ].map((operation) => ({
      operation,
      transport: operation === 'profile.read' ? 'DIRECT_VIVA' : 'PADLHUB_API',
      fallback: operation === 'profile.read' ? 'UNAVAILABLE' : 'PADLHUB_API',
    })),
    directViva: {
      apiBaseUrl: 'https://api.vivacrm.invalid/end-user/api',
      providerTenantKey: 'iSkq6G',
      accessTokenPath: '/auth/viva/access',
      allowedRequestHeaders: ['Authorization'],
      allowedMediaHosts: ['.vivacrm.invalid'],
    },
  };
}

function directVivaProfilePhotoResponse(photo: string | null) {
  return {
    id: '33333333-3333-4333-8333-333333333333',
    firstName: 'Анна',
    middleName: null,
    lastName: 'Петрова',
    phone: null,
    photo,
    deposit: 0,
    customFields: [],
  };
}

function profilePhotoBytesResponse(): Response {
  return new Response(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]), {
    headers: { 'content-type': 'image/jpeg' },
  });
}

describe('browser auth gateway', () => {
  beforeEach(() => window.sessionStorage.clear());

  it('coalesces the same tournament detail lookup by id and range until it settles', async () => {
    const summary = {
      id: '91a1c7c6-73d0-4270-a400-3358873e4d9b',
      title: 'Субботний турнир',
    };
    const fetchImplementation = vi.fn<typeof fetch>(() => Promise.resolve(Response.json(summary)));
    const gateway = createBrowserAuthGateway({
      baseUrl: 'https://api.padlhub.test/',
      tenantKey: 'padlhub',
      appVersion: 'test',
      fetchImplementation,
    });
    const range = { dateFrom: '2026-08-01', dateTo: '2026-08-16' };

    const first = gateway.getPublicTournamentSummary?.(summary.id, range);
    const duplicate = gateway.getPublicTournamentSummary?.(summary.id, range);

    expect(first).toBe(duplicate);
    await expect(first).resolves.toEqual(summary);
    expect(fetchImplementation).toHaveBeenCalledTimes(1);

    await gateway.getPublicTournamentSummary?.(summary.id, range);
    await gateway.getPublicTournamentSummary?.('00000000-0000-4000-8000-000000000002', range);
    await gateway.getPublicTournamentSummary?.(summary.id, {
      ...range,
      dateTo: '2026-08-17',
    });
    expect(fetchImplementation).toHaveBeenCalledTimes(4);
  });

  it('keeps public gift payment commands anonymous and resolves the hosted API origin', async () => {
    const fetchImplementation = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json({
        payment: {
          id: '11111111-1111-4111-8111-111111111111',
          orderId: '22222222-2222-4222-8222-222222222222',
          provider: 'PADLHUB_SANDBOX',
          status: 'PENDING',
          amountMinor: 500_000,
          currency: 'RUB',
          createdAt: '2026-07-19T10:00:00.000Z',
          confirmedAt: null,
        },
        nextAction: {
          type: 'REDIRECT',
          url: '/public/api/v1/padlhub/gift-certificate-payment-sandbox/payment-id',
        },
        replayed: false,
      }),
    );
    const gateway = createBrowserAuthGateway({
      baseUrl: 'https://api.padlhub.test/',
      tenantKey: 'padlhub',
      appVersion: 'test',
      fetchImplementation,
    });

    const intent = await gateway.createPublicGiftCertificatePaymentIntent(
      '22222222-2222-4222-8222-222222222222',
    );

    expect(intent.nextAction.url).toBe(
      'https://api.padlhub.test/public/api/v1/padlhub/gift-certificate-payment-sandbox/payment-id',
    );
    const [, init] = fetchImplementation.mock.calls[0] ?? [];
    expect(init?.credentials).toBe('include');
    expect(new Headers(init?.headers).get('Authorization')).toBeNull();
  });

  it('restores through the HttpOnly cookie and keeps the access token in memory', async () => {
    const fetchImplementation = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          accessToken: 'short-lived-padlhub-token',
          tokenType: 'Bearer',
          expiresAt: '2026-07-11T12:10:00.000Z',
          user: {
            id: '00000000-0000-4000-8000-000000000001',
            displayName: 'Анна',
          },
          context: {
            userId: '00000000-0000-4000-8000-000000000001',
            tenantId: '00000000-0000-4000-8000-000000000002',
            displayName: 'Анна',
            phoneLast4: '0001',
            roles: ['client'],
            permissions: ['profile.read'],
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    const gateway = createBrowserAuthGateway({
      baseUrl: 'https://api.padlhub.test/',
      tenantKey: 'padlhub',
      appVersion: 'test',
      fetchImplementation,
    });

    const restored = await gateway.restoreSession();

    expect(restored?.context.user.displayName).toBe('Анна');
    expect(restored?.context.runtimeCapabilities).toEqual({
      phoneSubjectLink: false,
      communityDirectory: true,
      communityReadDetail: false,
      communityReadFeed: false,
      communityReadChat: false,
      communityReadRating: false,
      communityCanonical: false,
      communityDirectInvites: false,
      communityRealtime: false,
    });
    expect(fetchImplementation).toHaveBeenCalledTimes(1);

    const [refreshUrl, refreshInit] = fetchImplementation.mock.calls[0] ?? [];
    expect(refreshUrl).toBe('https://api.padlhub.test/user/api/v1/padlhub/auth/session/refresh');
    expect(refreshInit?.credentials).toBe('include');
    expect(new Headers(refreshInit?.headers).has('Authorization')).toBe(false);
  });

  it('refreshes again after phone verification succeeds following a failed startup restore', async () => {
    const session = {
      accessToken: 'phone-verified-access-token',
      tokenType: 'Bearer',
      expiresAt: '2099-07-11T12:10:00.000Z',
      user: { id: '00000000-0000-4000-8000-000000000001', displayName: 'Анна' },
      context: {
        userId: '00000000-0000-4000-8000-000000000001',
        tenantId: '00000000-0000-4000-8000-000000000002',
        displayName: 'Анна',
        phoneLast4: '0001',
        roles: ['client'],
        permissions: ['profile.read'],
      },
    };
    const fetchImplementation = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ code: 'SERVICE_UNAVAILABLE' }, { status: 503 }))
      .mockResolvedValueOnce(Response.json(session))
      .mockResolvedValueOnce(Response.json(session));
    const gateway = createBrowserAuthGateway({
      baseUrl: 'https://api.padlhub.test/',
      tenantKey: 'padlhub',
      appVersion: 'test',
      fetchImplementation,
    });

    await expect(gateway.restoreSession()).rejects.toMatchObject({ status: 503 });
    await expect(
      gateway.verifyCode({
        challengeId: '11111111-1111-4111-8111-111111111111',
        code: '1234',
        acceptance: { publicOfferAccepted: true, personalDataPolicyAccepted: true },
      }),
    ).resolves.toMatchObject({ context: { user: { displayName: 'Анна' } } });
    await expect(gateway.restoreSession()).resolves.toMatchObject({
      context: { user: { displayName: 'Анна' } },
    });

    expect(fetchImplementation).toHaveBeenCalledTimes(3);
    expect(requestUrl(fetchImplementation.mock.calls[0]?.[0] ?? '')).toContain(
      '/auth/session/refresh',
    );
    expect(requestUrl(fetchImplementation.mock.calls[1]?.[0] ?? '')).toContain(
      '/auth/challenges/11111111-1111-4111-8111-111111111111/verify',
    );
    expect(requestUrl(fetchImplementation.mock.calls[2]?.[0] ?? '')).toContain(
      '/auth/session/refresh',
    );
  });

  it('coalesces concurrent startup restore calls while the refresh is in flight', async () => {
    const session = {
      accessToken: 'in-flight-access-token',
      tokenType: 'Bearer',
      expiresAt: '2099-07-11T12:10:00.000Z',
      user: { id: '00000000-0000-4000-8000-000000000001', displayName: 'Анна' },
      context: {
        userId: '00000000-0000-4000-8000-000000000001',
        tenantId: '00000000-0000-4000-8000-000000000002',
        displayName: 'Анна',
        phoneLast4: '0001',
        roles: ['client'],
        permissions: ['profile.read'],
      },
    };
    let resolveRefresh: ((response: Response) => void) | undefined;
    const fetchImplementation = vi.fn<typeof fetch>(
      () =>
        new Promise<Response>((resolve) => {
          resolveRefresh = resolve;
        }),
    );
    const gateway = createBrowserAuthGateway({
      baseUrl: 'https://api.padlhub.test/',
      tenantKey: 'padlhub',
      appVersion: 'test',
      fetchImplementation,
    });

    const first = gateway.restoreSession();
    const second = gateway.restoreSession();
    expect(first).toBe(second);
    expect(fetchImplementation).toHaveBeenCalledOnce();

    resolveRefresh?.(Response.json(session));
    await expect(Promise.all([first, second])).resolves.toHaveLength(2);
    expect(fetchImplementation).toHaveBeenCalledOnce();
  });

  it('retries a sequential restore after the prior restore failed', async () => {
    const session = {
      accessToken: 'retry-access-token',
      tokenType: 'Bearer',
      expiresAt: '2099-07-11T12:10:00.000Z',
      user: { id: '00000000-0000-4000-8000-000000000001', displayName: 'Анна' },
      context: {
        userId: '00000000-0000-4000-8000-000000000001',
        tenantId: '00000000-0000-4000-8000-000000000002',
        displayName: 'Анна',
        phoneLast4: '0001',
        roles: ['client'],
        permissions: ['profile.read'],
      },
    };
    const fetchImplementation = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ code: 'SERVICE_UNAVAILABLE' }, { status: 503 }))
      .mockResolvedValueOnce(Response.json(session));
    const gateway = createBrowserAuthGateway({
      baseUrl: 'https://api.padlhub.test/',
      tenantKey: 'padlhub',
      appVersion: 'test',
      fetchImplementation,
    });

    await expect(gateway.restoreSession()).rejects.toMatchObject({ status: 503 });
    await expect(gateway.restoreSession()).resolves.toMatchObject({
      context: { user: { displayName: 'Анна' } },
    });
    expect(fetchImplementation).toHaveBeenCalledTimes(2);
  });

  it('issues a no-store realtime ticket through the authenticated PadlHub client', async () => {
    const session = {
      accessToken: 'short-lived-padlhub-token',
      tokenType: 'Bearer',
      expiresAt: '2099-07-11T12:10:00.000Z',
      user: { id: '00000000-0000-4000-8000-000000000001', displayName: 'Анна' },
      context: {
        userId: '00000000-0000-4000-8000-000000000001',
        tenantId: '00000000-0000-4000-8000-000000000002',
        displayName: 'Анна',
        phoneLast4: '0001',
        roles: ['client'],
        permissions: ['profile.read'],
      },
    };
    const ticket = {
      ticket: 'one-time-realtime-ticket-that-is-long-enough',
      expiresAt: '2026-08-04T12:00:30.000Z',
    };
    const fetchImplementation = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(session))
      .mockResolvedValueOnce(Response.json(ticket));
    const gateway = createBrowserAuthGateway({
      baseUrl: 'https://api.padlhub.test/',
      tenantKey: 'padlhub',
      appVersion: 'test',
      fetchImplementation,
    });
    await gateway.restoreSession();

    await expect(gateway.issueRealtimeTicket()).resolves.toEqual(ticket);

    const [url, init] = fetchImplementation.mock.calls[1] ?? [];
    expect(requestUrl(url ?? '')).toBe(
      'https://api.padlhub.test/user/api/v1/padlhub/realtime/tickets',
    );
    expect(init?.method).toBe('POST');
    expect(init?.cache).toBe('no-store');
    expect(new Headers(init?.headers).get('Authorization')).toBe(
      'Bearer short-lived-padlhub-token',
    );
  });

  it('coalesces concurrent Home reads without pinning a resolved snapshot', async () => {
    const session = {
      accessToken: 'short-lived-padlhub-token',
      tokenType: 'Bearer',
      expiresAt: '2099-07-11T12:10:00.000Z',
      user: { id: '00000000-0000-4000-8000-000000000001', displayName: 'Анна' },
      context: {
        userId: '00000000-0000-4000-8000-000000000001',
        tenantId: '00000000-0000-4000-8000-000000000002',
        displayName: 'Анна',
        phoneLast4: '0001',
        roles: ['client'],
        permissions: ['profile.read'],
      },
    };
    const dashboard = { snapshot: { version: 'home-v1-test' } };
    const refreshedDashboard = { snapshot: { version: 'home-v1-refreshed' } };
    const fetchImplementation = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(session))
      .mockResolvedValueOnce(Response.json(dashboard))
      .mockResolvedValueOnce(Response.json(refreshedDashboard));
    const gateway = createBrowserAuthGateway({
      baseUrl: 'https://api.padlhub.test/',
      tenantKey: 'padlhub',
      appVersion: 'test',
      fetchImplementation,
    });

    await gateway.restoreSession();
    const [first, second] = await Promise.all([
      gateway.getHomeDashboard(),
      gateway.getHomeDashboard(),
    ]);

    expect(first).toEqual(dashboard);
    expect(second).toBe(first);
    expect(fetchImplementation).toHaveBeenCalledTimes(2);
    const [homeUrl, homeInit] = fetchImplementation.mock.calls[1] ?? [];
    expect(homeUrl).toBe('https://api.padlhub.test/user/api/v1/padlhub/home');
    expect(new Headers(homeInit?.headers).get('Authorization')).toBe(
      'Bearer short-lived-padlhub-token',
    );

    await expect(gateway.getHomeDashboard()).resolves.toEqual(refreshedDashboard);
    expect(fetchImplementation).toHaveBeenCalledTimes(3);
  });

  it('coalesces local Home Base reads without pinning a resolved partial snapshot', async () => {
    const session = {
      accessToken: 'short-lived-padlhub-token',
      tokenType: 'Bearer',
      expiresAt: '2099-07-11T12:10:00.000Z',
      user: { id: '00000000-0000-4000-8000-000000000001', displayName: 'Анна' },
      context: {
        userId: '00000000-0000-4000-8000-000000000001',
        tenantId: '00000000-0000-4000-8000-000000000002',
        displayName: 'Анна',
        phoneLast4: '0001',
        roles: ['client'],
        permissions: ['profile.read'],
      },
    };
    const homeBase = {
      snapshot: {
        version: 'home-base-v1-test',
        generatedAt: '2026-07-29T12:00:00.000Z',
        source: 'LOCAL_PROJECTION',
        completeness: 'PARTIAL',
      },
      viewerUserId: session.context.userId,
      quickActions: [],
      communities: { status: 'UNAVAILABLE' },
      promotions: { status: 'UNAVAILABLE' },
      locations: [],
      additionalLinks: [],
      capabilities: {
        canCreateGame: true,
        canManageTournaments: false,
        canViewCommunities: true,
      },
    };
    const refreshed = {
      ...homeBase,
      snapshot: { ...homeBase.snapshot, version: 'home-base-v1-refreshed' },
    };
    const fetchImplementation = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(session))
      .mockResolvedValueOnce(Response.json(homeBase))
      .mockResolvedValueOnce(Response.json(refreshed));
    const gateway = createBrowserAuthGateway({
      baseUrl: 'https://api.padlhub.test/',
      tenantKey: 'padlhub',
      appVersion: 'test',
      fetchImplementation,
    });

    await gateway.restoreSession();
    const [first, second] = await Promise.all([gateway.getHomeBase(), gateway.getHomeBase()]);

    expect(first).toEqual(homeBase);
    expect(second).toBe(first);
    expect(fetchImplementation.mock.calls[1]?.[0]).toBe(
      'https://api.padlhub.test/user/api/v1/padlhub/home/base',
    );
    await expect(gateway.getHomeBase()).resolves.toEqual(refreshed);
    expect(fetchImplementation).toHaveBeenCalledTimes(3);
  });

  it('coalesces notification reads, briefly caches them, and invalidates after marking read', async () => {
    const session = {
      accessToken: 'short-lived-padlhub-token',
      tokenType: 'Bearer',
      expiresAt: '2099-07-11T12:10:00.000Z',
      user: { id: '00000000-0000-4000-8000-000000000001', displayName: 'Анна' },
      context: {
        userId: '00000000-0000-4000-8000-000000000001',
        tenantId: '00000000-0000-4000-8000-000000000002',
        displayName: 'Анна',
        phoneLast4: '0001',
        roles: ['client'],
        permissions: ['profile.read'],
      },
    };
    const inbox = { items: [], unreadCount: 2 };
    const refreshedInbox = { items: [], unreadCount: 0 };
    let inboxReads = 0;
    const fetchImplementation = vi.fn<typeof fetch>((input) => {
      const url = requestUrl(input);
      if (url.endsWith('/auth/session/refresh')) return Promise.resolve(Response.json(session));
      if (url.includes('/notifications?limit=50')) {
        inboxReads += 1;
        return Promise.resolve(Response.json(inboxReads === 1 ? inbox : refreshedInbox));
      }
      if (url.endsWith('/notifications/read-cursor')) {
        return Promise.resolve(Response.json({ unreadCount: 0 }));
      }
      return Promise.resolve(new Response(null, { status: 404 }));
    });
    const gateway = createBrowserAuthGateway({
      baseUrl: 'https://api.padlhub.test/',
      tenantKey: 'padlhub',
      appVersion: 'test',
      fetchImplementation,
    });

    await gateway.restoreSession();
    const first = gateway.listNotifications();
    const second = gateway.listNotifications();
    expect(second).toBe(first);
    await expect(first).resolves.toEqual(inbox);
    await expect(gateway.listNotifications()).resolves.toEqual(inbox);
    expect(inboxReads).toBe(1);

    await gateway.markNotificationsRead('notification-2');
    await expect(gateway.listNotifications()).resolves.toEqual(refreshedInbox);
    expect(inboxReads).toBe(2);
  });

  it('coalesces first community pages by page size and preserves ten-item Home pagination', async () => {
    const session = {
      accessToken: 'short-lived-padlhub-token',
      tokenType: 'Bearer',
      expiresAt: '2099-07-11T12:10:00.000Z',
      user: { id: '00000000-0000-4000-8000-000000000001', displayName: 'Анна' },
      context: {
        userId: '00000000-0000-4000-8000-000000000001',
        tenantId: '00000000-0000-4000-8000-000000000002',
        displayName: 'Анна',
        phoneLast4: '0001',
        roles: ['client'],
        permissions: ['profile.read'],
      },
    };
    const tenItemPage = { items: [], nextCursor: 'home-community-cursor' };
    const twentyItemPage = { items: [] };
    const fetchImplementation = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(session))
      .mockResolvedValueOnce(Response.json(tenItemPage))
      .mockResolvedValueOnce(Response.json(twentyItemPage));
    const gateway = createBrowserAuthGateway({
      baseUrl: 'https://api.padlhub.test/',
      tenantKey: 'padlhub',
      appVersion: 'test',
      fetchImplementation,
    });

    await gateway.restoreSession();
    const [firstTen, duplicateTen, firstTwenty] = await Promise.all([
      gateway.listMyCommunities(undefined, 10),
      gateway.listMyCommunities(undefined, 10),
      gateway.listMyCommunities(),
    ]);

    expect(duplicateTen).toBe(firstTen);
    expect(firstTwenty).toEqual(twentyItemPage);
    expect(fetchImplementation).toHaveBeenCalledTimes(3);
    expect(fetchImplementation.mock.calls[1]?.[0]).toBe(
      'https://api.padlhub.test/user/api/v1/padlhub/communities/mine?limit=10',
    );
    expect(fetchImplementation.mock.calls[2]?.[0]).toBe(
      'https://api.padlhub.test/user/api/v1/padlhub/communities/mine?limit=20',
    );
  });

  it('rejects a Home Base snapshot bound to another PadlHub user', async () => {
    const userId = '00000000-0000-4000-8000-000000000001';
    const session = {
      accessToken: 'short-lived-padlhub-token',
      tokenType: 'Bearer',
      expiresAt: '2099-07-11T12:10:00.000Z',
      user: { id: userId, displayName: 'Анна' },
      context: {
        userId,
        tenantId: '00000000-0000-4000-8000-000000000002',
        displayName: 'Анна',
        phoneLast4: '0001',
        roles: ['client'],
        permissions: ['profile.read'],
      },
    };
    const fetchImplementation = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(session))
      .mockResolvedValueOnce(
        Response.json({
          snapshot: {
            version: 'home-base-v1-mismatch',
            generatedAt: '2026-07-29T12:00:00.000Z',
            source: 'LOCAL_PROJECTION',
            completeness: 'PARTIAL',
          },
          viewerUserId: '99999999-9999-4999-8999-999999999999',
          quickActions: [],
          communities: { status: 'UNAVAILABLE' },
          promotions: { status: 'UNAVAILABLE' },
          locations: [],
          additionalLinks: [],
          capabilities: {
            canCreateGame: false,
            canManageTournaments: false,
            canViewCommunities: false,
          },
        }),
      );
    const gateway = createBrowserAuthGateway({
      baseUrl: 'https://api.padlhub.test/',
      tenantKey: 'padlhub',
      appVersion: 'test',
      fetchImplementation,
    });

    await gateway.restoreSession();
    await expect(gateway.getHomeBase()).rejects.toThrow('HOME_BASE_VIEWER_MISMATCH');
  });

  it('exchanges a fragment handoff once and keeps the Viva access token only in memory', async () => {
    window.history.replaceState({}, '', '/#viva_handoff=one-time-handoff-code-12345');
    window.sessionStorage.setItem('phub.viva-reauth-return-path.v1', '/games/abandoned-recovery');
    const session = {
      accessToken: 'short-lived-padlhub-token',
      tokenType: 'Bearer',
      expiresAt: '2099-07-11T12:10:00.000Z',
      user: { id: '00000000-0000-4000-8000-000000000001', displayName: 'Анна' },
      context: {
        userId: '00000000-0000-4000-8000-000000000001',
        tenantId: '00000000-0000-4000-8000-000000000002',
        displayName: 'Анна',
        phoneLast4: '0001',
        roles: ['client'],
        permissions: ['profile.read'],
      },
    };
    const fetchImplementation = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(session))
      .mockResolvedValueOnce(
        Response.json({
          accessToken: 'short-lived-viva-access-token',
          expiresAt: '2099-07-11T12:05:00.000Z',
        }),
      );
    const gateway = createBrowserAuthGateway({
      baseUrl: 'https://api.padlhub.test/',
      tenantKey: 'padlhub',
      appVersion: 'test',
      fetchImplementation,
    });

    await gateway.restoreSession();

    expect(gateway.getVivaAccessToken()).toBe('short-lived-viva-access-token');
    expect(window.location.hash).toBe('');
    expect(window.location.pathname).toBe('/');
    expect(window.sessionStorage.getItem('phub.viva-reauth-return-path.v1')).toBeNull();
    const [brokerUrl, brokerInit] = fetchImplementation.mock.calls[1] ?? [];
    expect(brokerUrl).toBe('https://api.padlhub.test/user/api/v1/padlhub/auth/viva/access');
    expect(typeof brokerInit?.body).toBe('string');
    expect(JSON.parse(brokerInit?.body as string)).toEqual({
      handoffCode: 'one-time-handoff-code-12345',
    });
    expect(new Headers(brokerInit?.headers).get('Authorization')).toBe(
      'Bearer short-lived-padlhub-token',
    );
  });

  it('starts exactly one server-authorized Yandex recovery for a revoked Viva delegation', async () => {
    window.history.replaceState({}, '', '/games?event=fixture#section');
    const session = {
      accessToken: 'short-lived-padlhub-token',
      tokenType: 'Bearer',
      expiresAt: '2099-07-11T12:10:00.000Z',
      user: { id: '00000000-0000-4000-8000-000000000001', displayName: 'Анна' },
      context: {
        userId: '00000000-0000-4000-8000-000000000001',
        tenantId: '00000000-0000-4000-8000-000000000002',
        displayName: 'Анна',
        phoneLast4: '0001',
        roles: ['client'],
        permissions: ['profile.read'],
      },
    };
    const fetchImplementation = vi.fn<typeof fetch>((input) => {
      const url = requestUrl(input);
      if (url.endsWith('/auth/session/refresh')) return Promise.resolve(Response.json(session));
      if (url.endsWith('/auth/viva/access')) {
        return Promise.resolve(Response.json({ code: 'VIVA_REAUTH_REQUIRED' }, { status: 401 }));
      }
      if (url.endsWith('/auth/viva/reauthorize')) {
        return Promise.resolve(
          Response.json({ redirectUrl: 'https://identity.example.test/yandex' }),
        );
      }
      return Promise.resolve(new Response(null, { status: 404 }));
    });
    const redirected = vi.fn();
    const gateway = createBrowserAuthGateway({
      baseUrl: 'https://api.padlhub.test/',
      tenantKey: 'padlhub',
      appVersion: 'test',
      fetchImplementation,
      onVivaRecoveryRedirect: redirected,
    });

    await gateway.restoreSession();
    await Promise.allSettled([gateway.refreshVivaAccessToken(), gateway.refreshVivaAccessToken()]);
    await vi.waitFor(() => expect(redirected).toHaveBeenCalledTimes(1));

    const recoveryCalls = fetchImplementation.mock.calls.filter(([input]) =>
      requestUrl(input).endsWith('/auth/viva/reauthorize'),
    );
    expect(recoveryCalls).toHaveLength(1);
    expect(JSON.parse(recoveryCalls[0]?.[1]?.body as string)).toEqual({ provider: 'yandex' });
    expect(redirected).toHaveBeenCalledWith('https://identity.example.test/yandex');
    expect(window.sessionStorage.getItem('phub.viva-reauth-return-path.v1')).toBe(
      '/games?event=fixture#section',
    );
  });

  it('retries a busy Viva delegation refresh without starting OAuth recovery', async () => {
    const session = {
      accessToken: 'short-lived-padlhub-token',
      tokenType: 'Bearer',
      expiresAt: '2099-07-11T12:10:00.000Z',
      user: { id: '00000000-0000-4000-8000-000000000001', displayName: 'Анна' },
      context: {
        userId: '00000000-0000-4000-8000-000000000001',
        tenantId: '00000000-0000-4000-8000-000000000002',
        displayName: 'Анна',
        phoneLast4: '0001',
        roles: ['client'],
        permissions: ['profile.read'],
      },
    };
    let accessAttempts = 0;
    const fetchImplementation = vi.fn<typeof fetch>((input) => {
      const url = requestUrl(input);
      if (url.endsWith('/auth/session/refresh')) return Promise.resolve(Response.json(session));
      if (url.endsWith('/auth/viva/access')) {
        accessAttempts += 1;
        if (accessAttempts === 1) {
          return Promise.resolve(Response.json({ code: 'VIVA_DELEGATION_BUSY' }, { status: 409 }));
        }
        return Promise.resolve(
          Response.json({
            accessToken: 'token-after-busy-refresh',
            expiresAt: '2099-07-11T12:10:00.000Z',
          }),
        );
      }
      return Promise.resolve(new Response(null, { status: 404 }));
    });
    const redirected = vi.fn();
    const gateway = createBrowserAuthGateway({
      baseUrl: 'https://api.padlhub.test/',
      tenantKey: 'padlhub',
      appVersion: 'test',
      fetchImplementation,
      onVivaRecoveryRedirect: redirected,
    });

    await gateway.restoreSession();
    await expect(gateway.refreshVivaAccessToken()).resolves.toBe('token-after-busy-refresh');
    expect(accessAttempts).toBe(2);
    expect(redirected).not.toHaveBeenCalled();
  });

  it.each(['user', 'tenant', 'logout'] as const)(
    'discards pending HomeDashboard data when the %s principal changes',
    async (change) => {
      let session = profilePhotoSession();
      const pendingHome: Array<(response: Response) => void> = [];
      const fetchImplementation = vi.fn<typeof fetch>((input) => {
        const url = requestUrl(input);
        if (url.endsWith('/auth/session/refresh')) return Promise.resolve(Response.json(session));
        if (url.endsWith('/auth/session'))
          return Promise.resolve(new Response(null, { status: 204 }));
        if (url.endsWith('/home')) {
          return new Promise<Response>((resolve) => pendingHome.push(resolve));
        }
        return Promise.resolve(new Response(null, { status: 404 }));
      });
      const gateway = createBrowserAuthGateway({
        baseUrl: 'https://api.synthetic.invalid/',
        tenantKey: 'synthetic',
        appVersion: 'test',
        fetchImplementation,
      });
      await gateway.restoreSession();
      const oldHome = gateway.getHomeDashboard();
      expect(gateway.getHomeDashboard()).toBe(oldHome);
      const oldRejection = expect(oldHome).rejects.toThrow('AUTH_PRINCIPAL_CHANGED');
      if (change === 'logout') await gateway.logout();
      else {
        session = {
          ...session,
          ...(change === 'user'
            ? { user: { ...session.user, id: '00000000-0000-4000-8000-000000000003' } }
            : {}),
          context: {
            ...session.context,
            ...(change === 'user'
              ? { userId: '00000000-0000-4000-8000-000000000003' }
              : { tenantId: '00000000-0000-4000-8000-000000000004' }),
          },
        };
        await gateway.restoreSession();
      }
      const newHome = gateway.getHomeDashboard();
      expect(newHome).not.toBe(oldHome);
      expect(pendingHome).toHaveLength(2);
      pendingHome[0]!(
        Response.json({
          subscriptions: [{ id: PROFILE_PHOTO_USER_ID, title: 'Old synthetic title' }],
        }),
      );
      await oldRejection;
      // Settling the previous request must not evict the new principal's in-flight read.
      expect(gateway.getHomeDashboard()).toBe(newHome);
      pendingHome[1]!(Response.json({ subscriptions: [] }));
      await expect(newHome).resolves.toMatchObject({ subscriptions: [] });
    },
  );

  it('discards a late Viva access token after logout', async () => {
    const session = {
      accessToken: 'short-lived-padlhub-token',
      tokenType: 'Bearer',
      expiresAt: '2099-07-11T12:10:00.000Z',
      user: { id: '00000000-0000-4000-8000-000000000001', displayName: 'Анна' },
      context: {
        userId: '00000000-0000-4000-8000-000000000001',
        tenantId: '00000000-0000-4000-8000-000000000002',
        displayName: 'Анна',
        phoneLast4: '0001',
        roles: ['client'],
        permissions: ['profile.read'],
      },
    };
    let resolveAccess: ((response: Response) => void) | undefined;
    const pendingAccess = new Promise<Response>((resolve) => {
      resolveAccess = resolve;
    });
    const fetchImplementation = vi.fn<typeof fetch>((input) => {
      const url = requestUrl(input);
      if (url.endsWith('/auth/session/refresh')) return Promise.resolve(Response.json(session));
      if (url.endsWith('/auth/viva/access')) return pendingAccess;
      if (url.endsWith('/auth/session'))
        return Promise.resolve(new Response(null, { status: 204 }));
      return Promise.resolve(new Response(null, { status: 404 }));
    });
    const gateway = createBrowserAuthGateway({
      baseUrl: 'https://api.padlhub.test/',
      tenantKey: 'padlhub',
      appVersion: 'test',
      fetchImplementation,
    });

    await gateway.restoreSession();
    const access = gateway.refreshVivaAccessToken();
    await gateway.logout();
    resolveAccess?.(
      Response.json({
        accessToken: 'late-user-a-token',
        expiresAt: '2099-07-11T12:10:00.000Z',
      }),
    );

    await expect(access).rejects.toThrow('AUTH_PRINCIPAL_CHANGED');
    expect(gateway.getVivaAccessToken()).toBeUndefined();
  });

  it('allows a later Viva recovery attempt after a transient recovery-start failure', async () => {
    window.history.replaceState({}, '', '/games?event=retry#section');
    const session = {
      accessToken: 'short-lived-padlhub-token',
      tokenType: 'Bearer',
      expiresAt: '2099-07-11T12:10:00.000Z',
      user: { id: '00000000-0000-4000-8000-000000000001', displayName: 'Анна' },
      context: {
        userId: '00000000-0000-4000-8000-000000000001',
        tenantId: '00000000-0000-4000-8000-000000000002',
        displayName: 'Анна',
        phoneLast4: '0001',
        roles: ['client'],
        permissions: ['profile.read'],
      },
    };
    let recoveryAttempts = 0;
    const fetchImplementation = vi.fn<typeof fetch>((input) => {
      const url = requestUrl(input);
      if (url.endsWith('/auth/session/refresh')) return Promise.resolve(Response.json(session));
      if (url.endsWith('/auth/viva/access')) {
        return Promise.resolve(Response.json({ code: 'VIVA_REAUTH_REQUIRED' }, { status: 401 }));
      }
      if (url.endsWith('/auth/viva/reauthorize')) {
        recoveryAttempts += 1;
        if (recoveryAttempts === 1) {
          return Promise.resolve(
            Response.json({ code: 'AUTH_PROVIDER_UNAVAILABLE' }, { status: 503 }),
          );
        }
        return Promise.resolve(
          Response.json({ redirectUrl: 'https://identity.example.test/yandex-retry' }),
        );
      }
      return Promise.resolve(new Response(null, { status: 404 }));
    });
    const redirected = vi.fn();
    const gateway = createBrowserAuthGateway({
      baseUrl: 'https://api.padlhub.test/',
      tenantKey: 'padlhub',
      appVersion: 'test',
      fetchImplementation,
      onVivaRecoveryRedirect: redirected,
    });

    await gateway.restoreSession();
    await expect(gateway.refreshVivaAccessToken()).rejects.toMatchObject({
      code: 'VIVA_REAUTH_REQUIRED',
    });
    await vi.waitFor(() => expect(recoveryAttempts).toBe(1));
    await vi.waitFor(() =>
      expect(window.sessionStorage.getItem('phub.viva-reauth-return-path.v1')).toBeNull(),
    );

    await expect(gateway.refreshVivaAccessToken()).rejects.toMatchObject({
      code: 'VIVA_REAUTH_REQUIRED',
    });
    await vi.waitFor(() => expect(recoveryAttempts).toBe(2));
    await vi.waitFor(() => expect(redirected).toHaveBeenCalledTimes(1));
    expect(redirected).toHaveBeenCalledWith('https://identity.example.test/yandex-retry');
    expect(window.sessionStorage.getItem('phub.viva-reauth-return-path.v1')).toBe(
      '/games?event=retry#section',
    );
  });

  it('loads and caches the server-owned routing plan after authentication', async () => {
    const session = {
      accessToken: 'short-lived-padlhub-token',
      tokenType: 'Bearer',
      expiresAt: '2099-07-11T12:10:00.000Z',
      user: { id: '00000000-0000-4000-8000-000000000001', displayName: 'Анна' },
      context: {
        userId: '00000000-0000-4000-8000-000000000001',
        tenantId: '00000000-0000-4000-8000-000000000002',
        displayName: 'Анна',
        phoneLast4: '0001',
        roles: ['client'],
        permissions: ['profile.read'],
      },
    };
    const routingPlan = {
      revision: '4',
      mode: 'PADLHUB_ONLY',
      issuedAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      operations: [],
    };
    const fetchImplementation = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(session))
      .mockResolvedValueOnce(Response.json(routingPlan));
    const gateway = createBrowserAuthGateway({
      baseUrl: 'https://api.padlhub.test/',
      tenantKey: 'padlhub',
      appVersion: 'test',
      fetchImplementation,
    });

    await gateway.restoreSession();
    const [first, second] = await Promise.all([gateway.getRoutingPlan(), gateway.getRoutingPlan()]);

    expect(first).toEqual(routingPlan);
    expect(second).toBe(first);
    expect(fetchImplementation).toHaveBeenCalledTimes(2);
    const [url, init] = fetchImplementation.mock.calls[1] ?? [];
    expect(url).toBe('https://api.padlhub.test/user/api/v1/padlhub/routing-plan');
    expect(new Headers(init?.headers).get('Authorization')).toBe(
      'Bearer short-lived-padlhub-token',
    );
  });

  it('loads the canonical PadlHub profile when profile.read is not direct', async () => {
    const userId = '00000000-0000-4000-8000-000000000001';
    const session = {
      accessToken: 'short-lived-padlhub-token',
      tokenType: 'Bearer',
      expiresAt: '2099-07-11T12:10:00.000Z',
      user: { id: userId, displayName: 'Анна' },
      context: {
        userId,
        tenantId: '00000000-0000-4000-8000-000000000002',
        displayName: 'Анна',
        phoneLast4: '0001',
        roles: ['client'],
        permissions: ['profile.read'],
      },
    };
    const operations = [
      'profile.read',
      'bookings.read',
      'bookings.details.read',
      'bookings.history.read',
      'subscriptions.read',
      'schedule.read',
    ].map((operation) => ({ operation, transport: 'PADLHUB_API', fallback: 'PADLHUB_API' }));
    const profile = {
      userId,
      displayName: 'Анна Петрова',
      avatarUrl:
        '/public/api/v1/media/profile-photos/00000000-0000-4000-8000-000000000002/33333333-3333-4333-8333-333333333333',
      phoneLast4: '0001',
      balanceMinor: 54_000,
      currency: 'RUB',
      level: { label: 'C+', value: 3.8, assessmentRequired: false },
    };
    const fetchImplementation = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(session))
      .mockResolvedValueOnce(
        Response.json({
          revision: '5',
          mode: 'PADLHUB_ONLY',
          issuedAt: new Date().toISOString(),
          expiresAt: new Date(Date.now() + 60_000).toISOString(),
          operations,
        }),
      )
      .mockResolvedValueOnce(Response.json(profile));
    const gateway = createBrowserAuthGateway({
      baseUrl: 'https://api.padlhub.test/',
      tenantKey: 'padlhub',
      appVersion: 'test',
      fetchImplementation,
    });

    await gateway.restoreSession();
    await gateway.getRoutingPlan();
    await expect(gateway.getSelfProfile()).resolves.toEqual(profile);

    expect(fetchImplementation).toHaveBeenCalledTimes(3);
    expect(fetchImplementation.mock.calls[2]?.[0]).toBe(
      'https://api.padlhub.test/user/api/v1/padlhub/profile',
    );
  });

  it('retries a PADLHUB profile when a cached DIRECT_VIVA plan is disabled by the server', async () => {
    const userId = '00000000-0000-4000-8000-000000000001';
    const session = {
      accessToken: 'short-lived-padlhub-token',
      tokenType: 'Bearer',
      expiresAt: '2099-07-11T12:10:00.000Z',
      user: { id: userId, displayName: 'Анна' },
      context: {
        userId,
        tenantId: '00000000-0000-4000-8000-000000000002',
        displayName: 'Анна',
        phoneLast4: '0001',
        roles: ['client'],
        permissions: ['profile.read'],
      },
    };
    const operations = [
      'profile.read',
      'bookings.read',
      'bookings.details.read',
      'bookings.history.read',
      'subscriptions.read',
      'schedule.read',
    ];
    const directPlan = {
      revision: '6',
      mode: 'MIXED_END_USER_READS',
      issuedAt: new Date().toISOString(),
      expiresAt: '2099-07-11T12:10:00.000Z',
      operations: operations.map((operation) => ({
        operation,
        transport: operation === 'profile.read' ? 'DIRECT_VIVA' : 'PADLHUB_API',
        fallback: operation === 'profile.read' ? 'UNAVAILABLE' : 'PADLHUB_API',
      })),
      directViva: {
        apiBaseUrl: 'https://api.vivacrm.invalid/end-user/api',
        providerTenantKey: 'iSkq6G',
        accessTokenPath: '/auth/viva/access',
        allowedRequestHeaders: ['Authorization'],
        allowedMediaHosts: ['.vivacrm.invalid'],
      },
    };
    const padlhubPlan = {
      revision: '7',
      mode: 'PADLHUB_ONLY',
      issuedAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      operations: operations.map((operation) => ({
        operation,
        transport: 'PADLHUB_API',
        fallback: 'PADLHUB_API',
      })),
    };
    const profile = {
      userId,
      displayName: 'Анна Петрова',
      avatarUrl: null,
      phoneLast4: '0001',
      balanceMinor: 54_000,
      currency: 'RUB',
      level: { label: 'C+', value: 3.8, assessmentRequired: false },
    };
    let planReads = 0;
    let vivaAccessReads = 0;
    const fetchImplementation = vi.fn<typeof fetch>((input) => {
      const url = requestUrl(input);
      if (url.endsWith('/auth/session/refresh')) return Promise.resolve(Response.json(session));
      if (url.endsWith('/routing-plan')) {
        planReads += 1;
        return Promise.resolve(Response.json(planReads === 1 ? directPlan : padlhubPlan));
      }
      if (url.endsWith('/auth/viva/access')) {
        vivaAccessReads += 1;
        return Promise.resolve(Response.json({ code: 'DIRECT_VIVA_DISABLED' }, { status: 403 }));
      }
      if (url.endsWith('/profile')) return Promise.resolve(Response.json(profile));
      return Promise.resolve(new Response(null, { status: 404 }));
    });
    const gateway = createBrowserAuthGateway({
      baseUrl: 'https://api.padlhub.test/',
      tenantKey: 'padlhub',
      appVersion: 'test',
      fetchImplementation,
    });

    await gateway.restoreSession();
    await expect(gateway.getSelfProfile()).resolves.toEqual(profile);
    expect(planReads).toBe(2);
    expect(vivaAccessReads).toBe(1);
    expect(
      fetchImplementation.mock.calls.some(([input]) =>
        requestUrl(input).endsWith('/auth/viva/reauthorize'),
      ),
    ).toBe(false);
  });

  it('loads a viewer-filtered profile only through the PadlHub API', async () => {
    const userId = '00000000-0000-4000-8000-000000000001';
    const targetUserId = '6a81e965-c508-4321-812c-4be323606a70';
    const session = {
      accessToken: 'short-lived-padlhub-token',
      tokenType: 'Bearer',
      expiresAt: '2099-07-11T12:10:00.000Z',
      user: { id: userId, displayName: 'Анна' },
      context: {
        userId,
        tenantId: '00000000-0000-4000-8000-000000000002',
        displayName: 'Анна',
        phoneLast4: '0001',
        roles: ['client'],
        permissions: ['profile.read'],
      },
    };
    const profileView = {
      profile: {
        userId: targetUserId,
        displayName: 'Мария Соколова',
        level: { label: 'C', assessmentRequired: false },
      },
      access: {
        audience: 'OTHER',
        tier: 'BASIC',
        visibleSections: ['BASIC', 'PLAYER_LEVEL'],
        contact: { status: 'LOCKED', reason: 'ACCESS_REQUIRED' },
        chat: { status: 'LOCKED', reason: 'ACCESS_REQUIRED' },
      },
    };
    const fetchImplementation = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(session))
      .mockResolvedValueOnce(Response.json(profileView));
    const gateway = createBrowserAuthGateway({
      baseUrl: 'https://api.padlhub.test/',
      tenantKey: 'padlhub',
      appVersion: 'test',
      fetchImplementation,
    });

    await gateway.restoreSession();
    await expect(gateway.getPlayerProfile(targetUserId)).resolves.toEqual(profileView);

    expect(fetchImplementation).toHaveBeenCalledTimes(2);
    expect(fetchImplementation.mock.calls[1]?.[0]).toBe(
      `https://api.padlhub.test/user/api/v1/padlhub/profiles/${targetUserId}`,
    );
  });

  it('loads and updates owner privacy only through idempotent PadlHub commands', async () => {
    const userId = '00000000-0000-4000-8000-000000000001';
    const session = {
      accessToken: 'short-lived-padlhub-token',
      tokenType: 'Bearer',
      expiresAt: '2099-07-11T12:10:00.000Z',
      user: { id: userId, displayName: 'Анна' },
      context: {
        userId,
        tenantId: '00000000-0000-4000-8000-000000000002',
        displayName: 'Анна',
        phoneLast4: '0001',
        roles: ['client'],
        permissions: ['profile.read'],
      },
    };
    const current = {
      ...DEFAULT_PROFILE_PRIVACY_SETTINGS,
      contactPolicy: 'AUTHORIZED',
      chatPolicy: 'AUTHORIZED',
      version: 1,
      updatedAt: '2026-07-17T12:00:00.000Z',
    };
    const updated = { ...current, chatPolicy: 'NOBODY', version: 2 };
    const fetchImplementation = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(session))
      .mockResolvedValueOnce(Response.json(current))
      .mockResolvedValueOnce(Response.json(updated));
    const gateway = createBrowserAuthGateway({
      baseUrl: 'https://api.padlhub.test/',
      tenantKey: 'padlhub',
      appVersion: 'test',
      fetchImplementation,
    });

    await gateway.restoreSession();
    await expect(gateway.getProfilePrivacy()).resolves.toEqual(current);
    await expect(
      gateway.updateProfilePrivacy({
        expectedVersion: 1,
        contactPolicy: 'AUTHORIZED',
        chatPolicy: 'NOBODY',
      }),
    ).resolves.toEqual(updated);

    expect(fetchImplementation.mock.calls[1]?.[0]).toBe(
      'https://api.padlhub.test/user/api/v1/padlhub/profile/privacy',
    );
    expect(fetchImplementation.mock.calls[2]?.[0]).toBe(
      'https://api.padlhub.test/user/api/v1/padlhub/profile/privacy',
    );
    const updateInit = fetchImplementation.mock.calls[2]?.[1];
    expect(updateInit?.method).toBe('PUT');
    expect(new Headers(updateInit?.headers).get('Idempotency-Key')).toBeTruthy();
    expect(typeof updateInit?.body).toBe('string');
    if (typeof updateInit?.body !== 'string') throw new Error('Expected a JSON request body');
    expect(JSON.parse(updateInit.body)).toEqual({
      expectedVersion: 1,
      contactPolicy: 'AUTHORIZED',
      chatPolicy: 'NOBODY',
    });
  });

  it('loads upcoming bookings through the server-directed Viva list/details job', async () => {
    const userId = '00000000-0000-4000-8000-000000000001';
    const session = {
      accessToken: 'short-lived-padlhub-token',
      tokenType: 'Bearer',
      expiresAt: '2099-07-11T12:10:00.000Z',
      user: { id: userId, displayName: 'Анна' },
      context: {
        userId,
        tenantId: '00000000-0000-4000-8000-000000000002',
        displayName: 'Анна',
        phoneLast4: '0001',
        roles: ['client'],
        permissions: ['profile.read'],
      },
    };
    const bookings = {
      version: 'b'.repeat(64),
      generatedAt: '2026-07-15T18:00:00.000Z',
      staleAt: '2026-07-15T18:05:00.000Z',
      items: [],
    };
    const job = {
      jobId: '10000000-0000-4000-8000-000000000001',
      screen: 'MY_BOOKINGS',
      expiresAt: '2099-07-11T12:02:00.000Z',
      concurrency: 1,
      commands: [
        {
          commandId: '20000000-0000-4000-8000-000000000001',
          operation: 'bookings.read',
          detailsOperation: 'bookings.details.read',
          page: 0,
          size: 50,
        },
      ],
    };
    const operationNames = [
      'profile.read',
      'bookings.read',
      'bookings.details.read',
      'bookings.history.read',
      'subscriptions.read',
      'schedule.read',
    ];
    let projectionReady = false;
    const fetchImplementation = vi.fn<typeof fetch>((input) => {
      const url = requestUrl(input);
      if (url.endsWith('/auth/session/refresh')) return Promise.resolve(Response.json(session));
      if (url.endsWith('/bookings/upcoming')) {
        return Promise.resolve(
          projectionReady
            ? Response.json(bookings)
            : Response.json({ code: 'BOOKINGS_PROJECTION_NOT_READY' }, { status: 503 }),
        );
      }
      if (url.endsWith('/booking-screen-read-jobs')) return Promise.resolve(Response.json(job));
      if (url.endsWith('/routing-plan')) {
        return Promise.resolve(
          Response.json({
            revision: '8',
            mode: 'MIXED_END_USER_READS',
            issuedAt: new Date().toISOString(),
            expiresAt: new Date(Date.now() + 60_000).toISOString(),
            operations: operationNames.map((operation) => ({
              operation,
              transport: 'PADLHUB_API',
              fallback: 'UNAVAILABLE',
            })),
            directViva: {
              apiBaseUrl: 'https://api.vivacrm.invalid/end-user/api',
              providerTenantKey: 'iSkq6G',
              accessTokenPath: '/auth/viva/access',
              allowedRequestHeaders: ['Authorization'],
            },
          }),
        );
      }
      if (url.endsWith('/auth/viva/access')) {
        return Promise.resolve(
          Response.json({
            accessToken: 'short-lived-viva-token',
            expiresAt: '2099-07-11T12:05:00.000Z',
          }),
        );
      }
      if (url.includes('/v2/iSkq6G/bookings?')) {
        return Promise.resolve(
          Response.json({
            content: [{ id: 'active-private-booking', isCancelled: false }],
          }),
        );
      }
      if (url.includes('/v1/iSkq6G/bookings/list?')) {
        return Promise.resolve(
          Response.json([{ id: 'active-private-booking', isCancelled: false }]),
        );
      }
      if (url.includes('/results/')) {
        return Promise.resolve(
          Response.json({ accepted: true, replayed: false, itemCount: 1 }, { status: 202 }),
        );
      }
      if (url.endsWith(`/booking-screen-read-jobs/${job.jobId}/complete`)) {
        projectionReady = true;
        return Promise.resolve(
          Response.json({
            screen: 'MY_BOOKINGS',
            state: 'READY',
            completedCommands: 1,
            totalCommands: 1,
            bookings,
          }),
        );
      }
      return Promise.resolve(new Response(null, { status: 404 }));
    });
    const gateway = createBrowserAuthGateway({
      baseUrl: 'https://api.padlhub.test/',
      tenantKey: 'padlhub',
      appVersion: 'test',
      fetchImplementation,
    });

    await gateway.restoreSession();
    const firstRead = gateway.getUpcomingBookings();
    const coalescedRead = gateway.getUpcomingBookings();
    expect(coalescedRead).toBe(firstRead);
    await expect(firstRead).resolves.toEqual(bookings);

    const urls = fetchImplementation.mock.calls.map(([input]) => requestUrl(input));
    expect(
      urls.filter((url) => url.endsWith('/user/api/v1/padlhub/booking-screen-read-jobs')),
    ).toHaveLength(1);
    expect(urls).toContain(
      'https://api.vivacrm.invalid/end-user/api/v2/iSkq6G/bookings?page=0&size=50',
    );
    expect(urls.filter((url) => url.startsWith('https://api.vivacrm.invalid/'))).toHaveLength(2);
    expect(urls.filter((url) => url.endsWith('/bookings/upcoming'))).toHaveLength(2);
    expect(urls.filter((url) => url.endsWith('/auth/viva/access'))).toHaveLength(1);
  });

  it.each(['upcoming', 'history'])(
    'discards the previous account stale %s on logout',
    async (surface) => {
      let finish!: (response: Response) => void;
      const pending = new Promise<Response>((resolve) => {
        finish = resolve;
      });
      const fetchImplementation = vi.fn<typeof fetch>((input) => {
        const url = requestUrl(input);
        if (url.endsWith('/auth/session/refresh'))
          return Promise.resolve(Response.json(profilePhotoSession()));
        if (url.endsWith('/auth/session'))
          return Promise.resolve(new Response(null, { status: 204 }));
        if (url.endsWith('read-jobs')) return pending;
        return Promise.resolve(
          Response.json({ items: [], freshness: 'STALE', staleAt: '2020-01-01T00:00:00Z' }),
        );
      });
      const gateway = createBrowserAuthGateway({
        baseUrl: 'https://api.padlhub.test/',
        tenantKey: 'local-padel',
        appVersion: 'test',
        fetchImplementation,
      });
      await gateway.restoreSession();
      const request =
        surface === 'history' ? gateway.getActivityHistory({}) : gateway.getUpcomingBookings();
      await vi.waitFor(() =>
        expect(
          fetchImplementation.mock.calls.some(([input]) => requestUrl(input).endsWith('read-jobs')),
        ).toBe(true),
      );
      await gateway.logout();
      finish(new Response(null, { status: 503 }));
      await expect(request).rejects.toThrow('AUTH_PRINCIPAL_CHANGED');
    },
  );

  it('renders a fresh My bookings projection without contacting Viva', async () => {
    const userId = '00000000-0000-4000-8000-000000000001';
    const bookings = {
      version: 'c'.repeat(64),
      generatedAt: new Date().toISOString(),
      staleAt: new Date(Date.now() + 60_000).toISOString(),
      items: [],
    };
    const fetchImplementation = vi.fn<typeof fetch>((input) => {
      const url = requestUrl(input);
      if (url.endsWith('/auth/session/refresh')) {
        return Promise.resolve(
          Response.json({
            accessToken: 'short-lived-padlhub-token',
            tokenType: 'Bearer',
            expiresAt: '2099-07-11T12:10:00.000Z',
            user: { id: userId, displayName: 'Анна' },
            context: {
              userId,
              tenantId: '00000000-0000-4000-8000-000000000002',
              displayName: 'Анна',
              phoneLast4: '0001',
              roles: ['client'],
              permissions: ['profile.read'],
            },
          }),
        );
      }
      if (url.endsWith('/bookings/upcoming')) return Promise.resolve(Response.json(bookings));
      return Promise.resolve(new Response(null, { status: 404 }));
    });
    const gateway = createBrowserAuthGateway({
      baseUrl: 'https://api.padlhub.test/',
      tenantKey: 'padlhub',
      appVersion: 'test',
      fetchImplementation,
    });

    await gateway.restoreSession();
    await expect(gateway.getUpcomingBookings()).resolves.toEqual(bookings);

    const urls = fetchImplementation.mock.calls.map(([input]) => requestUrl(input));
    expect(urls.filter((url) => url.endsWith('/bookings/upcoming'))).toHaveLength(1);
    expect(urls.some((url) => url.includes('vivacrm'))).toBe(false);
    expect(urls.some((url) => url.endsWith('/booking-screen-read-jobs'))).toBe(false);
  });

  it('refreshes activity history in the browser before reading the PadlHub projection', async () => {
    const userId = '00000000-0000-4000-8000-000000000001';
    const session = {
      accessToken: 'short-lived-padlhub-token',
      tokenType: 'Bearer',
      expiresAt: '2099-07-11T12:10:00.000Z',
      user: { id: userId, displayName: 'Анна' },
      context: {
        userId,
        tenantId: '00000000-0000-4000-8000-000000000002',
        displayName: 'Анна',
        phoneLast4: '0001',
        roles: ['client'],
        permissions: ['profile.read'],
      },
    };
    const jobId = '10000000-0000-4000-8000-000000000011';
    const commandId = '20000000-0000-4000-8000-000000000011';
    const history = {
      items: [],
      nextCursor: null,
      freshness: 'FRESH',
      coverage: 'COMPLETE',
      generatedAt: '2026-08-01T20:00:00.000Z',
    };
    const operationNames = [
      'profile.read',
      'bookings.read',
      'bookings.details.read',
      'bookings.history.read',
      'subscriptions.read',
      'schedule.read',
    ];
    let historyProjectionReads = 0;
    const fetchImplementation = vi.fn<typeof fetch>((input) => {
      const url = requestUrl(input);
      if (url.endsWith('/auth/session/refresh')) return Promise.resolve(Response.json(session));
      if (url.endsWith('/activity-history-read-jobs')) {
        return Promise.resolve(
          Response.json({
            jobId,
            screen: 'ACTIVITY_HISTORY',
            expiresAt: '2099-07-11T12:02:00.000Z',
            concurrency: 1,
            commands: [{ commandId, operation: 'bookings.history.read', page: 0, size: 50 }],
          }),
        );
      }
      if (url.endsWith('/routing-plan')) {
        return Promise.resolve(
          Response.json({
            revision: '9',
            mode: 'MIXED_END_USER_READS',
            issuedAt: new Date().toISOString(),
            expiresAt: new Date(Date.now() + 60_000).toISOString(),
            operations: operationNames.map((operation) => ({
              operation,
              transport: 'PADLHUB_API',
              fallback: 'UNAVAILABLE',
            })),
            directViva: {
              apiBaseUrl: 'https://api.vivacrm.invalid/end-user/api',
              providerTenantKey: 'iSkq6G',
              accessTokenPath: '/auth/viva/access',
              allowedRequestHeaders: ['Authorization'],
            },
          }),
        );
      }
      if (url.endsWith('/auth/viva/access')) {
        return Promise.resolve(
          Response.json({
            accessToken: 'short-lived-viva-token',
            expiresAt: '2099-07-11T12:05:00.000Z',
          }),
        );
      }
      if (url.includes('/v2/iSkq6G/bookings/history?')) {
        return Promise.resolve(
          Response.json({
            content: [],
            totalPages: 0,
            totalElements: 0,
            last: true,
            numberOfElements: 0,
            size: 50,
            number: 0,
            empty: true,
          }),
        );
      }
      if (url.includes(`/activity-history-read-jobs/${jobId}/results/${commandId}`)) {
        return Promise.resolve(
          Response.json({ accepted: true, replayed: false, itemCount: 0 }, { status: 202 }),
        );
      }
      if (url.endsWith(`/activity-history-read-jobs/${jobId}/complete`)) {
        return Promise.resolve(
          Response.json({
            screen: 'ACTIVITY_HISTORY',
            state: 'READY',
            completedCommands: 1,
            totalCommands: 1,
          }),
        );
      }
      if (url.includes('/bookings/history?')) {
        historyProjectionReads += 1;
        return Promise.resolve(
          Response.json(
            historyProjectionReads === 1 ? { ...history, freshness: 'STALE' } : history,
          ),
        );
      }
      return Promise.resolve(new Response(null, { status: 404 }));
    });
    const gateway = createBrowserAuthGateway({
      baseUrl: 'https://api.padlhub.test/',
      tenantKey: 'padlhub',
      appVersion: 'test',
      fetchImplementation,
    });

    await gateway.restoreSession();
    await expect(gateway.getActivityHistory({ status: 'COMPLETED', limit: 20 })).resolves.toEqual(
      history,
    );

    const urls = fetchImplementation.mock.calls.map(([input]) => requestUrl(input));
    expect(urls).toContain(
      'https://api.vivacrm.invalid/end-user/api/v2/iSkq6G/bookings/history?includeCanceled=true&page=0&size=50',
    );
    expect(urls.at(-1)).toBe(
      'https://api.padlhub.test/user/api/v1/padlhub/bookings/history?status=COMPLETED&limit=20',
    );
  });

  it('loads the self profile directly from Viva when the server routing plan allows it', async () => {
    let now = Date.now();
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => now);
    const userId = '00000000-0000-4000-8000-000000000001';
    const session = {
      accessToken: 'short-lived-padlhub-token',
      tokenType: 'Bearer',
      expiresAt: '2099-07-11T12:10:00.000Z',
      user: { id: userId, displayName: 'Анна' },
      context: {
        userId,
        tenantId: '00000000-0000-4000-8000-000000000002',
        displayName: 'Анна',
        phoneLast4: '0001',
        roles: ['client'],
        permissions: ['profile.read'],
      },
    };
    const operationNames = [
      'profile.read',
      'bookings.read',
      'bookings.details.read',
      'bookings.history.read',
      'subscriptions.read',
      'schedule.read',
    ];
    const routingPlan = {
      revision: '6',
      mode: 'MIXED_END_USER_READS',
      issuedAt: new Date().toISOString(),
      expiresAt: '2099-07-11T12:10:00.000Z',
      operations: operationNames.map((operation) => ({
        operation,
        transport: operation === 'profile.read' ? 'DIRECT_VIVA' : 'PADLHUB_API',
        fallback: operation === 'profile.read' ? 'UNAVAILABLE' : 'PADLHUB_API',
      })),
      directViva: {
        apiBaseUrl: 'https://api.vivacrm.invalid/end-user/api',
        providerTenantKey: 'iSkq6G',
        accessTokenPath: '/auth/viva/access',
        allowedRequestHeaders: ['Authorization'],
        allowedMediaHosts: ['.vivacrm.invalid'],
      },
    };
    const vivaProfileId = '33333333-3333-4333-8333-333333333333';
    const vivaProfile = {
      id: vivaProfileId,
      firstName: 'Анна',
      middleName: null,
      lastName: 'Петрова',
      phone: '+7 999 000-00-01',
      deposit: 54_000,
      photo: 'https://cdn.vivacrm.invalid/profile/anna.jpg',
      customFields: [{ id: 'eabfe27b-3f72-4496-9185-1a2ec6e6465e', value: ['3,8'] }],
    };
    const profilePhoto = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
    const fetchImplementation = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(session))
      .mockResolvedValueOnce(Response.json(routingPlan))
      .mockResolvedValueOnce(
        Response.json({
          accessToken: 'short-lived-viva-token',
          expiresAt: '2099-07-11T12:10:00.000Z',
          profilePhotoGrant: 'short-lived-profile-photo-grant',
          profilePhoto: {
            avatarUrl:
              '/public/api/v1/media/profile-photos/00000000-0000-4000-8000-000000000002/55555555-5555-4555-8555-555555555555',
            syncedAt: new Date(now - 25 * 60 * 60 * 1_000).toISOString(),
          },
        }),
      )
      .mockResolvedValueOnce(Response.json(vivaProfile))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(
        new Response(profilePhoto, { headers: { 'content-type': 'image/jpeg' } }),
      )
      .mockResolvedValueOnce(
        Response.json(
          {
            avatarUrl:
              '/public/api/v1/media/profile-photos/00000000-0000-4000-8000-000000000002/44444444-4444-4444-8444-444444444444',
            replayed: false,
          },
          { status: 201 },
        ),
      )
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(
        Response.json({
          accessToken: 'second-short-lived-viva-token',
          expiresAt: '2099-07-11T12:10:00.000Z',
          profilePhotoGrant: 'second-short-lived-profile-photo-grant',
          profilePhoto: {
            avatarUrl:
              '/public/api/v1/media/profile-photos/00000000-0000-4000-8000-000000000002/44444444-4444-4444-8444-444444444444',
            syncedAt: new Date(now).toISOString(),
          },
        }),
      )
      .mockResolvedValueOnce(Response.json(vivaProfile))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    const gateway = createBrowserAuthGateway({
      baseUrl: 'https://api.padlhub.test/',
      tenantKey: 'padlhub',
      appVersion: 'test',
      fetchImplementation,
    });

    await gateway.restoreSession();
    await expect(gateway.getRoutingPlan()).resolves.toEqual(routingPlan);
    const [selfProfile, profile] = await Promise.all([
      gateway.getSelfProfile(),
      gateway.getPlayerProfile(userId),
    ]);

    expect(selfProfile).toMatchObject({
      userId,
      displayName: 'Анна Петрова',
      balanceMinor: 54_000,
      avatarUrl:
        'https://api.padlhub.test/public/api/v1/media/profile-photos/00000000-0000-4000-8000-000000000002/44444444-4444-4444-8444-444444444444',
    });
    expect(profile).toMatchObject({
      profile: {
        userId,
        displayName: 'Анна Петрова',
      },
      privateAccount: {
        phoneLast4: '0001',
        balanceMinor: 54_000,
        currency: 'RUB',
      },
      access: { audience: 'SELF', tier: 'SELF' },
    });
    expect(selfProfile).not.toHaveProperty('level');
    expect(profile.profile).not.toHaveProperty('level');
    expect(fetchImplementation).toHaveBeenCalledTimes(8);
    expect(fetchImplementation.mock.calls[2]?.[0]).toBe(
      'https://api.padlhub.test/user/api/v1/padlhub/auth/viva/access',
    );
    const [directProfileInput, directProfileInit] = fetchImplementation.mock.calls[3] ?? [];
    expect(directProfileInput).toBeDefined();
    if (!directProfileInput) throw new Error('Direct profile request was not made');
    expect(requestUrl(directProfileInput)).toBe(
      'https://api.vivacrm.invalid/end-user/api/v1/iSkq6G/profile',
    );
    expect(new Headers(directProfileInit?.headers).get('Authorization')).toBe(
      'Bearer short-lived-viva-token',
    );
    expect(directProfileInit?.credentials).toBe('omit');
    const [photoInput, photoInit] = fetchImplementation.mock.calls[5] ?? [];
    expect(requestUrl(photoInput as Parameters<typeof fetch>[0])).toBe(vivaProfile.photo);
    expect(photoInit?.credentials).toBe('omit');
    expect(new Headers(photoInit?.headers).has('Authorization')).toBe(false);
    const [uploadInput, uploadInit] = fetchImplementation.mock.calls[6] ?? [];
    expect(requestUrl(uploadInput as Parameters<typeof fetch>[0])).toBe(
      'https://api.padlhub.test/user/api/v1/padlhub/profile/photo',
    );
    expect(uploadInit?.method).toBe('POST');
    expect(new Headers(uploadInit?.headers).get('Content-Type')).toBe('image/jpeg');
    expect(new Headers(uploadInit?.headers).get('X-Profile-Photo-Grant')).toBe(
      'short-lived-profile-photo-grant',
    );
    expect(new Headers(uploadInit?.headers).has('Idempotency-Key')).toBe(true);
    const [syncMetricInput, syncMetricInit] = fetchImplementation.mock.calls[7] ?? [];
    expect(requestUrl(syncMetricInput as Parameters<typeof fetch>[0])).toBe(
      'https://api.padlhub.test/user/api/v1/padlhub/routing-outcomes',
    );
    const syncMetricBody = syncMetricInit?.body;
    expect(typeof syncMetricBody).toBe('string');
    if (typeof syncMetricBody !== 'string') throw new Error('Profile photo metric body is missing');
    expect(JSON.parse(syncMetricBody)).toMatchObject({
      operation: 'profile.photo.sync',
      outcome: 'SUCCESS',
      statusClass: '2xx',
    });
    expect(JSON.stringify(selfProfile)).not.toContain(vivaProfileId);
    expect(JSON.stringify(selfProfile)).not.toContain(vivaProfile.photo);

    now += 61_000;
    await expect(gateway.getSelfProfile()).resolves.toMatchObject({
      avatarUrl:
        'https://api.padlhub.test/public/api/v1/media/profile-photos/00000000-0000-4000-8000-000000000002/44444444-4444-4444-8444-444444444444',
    });
    const requestUrls = fetchImplementation.mock.calls.map(([input]) => requestUrl(input));
    expect(requestUrls.filter((url) => url === vivaProfile.photo)).toHaveLength(1);
    expect(requestUrls.filter((url) => url.endsWith('/profile/photo'))).toHaveLength(1);
    expect(requestUrls.filter((url) => url.endsWith('/auth/viva/access'))).toHaveLength(2);
    nowSpy.mockRestore();
  });

  it('shows a current delivery confirmed by the API even if imported long ago and provider sync is disabled', async () => {
    const plan = profilePhotoRoutingPlan(Date.now(), '2');
    const avatarUrl = `/public/api/v1/media/profile-photos/${PROFILE_PHOTO_TENANT_ID}/44444444-4444-4444-8444-444444444444`;
    const fetchImplementation = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(profilePhotoSession()))
      .mockResolvedValueOnce(
        Response.json({ ...plan, directViva: { ...plan.directViva, providerPhotoSync: false } }),
      )
      .mockResolvedValueOnce(
        Response.json({
          accessToken: 'fixture',
          expiresAt: '2099-07-11T12:10:00.000Z',
          profilePhotoGrant: 'grant',
          profilePhoto: { avatarUrl, syncedAt: '2026-01-01T00:00:00Z' },
        }),
      )
      .mockResolvedValueOnce(
        Response.json(directVivaProfilePhotoResponse('https://media.vivacrm.invalid/profile/anna')),
      )
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    const gateway = createBrowserAuthGateway({
      baseUrl: 'https://api.padlhub.test/',
      tenantKey: 'local-padel',
      appVersion: 'test',
      fetchImplementation,
    });
    await gateway.restoreSession();
    await gateway.getRoutingPlan();
    expect((await gateway.getSelfProfile()).avatarUrl).toBe(`https://api.padlhub.test${avatarUrl}`);
    expect(
      fetchImplementation.mock.calls
        .map(([url]) => requestUrl(url))
        .some((url) => url.includes('/profile/anna') || url.endsWith('/profile/photo')),
    ).toBe(false);
  });

  it.each([undefined, null, 'https://media.vivacrm.invalid/profile/anna'])(
    'does not sync a missing or disabled provider photo (%s)',
    async (photo) => {
      let now = Date.parse('2026-08-15T10:00:00.000Z');
      const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => now);
      const userId = '00000000-0000-4000-8000-000000000001';
      const tenantId = '00000000-0000-4000-8000-000000000002';
      const avatarUrl = `/public/api/v1/media/profile-photos/${tenantId}/44444444-4444-4444-8444-444444444444`;
      const session = {
        accessToken: 'short-lived-padlhub-token',
        tokenType: 'Bearer',
        expiresAt: '2099-07-11T12:10:00.000Z',
        user: { id: userId, displayName: 'Анна' },
        context: {
          userId,
          tenantId,
          displayName: 'Анна',
          phoneLast4: '0001',
          roles: ['client'],
          permissions: ['profile.read'],
        },
      };
      const routingPlan = {
        revision: '7',
        mode: 'MIXED_END_USER_READS',
        issuedAt: new Date().toISOString(),
        expiresAt: '2099-07-11T12:10:00.000Z',
        operations: [
          'profile.read',
          'bookings.read',
          'bookings.details.read',
          'bookings.history.read',
          'subscriptions.read',
          'schedule.read',
        ].map((operation) => ({
          operation,
          transport: operation === 'profile.read' ? 'DIRECT_VIVA' : 'PADLHUB_API',
          fallback: operation === 'profile.read' ? 'UNAVAILABLE' : 'PADLHUB_API',
        })),
        directViva: {
          ...(photo === undefined ? {} : { providerPhotoSync: false }),
          apiBaseUrl: 'https://api.vivacrm.invalid/end-user/api',
          providerTenantKey: 'iSkq6G',
          accessTokenPath: '/auth/viva/access',
          allowedRequestHeaders: ['Authorization'],
          allowedMediaHosts: ['.vivacrm.invalid'],
        },
      };
      const vivaProfile = {
        ...(photo === undefined ? {} : { photo }),
        id: '33333333-3333-4333-8333-333333333333',
        firstName: 'Анна',
        middleName: null,
        lastName: 'Петрова',
        phone: '+7 999 000-00-01',
        deposit: 54_000,
        customFields: [{ id: 'eabfe27b-3f72-4496-9185-1a2ec6e6465e', value: ['3,8'] }],
      };
      const fetchImplementation = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(Response.json(session))
        .mockResolvedValueOnce(Response.json(routingPlan))
        .mockResolvedValueOnce(
          Response.json({
            accessToken: 'short-lived-viva-token',
            expiresAt: '2099-07-11T12:10:00.000Z',
            profilePhotoGrant: 'short-lived-profile-photo-grant',
            profilePhoto: { avatarUrl, syncedAt: new Date(now).toISOString() },
          }),
        )
        .mockResolvedValueOnce(Response.json(vivaProfile))
        .mockResolvedValueOnce(new Response(null, { status: 204 }))
        .mockResolvedValueOnce(
          Response.json({
            accessToken: 'refreshed-short-lived-viva-token',
            expiresAt: '2099-07-11T12:10:00.000Z',
            profilePhotoGrant: 'refreshed-short-lived-profile-photo-grant',
          }),
        )
        .mockResolvedValueOnce(Response.json(vivaProfile))
        .mockResolvedValueOnce(new Response(null, { status: 204 }));
      const gateway = createBrowserAuthGateway({
        baseUrl: 'https://api.padlhub.test/',
        tenantKey: 'padlhub',
        appVersion: 'test',
        fetchImplementation,
      });

      await gateway.restoreSession();
      await expect(gateway.getRoutingPlan()).resolves.toEqual(routingPlan);
      await expect(gateway.getSelfProfile()).resolves.toMatchObject({
        userId,
        displayName: 'Анна Петрова',
        avatarUrl: `https://api.padlhub.test${avatarUrl}`,
      });

      const requestUrls = fetchImplementation.mock.calls.map(([input]) => requestUrl(input));
      expect(requestUrls.some((url) => url.endsWith('/profile/photo'))).toBe(false);
      expect(requestUrls.some((url) => url.includes('profile/anna'))).toBe(false);

      now += 25 * 60 * 60 * 1_000;
      expect((await gateway.getSelfProfile()).avatarUrl).toBeUndefined();
      nowSpy.mockRestore();
    },
  );

  it('replaces, preserves on omission, and tombstones stable photo state in one browser session', async () => {
    let now = Date.parse('2026-08-15T10:00:00.000Z');
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => now);
    const userId = '00000000-0000-4000-8000-000000000001';
    const tenantId = '00000000-0000-4000-8000-000000000002';
    const avatarA = `/public/api/v1/media/profile-photos/${tenantId}/44444444-4444-4444-8444-444444444444`;
    const avatarB = `/public/api/v1/media/profile-photos/${tenantId}/55555555-5555-4555-8555-555555555555`;
    const sourceUrl = 'https://cdn.vivacrm.invalid/profile/anna.jpg';
    const session = {
      accessToken: 'short-lived-padlhub-token',
      tokenType: 'Bearer',
      expiresAt: '2099-07-11T12:10:00.000Z',
      user: { id: userId, displayName: 'Анна' },
      context: {
        userId,
        tenantId,
        displayName: 'Анна',
        phoneLast4: '0001',
        roles: ['client'],
        permissions: ['profile.read'],
      },
    };
    const routingPlan = {
      revision: '8',
      mode: 'MIXED_END_USER_READS',
      issuedAt: new Date(now).toISOString(),
      expiresAt: '2099-07-11T12:10:00.000Z',
      operations: [
        'profile.read',
        'bookings.read',
        'bookings.details.read',
        'bookings.history.read',
        'subscriptions.read',
        'schedule.read',
      ].map((operation) => ({
        operation,
        transport: operation === 'profile.read' ? 'DIRECT_VIVA' : 'PADLHUB_API',
        fallback: operation === 'profile.read' ? 'UNAVAILABLE' : 'PADLHUB_API',
      })),
      directViva: {
        apiBaseUrl: 'https://api.vivacrm.invalid/end-user/api',
        providerTenantKey: 'iSkq6G',
        accessTokenPath: '/auth/viva/access',
        allowedRequestHeaders: ['Authorization'],
        allowedMediaHosts: ['.vivacrm.invalid'],
      },
    };
    const accessResponses = [
      {
        accessToken: 'viva-token-a',
        expiresAt: '2099-07-11T12:10:00.000Z',
        profilePhotoGrant: 'profile-photo-grant-a',
      },
      {
        accessToken: 'viva-token-b',
        expiresAt: '2099-07-11T12:10:00.000Z',
        profilePhotoGrant: 'profile-photo-grant-b',
        profilePhoto: { avatarUrl: avatarB, syncedAt: new Date(now).toISOString() },
      },
      {
        accessToken: 'viva-token-c',
        expiresAt: '2099-07-11T12:10:00.000Z',
        profilePhotoGrant: 'profile-photo-grant-c',
      },
      {
        accessToken: 'viva-token-d',
        expiresAt: '2099-07-11T12:10:00.000Z',
        profilePhotoGrant: 'profile-photo-grant-d',
        profilePhoto: null,
      },
      {
        accessToken: 'viva-token-e',
        expiresAt: '2099-07-11T12:10:00.000Z',
        profilePhotoGrant: 'profile-photo-grant-e',
        profilePhoto: null,
      },
    ];
    const profilePhotos: Array<string | null> = [sourceUrl, sourceUrl, sourceUrl, null, null];
    let deleteAttempts = 0;
    const fetchImplementation = vi.fn<typeof fetch>((input, init) => {
      const url = requestUrl(input);
      if (url.endsWith('/auth/session/refresh')) return Promise.resolve(Response.json(session));
      if (url.endsWith('/routing-plan')) return Promise.resolve(Response.json(routingPlan));
      if (url.endsWith('/auth/viva/access')) {
        const response = accessResponses.shift();
        if (!response) throw new Error('Unexpected Viva access request');
        return Promise.resolve(Response.json(response));
      }
      if (url.endsWith('/profile/photo') && init?.method === 'POST') {
        return Promise.resolve(
          Response.json({ avatarUrl: avatarA, replayed: false }, { status: 201 }),
        );
      }
      if (url.endsWith('/profile/photo') && init?.method === 'DELETE') {
        deleteAttempts += 1;
        return Promise.resolve(
          deleteAttempts === 1
            ? Response.json({ code: 'PROFILE_PHOTO_GRANT_STALE' }, { status: 409 })
            : Response.json({ removed: true, replayed: false }, { status: 201 }),
        );
      }
      if (url.endsWith('/routing-outcomes')) {
        return Promise.resolve(new Response(null, { status: 204 }));
      }
      if (url === sourceUrl) {
        return Promise.resolve(
          new Response(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]), {
            headers: { 'content-type': 'image/jpeg' },
          }),
        );
      }
      if (url.endsWith('/profile')) {
        const photo = profilePhotos.shift();
        if (photo === undefined) throw new Error('Unexpected direct profile request');
        return Promise.resolve(
          Response.json({
            id: '33333333-3333-4333-8333-333333333333',
            firstName: 'Анна',
            middleName: null,
            lastName: 'Петрова',
            phone: null,
            photo,
            deposit: 0,
            customFields: [],
          }),
        );
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    const gateway = createBrowserAuthGateway({
      baseUrl: 'https://api.padlhub.test/',
      tenantKey: 'padlhub',
      appVersion: 'test',
      fetchImplementation,
    });

    await gateway.restoreSession();
    await gateway.getRoutingPlan();
    await expect(gateway.getSelfProfile()).resolves.toMatchObject({
      avatarUrl: `https://api.padlhub.test${avatarA}`,
    });

    now += 61_000;
    await gateway.refreshVivaAccessToken();
    await expect(gateway.getSelfProfile()).resolves.toMatchObject({
      avatarUrl: `https://api.padlhub.test${avatarB}`,
    });

    now += 61_000;
    await gateway.refreshVivaAccessToken();
    await expect(gateway.getSelfProfile()).resolves.toMatchObject({
      avatarUrl: `https://api.padlhub.test${avatarB}`,
    });

    now += 61_000;
    await gateway.refreshVivaAccessToken();
    const removed = await gateway.getSelfProfile();
    expect(removed.avatarUrl).toBeUndefined();
    const deleteCalls = fetchImplementation.mock.calls.filter(
      ([input, init]) => requestUrl(input).endsWith('/profile/photo') && init?.method === 'DELETE',
    );
    expect(deleteCalls).toHaveLength(2);
    expect(new Headers(deleteCalls[0]?.[1]?.headers).get('X-Profile-Photo-Grant')).toBe(
      'profile-photo-grant-d',
    );
    expect(new Headers(deleteCalls[0]?.[1]?.headers).has('Idempotency-Key')).toBe(true);
    expect(new Headers(deleteCalls[1]?.[1]?.headers).get('X-Profile-Photo-Grant')).toBe(
      'profile-photo-grant-e',
    );
    expect(new Headers(deleteCalls[0]?.[1]?.headers).get('Idempotency-Key')).not.toBe(
      new Headers(deleteCalls[1]?.[1]?.headers).get('Idempotency-Key'),
    );
    nowSpy.mockRestore();
  });

  it('obtains a fresh media grant when a tombstone response is lost', async () => {
    let now = Date.parse('2026-08-15T10:00:00.000Z');
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => now);
    const sourceUrl = 'https://cdn.vivacrm.invalid/profile/anna.jpg';
    const avatarUrl = `/public/api/v1/media/profile-photos/${PROFILE_PHOTO_TENANT_ID}/66666666-6666-4666-8666-666666666666`;
    const accessResponses = [
      {
        accessToken: 'viva-token-1',
        expiresAt: '2099-07-11T12:10:00.000Z',
        profilePhotoGrant: 'profile-photo-grant-1',
        profilePhoto: null,
      },
      {
        accessToken: 'viva-token-2',
        expiresAt: '2099-07-11T12:10:00.000Z',
        profilePhotoGrant: 'profile-photo-grant-2',
        profilePhoto: null,
      },
    ];
    const observations: Array<string | null> = [null, sourceUrl];
    // The server binds one media command to one grant, so a second command under the same grant
    // must be rejected exactly like the live reserve rule does.
    const consumedGrants = new Set<string>();
    const fetchImplementation = vi.fn<typeof fetch>((input, init) => {
      const url = requestUrl(input);
      if (url.endsWith('/auth/session/refresh')) {
        return Promise.resolve(Response.json(profilePhotoSession()));
      }
      if (url.endsWith('/routing-plan')) {
        return Promise.resolve(Response.json(profilePhotoRoutingPlan(now, '21')));
      }
      if (url.endsWith('/auth/viva/access')) {
        const response = accessResponses.shift();
        if (!response) throw new Error('Unexpected Viva access request');
        return Promise.resolve(Response.json(response));
      }
      if (url.endsWith('/profile/photo') && init?.method === 'DELETE') {
        const grant = new Headers(init.headers).get('X-Profile-Photo-Grant') ?? '';
        if (consumedGrants.has(grant)) {
          return Promise.resolve(
            Response.json({ code: 'PROFILE_PHOTO_IDEMPOTENCY_CONFLICT' }, { status: 409 }),
          );
        }
        consumedGrants.add(grant);
        // The tombstone is committed, but its response never reaches the browser.
        return Promise.reject(new TypeError('Failed to fetch'));
      }
      if (url.endsWith('/profile/photo') && init?.method === 'POST') {
        const grant = new Headers(init.headers).get('X-Profile-Photo-Grant') ?? '';
        if (consumedGrants.has(grant)) {
          return Promise.resolve(
            Response.json({ code: 'PROFILE_PHOTO_IDEMPOTENCY_CONFLICT' }, { status: 409 }),
          );
        }
        consumedGrants.add(grant);
        return Promise.resolve(Response.json({ avatarUrl, replayed: false }, { status: 201 }));
      }
      if (url.endsWith('/routing-outcomes')) {
        return Promise.resolve(new Response(null, { status: 204 }));
      }
      if (url === sourceUrl) return Promise.resolve(profilePhotoBytesResponse());
      if (url.endsWith('/profile')) {
        const photo = observations.shift();
        if (photo === undefined) throw new Error('Unexpected direct profile request');
        return Promise.resolve(Response.json(directVivaProfilePhotoResponse(photo)));
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    const gateway = createBrowserAuthGateway({
      baseUrl: 'https://api.padlhub.test/',
      tenantKey: 'padlhub',
      appVersion: 'test',
      fetchImplementation,
    });

    await gateway.restoreSession();
    await gateway.getRoutingPlan();
    await expect(gateway.getSelfProfile()).resolves.not.toHaveProperty('avatarUrl');

    now += 61_000;
    await expect(gateway.getSelfProfile()).resolves.toMatchObject({
      avatarUrl: `https://api.padlhub.test${avatarUrl}`,
    });

    const uploadCalls = fetchImplementation.mock.calls.filter(
      ([input, init]) => requestUrl(input).endsWith('/profile/photo') && init?.method === 'POST',
    );
    expect(uploadCalls).toHaveLength(1);
    expect(new Headers(uploadCalls[0]?.[1]?.headers).get('X-Profile-Photo-Grant')).toBe(
      'profile-photo-grant-2',
    );
    expect(
      fetchImplementation.mock.calls.filter(([input]) =>
        requestUrl(input).endsWith('/auth/viva/access'),
      ),
    ).toHaveLength(2);
    nowSpy.mockRestore();
  });

  it('obtains a fresh media grant when an upload response is lost and the photo changed', async () => {
    let now = Date.parse('2026-08-15T10:00:00.000Z');
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => now);
    const firstSourceUrl = 'https://cdn.vivacrm.invalid/profile/anna.jpg';
    const secondSourceUrl = 'https://cdn.vivacrm.invalid/profile/anna-v2.jpg';
    const avatarUrl = `/public/api/v1/media/profile-photos/${PROFILE_PHOTO_TENANT_ID}/77777777-7777-4777-8777-777777777777`;
    const accessResponses = [
      {
        accessToken: 'viva-token-1',
        expiresAt: '2099-07-11T12:10:00.000Z',
        profilePhotoGrant: 'profile-photo-grant-1',
        profilePhoto: null,
      },
      {
        accessToken: 'viva-token-2',
        expiresAt: '2099-07-11T12:10:00.000Z',
        profilePhotoGrant: 'profile-photo-grant-2',
        profilePhoto: null,
      },
    ];
    const observations: Array<string | null> = [firstSourceUrl, secondSourceUrl];
    const consumedGrants = new Set<string>();
    const commandKeys: Array<string | undefined> = [];
    let uploadAttempts = 0;
    const fetchImplementation = vi.fn<typeof fetch>((input, init) => {
      const url = requestUrl(input);
      if (url.endsWith('/auth/session/refresh')) {
        return Promise.resolve(Response.json(profilePhotoSession()));
      }
      if (url.endsWith('/routing-plan')) {
        return Promise.resolve(Response.json(profilePhotoRoutingPlan(now, '22')));
      }
      if (url.endsWith('/auth/viva/access')) {
        const response = accessResponses.shift();
        if (!response) throw new Error('Unexpected Viva access request');
        return Promise.resolve(Response.json(response));
      }
      if (url.endsWith('/profile/photo') && init?.method === 'POST') {
        const headers = new Headers(init.headers);
        const grant = headers.get('X-Profile-Photo-Grant') ?? '';
        commandKeys.push(headers.get('Idempotency-Key') ?? undefined);
        if (consumedGrants.has(grant)) {
          return Promise.resolve(
            Response.json({ code: 'PROFILE_PHOTO_IDEMPOTENCY_CONFLICT' }, { status: 409 }),
          );
        }
        consumedGrants.add(grant);
        uploadAttempts += 1;
        if (uploadAttempts === 1) {
          // The upload is committed, but its response never reaches the browser.
          return Promise.reject(new TypeError('Failed to fetch'));
        }
        return Promise.resolve(Response.json({ avatarUrl, replayed: false }, { status: 201 }));
      }
      if (url.endsWith('/routing-outcomes')) {
        return Promise.resolve(new Response(null, { status: 204 }));
      }
      if (url === firstSourceUrl || url === secondSourceUrl) {
        return Promise.resolve(profilePhotoBytesResponse());
      }
      if (url.endsWith('/profile')) {
        const photo = observations.shift();
        if (photo === undefined) throw new Error('Unexpected direct profile request');
        return Promise.resolve(Response.json(directVivaProfilePhotoResponse(photo)));
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    const gateway = createBrowserAuthGateway({
      baseUrl: 'https://api.padlhub.test/',
      tenantKey: 'padlhub',
      appVersion: 'test',
      fetchImplementation,
    });

    await gateway.restoreSession();
    await gateway.getRoutingPlan();
    await expect(gateway.getSelfProfile()).resolves.not.toHaveProperty('avatarUrl');

    now += 61_000;
    await expect(gateway.getSelfProfile()).resolves.toMatchObject({
      avatarUrl: `https://api.padlhub.test${avatarUrl}`,
    });

    const uploadCalls = fetchImplementation.mock.calls.filter(
      ([input, init]) => requestUrl(input).endsWith('/profile/photo') && init?.method === 'POST',
    );
    expect(uploadCalls).toHaveLength(2);
    expect(
      uploadCalls.map(([, init]) => new Headers(init?.headers).get('X-Profile-Photo-Grant')),
    ).toEqual(['profile-photo-grant-1', 'profile-photo-grant-2']);
    expect(commandKeys[0]).toBeDefined();
    expect(commandKeys[0]).not.toBe(commandKeys[1]);
    nowSpy.mockRestore();
  });

  it.each(['PRESENT', 'UNAVAILABLE'] as const)(
    'restores a newer stable photo after a stale tombstone and a fresh %s observation',
    async (freshObservation) => {
      const now = Date.now();
      const userId = '00000000-0000-4000-8000-000000000001';
      const tenantId = '00000000-0000-4000-8000-000000000002';
      const avatarA = `/public/api/v1/media/profile-photos/${tenantId}/44444444-4444-4444-8444-444444444444`;
      const avatarB = `/public/api/v1/media/profile-photos/${tenantId}/55555555-5555-4555-8555-555555555555`;
      const sourceUrl = 'https://cdn.vivacrm.invalid/profile/anna.jpg';
      const session = {
        accessToken: 'short-lived-padlhub-token',
        tokenType: 'Bearer',
        expiresAt: '2099-07-11T12:10:00.000Z',
        user: { id: userId, displayName: 'Анна' },
        context: {
          userId,
          tenantId,
          displayName: 'Анна',
          phoneLast4: '0001',
          roles: ['client'],
          permissions: ['profile.read'],
        },
      };
      const routingPlan = {
        revision: '8',
        mode: 'MIXED_END_USER_READS',
        issuedAt: new Date(now).toISOString(),
        expiresAt: '2099-07-11T12:10:00.000Z',
        operations: [
          'profile.read',
          'bookings.read',
          'bookings.details.read',
          'bookings.history.read',
          'subscriptions.read',
          'schedule.read',
        ].map((operation) => ({
          operation,
          transport: operation === 'profile.read' ? 'DIRECT_VIVA' : 'PADLHUB_API',
          fallback: operation === 'profile.read' ? 'UNAVAILABLE' : 'PADLHUB_API',
        })),
        directViva: {
          apiBaseUrl: 'https://api.vivacrm.invalid/end-user/api',
          providerTenantKey: 'iSkq6G',
          accessTokenPath: '/auth/viva/access',
          allowedRequestHeaders: ['Authorization'],
          allowedMediaHosts: ['.vivacrm.invalid'],
        },
      };
      const accessResponses = [
        {
          accessToken: 'viva-token-old',
          expiresAt: '2099-07-11T12:10:00.000Z',
          profilePhotoGrant: 'profile-photo-grant-old',
          profilePhoto: { avatarUrl: avatarA, syncedAt: new Date(now).toISOString() },
        },
        {
          accessToken: 'viva-token-new',
          expiresAt: '2099-07-11T12:10:00.000Z',
          profilePhotoGrant: 'profile-photo-grant-new',
          profilePhoto: { avatarUrl: avatarB, syncedAt: new Date(now).toISOString() },
        },
      ];
      const directProfiles: Array<Record<string, unknown>> = [
        {
          id: '33333333-3333-4333-8333-333333333333',
          firstName: 'Анна',
          middleName: null,
          lastName: 'Петрова',
          phone: null,
          photo: null,
          deposit: 0,
          customFields: [],
        },
        {
          id: '33333333-3333-4333-8333-333333333333',
          firstName: 'Анна',
          middleName: null,
          lastName: 'Петрова',
          phone: null,
          ...(freshObservation === 'PRESENT' ? { photo: sourceUrl } : {}),
          deposit: 0,
          customFields: [],
        },
      ];
      const fetchImplementation = vi.fn<typeof fetch>((input, init) => {
        const url = requestUrl(input);
        if (url.endsWith('/auth/session/refresh')) return Promise.resolve(Response.json(session));
        if (url.endsWith('/routing-plan')) return Promise.resolve(Response.json(routingPlan));
        if (url.endsWith('/auth/viva/access')) {
          const response = accessResponses.shift();
          if (!response) throw new Error('Unexpected Viva access request');
          return Promise.resolve(Response.json(response));
        }
        if (url.endsWith('/profile/photo') && init?.method === 'DELETE') {
          return Promise.resolve(
            Response.json({ code: 'PROFILE_PHOTO_GRANT_STALE' }, { status: 409 }),
          );
        }
        if (url.endsWith('/profile')) {
          const profile = directProfiles.shift();
          if (!profile) throw new Error('Unexpected direct profile request');
          return Promise.resolve(Response.json(profile));
        }
        if (url.endsWith('/routing-outcomes')) {
          return Promise.resolve(new Response(null, { status: 204 }));
        }
        throw new Error(`Unexpected request: ${url}`);
      });
      const gateway = createBrowserAuthGateway({
        baseUrl: 'https://api.padlhub.test/',
        tenantKey: 'padlhub',
        appVersion: 'test',
        fetchImplementation,
      });

      await gateway.restoreSession();
      await gateway.getRoutingPlan();
      await expect(gateway.getSelfProfile()).resolves.toMatchObject({
        avatarUrl: `https://api.padlhub.test${avatarB}`,
      });
      const deleteCalls = fetchImplementation.mock.calls.filter(
        ([input, init]) =>
          requestUrl(input).endsWith('/profile/photo') && init?.method === 'DELETE',
      );
      expect(deleteCalls).toHaveLength(1);
      expect(directProfiles).toHaveLength(0);
    },
  );

  it('starts Viva recovery when a direct self-profile read has no active delegation', async () => {
    window.history.replaceState({}, '', '/profile#level');
    const userId = '00000000-0000-4000-8000-000000000001';
    const session = {
      accessToken: 'short-lived-padlhub-token',
      tokenType: 'Bearer',
      expiresAt: '2099-07-11T12:10:00.000Z',
      user: { id: userId, displayName: 'Анна' },
      context: {
        userId,
        tenantId: '00000000-0000-4000-8000-000000000002',
        displayName: 'Анна',
        phoneLast4: '0001',
        roles: ['client'],
        permissions: ['profile.read'],
      },
    };
    const operations = [
      'profile.read',
      'bookings.read',
      'bookings.details.read',
      'bookings.history.read',
      'subscriptions.read',
      'schedule.read',
    ].map((operation) => ({
      operation,
      transport: operation === 'profile.read' ? 'DIRECT_VIVA' : 'PADLHUB_API',
      fallback: operation === 'profile.read' ? 'UNAVAILABLE' : 'PADLHUB_API',
    }));
    const routingPlan = {
      revision: '7',
      mode: 'MIXED_END_USER_READS',
      issuedAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      operations,
      directViva: {
        apiBaseUrl: 'https://api.vivacrm.invalid/end-user/api',
        providerTenantKey: 'iSkq6G',
        accessTokenPath: '/auth/viva/access',
        allowedRequestHeaders: ['Authorization'],
      },
    };
    const fetchImplementation = vi.fn<typeof fetch>((input) => {
      const url = requestUrl(input);
      if (url.endsWith('/auth/session/refresh')) return Promise.resolve(Response.json(session));
      if (url.endsWith('/routing-plan')) return Promise.resolve(Response.json(routingPlan));
      if (url.endsWith('/auth/viva/access')) {
        return Promise.resolve(Response.json({ code: 'VIVA_REAUTH_REQUIRED' }, { status: 401 }));
      }
      if (url.endsWith('/auth/viva/reauthorize')) {
        return Promise.resolve(
          Response.json({ redirectUrl: 'https://identity.example.test/yandex-profile-recovery' }),
        );
      }
      return Promise.resolve(new Response(null, { status: 404 }));
    });
    const redirected = vi.fn();
    const gateway = createBrowserAuthGateway({
      baseUrl: 'https://api.padlhub.test/',
      tenantKey: 'padlhub',
      appVersion: 'test',
      fetchImplementation,
      onVivaRecoveryRedirect: redirected,
    });

    await gateway.restoreSession();
    await expect(gateway.getSelfProfile()).rejects.toMatchObject({
      code: 'VIVA_REAUTH_REQUIRED',
    });
    await vi.waitFor(() => expect(redirected).toHaveBeenCalledTimes(1));

    expect(redirected).toHaveBeenCalledWith(
      'https://identity.example.test/yandex-profile-recovery',
    );
    expect(window.sessionStorage.getItem('phub.viva-reauth-return-path.v1')).toBe('/profile#level');
    const urls = fetchImplementation.mock.calls.map(([input]) => requestUrl(input));
    expect(urls.some((url) => url.includes('api.vivacrm.invalid'))).toBe(false);
    expect(urls.some((url) => url.endsWith('/profile'))).toBe(false);

    const gatewayAfterReload = createBrowserAuthGateway({
      baseUrl: 'https://api.padlhub.test/',
      tenantKey: 'padlhub',
      appVersion: 'test',
      fetchImplementation,
      onVivaRecoveryRedirect: redirected,
    });
    await gatewayAfterReload.restoreSession();
    await expect(gatewayAfterReload.getSelfProfile()).rejects.toMatchObject({
      code: 'VIVA_REAUTH_REQUIRED',
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(redirected).toHaveBeenCalledTimes(1);
  });

  it('starts recovery when Viva rejects both the cached and refreshed access token', async () => {
    window.sessionStorage.clear();
    window.history.replaceState({}, '', '/profile');
    const userId = '00000000-0000-4000-8000-000000000001';
    const session = {
      accessToken: 'short-lived-padlhub-token',
      tokenType: 'Bearer',
      expiresAt: '2099-07-11T12:10:00.000Z',
      user: { id: userId, displayName: 'Анна' },
      context: {
        userId,
        tenantId: '00000000-0000-4000-8000-000000000002',
        displayName: 'Анна',
        phoneLast4: '0001',
        roles: ['client'],
        permissions: ['profile.read'],
      },
    };
    const routingPlan = {
      revision: '8',
      mode: 'MIXED_END_USER_READS',
      issuedAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      operations: [
        'profile.read',
        'bookings.read',
        'bookings.details.read',
        'bookings.history.read',
        'subscriptions.read',
        'schedule.read',
      ].map((operation) => ({
        operation,
        transport: operation === 'profile.read' ? 'DIRECT_VIVA' : 'PADLHUB_API',
        fallback: operation === 'profile.read' ? 'UNAVAILABLE' : 'PADLHUB_API',
      })),
      directViva: {
        apiBaseUrl: 'https://api.vivacrm.invalid/end-user/api',
        providerTenantKey: 'iSkq6G',
        accessTokenPath: '/auth/viva/access',
        allowedRequestHeaders: ['Authorization'],
      },
    };
    let accessCount = 0;
    const fetchImplementation = vi.fn<typeof fetch>((input) => {
      const url = requestUrl(input);
      if (url.endsWith('/auth/session/refresh')) return Promise.resolve(Response.json(session));
      if (url.endsWith('/routing-plan')) return Promise.resolve(Response.json(routingPlan));
      if (url.endsWith('/auth/viva/access')) {
        accessCount += 1;
        return Promise.resolve(
          Response.json({
            accessToken: `rejected-viva-token-${accessCount}`,
            expiresAt: '2099-07-11T12:10:00.000Z',
          }),
        );
      }
      if (url.includes('api.vivacrm.invalid'))
        return Promise.resolve(new Response(null, { status: 401 }));
      if (url.endsWith('/auth/viva/reauthorize')) {
        return Promise.resolve(
          Response.json({ redirectUrl: 'https://identity.example.test/yandex-provider-401' }),
        );
      }
      return Promise.resolve(new Response(null, { status: 404 }));
    });
    const redirected = vi.fn();
    const gateway = createBrowserAuthGateway({
      baseUrl: 'https://api.padlhub.test/',
      tenantKey: 'padlhub',
      appVersion: 'test',
      fetchImplementation,
      onVivaRecoveryRedirect: redirected,
    });

    await gateway.restoreSession();
    await expect(gateway.getSelfProfile()).rejects.toMatchObject({
      code: 'DIRECT_VIVA_REAUTH_REQUIRED',
    });
    await vi.waitFor(() => expect(redirected).toHaveBeenCalledTimes(1));
    expect(accessCount).toBe(2);
    expect(redirected).toHaveBeenCalledWith('https://identity.example.test/yandex-provider-401');
  });

  it('relays server-directed schedule reads before requesting recommendation completion', async () => {
    const session = {
      accessToken: 'short-lived-padlhub-token',
      tokenType: 'Bearer',
      expiresAt: '2099-07-11T12:10:00.000Z',
      user: { id: '00000000-0000-4000-8000-000000000001', displayName: 'Анна' },
      context: {
        userId: '00000000-0000-4000-8000-000000000001',
        tenantId: '00000000-0000-4000-8000-000000000002',
        displayName: 'Анна',
        phoneLast4: '0001',
        roles: ['client'],
        permissions: ['profile.read', 'games.play'],
      },
    };
    const operationNames = [
      'profile.read',
      'bookings.read',
      'bookings.details.read',
      'bookings.history.read',
      'subscriptions.read',
      'schedule.read',
    ];
    const job = {
      jobId: '10000000-0000-4000-8000-000000000001',
      screen: 'FOR_ME',
      expiresAt: '2099-07-11T12:02:00.000Z',
      concurrency: 2,
      commands: [
        {
          commandId: '20000000-0000-4000-8000-000000000001',
          operation: 'schedule.read',
          date: '2026-07-30',
        },
        {
          commandId: '20000000-0000-4000-8000-000000000002',
          operation: 'schedule.read',
          date: '2026-07-31',
        },
      ],
    };
    const recommendationPage = {
      version: 'a'.repeat(64),
      generatedAt: '2026-07-30T09:00:00.000Z',
      staleAt: '2026-07-30T09:05:00.000Z',
      personalization: 'BASIC',
      items: [],
      nextCursor: null,
    };
    const fetchImplementation = vi.fn<typeof fetch>((input) => {
      const url = requestUrl(input);
      if (url.endsWith('/auth/session/refresh')) return Promise.resolve(Response.json(session));
      if (url.endsWith('/booking-screen-read-jobs')) return Promise.resolve(Response.json(job));
      if (url.endsWith('/routing-plan')) {
        return Promise.resolve(
          Response.json({
            revision: '7',
            mode: 'MIXED_END_USER_READS',
            issuedAt: new Date().toISOString(),
            expiresAt: new Date(Date.now() + 60_000).toISOString(),
            operations: operationNames.map((operation) => ({
              operation,
              transport: operation === 'profile.read' ? 'DIRECT_VIVA' : 'PADLHUB_API',
              fallback: operation === 'profile.read' ? 'UNAVAILABLE' : 'PADLHUB_API',
            })),
            directViva: {
              apiBaseUrl: 'https://api.vivacrm.invalid/end-user/api',
              providerTenantKey: 'iSkq6G',
              accessTokenPath: '/auth/viva/access',
              allowedRequestHeaders: ['Authorization'],
            },
          }),
        );
      }
      if (url.endsWith('/auth/viva/access')) {
        return Promise.resolve(
          Response.json({
            accessToken: 'short-lived-viva-token',
            expiresAt: '2099-07-11T12:05:00.000Z',
          }),
        );
      }
      if (url.startsWith('https://api.vivacrm.invalid/')) {
        return Promise.resolve(Response.json({ content: [] }));
      }
      if (url.includes('/results/')) {
        return Promise.resolve(
          Response.json({ accepted: true, replayed: false, itemCount: 0 }, { status: 202 }),
        );
      }
      if (url.endsWith(`/booking-screen-read-jobs/${job.jobId}/complete`)) {
        return Promise.resolve(
          Response.json({
            screen: 'FOR_ME',
            state: 'READY',
            completedCommands: 2,
            totalCommands: 2,
            page: recommendationPage,
          }),
        );
      }
      return Promise.resolve(new Response(null, { status: 404 }));
    });
    const gateway = createBrowserAuthGateway({
      baseUrl: 'https://api.padlhub.test/',
      tenantKey: 'padlhub',
      appVersion: 'test',
      fetchImplementation,
    });

    await gateway.restoreSession();
    const firstRead = gateway.listBookingRecommendations({ limit: 6 });
    const coalescedRead = gateway.listBookingRecommendations({ limit: 6 });
    expect(coalescedRead).toBe(firstRead);
    await expect(firstRead).resolves.toEqual(recommendationPage);

    const urls = fetchImplementation.mock.calls.map(([input]) => requestUrl(input));
    expect(
      urls.filter((url) => url.endsWith('/user/api/v1/padlhub/booking-screen-read-jobs')),
    ).toHaveLength(1);
    expect(urls.filter((url) => url.startsWith('https://api.vivacrm.invalid/'))).toHaveLength(2);
    expect(urls.filter((url) => url.endsWith('/auth/viva/access'))).toHaveLength(1);
    expect(urls.filter((url) => url.includes('/results/'))).toHaveLength(2);
    expect(urls).toContain(
      `https://api.padlhub.test/user/api/v1/padlhub/booking-screen-read-jobs/${job.jobId}/complete`,
    );
    expect(urls.some((url) => url.includes('/recommendations/bookings'))).toBe(false);
  });

  it('uses the server recommendation route when the routing plan is PADLHUB_ONLY', async () => {
    const session = {
      accessToken: 'short-lived-padlhub-token',
      tokenType: 'Bearer',
      expiresAt: '2099-07-11T12:10:00.000Z',
      user: { id: '00000000-0000-4000-8000-000000000001', displayName: 'Анна' },
      context: {
        userId: '00000000-0000-4000-8000-000000000001',
        tenantId: '00000000-0000-4000-8000-000000000002',
        displayName: 'Анна',
        phoneLast4: '0001',
        roles: ['client'],
        permissions: ['profile.read', 'games.play'],
      },
    };
    const page = {
      version: 'a'.repeat(64),
      generatedAt: '2026-07-30T09:00:00.000Z',
      staleAt: '2026-07-30T09:05:00.000Z',
      personalization: 'BASIC',
      items: [],
      nextCursor: null,
    };
    const operationNames = [
      'profile.read',
      'bookings.read',
      'bookings.details.read',
      'bookings.history.read',
      'subscriptions.read',
      'schedule.read',
    ];
    const fetchImplementation = vi.fn<typeof fetch>((input) => {
      const url = requestUrl(input);
      if (url.endsWith('/auth/session/refresh')) return Promise.resolve(Response.json(session));
      if (url.endsWith('/routing-plan')) {
        return Promise.resolve(
          Response.json({
            revision: '8',
            mode: 'PADLHUB_ONLY',
            issuedAt: new Date().toISOString(),
            expiresAt: new Date(Date.now() + 60_000).toISOString(),
            operations: operationNames.map((operation) => ({
              operation,
              transport: 'PADLHUB_API',
              fallback: 'PADLHUB_API',
            })),
          }),
        );
      }
      if (url.includes('/recommendations/bookings?')) return Promise.resolve(Response.json(page));
      return Promise.resolve(new Response(null, { status: 404 }));
    });
    const gateway = createBrowserAuthGateway({
      baseUrl: 'https://api.padlhub.test/',
      tenantKey: 'padlhub',
      appVersion: 'test',
      fetchImplementation,
    });

    await gateway.restoreSession();
    await expect(gateway.listBookingRecommendations({ limit: 6 })).resolves.toEqual(page);
    await expect(
      gateway.listHomeBookingRecommendations?.({ limit: 7, localDate: '2026-07-30' }),
    ).resolves.toEqual(page);

    const urls = fetchImplementation.mock.calls.map(([input]) => requestUrl(input));
    expect(urls.some((url) => url.includes('/booking-screen-read-jobs'))).toBe(false);
    expect(urls.some((url) => url.includes('/recommendations/bookings?limit=6'))).toBe(true);
    expect(urls.some((url) => url.includes('localDate=2026-07-30'))).toBe(true);
  });

  it('starts one recovery when concurrent Home schedule reads remain unauthorized', async () => {
    window.history.replaceState({}, '', '/');
    const userId = '00000000-0000-4000-8000-000000000001';
    const session = {
      accessToken: 'short-lived-padlhub-token',
      tokenType: 'Bearer',
      expiresAt: '2099-07-11T12:10:00.000Z',
      user: { id: userId, displayName: 'Анна' },
      context: {
        userId,
        tenantId: '00000000-0000-4000-8000-000000000002',
        displayName: 'Анна',
        phoneLast4: '0001',
        roles: ['client'],
        permissions: ['profile.read', 'games.play'],
      },
    };
    const job = {
      jobId: '10000000-0000-4000-8000-000000000099',
      screen: 'FOR_ME',
      expiresAt: '2099-07-11T12:02:00.000Z',
      concurrency: 2,
      commands: ['2026-07-30', '2026-07-31'].map((date, index) => ({
        commandId: `20000000-0000-4000-8000-00000000009${index}`,
        operation: 'schedule.read',
        date,
      })),
    };
    const recommendationPage = {
      version: 'b'.repeat(64),
      generatedAt: '2026-07-30T09:00:00.000Z',
      staleAt: '2026-07-30T09:00:00.000Z',
      personalization: 'BASIC',
      items: [],
      nextCursor: null,
    };
    const operationNames = [
      'profile.read',
      'bookings.read',
      'bookings.details.read',
      'bookings.history.read',
      'subscriptions.read',
      'schedule.read',
    ];
    let accessCalls = 0;
    let vivaCalls = 0;
    let recoveryCalls = 0;
    const fetchImplementation = vi.fn<typeof fetch>((input) => {
      const url = requestUrl(input);
      if (url.endsWith('/auth/session/refresh')) return Promise.resolve(Response.json(session));
      if (url.endsWith('/booking-screen-read-jobs')) return Promise.resolve(Response.json(job));
      if (url.endsWith('/routing-plan')) {
        return Promise.resolve(
          Response.json({
            revision: '9',
            mode: 'MIXED_END_USER_READS',
            issuedAt: new Date().toISOString(),
            expiresAt: new Date(Date.now() + 60_000).toISOString(),
            operations: operationNames.map((operation) => ({
              operation,
              transport: operation === 'profile.read' ? 'DIRECT_VIVA' : 'PADLHUB_API',
              fallback: operation === 'profile.read' ? 'UNAVAILABLE' : 'PADLHUB_API',
            })),
            directViva: {
              apiBaseUrl: 'https://api.vivacrm.invalid/end-user/api',
              providerTenantKey: 'iSkq6G',
              accessTokenPath: '/auth/viva/access',
              allowedRequestHeaders: ['Authorization'],
            },
          }),
        );
      }
      if (url.endsWith('/auth/viva/access')) {
        accessCalls += 1;
        return Promise.resolve(
          Response.json({
            accessToken: `rejected-schedule-token-${accessCalls}`,
            expiresAt: '2099-07-11T12:10:00.000Z',
          }),
        );
      }
      if (url.startsWith('https://api.vivacrm.invalid/')) {
        vivaCalls += 1;
        return Promise.resolve(new Response(null, { status: 401 }));
      }
      if (url.endsWith('/auth/viva/reauthorize')) {
        recoveryCalls += 1;
        return Promise.resolve(
          Response.json({ redirectUrl: 'https://identity.example.test/yandex-home-recovery' }),
        );
      }
      if (url.endsWith(`/booking-screen-read-jobs/${job.jobId}/complete`)) {
        return Promise.resolve(
          Response.json({
            screen: 'FOR_ME',
            state: 'PARTIAL',
            completedCommands: 0,
            totalCommands: 2,
            page: recommendationPage,
          }),
        );
      }
      return Promise.resolve(new Response(null, { status: 404 }));
    });
    const redirected = vi.fn();
    const gateway = createBrowserAuthGateway({
      baseUrl: 'https://api.padlhub.test/',
      tenantKey: 'padlhub',
      appVersion: 'test',
      fetchImplementation,
      onVivaRecoveryRedirect: redirected,
    });

    await gateway.restoreSession();
    await expect(gateway.listBookingRecommendations({ limit: 6 })).resolves.toEqual(
      recommendationPage,
    );
    await vi.waitFor(() => expect(redirected).toHaveBeenCalledTimes(1));
    expect(recoveryCalls).toBe(1);
    expect(accessCalls).toBe(2);
    expect(vivaCalls).toBe(4);
  });

  it('keeps preview and full reads separate and rejects late pages after account changes', async () => {
    let session = profilePhotoSession();
    const page = {
      version: 'a'.repeat(64),
      generatedAt: '2026-07-17T12:00:00Z',
      staleAt: '2099-07-17T12:05:00Z',
      personalization: 'BASIC',
      items: [],
      nextCursor: null,
    };
    const urls: string[] = [];
    let release!: () => void;
    const slow = new Promise<void>((resolve) => {
      release = resolve;
    });
    const gateway = createBrowserAuthGateway({
      baseUrl: 'https://api.padlhub.test/',
      tenantKey: 'padlhub',
      appVersion: 'test',
      fetchImplementation: async (input) => {
        const url = requestUrl(input);
        if (url.endsWith('/auth/session/refresh')) return Response.json(session);
        if (url.includes('/recommendations/bookings')) {
          urls.push(url);
          if (url.includes('preview=true'))
            return Response.json({ ...page, version: 'b'.repeat(64) });
          await slow;
          return Response.json(page);
        }
        return new Response(null, { status: 404 });
      },
    });
    await gateway.restoreSession();
    const list = gateway.listHomeBookingRecommendations!;
    const full = list({ limit: 6 });
    const preview = list({ limit: 6, preview: true });
    expect(list({ limit: 6, preview: true })).toBe(preview);
    await expect(preview).resolves.toMatchObject({ version: 'b'.repeat(64) });
    expect(list({ limit: 6, preview: true })).toBe(preview);
    await vi.waitFor(() => expect(urls).toHaveLength(2));
    const id = '00000000-0000-4000-8000-000000000023';
    session = {
      ...session,
      user: { ...session.user, id },
      context: { ...session.context, userId: id },
    };
    await gateway.restoreSession();
    release();
    await expect(full).rejects.toThrow('AUTH_PRINCIPAL_CHANGED');
    await expect(list({ limit: 6 })).resolves.toMatchObject({
      homeComplete: true,
      version: page.version,
    });
    await list({ limit: 6 });
    expect(urls).toHaveLength(3);
  });

  it('loads three Home dates first and expands the same job with the remaining four', async () => {
    const session = {
      accessToken: 'short-lived-padlhub-token',
      tokenType: 'Bearer',
      expiresAt: '2099-07-11T12:10:00.000Z',
      user: { id: '00000000-0000-4000-8000-000000000001', displayName: 'Анна' },
      context: {
        userId: '00000000-0000-4000-8000-000000000001',
        tenantId: '00000000-0000-4000-8000-000000000002',
        displayName: 'Анна',
        phoneLast4: '0001',
        roles: ['client'],
        permissions: ['profile.read', 'games.play'],
      },
    };
    const jobId = '10000000-0000-4000-8000-000000000010';
    const commands = Array.from({ length: 7 }, (_, index) => ({
      commandId: `20000000-0000-4000-8000-00000000001${index}`,
      operation: 'schedule.read',
      date: `2026-08-0${index + 1}`,
    }));
    const initialPage = {
      version: 'a'.repeat(64),
      generatedAt: '2026-08-01T09:00:00.000Z',
      staleAt: '2099-08-01T09:05:00.000Z',
      personalization: 'BASIC',
      items: [],
      nextCursor: null,
    };
    const expandedPage = { ...initialPage, version: 'b'.repeat(64) };
    let completionCount = 0;
    let requestedDate: string | undefined;
    const completionPhases: unknown[] = [];
    const fetchImplementation = vi.fn<typeof fetch>((input, init) => {
      const url = requestUrl(input);
      if (url.endsWith('/auth/session/refresh')) return Promise.resolve(Response.json(session));
      if (url.endsWith('/booking-screen-read-jobs')) {
        requestedDate = (JSON.parse(init?.body as string) as { localDate?: string }).localDate;
        return Promise.resolve(
          Response.json({
            jobId,
            screen: 'FOR_ME',
            expiresAt: '2099-08-01T09:02:00.000Z',
            concurrency: 3,
            commands: requestedDate ? [{ ...commands[0], date: requestedDate }] : commands,
          }),
        );
      }
      if (url.endsWith('/routing-plan')) {
        return Promise.resolve(
          Response.json({
            revision: '8',
            mode: 'MIXED_END_USER_READS',
            issuedAt: new Date().toISOString(),
            expiresAt: new Date(Date.now() + 60_000).toISOString(),
            operations: [
              'profile.read',
              'bookings.read',
              'bookings.details.read',
              'bookings.history.read',
              'subscriptions.read',
              'schedule.read',
            ].map((operation) => ({
              operation,
              transport: operation === 'profile.read' ? 'DIRECT_VIVA' : 'PADLHUB_API',
              fallback: operation === 'profile.read' ? 'UNAVAILABLE' : 'PADLHUB_API',
            })),
            directViva: {
              apiBaseUrl: 'https://api.vivacrm.invalid/end-user/api',
              providerTenantKey: 'iSkq6G',
              accessTokenPath: '/auth/viva/access',
              allowedRequestHeaders: ['Authorization'],
            },
          }),
        );
      }
      if (url.endsWith('/auth/viva/access')) {
        return Promise.resolve(
          Response.json({
            accessToken: 'short-lived-viva-token',
            expiresAt: '2099-08-01T09:05:00.000Z',
          }),
        );
      }
      if (url.startsWith('https://api.vivacrm.invalid/')) {
        return Promise.resolve(Response.json({ content: [] }));
      }
      if (url.includes('/results/')) {
        return Promise.resolve(
          Response.json({ accepted: true, replayed: false, itemCount: 0 }, { status: 202 }),
        );
      }
      if (url.endsWith(`/booking-screen-read-jobs/${jobId}/complete`)) {
        completionCount += 1;
        completionPhases.push((JSON.parse(init?.body as string) as { phase?: unknown }).phase);
        return Promise.resolve(
          Response.json({
            screen: 'FOR_ME',
            state: requestedDate ? 'PARTIAL' : completionCount < 3 ? 'PARTIAL' : 'READY',
            completedCommands: completionCount < 3 ? 3 : 7,
            totalCommands: 7,
            page: completionCount < 3 ? initialPage : expandedPage,
          }),
        );
      }
      return Promise.resolve(new Response(null, { status: 404 }));
    });
    const gateway = createBrowserAuthGateway({
      baseUrl: 'https://api.padlhub.test/',
      tenantKey: 'padlhub',
      appVersion: 'test',
      fetchImplementation,
    });

    await gateway.restoreSession();
    await expect(gateway.listHomeBookingRecommendations?.({ limit: 14 })).resolves.toEqual(
      initialPage,
    );
    let urls = fetchImplementation.mock.calls.map(([input]) => requestUrl(input));
    expect(urls.filter((url) => url.startsWith('https://api.vivacrm.invalid/'))).toHaveLength(3);
    expect(urls.filter((url) => url.includes('/results/'))).toHaveLength(3);
    expect(completionPhases).toEqual(['HOME_INITIAL']);

    await expect(
      gateway.listHomeBookingRecommendations?.({ limit: 14, phase: 'TOURNAMENTS' }),
    ).resolves.toEqual({ ...initialPage, homeComplete: true });
    urls = fetchImplementation.mock.calls.map(([input]) => requestUrl(input));
    expect(urls.filter((url) => url.startsWith('https://api.vivacrm.invalid/'))).toHaveLength(3);
    expect(completionPhases).toEqual(['HOME_INITIAL', 'HOME_TOURNAMENTS']);

    await expect(
      gateway.listHomeBookingRecommendations?.({ limit: 14, phase: 'EXPANDED' }),
    ).resolves.toEqual({ ...expandedPage, homeComplete: true });
    urls = fetchImplementation.mock.calls.map(([input]) => requestUrl(input));
    expect(
      urls.filter((url) => url.endsWith('/user/api/v1/padlhub/booking-screen-read-jobs')),
    ).toHaveLength(1);
    expect(urls.filter((url) => url.startsWith('https://api.vivacrm.invalid/'))).toHaveLength(7);
    expect(urls.filter((url) => url.includes('/results/'))).toHaveLength(7);
    expect(
      urls.filter((url) => url.endsWith(`/booking-screen-read-jobs/${jobId}/complete`)),
    ).toHaveLength(3);
    expect(completionPhases).toEqual(['HOME_INITIAL', 'HOME_TOURNAMENTS', 'FULL']);
    await expect(
      gateway.listHomeBookingRecommendations?.({ limit: 14, localDate: '2026-08-14' }),
    ).resolves.toEqual({ ...expandedPage, incomplete: true });
    const datedRequests = fetchImplementation.mock.calls.filter(([input]) =>
      requestUrl(input).endsWith('/booking-screen-read-jobs'),
    );
    expect(datedRequests).toHaveLength(2);
    expect(JSON.parse(datedRequests[1]?.[1]?.body as string)).toEqual({
      screen: 'FOR_ME',
      localDate: '2026-08-14',
    });
    urls = fetchImplementation.mock.calls.map(([input]) => requestUrl(input));
    expect(urls.filter((url) => url.startsWith('https://api.vivacrm.invalid/'))).toHaveLength(8);
  });

  it('loads the complete group-training catalog through the dedicated read screen', async () => {
    const operationNames = [
      'profile.read',
      'bookings.read',
      'bookings.details.read',
      'bookings.history.read',
      'subscriptions.read',
      'schedule.read',
    ];
    const session = {
      accessToken: 'short-lived-padlhub-token',
      tokenType: 'Bearer',
      expiresAt: '2099-07-11T12:10:00.000Z',
      user: { id: '00000000-0000-4000-8000-000000000001', displayName: 'Анна' },
      context: {
        userId: '00000000-0000-4000-8000-000000000001',
        tenantId: '00000000-0000-4000-8000-000000000002',
        displayName: 'Анна',
        phoneLast4: '0001',
        roles: ['client'],
        permissions: ['profile.read', 'games.play'],
      },
    };
    const jobId = '10000000-0000-4000-8000-000000000003';
    const trainingSchedule = {
      version: 'b'.repeat(64),
      generatedAt: '2026-07-30T09:00:00.000Z',
      staleAt: '2099-07-30T09:01:00.000Z',
      items: [],
    };
    const fetchImplementation = vi.fn<typeof fetch>((input, init) => {
      const url = requestUrl(input);
      if (url.endsWith('/auth/session/refresh')) return Promise.resolve(Response.json(session));
      if (url.endsWith('/booking-screen-read-jobs')) {
        expect(JSON.parse(init?.body as string)).toEqual({ screen: 'GROUP_TRAININGS' });
        return Promise.resolve(
          Response.json({
            jobId,
            screen: 'GROUP_TRAININGS',
            expiresAt: '2099-07-11T12:02:00.000Z',
            concurrency: 3,
            commands: [
              {
                commandId: '20000000-0000-4000-8000-000000000003',
                operation: 'schedule.read',
                date: '2026-07-30',
              },
            ],
          }),
        );
      }
      if (url.endsWith('/routing-plan')) {
        return Promise.resolve(
          Response.json({
            revision: '7',
            mode: 'MIXED_END_USER_READS',
            issuedAt: new Date().toISOString(),
            expiresAt: new Date(Date.now() + 60_000).toISOString(),
            operations: operationNames.map((operation) => ({
              operation,
              transport: operation === 'profile.read' ? 'DIRECT_VIVA' : 'PADLHUB_API',
              fallback: operation === 'profile.read' ? 'UNAVAILABLE' : 'PADLHUB_API',
            })),
            directViva: {
              apiBaseUrl: 'https://api.vivacrm.invalid/end-user/api',
              providerTenantKey: 'iSkq6G',
              accessTokenPath: '/auth/viva/access',
              allowedRequestHeaders: ['Authorization'],
            },
          }),
        );
      }
      if (url.endsWith('/auth/viva/access')) {
        return Promise.resolve(
          Response.json({
            accessToken: 'short-lived-viva-token',
            expiresAt: '2099-07-11T12:05:00.000Z',
          }),
        );
      }
      if (url.startsWith('https://api.vivacrm.invalid/')) {
        return Promise.resolve(Response.json({ content: [] }));
      }
      if (url.includes('/results/')) {
        return Promise.resolve(
          Response.json({ accepted: true, replayed: false, itemCount: 0 }, { status: 202 }),
        );
      }
      if (url.endsWith(`/booking-screen-read-jobs/${jobId}/complete`)) {
        expect(JSON.parse(init?.body as string)).toEqual({ limit: 500 });
        return Promise.resolve(
          Response.json({
            screen: 'GROUP_TRAININGS',
            state: 'READY',
            completedCommands: 1,
            totalCommands: 1,
            trainings: trainingSchedule,
          }),
        );
      }
      return Promise.resolve(new Response(null, { status: 404 }));
    });
    const gateway = createBrowserAuthGateway({
      baseUrl: 'https://api.padlhub.test/',
      tenantKey: 'padlhub',
      appVersion: 'test',
      fetchImplementation,
    });

    await gateway.restoreSession();
    const firstRead = gateway.listTrainingSchedule();
    const coalescedRead = gateway.listTrainingSchedule();
    expect(coalescedRead).toBe(firstRead);
    await expect(firstRead).resolves.toEqual(trainingSchedule);

    const urls = fetchImplementation.mock.calls.map(([input]) => requestUrl(input));
    expect(
      urls.filter((url) => url.endsWith('/user/api/v1/padlhub/booking-screen-read-jobs')),
    ).toHaveLength(1);
    expect(urls.filter((url) => url.includes('/results/'))).toHaveLength(1);
  });

  it('keeps station support reads and the idempotent send on PadlHub HTTP', async () => {
    const userId = '00000000-0000-4000-8000-000000000001';
    const stationId = '9b993668-ff54-4cce-8dfd-cad84c4a06fa';
    const dialogId = '33333333-3333-4333-8333-333333333333';
    const clientMessageId = 'station-message-000001';
    const attachmentId = 'c'.repeat(43);
    const session = {
      accessToken: 'short-lived-padlhub-token',
      tokenType: 'Bearer',
      expiresAt: '2099-07-11T12:10:00.000Z',
      user: { id: userId, displayName: 'Анна' },
      context: {
        userId,
        tenantId: '00000000-0000-4000-8000-000000000002',
        displayName: 'Анна',
        phoneLast4: '0001',
        roles: ['client'],
        permissions: ['chat.direct.create'],
      },
    };
    const fetchImplementation = vi.fn<typeof fetch>((input) => {
      const url = requestUrl(input);
      if (url.endsWith('/auth/session/refresh')) return Promise.resolve(Response.json(session));
      if (url.endsWith('/support/stations')) {
        return Promise.resolve(Response.json({ items: [{ id: stationId, name: 'Ясенево' }] }));
      }
      if (url.endsWith('/support/dialogs')) {
        return Promise.resolve(
          Response.json({
            items: [
              {
                id: dialogId,
                stationId,
                stationName: 'Ясенево',
                status: 'OPEN',
                updatedAt: '2026-09-22T10:00:00.000Z',
                lastMessage: null,
              },
            ],
          }),
        );
      }
      if (url.includes(`/support/dialogs/${dialogId}/messages`)) {
        return Promise.resolve(
          Response.json({
            items: [
              {
                id: '44444444-4444-4444-8444-444444444444',
                body: 'Здравствуйте',
                author: 'STATION',
                createdAt: '2026-09-22T10:05:00.000Z',
              },
            ],
            hasMore: true,
            nextBefore: '2026-09-22T10:05:00.000Z',
          }),
        );
      }
      if (url.endsWith('/support/messages')) {
        return Promise.resolve(Response.json({ dialogId, message: null, replayed: false }));
      }
      if (url.endsWith('/support/attachments')) {
        return Promise.resolve(
          Response.json({
            id: attachmentId,
            fileName: 'корт.png',
            contentType: 'image/webp',
            byteSize: 4,
            url: `/user/api/v1/padlhub/support/attachments/${attachmentId}/content`,
          }),
        );
      }
      if (url.endsWith(`/support/attachments/${attachmentId}/content`)) {
        // A byte body, not a Blob: `Response.blob()` forwards the underlying stream and the Node
        // runtime used by CI rejects a Blob-wrapped body there.
        return Promise.resolve(
          new Response(new Uint8Array([0x52, 0x49, 0x46, 0x46]), {
            status: 200,
            headers: { 'Content-Type': 'image/webp' },
          }),
        );
      }
      return Promise.resolve(new Response(null, { status: 404 }));
    });
    const gateway = createBrowserAuthGateway({
      baseUrl: 'https://api.padlhub.test/',
      tenantKey: 'padlhub',
      appVersion: 'test',
      fetchImplementation,
    });

    await gateway.restoreSession();
    await expect(gateway.listStationSupportStations()).resolves.toEqual([
      { id: stationId, name: 'Ясенево' },
    ]);
    await expect(gateway.listStationSupportDialogs()).resolves.toMatchObject([
      { id: dialogId, stationId, stationName: 'Ясенево' },
    ]);
    await expect(gateway.listStationSupportMessages(dialogId)).resolves.toMatchObject({
      items: [{ body: 'Здравствуйте', author: 'STATION' }],
      hasMore: true,
      nextBefore: '2026-09-22T10:05:00.000Z',
    });
    // The cursor travels back as the `before` query parameter, encoded once.
    await gateway.listStationSupportMessages(dialogId, '2026-09-22T10:05:00.000Z');
    const messageCall = fetchImplementation.mock.calls
      .map(([input]) => requestUrl(input))
      .find((url) => url.includes('before='));
    expect(messageCall).toContain(`before=${encodeURIComponent('2026-09-22T10:05:00.000Z')}`);
    await expect(
      gateway.sendStationSupportMessage({
        clientMessageId,
        text: 'Здравствуйте',
        stationId,
        attachmentIds: [attachmentId],
      }),
    ).resolves.toEqual({ dialogId, message: null, replayed: false });

    // The upload is the seam between the browser and the route: the property names must match the
    // upload command exactly, or every picture is refused with SUPPORT_ATTACHMENT_INVALID.
    await expect(
      gateway.uploadStationSupportAttachment({
        fileName: 'корт.png',
        contentType: 'image/png',
        data: 'AAAA',
      }),
    ).resolves.toMatchObject({ id: attachmentId, contentType: 'image/webp' });
    const uploadCall = fetchImplementation.mock.calls.find(([input]) =>
      requestUrl(input).endsWith('/support/attachments'),
    );
    expect(uploadCall?.[1]?.method).toBe('POST');
    const uploadBody: unknown = uploadCall?.[1]?.body;
    expect(typeof uploadBody).toBe('string');
    expect(JSON.parse(uploadBody as string)).toEqual({
      fileName: 'корт.png',
      contentType: 'image/png',
      data: 'AAAA',
    });
    // The runtime that answers the fetch owns the Blob constructor, so assert on the bytes.
    const picture = await gateway.loadStationSupportAttachment(attachmentId);
    expect(picture.size).toBe(4);
    expect(picture.type).toBe('image/webp');

    const sendCall = fetchImplementation.mock.calls.find(([input]) =>
      requestUrl(input).endsWith('/support/messages'),
    );
    expect(sendCall).toBeDefined();
    expect(sendCall?.[1]?.method).toBe('POST');
    expect(new Headers(sendCall?.[1]?.headers).get('Idempotency-Key')).toBe(clientMessageId);
    const body = sendCall?.[1]?.body;
    expect(typeof body).toBe('string');
    expect(JSON.parse(body as string)).toEqual({
      text: 'Здравствуйте',
      stationId,
      attachmentIds: [attachmentId],
    });
  });

  it('keeps direct-chat commands on PadlHub HTTP with stable idempotency across a network retry', async () => {
    const userId = '00000000-0000-4000-8000-000000000001';
    const conversationId = '22222222-2222-4222-8222-222222222222';
    const gameId = '55555555-5555-4555-8555-555555555555';
    const clientMessageId = '33333333-3333-4333-8333-333333333333';
    const session = {
      accessToken: 'short-lived-padlhub-token',
      tokenType: 'Bearer',
      expiresAt: '2099-07-11T12:10:00.000Z',
      user: { id: userId, displayName: 'Анна' },
      context: {
        userId,
        tenantId: '00000000-0000-4000-8000-000000000002',
        displayName: 'Анна',
        phoneLast4: '0001',
        roles: ['client'],
        permissions: ['profile.read'],
      },
    };
    const sentMessage = {
      id: '44444444-4444-4444-8444-444444444444',
      conversationId,
      sequence: 1,
      sender: { userId, displayName: 'Анна' },
      messageType: 'TEXT',
      body: 'Привет',
      createdAt: '2026-08-03T10:00:00.000Z',
    };
    const conversation = {
      id: conversationId,
      kind: 'DIRECT',
      participant: {
        userId: '11111111-1111-4111-8111-111111111111',
        displayName: 'Борис',
      },
      unreadCount: 0,
      updatedAt: '2026-08-03T10:00:00.000Z',
    };
    const gameConversation = {
      id: '66666666-6666-4666-8666-666666666666',
      kind: 'GAME',
      contextId: gameId,
      title: 'Игра в среду',
      unreadCount: 0,
      updatedAt: '2026-08-03T10:00:00.000Z',
    };
    let sendAttempts = 0;
    const fetchImplementation = vi.fn<typeof fetch>((input, init) => {
      const url = requestUrl(input);
      if (url.endsWith('/auth/session/refresh')) return Promise.resolve(Response.json(session));
      if (url.endsWith('/conversations?limit=50')) {
        return Promise.resolve(Response.json({ items: [conversation] }));
      }
      if (url.endsWith('/conversations/direct')) {
        return Promise.resolve(
          Response.json({ outcome: 'ok', conversation, created: false, replayed: false }),
        );
      }
      if (url.endsWith('/conversations/game')) {
        return Promise.resolve(
          Response.json({
            outcome: 'ok',
            conversation: gameConversation,
            created: true,
            replayed: false,
          }),
        );
      }
      if (url.includes(`/conversations/${conversationId}/messages?`)) {
        return Promise.resolve(Response.json({ messages: [] }));
      }
      if (url.endsWith(`/conversations/${conversationId}/read-cursor`)) {
        if (typeof init?.body !== 'string') throw new Error('Expected a JSON request body');
        const parsedBody: unknown = JSON.parse(init.body);
        if (
          typeof parsedBody !== 'object' ||
          parsedBody === null ||
          !('throughSequence' in parsedBody) ||
          typeof parsedBody.throughSequence !== 'number'
        ) {
          throw new Error('Expected a numeric throughSequence');
        }
        return Promise.resolve(
          Response.json({
            outcome: 'ok',
            readThroughSequence: parsedBody.throughSequence,
            changed: true,
            replayed: false,
          }),
        );
      }
      if (url.endsWith(`/conversations/${conversationId}/messages`)) {
        sendAttempts += 1;
        if (sendAttempts === 1) return Promise.reject(new TypeError('network interrupted'));
        return Promise.resolve(
          Response.json({ outcome: 'ok', message: sentMessage, replayed: false }),
        );
      }
      return Promise.resolve(new Response(null, { status: 404 }));
    });
    const gateway = createBrowserAuthGateway({
      baseUrl: 'https://api.padlhub.test/',
      tenantKey: 'padlhub',
      appVersion: 'test',
      fetchImplementation,
    });

    await gateway.restoreSession();
    await expect(gateway.listConversations()).resolves.toEqual({ items: [conversation] });
    await expect(
      gateway.createDirectConversation(conversation.participant.userId, clientMessageId),
    ).resolves.toMatchObject({ conversation, created: false });
    await expect(gateway.getOrCreateGameConversation(gameId)).resolves.toMatchObject({
      conversation: gameConversation,
      created: true,
    });
    await expect(gateway.listConversationMessages(conversationId, 7)).resolves.toEqual({
      messages: [],
    });
    await expect(
      gateway.markConversationRead(conversationId, 7, clientMessageId),
    ).resolves.toMatchObject({ readThroughSequence: 7 });
    await expect(
      gateway.sendConversationMessage(conversationId, { clientMessageId, body: 'Привет' }),
    ).resolves.toEqual({ outcome: 'ok', message: sentMessage, replayed: false });

    const sendCalls = fetchImplementation.mock.calls.filter(([input]) =>
      requestUrl(input).endsWith(`/conversations/${conversationId}/messages`),
    );
    expect(sendCalls).toHaveLength(2);
    for (const [, init] of sendCalls) {
      expect(init?.method).toBe('POST');
      expect(new Headers(init?.headers).get('Idempotency-Key')).toBe(clientMessageId);
      expect(typeof init?.body).toBe('string');
      if (typeof init?.body !== 'string') throw new Error('Expected a JSON request body');
      expect(JSON.parse(init.body)).toEqual({ clientMessageId, body: 'Привет' });
    }
    const callsByUrl = new Map(
      fetchImplementation.mock.calls.map(([input, init]) => [requestUrl(input), init]),
    );
    const createInit = callsByUrl.get(
      'https://api.padlhub.test/user/api/v1/padlhub/conversations/direct',
    );
    expect(createInit?.method).toBe('POST');
    expect(new Headers(createInit?.headers).get('Idempotency-Key')).toBe(clientMessageId);
    expect(typeof createInit?.body).toBe('string');
    if (typeof createInit?.body !== 'string') throw new Error('Expected a JSON request body');
    expect(JSON.parse(createInit.body)).toEqual({ otherUserId: conversation.participant.userId });
    const createGameInit = callsByUrl.get(
      'https://api.padlhub.test/user/api/v1/padlhub/conversations/game',
    );
    expect(createGameInit?.method).toBe('POST');
    expect(new Headers(createGameInit?.headers).get('Idempotency-Key')).toMatch(/^[0-9a-f-]{36}$/);
    expect(typeof createGameInit?.body).toBe('string');
    if (typeof createGameInit?.body !== 'string') throw new Error('Expected a JSON request body');
    expect(JSON.parse(createGameInit.body)).toEqual({ gameId });
    expect(
      [...callsByUrl.keys()].some((url) =>
        url.endsWith(`/conversations/${conversationId}/messages?afterSequence=7&limit=100`),
      ),
    ).toBe(true);
    const readInit = callsByUrl.get(
      `https://api.padlhub.test/user/api/v1/padlhub/conversations/${conversationId}/read-cursor`,
    );
    expect(readInit?.method).toBe('PUT');
    expect(new Headers(readInit?.headers).get('Idempotency-Key')).toBe(clientMessageId);
  });

  it('reserves, finalizes and reads chat media through the messaging HTTP contract', async () => {
    const userId = '00000000-0000-4000-8000-000000000001';
    const conversationId = '22222222-2222-4222-8222-222222222222';
    const mediaId = '55555555-5555-4555-8555-555555555555';
    const session = {
      accessToken: 'short-lived-padlhub-token',
      tokenType: 'Bearer',
      expiresAt: '2099-07-11T12:10:00.000Z',
      user: { id: userId, displayName: 'Анна' },
      context: {
        userId,
        tenantId: '00000000-0000-4000-8000-000000000002',
        displayName: 'Анна',
        phoneLast4: '0001',
        roles: ['client'],
        permissions: ['profile.read'],
      },
    };
    const scanningAsset = {
      id: mediaId,
      conversationId,
      mediaType: 'IMAGE',
      state: 'SCANNING',
      fileName: 'photo.png',
      contentType: 'image/png',
      byteSize: 2048,
      sha256: 'a'.repeat(64),
      revision: 1,
    };
    const uploadResult = {
      media: scanningAsset,
      upload: {
        method: 'PUT',
        url: 'https://storage.padlhub.test/quarantine/photo?sig=abc',
        requiredHeaders: { 'x-ms-blob-type': 'BlockBlob' },
        expiresAt: '2026-09-20T12:05:00.000Z',
      },
    };
    const fetchImplementation = vi.fn<typeof fetch>((input) => {
      const url = requestUrl(input);
      if (url.endsWith('/auth/session/refresh')) return Promise.resolve(Response.json(session));
      if (url.endsWith(`/conversations/${conversationId}/media/uploads`)) {
        return Promise.resolve(Response.json(uploadResult, { status: 201 }));
      }
      if (url.endsWith(`/conversations/${conversationId}/media/${mediaId}/finalize`)) {
        return Promise.resolve(Response.json(scanningAsset, { status: 202 }));
      }
      if (url.endsWith(`/conversations/${conversationId}/media/${mediaId}`)) {
        return Promise.resolve(Response.json({ ...scanningAsset, state: 'READY' }));
      }
      if (url.endsWith(`/conversations/${conversationId}/media/${mediaId}/content`)) {
        // The route answers 302 to a short-lived signed URL; fetch follows it and returns the bytes.
        return Promise.resolve(
          new Response('attachment-bytes', {
            status: 200,
            headers: { 'content-type': 'image/png' },
          }),
        );
      }
      return Promise.resolve(new Response(null, { status: 404 }));
    });
    const gateway = createBrowserAuthGateway({
      baseUrl: 'https://api.padlhub.test/',
      tenantKey: 'padlhub',
      appVersion: 'test',
      fetchImplementation,
    });

    await gateway.restoreSession();
    const issueKey = 'issue-media-command-0001';
    await expect(
      gateway.issueConversationMediaUpload(
        conversationId,
        {
          fileName: 'photo.png',
          contentType: 'image/png',
          byteSize: 2048,
          sha256: 'a'.repeat(64),
        },
        issueKey,
      ),
    ).resolves.toEqual(uploadResult);
    await expect(
      gateway.finalizeConversationMediaUpload(
        conversationId,
        mediaId,
        2048,
        'finalize-media-command-0001',
      ),
    ).resolves.toMatchObject({ id: mediaId, state: 'SCANNING' });
    await expect(gateway.getConversationMedia(conversationId, mediaId)).resolves.toMatchObject({
      id: mediaId,
      state: 'READY',
    });
    const mediaBlob = await gateway.loadConversationMedia(conversationId, mediaId);
    expect(mediaBlob.size).toBeGreaterThan(0);
    expect(
      fetchImplementation.mock.calls.some(([input]) =>
        requestUrl(input).endsWith(`/conversations/${conversationId}/media/${mediaId}/content`),
      ),
    ).toBe(true);

    const callsByUrl = new Map(
      fetchImplementation.mock.calls.map(([input, init]) => [requestUrl(input), init]),
    );
    const issueInit = callsByUrl.get(
      `https://api.padlhub.test/user/api/v1/padlhub/conversations/${conversationId}/media/uploads`,
    );
    expect(issueInit?.method).toBe('POST');
    expect(new Headers(issueInit?.headers).get('Idempotency-Key')).toBe(issueKey);
    if (typeof issueInit?.body !== 'string') throw new Error('Expected a JSON request body');
    expect(JSON.parse(issueInit.body)).toEqual({
      fileName: 'photo.png',
      contentType: 'image/png',
      byteSize: 2048,
      sha256: 'a'.repeat(64),
    });
    const finalizeInit = callsByUrl.get(
      `https://api.padlhub.test/user/api/v1/padlhub/conversations/${conversationId}/media/${mediaId}/finalize`,
    );
    expect(finalizeInit?.method).toBe('POST');
    expect(new Headers(finalizeInit?.headers).get('Idempotency-Key')).toBe(
      'finalize-media-command-0001',
    );
    if (typeof finalizeInit?.body !== 'string') throw new Error('Expected a JSON request body');
    expect(JSON.parse(finalizeInit.body)).toEqual({ declaredByteSize: 2048 });
  });

  it('sends READY attachment ids with an empty body and keeps text-only payloads unchanged', async () => {
    const userId = '00000000-0000-4000-8000-000000000001';
    const conversationId = '22222222-2222-4222-8222-222222222222';
    const mediaId = '55555555-5555-4555-8555-555555555555';
    const session = {
      accessToken: 'short-lived-padlhub-token',
      tokenType: 'Bearer',
      expiresAt: '2099-07-11T12:10:00.000Z',
      user: { id: userId, displayName: 'Анна' },
      context: {
        userId,
        tenantId: '00000000-0000-4000-8000-000000000002',
        displayName: 'Анна',
        phoneLast4: '0001',
        roles: ['client'],
        permissions: ['profile.read'],
      },
    };
    const sentMessage = {
      id: '44444444-4444-4444-8444-444444444444',
      conversationId,
      sequence: 1,
      sender: { userId, displayName: 'Анна' },
      messageType: 'IMAGE',
      body: '',
      attachments: [
        {
          mediaId,
          position: 1,
          mediaType: 'IMAGE',
          fileName: 'photo.png',
          contentType: 'image/png',
          byteSize: 2048,
        },
      ],
      createdAt: '2026-09-20T10:00:00.000Z',
    };
    const fetchImplementation = vi.fn<typeof fetch>((input) => {
      const url = requestUrl(input);
      if (url.endsWith('/auth/session/refresh')) return Promise.resolve(Response.json(session));
      if (url.endsWith(`/conversations/${conversationId}/messages`)) {
        return Promise.resolve(
          Response.json({ outcome: 'ok', message: sentMessage, replayed: false }),
        );
      }
      return Promise.resolve(new Response(null, { status: 404 }));
    });
    const gateway = createBrowserAuthGateway({
      baseUrl: 'https://api.padlhub.test/',
      tenantKey: 'padlhub',
      appVersion: 'test',
      fetchImplementation,
    });

    await gateway.restoreSession();
    await expect(
      gateway.sendConversationMessage(conversationId, {
        clientMessageId: 'attachment-message-0001',
        body: '',
        attachmentIds: [mediaId],
      }),
    ).resolves.toMatchObject({ message: { messageType: 'IMAGE' } });
    await expect(
      gateway.sendConversationMessage(conversationId, {
        clientMessageId: 'text-message-0001',
        body: 'Привет',
      }),
    ).resolves.toMatchObject({ outcome: 'ok' });

    const bodies = fetchImplementation.mock.calls
      .filter(([input]) => requestUrl(input).endsWith(`/conversations/${conversationId}/messages`))
      .map(([, init]) => {
        if (typeof init?.body !== 'string') throw new Error('Expected a JSON request body');
        const parsed: unknown = JSON.parse(init.body);
        return parsed;
      });
    expect(bodies).toEqual([
      { clientMessageId: 'attachment-message-0001', body: '', attachmentIds: [mediaId] },
      { clientMessageId: 'text-message-0001', body: 'Привет' },
    ]);
  });

  it.each(['game-create', 'message-send'] as const)(
    'bounds a hung %s request and retries with the same idempotency identity',
    async (command) => {
      const userId = '00000000-0000-4000-8000-000000000001';
      const gameId = '55555555-5555-4555-8555-555555555555';
      const conversationId = '66666666-6666-4666-8666-666666666666';
      const clientMessageId = '77777777-7777-4777-8777-777777777777';
      const session = {
        accessToken: 'short-lived-padlhub-token',
        tokenType: 'Bearer',
        expiresAt: '2099-07-11T12:10:00.000Z',
        user: { id: userId, displayName: 'Анна' },
        context: {
          userId,
          tenantId: '00000000-0000-4000-8000-000000000002',
          displayName: 'Анна',
          phoneLast4: '0001',
          roles: ['client'],
          permissions: ['games.play'],
        },
      };
      const conversation = {
        id: conversationId,
        kind: 'GAME',
        contextId: gameId,
        title: 'Игра',
        unreadCount: 0,
        updatedAt: '2026-09-01T00:00:00.000Z',
      };
      const sentMessage = {
        id: '88888888-8888-4888-8888-888888888888',
        conversationId,
        sequence: 1,
        sender: { userId, displayName: 'Анна' },
        messageType: 'TEXT',
        body: 'Привет',
        createdAt: '2026-09-01T00:00:00.000Z',
      };
      let attempts = 0;
      const commandCalls: RequestInit[] = [];
      const fetchImplementation = vi.fn<typeof fetch>((input, init) => {
        const url = requestUrl(input);
        if (url.endsWith('/auth/session/refresh')) return Promise.resolve(Response.json(session));
        const isTarget =
          command === 'game-create'
            ? url.endsWith('/conversations/game')
            : url.endsWith(`/conversations/${conversationId}/messages`);
        if (!isTarget) return Promise.resolve(new Response(null, { status: 404 }));
        attempts += 1;
        commandCalls.push(init ?? {});
        if (attempts === 1) {
          return new Promise((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => reject(requestAbortError(init.signal)), {
              once: true,
            });
          });
        }
        return Promise.resolve(
          command === 'game-create'
            ? Response.json({ outcome: 'ok', conversation, created: true, replayed: true })
            : Response.json({ outcome: 'ok', message: sentMessage, replayed: true }),
        );
      });
      const gateway = createBrowserAuthGateway({
        baseUrl: 'https://api.padlhub.test/',
        tenantKey: 'padlhub',
        appVersion: 'test',
        fetchImplementation,
      });
      await gateway.restoreSession();

      vi.useFakeTimers();
      try {
        const result =
          command === 'game-create'
            ? gateway.getOrCreateGameConversation(gameId)
            : gateway.sendConversationMessage(conversationId, {
                clientMessageId,
                body: 'Привет',
              });
        await vi.advanceTimersByTimeAsync(15_000);
        await expect(result).resolves.toMatchObject({ outcome: 'ok', replayed: true });
      } finally {
        vi.useRealTimers();
      }

      expect(commandCalls).toHaveLength(2);
      const idempotencyKeys = commandCalls.map((init) =>
        new Headers(init.headers).get('Idempotency-Key'),
      );
      expect(new Set(idempotencyKeys).size).toBe(1);
      expect(idempotencyKeys[0]).toMatch(/^[0-9a-f-]{36}$/);
      expect(commandCalls[0]?.signal?.aborted).toBe(true);
      expect(commandCalls[1]?.signal?.aborted).toBe(false);
      if (command === 'message-send') expect(idempotencyKeys[0]).toBe(clientMessageId);
    },
  );

  it('stops after two hung GAME send attempts and preserves the command identity', async () => {
    const userId = '00000000-0000-4000-8000-000000000001';
    const conversationId = '66666666-6666-4666-8666-666666666666';
    const clientMessageId = '77777777-7777-4777-8777-777777777777';
    const session = {
      accessToken: 'short-lived-padlhub-token',
      tokenType: 'Bearer',
      expiresAt: '2099-07-11T12:10:00.000Z',
      user: { id: userId, displayName: 'Анна' },
      context: {
        userId,
        tenantId: '00000000-0000-4000-8000-000000000002',
        displayName: 'Анна',
        phoneLast4: '0001',
        roles: ['client'],
        permissions: ['games.play'],
      },
    };
    const attempts: RequestInit[] = [];
    const fetchImplementation = vi.fn<typeof fetch>((input, init) => {
      const url = requestUrl(input);
      if (url.endsWith('/auth/session/refresh')) return Promise.resolve(Response.json(session));
      if (!url.endsWith(`/conversations/${conversationId}/messages`)) {
        return Promise.resolve(new Response(null, { status: 404 }));
      }
      attempts.push(init ?? {});
      return new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(requestAbortError(init.signal)), {
          once: true,
        });
      });
    });
    const gateway = createBrowserAuthGateway({
      baseUrl: 'https://api.padlhub.test/',
      tenantKey: 'padlhub',
      appVersion: 'test',
      fetchImplementation,
    });
    await gateway.restoreSession();

    vi.useFakeTimers();
    try {
      const result = gateway.sendConversationMessage(conversationId, {
        clientMessageId,
        body: 'Привет',
      });
      const failurePromise = result.then(
        () => {
          throw new Error('Expected the hung command to fail');
        },
        (error: unknown) => error,
      );
      await vi.advanceTimersByTimeAsync(30_000);
      const failure = await failurePromise;
      expect(failure).toBeInstanceOf(DOMException);
      if (!(failure instanceof DOMException)) throw new Error('Expected an abort DOMException');
      expect(['AbortError', 'TimeoutError']).toContain(failure.name);
    } finally {
      vi.useRealTimers();
    }

    expect(attempts).toHaveLength(2);
    for (const attempt of attempts) {
      expect(new Headers(attempt.headers).get('Idempotency-Key')).toBe(clientMessageId);
      expect(attempt.signal?.aborted).toBe(true);
    }
  });

  it.each(['unauthorized', 'network-after-refresh'] as const)(
    'does not replay the original message through an independent shared refresh (%s)',
    async (mode) => {
      const userId = '11111111-1111-4111-8111-111111111111',
        conversationId = '22222222-2222-4222-8222-222222222222',
        key = '33333333-3333-4333-8333-333333333333';
      const auth = {
        accessToken: 'synthetic-original',
        tokenType: 'Bearer',
        expiresAt: '2099-01-01T00:00:00.000Z',
        user: { id: userId, displayName: 'Synthetic' },
        context: {
          userId,
          tenantId: conversationId,
          displayName: 'Synthetic',
          phoneLast4: '0001',
          roles: ['client'],
          permissions: [],
        },
      };
      let resolveRefresh!: (r: Response) => void, failCommand!: (e: Error) => void;
      let refreshes = 0,
        reads = 0,
        commands = 0;
      const transport = vi.fn<typeof fetch>((raw) => {
        const url = requestUrl(raw);
        if (url.endsWith('/auth/session/refresh'))
          return ++refreshes === 1
            ? Promise.resolve(Response.json(auth))
            : new Promise((resolve) => {
                resolveRefresh = resolve;
              });
        if (url.includes('/messages?'))
          return Promise.resolve(
            ++reads === 1 ? new Response(null, { status: 401 }) : Response.json({ messages: [] }),
          );
        commands++;
        return mode === 'unauthorized'
          ? Promise.resolve(new Response(null, { status: 401 }))
          : new Promise((_resolve, reject) => {
              failCommand = reject;
            });
      });
      const gateway = createBrowserAuthGateway({
        baseUrl: 'https://api.invalid',
        tenantKey: 'synthetic',
        appVersion: 'test',
        fetchImplementation: transport,
      });
      await gateway.restoreSession();
      const pending = gateway
        .sendConversationMessage(conversationId, { clientMessageId: key, body: 'synthetic' })
        .then(
          () => null,
          (error) => error as Error,
        );
      const history = gateway.listConversationMessages(conversationId);
      await vi.waitFor(() => expect(resolveRefresh).toBeTypeOf('function'));
      if (mode === 'unauthorized') expect(await pending).toMatchObject({ status: 401 });
      resolveRefresh(Response.json({ ...auth, accessToken: 'synthetic-refreshed' }));
      await history;
      if (mode === 'network-after-refresh') {
        failCommand(new TypeError('synthetic'));
        expect(await pending).toMatchObject({ message: 'AUTH_PRINCIPAL_CHANGED' });
      }
      expect(commands).toBe(1);
      expect(refreshes).toBe(2);
      expect(reads).toBe(2);
    },
  );
});

describe('managed commercial CREATE gateway capability', () => {
  it('forwards the caller-owned createPaidGame attempt to the client exactly once', async () => {
    const fetchImplementation = vi.fn<typeof fetch>(() =>
      Promise.reject(new Error('network prohibited')),
    );
    const outcome = {
      commandId: '00000000-0000-4000-8000-000000000010',
      operation: {
        id: '00000000-0000-4000-8000-000000000010',
        type: 'CREATE_GAME' as const,
        status: 'UNKNOWN' as const,
        gameId: '00000000-0000-4000-8000-000000000011',
        aggregateRevision: 1,
        createdAt: '2026-08-26T10:00:00.000Z',
        updatedAt: '2026-08-26T10:00:00.000Z',
        nextAction: { type: 'WAIT_FOR_RECONCILIATION' as const, retryAfterSeconds: 5 },
        error: null,
        commercial: null,
      },
      game: null,
      replayed: false,
    } satisfies GameCommandResult;
    const createPaidGame = vi
      .spyOn(PadlHubApiClient.prototype, 'createPaidGame')
      .mockResolvedValue(outcome);
    try {
      const gateway = createBrowserAuthGateway({
        baseUrl: 'https://api.synthetic.invalid',
        tenantKey: 'synthetic',
        appVersion: 'test',
        fetchImplementation,
      });
      const request = {
        title: 'Платная игра',
        kind: 'FRIENDLY' as const,
        visibility: 'PUBLIC' as const,
        stationId: '00000000-0000-4000-8000-000000000001',
        startsAt: '2027-08-15T15:00:00.000Z',
        endsAt: '2027-08-15T16:30:00.000Z',
        timezone: 'Europe/Moscow',
        capacity: 4 as const,
        levelRange: null,
        paymentMode: 'SPLIT' as const,
        waitlistEnabled: true,
      };
      await expect(gateway.createPaidGame?.(request, 'managed-create-key-0001')).resolves.toBe(
        outcome,
      );
      expect(createPaidGame).toHaveBeenCalledExactlyOnceWith(request, 'managed-create-key-0001');
      expect(fetchImplementation).not.toHaveBeenCalled();
    } finally {
      createPaidGame.mockRestore();
    }
  });
});

describe('mixed-version game capability', () => {
  it('omits the undeployed advisory and preserves the legacy JOIN signature', async () => {
    const fetchImplementation = vi.fn<typeof fetch>(() =>
      Promise.reject(new Error('network prohibited')),
    );
    const advisory = vi.spyOn(PadlHubApiClient.prototype, 'getGameJoinConditions');
    const refusal = new Error('synthetic legacy refusal');
    const join = vi.spyOn(PadlHubApiClient.prototype, 'joinGame').mockRejectedValue(refusal);
    try {
      const gateway = createBrowserAuthGateway({
        baseUrl: 'https://api.synthetic.invalid',
        tenantKey: 'synthetic',
        appVersion: 'test',
        fetchImplementation,
      });
      expect(gateway.getGameJoinConditions).toBeUndefined();
      const gameId = '00000000-0000-4000-8000-000000000004';
      const invitationId = '00000000-0000-4000-8000-000000000005';
      await expect(gateway.joinGame(gameId, 8, invitationId)).rejects.toBe(refusal);
      expect(join).toHaveBeenCalledExactlyOnceWith(gameId, 8, invitationId);
      expect(advisory).not.toHaveBeenCalled();
      expect(fetchImplementation).not.toHaveBeenCalled();
    } finally {
      advisory.mockRestore();
      join.mockRestore();
    }
  });
});

describe('local CANCEL synchronous principal fence', () => {
  it.each([true, false])(
    'blocks dispatch/retry and late ACK while logout is unresolved; network=%s',
    async (network) => {
      let finishLogout!: (r: Response) => void;
      let finishCancel!: (r: Response) => void;
      let failCancel!: (e: Error) => void;
      const logoutPending = new Promise<Response>((r) => {
        finishLogout = r;
      });
      const cancelPending = new Promise<Response>((r, j) => {
        finishCancel = r;
        failCancel = j;
      });
      const fetchImplementation = vi.fn<typeof fetch>((input) => {
        const url = requestUrl(input);
        if (url.endsWith('/auth/session/refresh'))
          return Promise.resolve(Response.json(profilePhotoSession()));
        if (url.endsWith('/auth/session')) return logoutPending;
        if (url.endsWith('/cancel')) return cancelPending;
        return Promise.resolve(new Response(null, { status: 404 }));
      });
      const gateway = createBrowserAuthGateway({
        baseUrl: 'https://api.padlhub.test',
        tenantKey: 'padlhub',
        appVersion: 'test',
        fetchImplementation,
      });
      await gateway.restoreSession();
      const id = '751fe6a8-b0b1-4b2b-873d-a2d785c4e191';
      const command = gateway.cancelGame(id, { reasonCode: 'ORGANIZER_REQUEST' }).then(
        () => 'accepted',
        () => 'discarded',
      );
      await vi.waitFor(() =>
        expect(
          fetchImplementation.mock.calls.some(([u]) => requestUrl(u).endsWith('/cancel')),
        ).toBe(true),
      );
      const logout = gateway.logout();
      expect(gateway.gameCancelPrincipal?.()).toBeNull();
      await expect(gateway.cancelGame(id, { reasonCode: 'ORGANIZER_REQUEST' })).rejects.toThrow(
        'AUTH_PRINCIPAL_CHANGED',
      );
      if (network) failCancel(new TypeError('lost ACK'));
      else finishCancel(Response.json({ operation: { status: 'SUCCEEDED' } }));
      expect(await command).toBe('discarded');
      expect(
        fetchImplementation.mock.calls.filter(([u]) => requestUrl(u).endsWith('/cancel')),
      ).toHaveLength(1);
      finishLogout(new Response(null, { status: 204 }));
      await logout;
    },
  );
});

describe('CANCEL invocation survives session transitions without acquiring new authority', () => {
  it.each([false, true])(
    'never retries an old command after successful relogin (different actor=%s)',
    async (differentActor) => {
      let failFirst!: (e: Error) => void;
      const first = new Promise<Response>((_, reject) => {
        failFirst = reject;
      });
      let commands = 0;
      const session = profilePhotoSession();
      const next = differentActor
        ? {
            ...session,
            user: { ...session.user, id: '11111111-1111-4111-8111-111111111111' },
            context: { ...session.context, userId: '11111111-1111-4111-8111-111111111111' },
          }
        : session;
      const fetchImplementation = vi.fn<typeof fetch>((input) => {
        const url = requestUrl(input);
        if (url.endsWith('/auth/session/refresh')) return Promise.resolve(Response.json(session));
        if (url.endsWith('/auth/session'))
          return Promise.resolve(new Response(null, { status: 204 }));
        if (url.endsWith('/verify')) return Promise.resolve(Response.json(next));
        if (url.endsWith('/cancel')) {
          commands++;
          return commands === 1 ? first : Promise.resolve(Response.json({}));
        }
        return Promise.resolve(new Response(null, { status: 404 }));
      });
      const gateway = createBrowserAuthGateway({
        baseUrl: 'https://api.padlhub.test',
        tenantKey: 'padlhub',
        appVersion: 'test',
        fetchImplementation,
      });
      await gateway.restoreSession();
      const original = gateway.gameCancelPrincipal?.();
      const command = gateway
        .cancelGame('751fe6a8-b0b1-4b2b-873d-a2d785c4e191', { reasonCode: 'ORGANIZER_REQUEST' })
        .then(
          () => 'accepted',
          () => 'discarded',
        );
      await vi.waitFor(() => expect(commands).toBe(1));
      await gateway.logout();
      await gateway.verifyCode({
        challengeId: '22222222-2222-4222-8222-222222222222',
        code: '1234',
        acceptance: { publicOfferAccepted: true, personalDataPolicyAccepted: true },
      });
      expect(gateway.gameCancelPrincipal?.()).toBeTruthy();
      expect(gateway.gameCancelPrincipal?.()).not.toBe(original);
      failFirst(new TypeError('old response lost'));
      expect(await command).toBe('discarded');
      expect(commands).toBe(1);
    },
  );
});

it.each([
  ['android', 'local-padel'],
  ['web', 'other-tenant'],
] as const)(
  '%s training catalogue stays on the server route and does not open browser provider read jobs',
  async (platform, tenantKey) => {
    const session = profilePhotoSession();
    const calls: string[] = [];
    const fetchImplementation = vi.fn<typeof fetch>((input) => {
      const url = requestUrl(input);
      calls.push(url);
      if (url.endsWith('/auth/session/refresh')) return Promise.resolve(Response.json(session));
      if (url.includes('/trainings/catalog?'))
        return Promise.resolve(Response.json({ state: 'READY', items: [], nextCursor: null }));
      return Promise.resolve(new Response(null, { status: 404 }));
    });
    const gateway = createBrowserAuthGateway({
      baseUrl: 'https://lk2.padlhub.su',
      tenantKey,
      platform,
      nativeSessionTransport: platform === 'android',
      appVersion: 'test',
      fetchImplementation,
    });
    await gateway.restoreSession();
    await gateway.listEventCatalog({
      surface: 'TRAININGS',
      localDates: ['2035-04-02'],
      kinds: ['GROUP_TRAINING'],
      availability: 'INCLUDE_FULL',
      limit: 20,
    });
    await gateway.continueEventCatalog('11111111-1111-4111-8111-111111111111', 20, 'TRAININGS');
    expect(calls.filter((url) => url.includes('/trainings/catalog?'))).toHaveLength(2);
    expect(calls.filter((url) => !url.includes('/auth/')).join(' ')).not.toMatch(
      /booking-screen-read-jobs|viva|\/user\/api\/v2/,
    );
  },
);

it('local-padel web training catalogue uses the server route when the routing plan is PADLHUB_ONLY', async () => {
  const session = profilePhotoSession();
  const calls: string[] = [];
  const operationNames = [
    'profile.read',
    'bookings.read',
    'bookings.details.read',
    'bookings.history.read',
    'subscriptions.read',
    'schedule.read',
  ];
  const fetchImplementation = vi.fn<typeof fetch>((input) => {
    const url = requestUrl(input);
    calls.push(url);
    if (url.endsWith('/auth/session/refresh')) return Promise.resolve(Response.json(session));
    if (url.endsWith('/routing-plan')) {
      return Promise.resolve(
        Response.json({
          revision: '9',
          mode: 'PADLHUB_ONLY',
          issuedAt: new Date().toISOString(),
          expiresAt: new Date(Date.now() + 60_000).toISOString(),
          operations: operationNames.map((operation) => ({
            operation,
            transport: 'PADLHUB_API',
            fallback: 'PADLHUB_API',
          })),
        }),
      );
    }
    if (url.includes('/trainings/catalog?'))
      return Promise.resolve(Response.json({ state: 'READY', items: [], nextCursor: null }));
    return Promise.resolve(new Response(null, { status: 404 }));
  });
  const gateway = createBrowserAuthGateway({
    baseUrl: 'https://lk2.padlhub.su',
    tenantKey: 'local-padel',
    platform: 'web',
    appVersion: 'test',
    fetchImplementation,
  });
  await gateway.restoreSession();
  await gateway.listEventCatalog({
    surface: 'TRAININGS',
    localDates: ['2035-04-02'],
    kinds: ['GROUP_TRAINING'],
    availability: 'INCLUDE_FULL',
    limit: 20,
  });
  await gateway.continueEventCatalog('11111111-1111-4111-8111-111111111111', 20, 'TRAININGS');

  expect(calls.filter((url) => url.includes('/trainings/catalog?'))).toHaveLength(2);
  expect(calls.some((url) => url.includes('booking-screen-read-jobs'))).toBe(false);
  expect(calls.some((url) => url.includes('/user/api/v2'))).toBe(false);
});

describe('Android profile provider observation (ADR 0023)', () => {
  const localSlice = {
    userId: PROFILE_PHOTO_USER_ID,
    displayName: 'Анна',
    phoneLast4: '0001',
  };
  const providerProfile = {
    ...localSlice,
    balanceMinor: 12_500,
    currency: 'RUB',
  };
  const otherUserId = '11111111-1111-4111-8111-111111111111';
  const directPlan = () => profilePhotoRoutingPlan(Date.now(), 'native-profile-observation');
  const serverPlan = () => ({
    ...directPlan(),
    operations: [{ operation: 'profile.read', transport: 'PADLHUB_API', fallback: 'PADLHUB_API' }],
  });
  const secondSession = {
    ...profilePhotoSession(),
    user: { id: otherUserId, displayName: 'Борис' },
    context: { ...profilePhotoSession().context, userId: otherUserId, displayName: 'Борис' },
  };
  function androidProfileGateway(input: {
    readonly profiles: readonly unknown[];
    readonly refreshProfileObservation?: () => Promise<void>;
    readonly plan?: unknown;
    readonly planUnavailable?: boolean;
  }) {
    let profileReads = 0;
    let sessionRefreshes = 0;
    const fetchImplementation = vi.fn<typeof fetch>((request) => {
      const url = requestUrl(request);
      if (url.endsWith('/auth/session/refresh')) {
        sessionRefreshes += 1;
        return Promise.resolve(
          Response.json(sessionRefreshes === 1 ? profilePhotoSession() : secondSession),
        );
      }
      if (url.endsWith('/auth/session'))
        return Promise.resolve(new Response(null, { status: 204 }));
      if (url.endsWith('/routing-plan')) {
        return input.planUnavailable
          ? Promise.resolve(Response.json({ error: { code: 'UNAVAILABLE' } }, { status: 503 }))
          : Promise.resolve(Response.json(input.plan ?? directPlan()));
      }
      if (url.endsWith('/profile')) {
        const value = input.profiles[Math.min(profileReads, input.profiles.length - 1)];
        profileReads += 1;
        return Promise.resolve(Response.json(value));
      }
      return Promise.resolve(new Response(null, { status: 404 }));
    });
    const gateway = createBrowserAuthGateway({
      baseUrl: 'https://lk2.padlhub.su',
      tenantKey: 'local-padel',
      appVersion: 'test',
      platform: 'android',
      nativeSessionTransport: true,
      fetchImplementation,
      ...(input.refreshProfileObservation
        ? { refreshProfileObservation: input.refreshProfileObservation }
        : {}),
    });
    return { gateway, fetchImplementation, profileReads: () => profileReads };
  }

  it('fills only the balance from one device read and returns the canonical reread', async () => {
    const refreshProfileObservation = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
    const { gateway, profileReads } = androidProfileGateway({
      profiles: [localSlice, providerProfile],
      refreshProfileObservation,
    });
    await gateway.restoreSession();
    await expect(gateway.getSelfProfile()).resolves.toEqual(providerProfile);
    expect(refreshProfileObservation).toHaveBeenCalledTimes(1);
    expect(profileReads()).toBe(2);
  });

  it('never requests Viva for a missing CUP level when the balance is known', async () => {
    const refreshProfileObservation = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
    const { gateway, profileReads } = androidProfileGateway({
      profiles: [providerProfile],
      refreshProfileObservation,
    });
    await gateway.restoreSession();
    await expect(gateway.getSelfProfile()).resolves.toEqual(providerProfile);
    expect(refreshProfileObservation).not.toHaveBeenCalled();
    expect(profileReads()).toBe(1);
  });

  it('never calls the device read without the optional bridge capability', async () => {
    const { gateway, fetchImplementation } = androidProfileGateway({ profiles: [localSlice] });
    await gateway.restoreSession();
    await expect(gateway.getSelfProfile()).resolves.toEqual(localSlice);
    expect(
      fetchImplementation.mock.calls.some(([request]) =>
        requestUrl(request).endsWith('/routing-plan'),
      ),
    ).toBe(false);
  });

  it('keeps the local slice when the device read fails', async () => {
    const refreshProfileObservation = vi
      .fn<() => Promise<void>>()
      .mockRejectedValue(new Error('NATIVE_PROFILE_READ_DISABLED'));
    const { gateway, profileReads } = androidProfileGateway({
      profiles: [localSlice],
      refreshProfileObservation,
    });
    await gateway.restoreSession();
    await expect(gateway.getSelfProfile()).resolves.toEqual(localSlice);
    expect(refreshProfileObservation).toHaveBeenCalledTimes(1);
    expect(profileReads()).toBe(1);
  });

  it('keeps the local slice when the routing plan does not allow a direct provider read', async () => {
    const refreshProfileObservation = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
    const { gateway } = androidProfileGateway({
      profiles: [localSlice],
      refreshProfileObservation,
      plan: serverPlan(),
    });
    await gateway.restoreSession();
    await expect(gateway.getSelfProfile()).resolves.toEqual(localSlice);
    expect(refreshProfileObservation).not.toHaveBeenCalled();
  });

  it('keeps the local slice when the routing plan is unavailable', async () => {
    const refreshProfileObservation = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
    const { gateway } = androidProfileGateway({
      profiles: [localSlice],
      refreshProfileObservation,
      planUnavailable: true,
    });
    await gateway.restoreSession();
    await expect(gateway.getSelfProfile()).resolves.toEqual(localSlice);
    expect(refreshProfileObservation).not.toHaveBeenCalled();
  });

  it('shares one device read between concurrent reads and honors the minimum interval', async () => {
    const releases: (() => void)[] = [];
    const refreshProfileObservation = vi.fn<() => Promise<void>>(
      () =>
        new Promise<void>((resolve) => {
          releases.push(resolve);
        }),
    );
    const { gateway, profileReads } = androidProfileGateway({
      profiles: [localSlice],
      refreshProfileObservation,
    });
    await gateway.restoreSession();
    const first = gateway.getSelfProfile();
    const second = gateway.getSelfProfile();
    await vi.waitFor(() => expect(refreshProfileObservation).toHaveBeenCalledTimes(1));
    releases[0]?.();
    expect(await Promise.all([first, second])).toEqual([localSlice, localSlice]);
    expect(refreshProfileObservation).toHaveBeenCalledTimes(1);
    await expect(gateway.getSelfProfile()).resolves.toEqual(localSlice);
    expect(refreshProfileObservation).toHaveBeenCalledTimes(1);
    expect(profileReads()).toBe(5);
  });

  it('discards a pending observation on a principal change and reads once for the new principal', async () => {
    const releases: (() => void)[] = [];
    const refreshProfileObservation = vi.fn<() => Promise<void>>(
      () =>
        new Promise<void>((resolve) => {
          releases.push(resolve);
        }),
    );
    const secondSlice = {
      userId: otherUserId,
      displayName: 'Борис',
      phoneLast4: '0002',
    };
    const secondProviderProfile = {
      ...secondSlice,
      level: { label: 'C', value: 5, assessmentRequired: false },
      balanceMinor: 3_000,
      currency: 'RUB',
    };
    const { gateway } = androidProfileGateway({
      profiles: [localSlice, secondSlice, secondProviderProfile],
      refreshProfileObservation,
    });
    await gateway.restoreSession();
    const pending = gateway.getSelfProfile();
    const discarded = expect(pending).rejects.toThrow('AUTH_PRINCIPAL_CHANGED');
    await vi.waitFor(() => expect(refreshProfileObservation).toHaveBeenCalledTimes(1));
    const logout = gateway.logout();
    releases[0]?.();
    await discarded;
    await logout;
    await gateway.restoreSession();
    const next = gateway.getSelfProfile();
    await vi.waitFor(() => expect(refreshProfileObservation).toHaveBeenCalledTimes(2));
    releases[1]?.();
    await expect(next).resolves.toEqual(secondProviderProfile);
  });
});

it.each([
  'off',
  'ready',
  'mismatch',
  'invalidOrigin',
  'abort',
  'retry401',
  'oldApi',
  'expired',
  'rateLimited',
] as const)('uses only enabled viewer-bound training jobs on Web (%s)', async (mode) => {
  const calls: string[] = [];
  const controller = new AbortController();
  let attempts = 0;
  const success = mode === 'ready' || mode === 'retry401';
  const date = '2035-04-02';
  const jobId = '10000000-0000-4000-8000-000000000001';
  const plan = profilePhotoRoutingPlan(Date.now(), '125');
  if (mode === 'off') plan.mode = 'PADLHUB_ONLY';
  if (mode !== 'invalidOrigin') plan.directViva.apiBaseUrl = 'https://api.vivacrm.ru/end-user/api';
  const fetchImplementation = vi.fn<typeof fetch>((input, init) => {
    const url = requestUrl(input);
    calls.push(url);
    const ok = (body: unknown) => Promise.resolve(Response.json(body));
    if (url.endsWith('/auth/session/refresh')) return ok(profilePhotoSession());
    if (url.endsWith('/routing-plan')) return ok(plan);
    if (url.includes('/trainings/catalog?'))
      return ok({ state: 'READY', items: [], nextCursor: null });
    if (url.endsWith('/auth/viva/access'))
      return ok({ accessToken: 'synthetic-delegation', expiresAt: '2099-07-11T12:05:00.000Z' });
    if (url.endsWith('/booking-screen-read-jobs')) {
      expect(JSON.parse(init?.body as string)).toMatchObject({ trainingDirectoryVersion: 2 });
      if (mode === 'abort') controller.abort();
      if (mode === 'oldApi') return Promise.resolve(new Response(null, { status: 400 }));
      return ok({
        jobId,
        screen: 'EVENT_CATALOG',
        concurrency: 2,
        expiresAt: mode === 'expired' ? '2000-01-01T00:00:00Z' : '2099-07-11T12:05:00.000Z',
        commands: ['default', mode === 'mismatch' ? 'default' : 'spb'].map(
          (directoryRegion, i) => ({
            commandId: jobId.slice(0, -1) + String(i + 2),
            operation: 'schedule.read',
            directoryRegion,
            date,
          }),
        ),
      });
    }
    if (url.startsWith('https://api.vivacrm.ru/')) {
      expect(init?.redirect).toBe('error');
      expect(init?.credentials).toBe('omit');
      expect(new Headers(init?.headers).get('authorization')).toBe('Bearer synthetic-delegation');
      attempts++;
      if (mode === 'retry401' && attempts === 1)
        return Promise.resolve(new Response(null, { status: 401 }));
      if (mode === 'rateLimited') return Promise.resolve(new Response(null, { status: 429 }));
      return ok([]);
    }
    if (url.includes('/results/')) return ok({ accepted: true, itemCount: 0 });
    if (url.endsWith('/complete'))
      return ok({
        screen: 'EVENT_CATALOG',
        completedCommands: success ? 2 : 0,
        catalog: { state: 'READY', items: [], nextCursor: null },
      });
    if (url.includes('/event-catalog?')) return ok({ state: 'READY', items: [], nextCursor: null });
    return Promise.resolve(new Response(null, { status: 404 }));
  });
  const gateway = createBrowserAuthGateway({
    baseUrl: 'https://lk2.padlhub.su',
    tenantKey: 'local-padel',
    platform: 'web',
    appVersion: 'test',
    fetchImplementation,
  });
  await gateway.restoreSession();
  const request = gateway.listEventCatalog(
    {
      surface: 'TRAININGS',
      localDates: [date],
      kinds: ['GROUP_TRAINING'],
      availability: 'INCLUDE_FULL',
      limit: 20,
    },
    controller.signal,
  );
  if (mode === 'off') {
    await expect(request).resolves.toMatchObject({ state: 'READY' });
    expect(calls.some((u) => u.endsWith('/booking-screen-read-jobs'))).toBe(false);
    expect(calls.some((u) => u.includes('/trainings/catalog?'))).toBe(true);
    expect(calls.some((u) => u.includes('/auth/viva/access'))).toBe(false);
    return;
  }
  if (success) {
    await expect(request).resolves.toMatchObject({ state: 'READY' });
    expect(calls.filter((u) => u.endsWith('/auth/viva/access'))).toHaveLength(
      mode === 'retry401' ? 2 : 1,
    );
    expect(attempts).toBe(mode === 'retry401' ? 3 : 2);
    expect(
      calls
        .filter((u) => u.includes('/exercises?'))
        .slice(0, 2)
        .map((u) => new URL(u).searchParams.get('city')),
    ).toEqual([null, 'Санкт-Петербург']);
    expect(calls.filter((u) => u.includes('/results/'))).toHaveLength(2);
    await gateway.continueEventCatalog(jobId, 20, 'TRAININGS');
    expect(calls.at(-1)).toContain('/user/api/v2/local-padel/event-catalog?');
  } else {
    await expect(request).rejects.toThrow();
    if (mode === 'rateLimited') {
      expect(attempts).toBe(2);
      expect(calls.some((u) => u.includes('/results/'))).toBe(false);
    } else
      expect(
        calls.some(
          (u) =>
            u.includes('/exercises?') || u.includes('/auth/viva/access') || u.includes('/results/'),
        ),
      ).toBe(false);
  }
  expect(calls.some((u) => u.includes('/trainings/catalog?'))).toBe(false);
});
