import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { access, id, listing } from './examples.js';
import { createTestOrderDelivery } from './test-order-delivery.js';
import { testOrderSlot, type TestNoticePin } from './test-order-slot.node.js';

type Override = Partial<
  typeof access & {
    stationId: string;
    day: string;
    gameId: string;
    orderId: string;
    applicationId: string;
  }
>;
export function sender(input: string | TestNoticePin, override: Override = {}) {
  const store = testOrderSlot(input);
  const g = listing();
  const {
    tenantId,
    userId,
    grantId,
    stationId = id(41),
    day = '2030-01-16',
    gameId = g.gameId,
    orderId = id(49),
    applicationId = id(28),
  } = { ...access, ...override };
  const owner = { tenantId, userId, grantId };
  const invitation = { gameId, orderId, applicationId };
  const receipt = {
    ...invitation,
    stationId,
    access: owner,
    operationKey: id(60),
    state: 'recorded' as const,
    receiptId: id(61),
    expectedVersion: 4,
    seat: 3 as const,
    amountMinor: 179900,
  };
  let active = true;
  const delivery = createTestOrderDelivery(
    {
      environment: 'test',
      current: () => (active ? { access: owner, stationId, day } : null),
      directory: () => ({
        access: owner,
        freshUntil: new Date(Date.now() + 60000).toISOString(),
        games: [{ gameId, rosterVersion: 9 }],
      }),
      roster: () =>
        Promise.resolve({
          gameId,
          bookingId: id(40),
          stationId,
          courtId: id(42),
          rosterVersion: 9,
          status: 'recruiting' as const,
          startsAt: day + g.startsAt.slice(10),
          recruitmentClosesAt: g.recruitmentClosesAt,
          topUpExpiresAt: g.topUpExpiresAt,
          seats: g.seats.map((s) => ({ ...s, seatVersion: 3 })),
          myOrders: [
            {
              orderId: invitation.orderId,
              orderVersion: 2,
              kind: 'seat' as const,
              currency: 'RUB' as const,
              paymentStatus: 'declined' as const,
              seats: [3 as const],
              amountMinor: receipt.amountMinor,
              documentIds: [],
            },
          ],
        }),
      read: () => Promise.resolve(receipt),
    },
    store.slot,
  );
  let noticeId = '';
  delivery.notices.subscribe((message) => {
    if (
      message &&
      typeof message === 'object' &&
      'noticeId' in message &&
      typeof message.noticeId === 'string' &&
      Object.keys(message).length === 1
    )
      noticeId = message.noticeId;
  });
  return {
    receipt,
    pin: () => store.pin(),
    dispose: delivery.dispose,
    loseAccess: () => {
      active = false;
    },
    revoke: delivery.revoke,
    publish: async () => (await delivery.publish(invitation)) && noticeId !== '',
    claim: () => delivery.notices.claim!(noticeId),
    resolve: () => delivery.notices.resolve(noticeId),
    id: () => noticeId,
  };
}

// A real Node sender with no mounted web preview. Wait for all other processes
// to validate the same notice before racing for its single opening.
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [job] = (await once(process, 'message')) as [{ pin: TestNoticePin; loseReply: boolean }];
  const worker = sender(job.pin);
  const ready = await worker.publish();
  const start = once(process, 'message');
  process.send?.(ready && worker.id() === job.pin.clock.noticeId);
  await start;
  const accepted = !!(ready && (await worker.claim()));
  if (accepted && job.loseReply) process.exit(0);
  process.send?.(accepted);
  worker.dispose();
  process.disconnect?.();
}
