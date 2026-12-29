import type { AdminApiComponents, components, operations } from '@phub/api-contracts';
import type { PadlHubApiClient } from './index.js';

type User = components['schemas'];
type Admin = AdminApiComponents['schemas'];
type Query = operations['listGameSaleOffers']['parameters']['query'];
type Transport = Pick<PadlHubApiClient, 'request' | 'requestAdmin'>;

function id(value: string) {
  if (
    typeof value !== 'string' ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)
  ) {
    throw new TypeError('GAME_SALE_INVALID_ID');
  }
  return value;
}

// A timeout is resolved by reading the original operation, never by rotating the key.
function command(key: string, input: object) {
  if (typeof key !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/.test(key))
    throw new TypeError('GAME_SALE_INVALID_KEY');
  return {
    method: 'POST',
    idempotencyKey: key,
    retryOnUnauthorized: false,
    body: JSON.stringify(input),
  };
}

/** Opt-in V1 transport. The host must not route legacy orders into this surface. */
export function createGameSalesClient(client: Pick<Transport, 'request'>) {
  return {
    offers({ stationId, serviceId, day }: Query) {
      const query = new URLSearchParams({
        stationId: id(stationId),
        serviceId: id(serviceId),
        day,
      });
      return client.request<User['GameSaleOffers']>(`/game-sales/offers?${query}`, {
        cache: 'no-store',
      });
    },
    hold({ quoteId }: User['GameSaleHoldRequest'], key: string) {
      return client.request<User['GameSaleHold']>(
        '/game-sales/holds',
        command(key, { quoteId: id(quoteId) }),
      );
    },
    create(input: User['GameSaleCreate'], key: string) {
      const { holdId, quoteId, receiptContactId, termsVersion, acceptedAmountMinor } = input;
      return client.request<User['GameSaleCheckout']>(
        '/game-sales/orders',
        command(key, {
          holdId: id(holdId),
          quoteId: id(quoteId),
          receiptContactId: id(receiptContactId),
          termsVersion,
          acceptedAmountMinor,
        }),
      );
    },
    resume(orderId: string) {
      return client.request<User['GameSaleCheckout']>(`/game-sales/orders/${id(orderId)}`, {
        cache: 'no-store',
      });
    },
    attempt(orderId: string, { expectedVersion }: User['GameSalePaymentRequest'], key: string) {
      return client.request<User['GameSalePayment']>(
        `/game-sales/orders/${id(orderId)}/attempts`,
        command(key, { expectedVersion }),
      );
    },
    cancel(
      orderId: string,
      { expectedVersion, reason }: User['GameSaleCancellation'],
      key: string,
    ) {
      return client.request<User['GameSaleCheckout']>(
        `/game-sales/orders/${id(orderId)}/cancellations`,
        command(key, { expectedVersion, reason }),
      );
    },
  };
}

/** Operator transport always uses the admin audience, never the customer request root. */
export function createGameSalesDeskClient(client: Pick<Transport, 'requestAdmin'>) {
  return {
    publish(input: Admin['GameSaleSchedule'], key: string) {
      return client.requestAdmin<Admin['GameSaleScheduleReceipt']>(
        '/game-sales/schedules',
        command(key, {
          stationId: id(input.stationId),
          courtId: id(input.courtId),
          serviceId: id(input.serviceId),
          serviceVersion: input.serviceVersion,
          categoryId: id(input.categoryId),
          directionId: id(input.directionId),
          poolVersion: input.poolVersion,
          expectedVersion: input.expectedVersion,
          timeZone: input.timeZone,
          mode: input.mode,
          slots: input.slots.map(({ startsAt, endsAt, amountMinor, currency, priceVersion }) => ({
            startsAt,
            endsAt,
            amountMinor,
            currency,
            priceVersion,
          })),
        }),
      );
    },
    hold(input: Admin['GameSaleDeskHoldRequest'], key: string) {
      return client.requestAdmin<Admin['GameSaleHold']>(
        '/game-sales/holds',
        command(key, {
          stationId: id(input.stationId),
          courtId: id(input.courtId),
          startsAt: input.startsAt,
          endsAt: input.endsAt,
          poolVersion: input.poolVersion,
        }),
      );
    },
    shift(stationId: string, day: string, cursor?: string) {
      const query = new URLSearchParams({ stationId: id(stationId), day });
      if (cursor !== undefined) query.set('cursor', id(cursor));
      return client.requestAdmin<Admin['GameSaleShift']>(`/game-sales/shifts?${query}`, {
        cache: 'no-store',
      });
    },
    attendance(orderId: string, input: Admin['GameSaleAttendanceInput'], key: string) {
      return client.requestAdmin<Admin['GameSaleAttendance']>(
        `/game-sales/orders/${id(orderId)}/attendance`,
        command(key, {
          expectedVersion: input.expectedVersion,
          attendanceStatus: input.attendanceStatus,
          serviceStatus: input.serviceStatus,
          reason: input.reason,
          ...(input.reason === 'correction'
            ? { correctionEvidenceId: id(input.correctionEvidenceId) }
            : {}),
        }),
      );
    },
    refunds(orderId: string, cursor?: string) {
      const suffix = cursor === undefined ? '' : '?cursor=' + id(cursor);
      return client.requestAdmin<Admin['GameSaleRefundList']>(
        `/game-sales/orders/${id(orderId)}/refunds${suffix}`,
        { cache: 'no-store' },
      );
    },
    refund(orderId: string, input: Admin['GameSaleRefundRequest'], key: string) {
      return client.requestAdmin<Admin['GameSaleRefund']>(
        `/game-sales/orders/${id(orderId)}/refunds`,
        command(key, {
          expectedVersion: input.expectedVersion,
          amountMinor: input.amountMinor,
          currency: input.currency,
          reason: input.reason,
        }),
      );
    },
    decide(refundId: string, input: Admin['GameSaleRefundDecision'], key: string) {
      return client.requestAdmin<Admin['GameSaleRefund']>(
        `/game-sales/refunds/${id(refundId)}/decisions`,
        command(key, { expectedVersion: input.expectedVersion, decision: input.decision }),
      );
    },
    recordEvidence(refundId: string, input: Admin['GameSaleManualEvidence'], key: string) {
      return client.requestAdmin<Admin['GameSaleRefund']>(
        `/game-sales/refunds/${id(refundId)}/evidence`,
        command(key, { expectedVersion: input.expectedVersion, evidenceId: id(input.evidenceId) }),
      );
    },
    verify(refundId: string, input: Admin['GameSaleManualEvidence'], key: string) {
      return client.requestAdmin<Admin['GameSaleRefund']>(
        `/game-sales/refunds/${id(refundId)}/verification`,
        command(key, { expectedVersion: input.expectedVersion, evidenceId: id(input.evidenceId) }),
      );
    },
  };
}
