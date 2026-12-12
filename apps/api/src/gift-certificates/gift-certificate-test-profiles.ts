import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, openSync, readFileSync } from 'node:fs';

import { z } from 'zod';

const common = {
  id: z.string().uuid(),
  revision: z.number().int().positive(),
  environment: z.literal('test'),
  inn: z.string().regex(/^(?:\d{10}|\d{12})$/),
  seller: z.string().trim().min(1).max(200),
  bankPassword: z.string().min(1).max(1024),
};
const bankAccount = { account: z.string().min(1).max(120), cashboxAccount: z.string().max(120) };
const terminalAccount = {
  account: z.string().regex(/^[A-Za-z0-9_-]{1,60}DEMO$/),
  cashboxAccount: z.string().min(1).max(120),
};

const profile = z.union([
  z
    .object({ ...common, ...bankAccount, bank: z.literal('alfa'), route: z.literal('bank') })
    .strict(),
  z
    .object({
      ...common,
      ...bankAccount,
      cashboxAccount: z.string().min(1).max(120),
      bank: z.literal('alfa'),
      route: z.literal('direct'),
      cashboxSecret: z.string().min(1).max(1024),
    })
    .strict(),
  z
    .object({ ...common, ...terminalAccount, bank: z.literal('tbank'), route: z.literal('bank') })
    .strict(),
  z
    .object({
      ...common,
      ...terminalAccount,
      bank: z.literal('tbank'),
      route: z.literal('direct'),
      clientCertificate: z.string().min(1).max(16384),
      clientKey: z.string().min(1).max(16384),
      signingKey: z.string().min(1).max(16384),
    })
    .strict(),
]);

export type GiftTestProfile = z.infer<typeof profile>;

/** The random export ID makes each export a distinct snapshot. The digest also binds its exact contents. */
export function giftTestProfileReference(profile: GiftTestProfile): string {
  return createHash('sha256').update(JSON.stringify(profile)).digest('hex');
}

export function readGiftTestProfiles(path: string): GiftTestProfile[] {
  try {
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const file = fstatSync(fd);
      if (
        !file.isFile() ||
        (file.mode & 0o077) !== 0 ||
        file.uid !== process.getuid?.() ||
        file.size < 1 ||
        file.size > 64 * 1024
      )
        throw new Error();
      const bundle = z
        .object({ version: z.literal(1), profiles: z.array(profile).min(1).max(2) })
        .strict()
        .parse(JSON.parse(readFileSync(fd, 'utf8')));
      if (
        new Set(bundle.profiles.map((entry) => entry.bank)).size !== bundle.profiles.length ||
        new Set(bundle.profiles.map((entry) => entry.id)).size !== bundle.profiles.length
      )
        throw new Error();
      return bundle.profiles;
    } finally {
      closeSync(fd);
    }
  } catch {
    // Zod and JSON errors can contain credential material. Keep them out of startup logs.
    throw new Error('Invalid private CUP gift certificate test profile file');
  }
}
