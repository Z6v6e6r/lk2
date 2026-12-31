import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { parse } from 'yaml';
import Ajv from 'ajv';
import { PadlHubApiClient, createOpenSeatsClient, createOpenSeatsDeskClient } from './index.js';
import examples from '../../api-contracts/src/fixtures/open-seats-d01.json';
import wholeCourt from '../../api-contracts/src/fixtures/game-sales-v1.json';

type Operation = {
  operationId: string;
  parameters: unknown[];
  security?: unknown;
  responses: Record<string, unknown>;
  requestBody?: { required: boolean };
  'x-pilot-stage': string;
  'x-audit-event': string;
};
type Contract = {
  security: unknown;
  paths: Record<string, { $ref: string; get?: Operation; post?: Operation }>;
  components: { schemas: Record<string, object> };
};
function contract(path: string) {
  return parse(
    readFileSync(new URL('../../../contracts/openapi/' + path + '.yaml', import.meta.url), 'utf8'),
  ) as Contract;
}
const userDoc = contract('user/v1/open-seats'),
  adminDoc = contract('admin/v1/open-seats');
const schemas = {
  ...userDoc.components.schemas,
  ...adminDoc.components.schemas,
  ...contract('common/open-seats').components.schemas,
};
const ajv = new Ajv({ allErrors: true });
function valid(schema: string, value: unknown) {
  const source = { components: { schemas }, $ref: '#/components/schemas/' + schema };
  return ajv.compile(
    JSON.parse(JSON.stringify(source).replaceAll('../../common/open-seats.yaml#', '#')) as object,
  )(value);
}
const { organizerView, deskView, consentExample, deskFifthPlayer } = examples;
const { gameId, myApplication } = organizerView,
  key = 'demo-open-123';
const { applicationId } = myApplication,
  expectedVersion = 4,
  quote = {
    quoteId: organizerView.topUpOffer.offerId,
    receiptContactId: consentExample.receiptContactId,
    termsVersion: 2,
    acceptedAmountMinor: 2500,
  };
function fixture(status = 200) {
  const send = vi.fn<typeof fetch>(() => Promise.resolve(Response.json({}, { status })));
  const client = new PadlHubApiClient({
    baseUrl: 'https://test.invalid',
    tenantKey: 'sandbox',
    platform: 'web',
    appVersion: 'test',
    initialAccessToken: 'example',
    fetchImplementation: send,
  });
  return { send, user: createOpenSeatsClient(client), desk: createOpenSeatsDeskClient(client) };
}
describe('D02 open game extensions', () => {
  it.each([
    ['user', 'PadlHubUserJwt', userDoc, 8],
    ['admin', 'PadlHubAdminJwt', adminDoc, 2],
  ] as const)(
    'keeps %s on its original V1 audience without replacing existing operations',
    (area, jwt, ext, count) => {
      const base = contract(area + '/v1/openapi'),
        original = contract(area + '/v1/game-sales');
      expect(base.security).toEqual([{ [jwt]: [] }]);
      expect(Object.keys(ext.paths)).toHaveLength(count);
      for (const [path, route] of Object.entries(ext.paths)) {
        expect(original.paths[path]).toBeUndefined();
        expect(base.paths[path]?.$ref).toBe(
          './open-seats.yaml#/paths/' + path.replaceAll('/', '~1'),
        );
        const op = (route.post ?? route.get)!;
        expect(op['x-pilot-stage']).toBe('contract-only');
        expect(op.security).toBeUndefined();
        expect(op.responses).toMatchObject({ '401': {}, '403': {}, '409': {} });
        const params = JSON.stringify(op.parameters);
        expect(params).toContain('/TenantKey');
        expect(params).toContain('/CorrelationId');
        if (route.post) {
          expect(op.requestBody?.required).toBe(true);
          expect(op['x-audit-event']).toBe(op.operationId);
          expect(params).toContain('/GameSaleIdempotencyKey');
        }
      }
    },
  );
  it('separates the organizer, fourth seat and queue from staff and private documents', () => {
    expect(valid('OpenGameRoster', organizerView)).toBe(true);
    expect(valid('OpenAcceptTopUp', consentExample)).toBe(true);
    expect(valid('AdminOpenGameRoster', deskView)).toBe(true);
    expect(valid('AdminOpenGameRoster', deskFifthPlayer)).toBe(true);
    const previous = { ...myApplication, state: 'left' };
    expect(valid('AdminOpenGameRoster', { ...deskView, applications: [previous] })).toBe(true);
    expect(
      valid('OpenDeskApplication', { applicationId, applicationVersion: 2, state: 'expired' }),
    ).toBe(true);
    expect(valid('OpenDeskApplication', { ...previous, queuePosition: 1 })).toBe(false);
    expect(valid('OpenGameRoster', { ...organizerView, myApplication: previous })).toBe(false);
    expect(valid('AdminOpenGameRoster', organizerView)).toBe(false);
    expect(valid('OpenGameRoster', deskView)).toBe(false);
    expect(valid('AdminOpenGameRoster', { ...deskView, myOrders: organizerView.myOrders })).toBe(
      false,
    );
    expect(
      valid('OpenGameRoster', {
        ...organizerView,
        myApplication: { ...myApplication, playerId: gameId },
      }),
    ).toBe(false);
    expect(valid('OpenApplication', { ...myApplication, state: 'invited' })).toBe(false);
    expect(valid('OpenApplication', { ...myApplication, state: 'queued', queuePosition: 1 })).toBe(
      false,
    );
    expect(valid('OpenAcceptTopUp', { ...consentExample, seats: [4, 4] })).toBe(false);
    expect(valid('OpenAcceptTopUp', { ...consentExample, actorId: gameId })).toBe(false);
    expect(
      valid('OpenGameApply', { action: 'queue', expectedVersion, receiptContactId: applicationId }),
    ).toBe(false);
  });
  it('sends restricted writes and reads through the correct tenant and never sends payment data for the queue', async () => {
    const { user, desk, send } = fixture();
    await user.create({ holdId: applicationId, ...quote }, key);
    await user.roster(gameId);
    await user.apply(gameId, { action: 'queue', expectedVersion }, key);
    await user.apply(gameId, { action: 'hold', expectedVersion, seat: 2, ...quote }, key);
    await user.leave(gameId, { expectedVersion, applicationId }, key);
    await user.acceptInvite(gameId, { expectedVersion, applicationId, ...quote }, key);
    await user.acceptTopUp(gameId, { ...consentExample, seats: [3, 4] }, key);
    await user.declineTopUp(gameId, { offerId: consentExample.offerId, expectedVersion }, key);
    await user.order(gameId, organizerView.myOrders[0]!.orderId);
    await desk.roster(gameId);
    await desk.invite(gameId, { expectedVersion, applicationId, seat: 2 }, key);
    expect(send).toHaveBeenCalledTimes(11);
    for (const [i, [url, init]] of send.mock.calls.entries()) {
      expect(url).toContain(
        'https://test.invalid/' +
          (i < 9 ? 'user' : 'admin') +
          '/api/v1/sandbox/game-sales/open-games',
      );
      expect(init?.cache).toBe('no-store');
      if (i === 1 || i === 8 || i === 9) {
        expect(init?.body).toBeUndefined();
        continue;
      }
      expect(init?.method).toBe('POST');
      expect(new Headers(init?.headers).get('idempotency-key')).toBe(key);
    }
    expect(JSON.parse(send.mock.calls[2]![1]?.body as string)).toEqual({
      action: 'queue',
      expectedVersion,
    });
    expect(JSON.parse(send.mock.calls[6]![1]?.body as string)).toEqual(consentExample);
    expect((send.mock.calls[10]![0] as string).endsWith('/' + gameId + '/invitations')).toBe(true);
  });
  it('refuses identity injection, invalid and duplicate seats, missing conversion or malformed keys before transport', () => {
    const { send, user, desk } = fixture();
    for (const bad of [
      { seats: [2, 2] },
      { seats: [2, 3, 4] },
      { seats: [0] },
      { seats: [] },
      { actorId: gameId },
      { acceptedAmountMinor: 1.5 },
      { confirmConversion: true },
      { priceVersion: 0 },
    ])
      expect(() =>
        user.acceptTopUp(
          gameId,
          { ...consentExample, seats: [3, 4], ...bad } as Parameters<typeof user.acceptTopUp>[1],
          key,
        ),
      ).toThrow('OPEN_SEAT_INVALID_REQUEST');
    expect(() => user.roster('../other')).toThrow();
    expect(() => desk.invite(gameId, { applicationId, seat: 1, expectedVersion }, 'x')).toThrow();
    const hidden = { expectedVersion, action: 'queue' as const, orderId: gameId };
    expect(() => user.apply(gameId, hidden, key)).toThrow();
    expect(send).not.toHaveBeenCalled();
  });
  it('does not retry the command on 401', async () => {
    const { user, send } = fixture(401);
    await expect(user.apply(gameId, { expectedVersion, action: 'queue' }, key)).rejects.toThrow();
    expect(send).toHaveBeenCalledTimes(1);
  });
});
describe('D01.2 · covered seats are not new players', () => {
  it('matches the V1 preview times and binds voluntary consent to the current roster', () => {
    const { splitPreview } = wholeCourt;
    expect(organizerView).toMatchObject({
      gameId: splitPreview.gameId,
      bookingId: splitPreview.bookingId,
      startsAt: splitPreview.startsAt,
      rosterVersion: splitPreview.rosterVersion,
    });
    expect(Date.parse(organizerView.startsAt) - Date.parse(organizerView.recruitmentClosesAt)).toBe(
      7200000,
    );
    expect(
      Date.parse(organizerView.topUpExpiresAt) - Date.parse(organizerView.recruitmentClosesAt),
    ).toBe(900000);
    expect(organizerView.topUpOffer).toMatchObject({
      offerId: consentExample.offerId,
      seats: consentExample.seats,
      amountMinor: consentExample.acceptedAmountMinor,
      rosterVersion: consentExample.expectedVersion,
      priceVersion: consentExample.priceVersion,
      termsVersion: consentExample.termsVersion,
      requiresConversion: consentExample.confirmConversion,
    });
    expect(examples.seatBase.reduce((a, b) => a + b, 0)).toBe(10001);
    for (const seed of examples.seed) {
      expect(seed.paid + seed.remaining).toBe(examples.base);
      expect(
        seed.coveredSeats.map((n) => examples.seatBase[n - 1]!).reduce((a, b) => a + b, 0),
      ).toBe(seed.remaining);
    }
  });
  it.each(examples.cases)(
    'accounts for grants, pending and late money independently · $key',
    (row) => {
      const e = row.expected,
        seed = examples.seed.find((v) => v.players === row.seed)!;
      const refund = Object.values(e.refunds).reduce<number>((a, v) => a + Number(v), 0);
      expect(e.initial + e.discount).toBe(seed.paid);
      expect(e.net).toBe(e.initial + e.topupCaptured + e.otherCaptured - refund);
      expect(e.topupOrders).toBe(e.consent === null ? 0 : 1);
      if (e.consent !== null) expect(e.consent).toBe(seed.remaining);
      if (e.status === 'CANCELLED') expect(e.net).toBe(0);
      if (e.pending > 0) expect(e.openDispute).toBe(1);
      if (e.status === 'COST_COVERED' || e.status === 'CONVERTED') {
        expect(e.net + e.discount).toBe(examples.base);
        expect(e.participants).toBe(row.seed.length);
        if (e.participants === 1) expect(row.actions).toContain('explicit-whole-court-conversion');
      }
    },
  );
});
