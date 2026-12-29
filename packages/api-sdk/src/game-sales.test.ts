import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { parse } from 'yaml';
import Ajv from 'ajv';
import { PadlHubApiClient, createGameSalesClient, createGameSalesDeskClient } from './index.js';
import examples from '../../api-contracts/src/fixtures/game-sales-v1.json';

const id = examples.offer.stationId;
const key = 'example-00001';
function transport(status = 200, body: unknown = examples.unknown) {
  const send = vi.fn<typeof fetch>(() => Promise.resolve(Response.json(body, { status })));
  const client = new PadlHubApiClient({
    baseUrl: 'https://test.invalid',
    tenantKey: 'sandbox',
    platform: 'web',
    appVersion: 'test',
    initialAccessToken: 'example',
    fetchImplementation: send,
  });
  return {
    send,
    client,
    user: createGameSalesClient(client),
    desk: createGameSalesDeskClient(client),
  };
}
type ContractOperation = {
  operationId: string;
  description: string;
  parameters: unknown[];
  security?: unknown;
  responses: Record<string, unknown>;
  requestBody?: { required: boolean };
  'x-pilot-stage': string;
  'x-audit-event': string;
};
type ContractFile = {
  security: unknown;
  paths: Record<string, { $ref: string; get: ContractOperation; post: ContractOperation }>;
  components: { schemas: Record<string, object> };
};
function yaml(path: string) {
  return parse(
    readFileSync(new URL('../../../contracts/openapi/' + path, import.meta.url), 'utf8'),
  ) as ContractFile;
}
describe('preblocked game sales contract', () => {
  it.each([
    ['user', 'PadlHubUserJwt', 6],
    ['admin', 'PadlHubAdminJwt', 8],
    ['internal', 'PadlHubInternalJwt', 3],
  ] as const)('binds %s to a dedicated audience and guarded writes', (area, auth, count) => {
    const root = yaml(area + '/v1/openapi.yaml');
    const routes = yaml(area + '/v1/game-sales.yaml').paths;
    expect(Object.keys(routes)).toHaveLength(count);
    expect(root.security).toEqual([{ [auth]: [] }]);
    for (const path of Object.keys(routes)) {
      expect(root.paths[path]!.$ref).toBe('./game-sales.yaml#/paths/' + path.replaceAll('/', '~1'));
      const op = routes[path]!.post ?? routes[path]!.get;
      expect(op.security).toBeUndefined();
      expect(op['x-pilot-stage']).toBe('contract-only');
      expect(op.responses).toMatchObject({ '401': {}, '403': {}, '409': {} });
      const params = JSON.stringify(op.parameters);
      expect(params).toContain('/TenantKey');
      expect(params).toContain('/CorrelationId');
      if (routes[path]!.post) {
        expect(params).toContain('/GameSaleIdempotencyKey');
        expect(op['x-audit-event']).toBe(op.operationId);
        expect(op.requestBody?.required).toBe(true);
      }
    }
  });
  it('keeps the previous Viva confirmation and existing response shapes isolated', () => {
    const old = yaml('user/v1/games.yaml');
    const operation = old.paths['/{tenantKey}/game-operations/{operationId}/whole-court']!.post;
    expect(operation.operationId).toBe('advanceWholeCourtCheckout');
    expect(operation.description).toContain('original Viva transaction');
    expect(old.components.schemas.WholeCourtCheckoutOffer).toMatchObject({
      required: ['stationId', 'courtId', 'startsAt', 'endsAt', 'amountMinor', 'currency'],
    });
    const api = JSON.stringify(yaml('user/v1/game-sales.yaml'));
    for (const field of [
      'acquiringRouteId',
      'fiscalRouteId',
      'fiscalIssuer',
      'routeOwner',
      'protectionState',
      'sellerProfileId',
      'tenantId',
      'vivaId',
      'externalId',
      'actorId',
      'providerUrl',
    ])
      expect(api).not.toContain(field);
  });
  it('checks examples and rejects forged route, price, attempt and document fields', () => {
    const schemas = Object.assign(
      {} as Record<string, object>,
      ...['common', 'user/v1', 'admin/v1', 'internal/v1'].map(
        (dir) => yaml(dir + '/game-sales.yaml').components.schemas,
      ),
    ) as Record<string, object>;
    // This closed object subset uses no nullable or dialect-specific OpenAPI extensions.
    const ajv = new Ajv({ allErrors: true });
    function valid(name: string, value: unknown) {
      const contract = JSON.parse(
        JSON.stringify({
          components: { schemas },
          $ref: '#/components/schemas/GameSale' + name,
        }).replaceAll('../../common/game-sales.yaml#', '#'),
      ) as object;
      const check = ajv.compile(contract);
      return check(value);
    }
    for (const [name, value] of Object.entries({
      SellerProfile: examples.profile,
      Schedule: examples.schedule,
      Protection: examples.protection,
      Offer: examples.offer,
      Hold: examples.hold,
      Create: examples.create,
      Checkout: examples.unknown,
      Payment: examples.attempt,
      Order: examples.paid,
      Refund: examples.refund,
      Event: examples.event,
      Attendance: examples.attendance,
      Difference: examples.difference,
    })) {
      expect(valid(name, value), name).toBe(true);
    }
    for (const bad of [
      { sellerId: id },
      { tenantId: id },
      { amountMinor: 1 },
      { routeOwner: 'LK1' },
      { acceptedAmountMinor: -1 },
      { receiptContactId: 'wrong' },
      { actorId: id },
      { acceptedAmountMinor: 1.5 },
    ])
      expect(valid('Create', { ...examples.create, ...bad })).toBe(false);
    expect(valid('Payment', { ...examples.attempt, nextAction: 'open_payment' })).toBe(false);
    expect(valid('Payment', { ...examples.attempt, url: 'https://not-allowed.invalid' })).toBe(
      false,
    );
    expect(valid('Protection', { ...examples.protection, protectionMode: 'DYNAMIC_BREAK' })).toBe(
      false,
    );
    expect(valid('SellerProfile', { ...examples.profile, fiscalIssuer: 'both' })).toBe(false);
    expect(
      valid('AttendanceInput', {
        expectedVersion: 1,
        attendanceStatus: 'absent',
        reason: 'initial',
      }),
    ).toBe(true);
    expect(
      valid('AttendanceInput', {
        expectedVersion: 1,
        attendanceStatus: 'absent',
        reason: 'correction',
      }),
    ).toBe(false);
    expect(
      valid('ManualEvidence', { expectedVersion: 2, evidenceId: id, status: 'confirmed' }),
    ).toBe(false);
  });
  it('joins the same seller, slot and amount without publishing provider identifiers', () => {
    expect(examples.profile.stationId).toBe(examples.offer.stationId);
    expect(examples.schedule.slots[0]?.amountMinor).toBe(examples.create.acceptedAmountMinor);
    expect(examples.offer.quoteId).toBe(examples.create.quoteId);
    expect(examples.unknown.order.orderId).toBe(examples.event.aggregateId);
    const split = examples.splitPreview;
    expect(Date.parse(split.startsAt) - Date.parse(split.closesAt)).toBe(120 * 60_000);
    expect(Date.parse(split.expiresAt) - Date.parse(split.closesAt)).toBe(15 * 60_000);
    expect(split.allowResaleAfterCoverage).toBe(false);
    expect(split.requiresExplicitConsent).toBe(true);
    expect(split.twoOrThreePlayers).toBe('cover_remaining');
    expect(split.onePlayer).toBe('convert_to_whole_court');
    expect(split.withoutConfirmation).toBe('cancel_and_refund');
  });
  it('keeps one key across explicit replays, strips caller-supplied route and resumes by GET', async () => {
    const { user, send } = transport();
    const forged = { ...examples.create, routeOwner: 'legacy', sellerId: id };
    await user.create(forged, key);
    await user.create(forged, key);
    await user.resume(examples.paid.orderId);
    expect(send).toHaveBeenCalledTimes(3);
    for (const [url, init] of send.mock.calls.slice(0, 2)) {
      expect(url).toBe('https://test.invalid/user/api/v1/sandbox/game-sales/orders');
      const h = new Headers(init?.headers);
      expect(h.get('Idempotency-Key')).toBe(key);
      expect(h.get('X-Correlation-ID')).toBeTruthy();
      expect(JSON.parse(init?.body as string) as unknown).toEqual(examples.create);
    }
    expect(send.mock.calls[2]?.[0]).toBe(
      'https://test.invalid/user/api/v1/sandbox/game-sales/orders/' + examples.paid.orderId,
    );
    expect(send.mock.calls[2]?.[1]?.body).toBeUndefined();
  });
  it.each([401, 403, 409, 503])(
    'does not refresh or replay a denied or uncertain command (%i)',
    async (status) => {
      const { user, desk, send } = transport(status, {
        code: 'DENIED',
        message: 'test',
        correlationId: 'synthetic',
      });
      await expect(user.attempt(id, { expectedVersion: 1 }, key)).rejects.toMatchObject({ status });
      await expect(
        desk.verify(id, { expectedVersion: 1, evidenceId: id }, key),
      ).rejects.toMatchObject({ status });
      expect(send).toHaveBeenCalledTimes(2);
      expect(send.mock.calls[1]?.[0]).toBe(
        'https://test.invalid/admin/api/v1/sandbox/game-sales/refunds/' + id + '/verification',
      );
    },
  );
  it('projects operator inputs and uncached refund recovery without privilege fields', async () => {
    const { desk, send } = transport();
    const forged = { expectedVersion: 1, evidenceId: id, status: 'confirmed', actorId: id };
    await desk.recordEvidence(id, forged, key);
    await desk.refunds(id);
    expect(JSON.parse(send.mock.calls[0]?.[1]?.body as string) as unknown).toEqual({
      expectedVersion: 1,
      evidenceId: id,
    });
    expect(send.mock.calls[1]?.[1]?.cache).toEqual('no-store');
    expect(send.mock.calls[1]?.[0]).toBe(
      'https://test.invalid/admin/api/v1/sandbox/game-sales/orders/' + id + '/refunds',
    );
  });
  it('does not dispatch invalid paths or keys', () => {
    const { user, desk, send } = transport();
    expect(() => user.hold({ quoteId: id }, undefined as unknown as string)).toThrow(
      'GAME_SALE_INVALID_KEY',
    );
    expect(() => user.hold({ quoteId: id }, 12345678 as unknown as string)).toThrow(
      'GAME_SALE_INVALID_KEY',
    );
    expect(() => user.resume('../other')).toThrow('GAME_SALE_INVALID_ID');
    expect(() => user.hold({ quoteId: id }, '')).toThrow('GAME_SALE_INVALID_KEY');
    expect(() => desk.shift(id, '2030-01-16', '../../other')).toThrow('GAME_SALE_INVALID_ID');
    expect(send).not.toHaveBeenCalled();
  });
});
