import type { OrderNotices } from './order-notice.js';
import { isId } from '../game-sales/order-status.js';
import { belongs, type Access, type OpenGame, type OpenGameCommand } from './open-game.js';
import type { Target, Quote } from './personal-quote.js';

type Scope = Readonly<{ access: Readonly<Access>; stationId: string; gameId: string }>;
type Reference = Scope & { operationKey: string };
export type SeatIntent = Reference &
  Readonly<{
    intent: 'apply' | 'acceptInvite';
    expectedVersion: number;
    seat: number;
    amountMinor: number;
    quoteId: string;
    termsVersion: number;
    priceVersion: number;
    receiptContactId: string;
    applicationId?: string;
    applicationVersion?: number;
  }>;
type State =
  | (Scope & { state: 'clear' })
  | (Reference & { state: 'unknown' })
  | (Reference & {
      state: 'recorded';
      orderId: string;
      receiptId: string;
      expectedVersion: number;
      seat: number;
      amountMinor: number;
      applicationId?: string;
    });

// Test host only. The server independently checks the current grant and
// derives the owner (tenant, player, station, game) on every call. The grant
// is not the durable key. Only a complete, authoritative read can say clear.
// Reserve atomically before dispatch. A prior attempt, including one with a
// different client key, must never grant another dispatch.
export interface SeatJournal {
  notices?: OrderNotices;
  read: (gameId: string) => Promise<State>;
  reserve: (intent: SeatIntent) => Promise<Reference & { state: 'inserted' | 'existing' }>;
}

function bound(expected: Scope, actual: Scope) {
  return (
    !!actual &&
    belongs(actual.access, expected.access) &&
    actual.gameId === expected.gameId &&
    actual.stationId === expected.stationId
  );
}

// A timeout cannot cancel an in-flight reservation. Late completion must
// never continue into a write or supply a second permit.
async function once<T>(call: () => Promise<T>) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), 4000);
    });
    return await Promise.race([call(), timeout]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function readSeat(
  journal: Pick<SeatJournal, 'read'>,
  game: Pick<OpenGame, 'gameId' | 'rosterVersion'> & {
    mine: Pick<OpenGame['mine'], 'access' | 'myOrders' | 'myApplication'>;
  },
  stationId: string,
  previous?: string,
) {
  const { mine, gameId } = game;
  const state = await once(() => journal.read(gameId));
  if (!state || !bound({ access: mine.access, stationId, gameId }, state)) return;
  if (state.state === 'clear') {
    // A changed key or a missing row cannot resolve a previously seen intent.
    return !previous && Object.keys(state).length === 4 ? { state: 'clear' as const } : undefined;
  }
  const { operationKey } = state;
  if (!isId(operationKey) || (previous && previous !== operationKey)) return;
  if (state.state === 'unknown') return { state: 'unknown' as const, operationKey };
  if (state.state !== 'recorded') return;
  // Validate the owner's original D07 receipt against a separate, current
  // roster. Never copy prices, session claims or order details from a notice.
  const order = mine.myOrders?.find((o) => o.orderId === state.orderId);
  const app = mine.myApplication;
  if (
    !isId(state.receiptId) ||
    new Set([state.receiptId, operationKey, state.orderId, gameId]).size !== 4 ||
    !Number.isInteger(state.expectedVersion) ||
    state.expectedVersion < 1 ||
    state.expectedVersion >= game.rosterVersion ||
    !order ||
    order.kind !== 'seat' ||
    order.currency !== 'RUB' ||
    order.seats.length !== 1 ||
    order.seats[0] !== state.seat ||
    order.amountMinor !== state.amountMinor
  )
    return;
  if (app?.state === 'invited') return;
  if (state.applicationId !== undefined) {
    if (
      !isId(state.applicationId) ||
      [state.orderId, state.receiptId, operationKey, gameId].includes(state.applicationId)
    )
      return;
    // D07 omits expired/left applications. Only its original, fully matched
    // seat order can close the invitation. The seat may now belong to someone else.
    if (!app) {
      if (
        mine.myOrders?.length !== 1 ||
        (order.paymentStatus !== 'declined' && order.paymentStatus !== 'refunded')
      )
        return;
      return {
        state: 'recorded' as const,
        operationKey,
        closedInvitation: order.paymentStatus,
        applicationId: state.applicationId,
        receiptId: state.receiptId,
      };
    }
    if (
      app.applicationId !== state.applicationId ||
      app.seat !== state.seat ||
      (app.state !== 'pending' && app.state !== 'paid') ||
      order.paymentStatus === 'declined' ||
      order.paymentStatus === 'refunded'
    )
      return;
  }
  return { state: 'recorded' as const, operationKey };
}

export async function reserveSeat(
  journal: SeatJournal,
  target: Target,
  action: OpenGameCommand,
  quote: Quote,
) {
  const { intent, operationKey } = action;
  if (intent !== 'apply' && intent !== 'acceptInvite') return;
  const request: SeatIntent = Object.freeze({
    access: target.access,
    stationId: target.stationId,
    gameId: target.gameId,
    operationKey,
    intent,
    expectedVersion: target.expectedVersion,
    seat: target.seat,
    amountMinor: quote.amountMinor,
    quoteId: quote.quoteId,
    termsVersion: quote.termsVersion,
    priceVersion: quote.priceVersion,
    receiptContactId: target.receiptContactId,
    ...(target.applicationId
      ? {
          applicationId: target.applicationId,
          applicationVersion: target.applicationVersion,
        }
      : {}),
  });
  const result = await once(() => journal.reserve(request));
  if (
    !result ||
    !bound(request, result) ||
    Object.keys(result).length !== 5 ||
    !isId(result.operationKey)
  )
    return;
  if (result.state === 'existing')
    return { state: 'existing' as const, operationKey: result.operationKey };
  if (result.state === 'inserted' && result.operationKey === operationKey)
    return { state: 'inserted' as const, operationKey };
}
