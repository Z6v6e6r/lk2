import { createServer } from 'node:http';
import type { salesLookup } from './gift-sales-lookup.js';
import type { Pool } from 'pg';
import { z } from 'zod';

import type {
  createLegacyGiftCertificateSource,
  VerificationQuery,
} from '../apps/api/src/admin/gift-certificate-legacy-source.js';
import {
  giftCodeDigest,
  salesDigest,
  normalizeGiftPhone,
} from '../packages/gift-certificates/src/verification.js';

const row = z.strictObject({
  certificate: z.string().uuid(),
  amount: z.number().int().positive(),
  issued: z.date(),
  paid: z.boolean(),
  refunded: z.number().int().nonnegative(),
  held: z.boolean(),
});
const query = z.union([
  z.strictObject({
    code: z
      .string()
      .trim()
      .regex(/^[A-Za-z0-9][A-Za-z0-9*_.!@#$%^&()-]{4,39}$/)
      .transform((v) => v.toUpperCase()),
  }),
  z.strictObject({ phone: z.string().max(32).transform(normalizeGiftPhone).pipe(z.string()) }),
]);
const payload = z.strictObject({ actorRef: z.string().regex(/^[a-f0-9]{64}$/), query });

export function pilotPhoneLookup(tenant: string, key: Buffer, index: unknown) {
  const hex = z.string().regex(/^[a-f0-9]{64}$/);
  const { stored, match, proof } = z
    .strictObject({ stored: hex, match: hex, proof: hex })
    .parse(index);
  if (salesDigest(key, JSON.stringify([tenant, stored, match])) !== proof)
    throw new Error('INVALID_PHONE_INDEX');
  return (phone: string) =>
    salesDigest(key, phone) === match ? stored : salesDigest(key, 'miss:' + phone);
}

export function verifier(options: {
  tenant: string;
  pool: Pick<Pool, 'query'>;
  phoneDigest?: (phone: string) => string;
  sales?: ReturnType<typeof salesLookup>;
  legacy?: Pick<
    ReturnType<typeof createLegacyGiftCertificateSource>,
    'verify' | 'shortNamespaceFree'
  >;
}) {
  // A positive preflight is reusable only while the legacy producer reserves this prefix.
  let reservedUntil = 0;
  let checking: Promise<void> | undefined;
  async function checkNamespace() {
    if ((await options.legacy?.shortNamespaceFree(options.tenant)) !== true)
      throw new Error('CODE_NAMESPACE_UNVERIFIED');
    reservedUntil = Date.now() + 60_000;
  }
  return async (actor: string, input: VerificationQuery) => {
    const code = 'code' in input ? input.code : null;
    const short = code && /^PHUL02-[A-Z0-9]{6}$/.test(code);
    if (code?.startsWith('PHUL02-') && !short) throw new Error('INVALID_SHORT_CODE');
    const long = code && /^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{20}$/.test(code);
    const certificates = [];
    if ((short || !code) && !options.sales) throw new Error('SALES_UNAVAILABLE');
    if (short && Date.now() >= reservedUntil) {
      checking ??= checkNamespace().finally(() => {
        checking = undefined;
      });
      await checking;
    }
    if (options.sales && (short || !code)) {
      certificates.push(...(await options.sales(options.tenant, input)));
    }
    if (!code || long) {
      const digest =
        'code' in input ? giftCodeDigest(input.code) : options.phoneDigest?.(input.phone);
      if (!digest) throw new Error('PHONE_UNAVAILABLE');
      const result = await options.pool.query(
        'select * from cup_verification.lookup($1,$2,$3,$4)',
        [options.tenant, actor, code ? 'code' : 'phone', digest],
      );
      for (const value of result.rows) {
        const r = row.parse(value);
        if (r.refunded > r.amount) throw new Error('INCONSISTENT');
        certificates.push({
          source: 'GIFT106',
          certificateNumber: r.certificate,
          amountMinor: r.amount,
          currency: 'RUB',
          issuedAt: r.issued.toISOString(),
          paymentStatus: r.paid ? 'PAID' : 'UNKNOWN',
          activationStatus: 'UNKNOWN',
          bindingStatus: 'UNKNOWN',
          status: 'UNKNOWN',
          refundStatus:
            r.refunded === r.amount
              ? 'REFUNDED'
              : r.refunded
                ? 'PARTIAL'
                : r.held
                  ? 'HOLD'
                  : 'NONE',
        });
      }
    }
    // Existing pilot codes can also resemble historical numbers. On a miss try Bitrix.
    if (!short && (!code || !certificates.length)) {
      const historical = await options.legacy?.verify(options.tenant, input);
      if (!historical) throw new Error('REGISTRY_UNAVAILABLE');
      certificates.push(...historical);
    }
    if (certificates.length > 10) throw new Error('AMBIGUOUS');
    return { certificates };
  };
}

export function verificationServer(lookup: ReturnType<typeof verifier>) {
  let active = 0;
  const server = createServer(
    { requestTimeout: 3000, headersTimeout: 3000, maxHeaderSize: 2048 },
    (req, res) => {
      res.setHeader('Cache-Control', 'private, no-store');
      if (
        req.url !== '/lookup' ||
        req.method !== 'POST' ||
        req.headers['content-type'] !== 'application/json'
      ) {
        res.writeHead(404).end();
        return;
      }
      if (active >= 4) {
        res.writeHead(429).end();
        return;
      }
      active++;
      async function run() {
        const chunks: Buffer[] = [];
        let size = 0;
        for await (const part of req.iterator({ destroyOnReturn: false })) {
          const chunk = part as Buffer;
          size += chunk.length;
          if (size > 1536) {
            res.writeHead(413).end();
            return;
          }
          chunks.push(chunk);
        }
        const parsed = payload.safeParse(JSON.parse(Buffer.concat(chunks).toString('utf8')));
        if (!parsed.success) {
          res.writeHead(400).end();
          return;
        }
        const data = await lookup(parsed.data.actorRef, parsed.data.query);
        res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(data));
      }
      void run()
        .catch(() => res.writeHead(503).end())
        .finally(() => {
          active--;
        });
    },
  );
  return server;
}
