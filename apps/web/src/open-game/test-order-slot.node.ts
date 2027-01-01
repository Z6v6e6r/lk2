// Node-only stand adapter. The test supervisor owns one private temporary
// directory per invitation and keeps its pin separately across sender restarts.
// Both files must live on a local filesystem with exclusive link and fsync.
// No repair, lease renewal, record data, or fallback to a different directory.
import { createHash } from 'node:crypto';
import {
  closeSync,
  constants,
  fchmodSync,
  fstatSync,
  fsyncSync,
  linkSync,
  lstatSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import type { TestNoticeClock, TestNoticeSlot } from './test-order-delivery.js';

export type TestNoticePin = Readonly<{
  root: string;
  directory: string;
  clock: TestNoticeClock;
  digest: string;
  identities: readonly string[];
}>;

function check(condition: unknown): asserts condition {
  if (!condition) throw Error('TEST_SLOT_UNAVAILABLE');
}

function syncDirectory(root: string) {
  const fd = openSync(root, 'r');
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

function identity(path: string | number, kind: 'root' | 'issued' | 'taken' = 'issued') {
  const stat =
    typeof path === 'string'
      ? lstatSync(path, { bigint: true })
      : fstatSync(path, { bigint: true });
  const owner = process.getuid?.();
  const mode = { root: 0o700n, issued: 0o600n, taken: 0o400n }[kind];
  check(owner !== undefined && stat.uid === BigInt(owner) && (stat.mode & 0o7777n) === mode);
  check(
    kind === 'root'
      ? typeof path === 'string' && stat.isDirectory() && realpathSync(path) === path
      : stat.isFile() && stat.size === 64n,
  );
  return [stat.dev, stat.ino, stat.birthtimeNs].join('/');
}

// Only the issuer receives the empty directory. Every other sender receives
// the original trusted pin via the test supervisor, never from a web message.
export function testOrderSlot(input: string | TestNoticePin) {
  const issuing = typeof input === 'string';
  const root = issuing ? realpathSync(input) : input.root;
  const directory = issuing ? identity(root, 'root') : input.directory;
  const verifyRoot = () => check(identity(root, 'root') === directory);
  const files = ['primary', 'witness'].map((name) => join(root, name));
  const original = issuing ? undefined : Object.freeze({ ...input.clock });
  let pin: TestNoticePin | undefined = issuing
    ? undefined
    : Object.freeze({
        ...input,
        clock: original!,
        identities: Object.freeze([...input.identities]),
      });
  let bound = false;

  function verify(claimed: boolean) {
    verifyRoot();
    check(bound && pin && pin.identities.length === files.length);
    for (const [index, path] of files.entries()) {
      const link = path + '.taken';
      const stat = lstatSync(path);
      check(
        identity(path, claimed ? 'taken' : 'issued') === pin.identities[index] &&
          stat.nlink === (claimed ? 2 : 1) &&
          readFileSync(path, 'utf8') === pin.digest &&
          !lstatSync(path + '.revoked', { throwIfNoEntry: false }) &&
          (claimed
            ? identity(link, 'taken') === pin.identities[index]
            : !lstatSync(link, { throwIfNoEntry: false })),
      );
    }
  }

  // Keep the terminal state on each pinned inode as well as in directory
  // entries. Revocation is valid both before and after the other sender wins.
  function seal(index: number, state: 'taken' | 'revoked') {
    verifyRoot();
    check(pin);
    const fd = openSync(
      files[index]!,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    try {
      const current =
        state === 'revoked' && (fstatSync(fd).mode & 0o7777) === 0o400 ? 'taken' : 'issued';
      check(identity(fd, current) === pin.identities[index]);
      fchmodSync(fd, state === 'taken' ? 0o400 : 0o000);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  }

  const slot: TestNoticeSlot = Object.freeze({
    ...(original ? { original } : {}),
    bind(clock: TestNoticeClock, proof: string) {
      verifyRoot();
      check(!bound);
      const digest = createHash('sha256').update(proof).digest('hex');
      if (issuing) {
        check(readdirSync(root).length === 0);
        for (const path of files) {
          verifyRoot();
          writeFileSync(path, digest, { flag: 'wx', mode: 0o600, flush: true });
        }
        syncDirectory(root);
        pin = Object.freeze({
          root,
          directory,
          clock: Object.freeze({ ...clock }),
          digest,
          identities: Object.freeze(files.map((path) => identity(path))),
        });
      }
      check(pin && pin.digest === digest);
      bound = true;
      verify(false);
    },
    verify,
    take() {
      verify(false);
      check(pin);
      for (const [index, path] of files.entries()) {
        // Exclusive link, no overwrite. A crash between the two leaves a pair
        // that neither a reader nor a fresh claimant will accept.
        verifyRoot();
        linkSync(path, path + '.taken');
        syncDirectory(root);
        seal(index, 'taken');
      }
      verify(true);
    },
    revoke() {
      check(bound);
      // Even if a slot file is missing, persist the denial independently.
      let complete = true;
      for (const [index, path] of files.entries()) {
        try {
          verifyRoot();
          writeFileSync(path + '.revoked', '1', { flag: 'wx', mode: 0o600, flush: true });
          syncDirectory(root);
        } catch {
          complete = false;
        }
        try {
          seal(index, 'revoked');
        } catch {
          complete = false;
        }
      }
      check(complete);
    },
  });
  return {
    slot,
    pin() {
      check(bound && pin);
      return pin;
    },
  };
}
