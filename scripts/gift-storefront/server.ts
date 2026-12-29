import { isIP } from 'node:net';
import { createHmac, timingSafeEqual, randomBytes, randomUUID } from 'node:crypto';
import fastify, { type FastifyRequest } from 'fastify';
import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import { z } from 'zod';
import {
  controlDenomination,
  previewMediaType,
  storefrontCustomAmountMinimumMinor,
  storefrontOrder,
  storefrontStatus,
} from '../../packages/gift-certificates/src/storefront.js';

import { hash, site, type Shop, type Sale } from './checkout.js';

const buyerCookie = '__Host-gift-buyer';
const prefix = '/giftcard/api/v1';
const opening = z.strictObject({ catalogId: z.uuid(), designId: z.uuid() });
const openingHash = (session: string, id: string) => hash('gift06/open/' + session + '/' + id);
const command = z.strictObject({
  orderId: z.uuidv4(),
  order: storefrontOrder,
  openingId: z.uuidv4().optional(),
});
// The local CUP authorizer signs only after a fresh owner and role check.
// The storefront never receives an administrator cookie.
type Gate = { key: Buffer; ownerSha: string };
function verified({ key, ownerSha }: Gate, req: FastifyRequest) {
  const grant = req.headers['x-gift-grant'];
  const operation = req.method === 'POST' ? req.headers['idempotency-key'] : '';
  if (typeof operation !== 'string') return false;
  const buyer = req.cookies[buyerCookie] ?? '';

  if (typeof grant !== 'string' || !/^\d{13}\.[a-f0-9]{64}$/.test(grant)) return false;
  const at = grant.slice(0, 13);
  if (Math.abs(Date.now() - Number(at)) > 10000) return false;
  return timingSafeEqual(
    createHmac('sha256', key)
      .update([at, ownerSha, req.method, req.url, operation, buyer].join('\n'))
      .digest(),
    Buffer.from(grant.slice(14), 'hex'),
  );
}
export async function storefrontServer(rt: Shop, gatewayKey?: Gate) {
  if (
    !gatewayKey &&
    rt.catalog.denominations.some(
      (d) =>
        d.amountMinor < storefrontCustomAmountMinimumMinor &&
        !(rt.publicHundred && d.amountMinor === controlDenomination),
    )
  )
    throw Error('OWNER_GATE_REQUIRED');
  // Unix socket only. The edge must overwrite X-Real-IP with the client IP.
  const app = fastify({
    logger: false,

    bodyLimit: 8192,
    genReqId: () => randomUUID(),
  });
  await app.register(cookie);
  await app.register(rateLimit, {
    max: 120,
    timeWindow: '1 minute',
    keyGenerator: (req) => {
      const ip = req.headers['x-real-ip'];
      return typeof ip === 'string' && isIP(ip) ? ip : 'unresolved';
    },
  });
  app.addHook('onRequest', async (req, reply) => {
    reply
      .header('Cache-Control', 'private, no-store')
      .header('X-Content-Type-Options', 'nosniff')
      .header('X-Correlation-ID', req.id)
      .header('Referrer-Policy', 'no-referrer');
    if (gatewayKey && !verified(gatewayKey, req)) return reply.code(403).send();
  });
  app.setErrorHandler((error, req, reply) => {
    const code = (error as { statusCode?: number }).statusCode;
    if (code === 429) return reply.code(429).send({ code: 'LIMIT' });
    console.warn('GIFT_REQUEST_UNRESOLVED', req.id);
    return reply.code(503).send({ code: 'UNAVAILABLE' });
  });
  function activeCatalog() {
    const value = rt.published ? rt.published() : rt.catalog;
    if (
      !gatewayKey &&
      !rt.published &&
      !rt.publicHundred &&
      value?.denominations.some((d) => d.amountMinor < storefrontCustomAmountMinimumMinor)
    )
      return;
    return value;
  }
  if (rt.artwork)
    app.get<{ Params: { id: string } }>('/giftcard/artwork/:id', async (req, reply) => {
      if (!rt.allowed() || !z.uuid().safeParse(req.params.id).success)
        return reply.code(404).send();
      const bytes = rt.artwork?.(req.params.id);
      return bytes ? reply.type('image/webp').send(bytes) : reply.code(404).send();
    });
  app.get(prefix + '/catalog', async (req, reply) => {
    const catalog = activeCatalog();
    if (!rt.allowed() || !catalog) return reply.code(503).send();
    if (!/^[A-Za-z0-9_-]{43}$/.test(req.cookies[buyerCookie] ?? ''))
      reply.setCookie(buyerCookie, randomBytes(32).toString('base64url'), {
        httpOnly: true,
        secure: true,
        path: '/',
        sameSite: 'lax',
        maxAge: 86400,
      });
    return catalog;
  });
  // The edge already permits POST /catalog. GET is also used by CUP and must never count.
  app.post(
    prefix + '/catalog',
    { config: { rateLimit: { max: 24, timeWindow: '1 minute' } } },
    async (req, reply) => {
      const session = req.cookies[buyerCookie];
      const input = opening.safeParse(req.body);
      const id = z.uuidv4().safeParse(req.headers['idempotency-key']);
      if (
        gatewayKey ||
        !rt.opened ||
        !rt.allowed() ||
        req.headers.origin !== new URL(site).origin ||
        !session ||
        !/^[A-Za-z0-9_-]{43}$/.test(session) ||
        !id.success ||
        !input.success
      )
        return reply.code(422).send();
      const catalog = activeCatalog();
      const design = catalog?.designs.find((d) => d.id === input.data.designId);
      if (!design || catalog?.id !== input.data.catalogId) return reply.code(422).send();
      await rt.opened(openingHash(session, id.data), design);
      return reply.code(204).send();
    },
  );
  app.post(
    prefix + '/orders',
    { config: { rateLimit: { max: 6, timeWindow: '1 minute' } } },
    async (req, reply) => {
      const session = req.cookies[buyerCookie];
      const parsed = command.safeParse(req.body);
      const operation = z.uuidv4().safeParse(req.headers['idempotency-key']);
      if (
        !rt.allowed() ||
        req.headers.origin !== new URL(site).origin ||
        !session ||
        !/^[A-Za-z0-9_-]{43}$/.test(session) ||
        !parsed.success ||
        !operation.success
      )
        return reply.code(422).send({ code: 'NOT_CREATED' });
      const { orderId: id, order } = parsed.data;
      const catalog = activeCatalog();
      if (!catalog) return reply.code(422).send({ code: 'NOT_CREATED' });
      const amount =
        order.customAmountMinor ??
        catalog.denominations.find((d) => d.id === order.denominationId)?.amountMinor;
      if (
        !amount ||
        order.catalogId !== catalog.id ||
        !catalog.designs.some((d) => d.id === order.designId) ||
        JSON.stringify(order.documents) !== JSON.stringify(catalog.documents) ||
        (rt.published && !rt.artwork?.(order.designId, catalog.id))
      )
        return reply.code(422).send({ code: 'NOT_CREATED' });
      const owner = hash(session);
      const row: Sale = {
        id,
        owner,
        order,
        amount,
        operation: operation.data,
        ...(parsed.data.openingId
          ? { openingHash: openingHash(session, parsed.data.openingId) }
          : {}),
      };
      reply.setCookie(buyerCookie, session, {
        httpOnly: true,
        secure: true,
        path: '/',
        sameSite: 'lax',
        maxAge: 86400,
      });
      await rt.start(row);
      const current = await rt.status(id, owner);
      if (!current || current.amountMinor !== amount) return reply.code(409).send();
      return storefrontStatus.parse(current);
    },
  );
  for (const pdf of [false, true]) {
    app.get<{ Params: { id: string } }>(
      prefix + '/orders/:id' + (pdf ? '/pdf' : ''),
      async (req, reply) => {
        const session = req.cookies[buyerCookie];
        const id = z.uuidv4().safeParse(req.params.id);
        if (!id.success || !session || !/^[A-Za-z0-9_-]{43}$/.test(session))
          return reply.code(404).send();
        const owner = hash(session);
        if (!pdf) {
          const preview = req.headers.accept === previewMediaType;
          const row = await rt.status(id.data, owner, preview);
          if (preview) reply.type(previewMediaType);
          return row ? storefrontStatus.parse(row) : reply.code(404).send();
        }
        const bytes = await rt.download(id.data, owner);
        if (!bytes) return reply.code(404).send();
        return reply
          .type('application/pdf')
          .header('Content-Disposition', 'attachment; filename="PadlHub.pdf"')
          .send(bytes);
      },
    );
  }
  return app;
}
