import { fork } from 'node:child_process';
import { once } from 'node:events';
import {
  copyFileSync,
  chmodSync,
  mkdirSync,
  realpathSync,
  renameSync,
  linkSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { id } from './examples.js';
import { sender } from './test-order-sender.fixture.js';
import type { TestNoticePin } from './test-order-slot.node.js';

const cleanup: Array<() => void> = [];
afterEach(() => {
  vi.restoreAllMocks();
  while (cleanup.length) cleanup.pop()!();
});

function directory() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'test-invitation-')));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

function attach(...args: Parameters<typeof sender>) {
  const x = sender(...args);
  cleanup.push(x.dispose);
  return x;
}

async function issued() {
  const x = attach(directory());
  expect(await x.publish()).toBe(true);
  return { x, pin: x.pin() };
}

async function workers(pin: TestNoticePin, count: number, loseReply = false) {
  const children = Array.from({ length: count }, () =>
    fork(new URL('./test-order-sender.fixture.ts', import.meta.url), [], {
      execArgv: ['--max-old-space-size=96', '--import', 'tsx'],
      env: { TSX_DISABLE_CACHE: '1' },
      timeout: 10000,
    }),
  );
  try {
    const exits = children.map((child) => once(child, 'exit'));
    const ready = await Promise.all(
      children.map(async (child, i) => {
        const result = Promise.race([once(child, 'message'), exits[i]!]);
        child.send({ pin, loseReply });
        const value: unknown = (await result)[0];
        expect(typeof value).toBe('boolean');
        return Boolean(value);
      }),
    );
    const replies: unknown[] = [];
    for (const child of children) {
      child.on('message', (answer) => replies.push(answer));
      child.send('start');
    }
    for (const code of await Promise.all(exits)) expect(code).toEqual([0, null]);
    return { ready, replies };
  } finally {
    for (const child of children) if (child.exitCode === null) child.kill();
  }
}

it('opens once across two concurrent Node processes and refuses a restarted sender', async () => {
  const { x, pin } = await issued();
  x.dispose();
  const outcome = await workers(pin, 2);
  expect(outcome.ready).toEqual([true, true]);
  expect(outcome.replies.sort()).toEqual([false, true]);
  expect(await workers(pin, 1)).toEqual({ ready: [false], replies: [false] });
}, 20000);

it('does not open again after a process exits between durable claim and reply', async () => {
  const { x, pin } = await issued();
  x.dispose();
  expect(await workers(pin, 1, true)).toEqual({ ready: [true], replies: [] });
  expect(await workers(pin, 1)).toEqual({ ready: [false], replies: [false] });
}, 20000);

it('keeps the original deadline, reference and read checks across a restart', async () => {
  const { x, pin } = await issued();
  const before = await x.resolve();
  x.dispose();
  vi.spyOn(Date, 'now').mockReturnValue(Date.parse(pin.clock.expiresAt) - 1000);
  const resumed = attach(pin);
  expect(await resumed.publish()).toBe(true);
  expect(await resumed.claim()).toEqual(before);
  expect(await resumed.resolve()).toEqual(before);
  expect(await resumed.claim()).toBeNull();
  vi.mocked(Date.now).mockReturnValue(Date.parse(pin.clock.expiresAt));
  expect(await resumed.resolve()).toBeNull();
  expect(await attach(pin).publish()).toBe(false);
});

it.each([
  'tenantId',
  'userId',
  'grantId',
  'stationId',
  'gameId',
  'day',
  'receipt',
  'operation',
  'amount',
  'orderId',
  'applicationId',
  'clock',
] as const)('rejects a forked %s without consuming the actual notice', async (fault) => {
  const { x, pin } = await issued();
  const source = fault === 'clock' ? { ...pin, clock: { ...pin.clock, noticeId: id(15) } } : pin;
  const y = attach(
    source,
    fault === 'day' ? { day: '2030-01-17' } : fault.endsWith('Id') ? { [fault]: id(81) } : {},
  );
  if (fault === 'receipt') y.receipt.receiptId = id(86);
  if (fault === 'operation') y.receipt.operationKey = id(87);
  if (fault === 'amount') y.receipt.amountMinor++;
  expect(await y.publish()).toBe(false);
  expect(await y.claim()).toBeNull();
  expect((await x.claim())?.noticeId).toBe(x.id());
});

it('invalidates attached and restarted senders after access is revoked', async () => {
  const { x, pin } = await issued();
  const y = attach(pin);
  expect(await y.publish()).toBe(true);
  expect(x.revoke()).toBe(true);
  x.dispose();
  expect(await y.claim()).toBeNull();
  expect(await attach(pin).publish()).toBe(false);
});

it.each(['primary', 'witness'] as const)(
  'fails closed on a partial claim or rollback of %s',
  async (part) => {
    const { x, pin } = await issued();
    const path = join(pin.root, part);
    const y = attach(pin);
    expect(await y.publish()).toBe(true);
    expect(await x.claim()).not.toBeNull();
    unlinkSync(path + '.taken');
    expect(await x.resolve()).toBeNull();
    expect(await y.claim()).toBeNull();
    expect(await attach(pin).publish()).toBe(false);
    expect(await attach(pin.root).publish()).toBe(false);
  },
);

it.each(['half', 'missing', 'content', 'copy', 'split'] as const)(
  'refuses %s storage without creating or replacing a slot on restart',
  async (fault) => {
    const { x, pin } = await issued();
    const a = join(pin.root, 'primary'),
      b = join(pin.root, 'witness');
    let original = pin;
    if (fault === 'half') linkSync(a, a + '.taken');
    if (fault === 'missing') unlinkSync(b);
    if (fault === 'content') writeFileSync(a, '0'.repeat(64));
    if (fault === 'copy') {
      const root = directory();
      for (const key of ['primary', 'witness']) copyFileSync(join(pin.root, key), join(root, key));
      original = { ...pin, root };
    }
    if (fault === 'split') {
      const other = await issued();
      copyFileSync(join(other.pin.root, 'witness'), b);
    }
    expect(await attach(original).publish()).toBe(false);
    if (fault === 'copy') expect(await x.claim()).not.toBeNull();
    else expect(await x.claim()).toBeNull();
    if (fault === 'missing') expect(() => readFileSync(b)).toThrow();
  },
);

it.each(['primary', 'witness'] as const)(
  'persists revocation despite a blocked %s marker',
  async (name) => {
    const { x, pin } = await issued();
    const peer = attach(pin);
    expect(await peer.publish()).toBe(true);
    const blocked = join(pin.root, name + '.revoked');
    mkdirSync(blocked);
    expect(x.revoke()).toBe(false);
    x.dispose();
    rmSync(blocked, { recursive: true });
    expect(await peer.claim()).toBeNull();
    expect(await attach(pin).publish()).toBe(false);
  },
);

it.each(['privacy', 'replaced'] as const)(
  'rechecks directory after subscription on %s',
  async (fault) => {
    const { x, pin } = await issued();
    const y = attach(pin);
    if (fault === 'privacy') chmodSync(pin.root, 0o755);
    else {
      // Move the original files unchanged into a new directory at the same path.
      const holding = directory();
      const old = join(holding, 'previous');
      renameSync(pin.root, old);
      mkdirSync(pin.root, { mode: 0o700 });
      for (const name of ['primary', 'witness']) renameSync(join(old, name), join(pin.root, name));
    }
    expect(await y.publish()).toBe(false);
    expect(await x.claim()).toBeNull();
    expect(() => readFileSync(join(pin.root, 'primary.taken'))).toThrow();
  },
);

it('propagates loss of access observed on a normal read', async () => {
  const { x, pin } = await issued();
  x.loseAccess();
  expect(await x.resolve()).toBeNull();
  expect(await attach(pin).publish()).toBe(false);
});

it.each(['disconnected', 'lost race'] as const)(
  'revokes an already visible order from a %s sender',
  async (fault) => {
    const { x, pin } = await issued();
    const y = attach(pin);
    expect(await y.publish()).toBe(true);
    expect(await y.claim()).not.toBeNull();
    if (fault === 'disconnected') x.dispose();
    else expect(await x.claim()).toBeNull();
    expect(x.revoke()).toBe(true);
    expect(await y.resolve()).toBeNull();
  },
);

it('does not reissue when both claim links are lost but the original files remain', async () => {
  const { x, pin } = await issued();
  const peer = attach(pin);
  expect(await peer.publish()).toBe(true);
  expect(await x.claim()).not.toBeNull();
  for (const key of ['primary', 'witness']) unlinkSync(join(pin.root, key + '.taken'));
  expect(await x.resolve()).toBeNull();
  expect(await peer.claim()).toBeNull();
  expect(await attach(pin).publish()).toBe(false);
});

it.each(['before opening', 'after losing the race'] as const)(
  'keeps revocation %s even if both revocation markers disappear',
  async (phase) => {
    const { x, pin } = await issued();
    const peer = attach(pin);
    expect(await peer.publish()).toBe(true);
    if (phase === 'after losing the race') {
      expect(await peer.claim()).not.toBeNull();
      expect(await x.claim()).toBeNull();
    }
    expect(x.revoke()).toBe(true);
    x.dispose();
    for (const key of ['primary', 'witness']) unlinkSync(join(pin.root, key + '.revoked'));
    if (phase === 'before opening') expect(await peer.claim()).toBeNull();
    else expect(await peer.resolve()).toBeNull();
    expect(await attach(pin).publish()).toBe(false);
  },
);
