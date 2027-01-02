import type { AdminApiComponents, components } from '@phub/api-contracts';
import type { PadlHubApiClient } from './index.js';

type User = components['schemas'];
type Admin = AdminApiComponents['schemas'];
const root = '/game-sales/open-games';
const read = { cache: 'no-store' } as const;

function requireField(valid: boolean) {
  if (!valid) throw new TypeError('OPEN_SEAT_INVALID_REQUEST');
}
function id(value: string) {
  requireField(
    typeof value === 'string' &&
      /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(value),
  );
  return value;
}
function positive(value: number, max = 2147483647) {
  requireField(Number.isInteger(value) && value >= 1 && value <= max);
  return value;
}
function quote(
  input: Pick<
    User['OpenGameCreate'],
    'quoteId' | 'receiptContactId' | 'termsVersion' | 'acceptedAmountMinor'
  >,
) {
  return {
    quoteId: id(input.quoteId),
    receiptContactId: id(input.receiptContactId),
    termsVersion: positive(input.termsVersion),
    acceptedAmountMinor: positive(input.acceptedAmountMinor, 10000000),
  };
}
function application(input: User['OpenGameLeave']) {
  return {
    expectedVersion: positive(input.expectedVersion),
    applicationId: id(input.applicationId),
  };
}
function offer(input: User['OpenDeclineTopUp']) {
  return { expectedVersion: positive(input.expectedVersion), offerId: id(input.offerId) };
}
function command(key: string, raw: object, body: object) {
  requireField(typeof key === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/.test(key));
  requireField(
    Object.keys(raw).length === Object.keys(body).length &&
      Object.keys(body).every((k) => Object.hasOwn(raw, k)),
  );
  return {
    method: 'POST',
    idempotencyKey: key,
    retryOnUnauthorized: false,
    cache: 'no-store' as const,
    body: JSON.stringify(body),
  };
}

/** Explicit factory only. A timeout is resolved by reading the original sale. */
export function createOpenSeatsClient(client: Pick<PadlHubApiClient, 'request'>) {
  const write = (path: string, key: string, raw: object, body: object) =>
    client.request<User['OpenGameRoster']>(path, command(key, raw, body));
  return {
    create(input: User['OpenGameCreate'], key: string) {
      return write(root, key, input, { holdId: id(input.holdId), ...quote(input) });
    },
    roster(gameId: string) {
      return client.request<User['OpenGameRoster']>(root + '/' + id(gameId), read);
    },
    apply(gameId: string, input: User['OpenGameApply'], key: string) {
      const expectedVersion = positive(input.expectedVersion);
      requireField(input.action === 'queue' || input.action === 'hold');
      return write(
        root + '/' + id(gameId) + '/applications',
        key,
        input,
        input.action === 'queue'
          ? { expectedVersion, action: 'queue' }
          : { expectedVersion, action: 'hold', seat: positive(input.seat, 4), ...quote(input) },
      );
    },
    leave(gameId: string, input: User['OpenGameLeave'], key: string) {
      return write(root + '/' + id(gameId) + '/departures', key, input, application(input));
    },
    acceptInvite(gameId: string, input: User['OpenAcceptInvite'], key: string) {
      return write(root + '/' + id(gameId) + '/acceptances', key, input, {
        ...application(input),
        ...quote(input),
      });
    },
    acceptTopUp(gameId: string, input: User['OpenAcceptTopUp'], key: string) {
      requireField(
        Array.isArray(input.seats) && input.seats.length >= 1 && input.seats.length <= 3,
      );
      const seats = Array.from(input.seats, (n) => positive(n, 4));
      requireField(
        new Set(seats).size === seats.length && input.confirmConversion === (seats.length === 3),
      );
      return write(root + '/' + id(gameId) + '/top-ups', key, input, {
        ...offer(input),
        termsVersion: positive(input.termsVersion),
        priceVersion: positive(input.priceVersion),
        seats,
        acceptedAmountMinor: positive(input.acceptedAmountMinor, 10000000),
        receiptContactId: id(input.receiptContactId),
        confirmConversion: input.confirmConversion,
      });
    },
    declineTopUp(gameId: string, input: User['OpenDeclineTopUp'], key: string) {
      return write(root + '/' + id(gameId) + '/declines', key, input, offer(input));
    },
    order(gameId: string, orderId: string) {
      return client.request<User['OpenSeatOrder']>(
        root + '/' + id(gameId) + '/orders/' + id(orderId),
        read,
      );
    },
  };
}

/** Staff may invite only the queue head. No operator payment or cancellation method. */
export function createOpenSeatsDeskClient(client: Pick<PadlHubApiClient, 'requestAdmin'>) {
  return {
    roster(gameId: string) {
      return client.requestAdmin<Admin['AdminOpenGameRoster']>(root + '/' + id(gameId), read);
    },
    invite(gameId: string, input: Admin['OpenGameInvite'], key: string) {
      return client.requestAdmin<Admin['AdminOpenGameRoster']>(
        root + '/' + id(gameId) + '/invitations',
        command(key, input, { ...application(input), seat: positive(input.seat, 4) }),
      );
    },
  };
}
