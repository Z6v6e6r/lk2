import { isIP } from 'node:net';
import { randomBytes, randomUUID } from 'node:crypto';
import fastify from 'fastify';
import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import { z } from 'zod';
import {
  storefrontOrder,
  storefrontStatus,
} from '../../packages/gift-certificates/src/storefront.js';

import { hash, site, type Shop, type Sale } from './checkout.js';

const buyerCookie = '__Host-gift-buyer';
const prefix = '/giftcard/api/v1';
const command = z.strictObject({ orderId: z.uuidv4(), order: storefrontOrder });
export async function storefrontServer(rt: Shop) {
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
  });
  app.setErrorHandler((error, req, reply) => {
    const code = (error as { statusCode?: number }).statusCode;
    if (code === 429) return reply.code(429).send({ code: 'LIMIT' });
    console.warn('GIFT_REQUEST_UNRESOLVED', req.id);
    return reply.code(503).send({ code: 'UNAVAILABLE' });
  });
  app.get(prefix + '/catalog', async (req, reply) => {
    if (!rt.allowed()) return reply.code(503).send();
    if (!/^[A-Za-z0-9_-]{43}$/.test(req.cookies[buyerCookie] ?? ''))
      reply.setCookie(buyerCookie, randomBytes(32).toString('base64url'), {
        httpOnly: true,
        secure: true,
        path: '/',
        sameSite: 'lax',
        maxAge: 86400,
      });
    return rt.catalog;
  });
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
      const { catalog } = rt;
      const amount =
        order.customAmountMinor ??
        catalog.denominations.find((d) => d.id === order.denominationId)?.amountMinor;
      if (
        !amount ||
        order.catalogId !== catalog.id ||
        !catalog.designs.some((d) => d.id === order.designId) ||
        JSON.stringify(order.documents) !== JSON.stringify(catalog.documents)
      )
        return reply.code(422).send({ code: 'NOT_CREATED' });
      const owner = hash(session);
      const row: Sale = { id, owner, order, amount, operation: operation.data };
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
          const row = await rt.status(id.data, owner);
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
