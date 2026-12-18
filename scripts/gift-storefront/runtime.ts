import { compatibleRoutes, previousRoute, bankReturn, fiscalRoute } from '../gift04/route.js';
import { createHash, createHmac } from 'node:crypto';
import { chmodSync, readFileSync, statSync } from 'node:fs';
import { request } from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';
import { Pool } from 'pg';
import sharp from 'sharp';
import nodemailer from 'nodemailer';
import { z } from 'zod';
import { storefrontCatalog } from '../../packages/gift-certificates/src/storefront.js';
import { renderGiftCertificatePdf } from '../../apps/worker/src/gift-certificate-pdf.js';
import { storefront, type Integration } from './journal.js';
import { declineCode, type DeclineRequest } from '../gift04/decline.js';
import { privateRegistry } from './private.js';
import { storefrontServer } from './server.js';
import { hash } from './checkout.js';

import { directory, publications, imageBytes, activeSale } from './catalog.js';
const root = '/run/credentials/padlhub-gift06.service';
function credential(name: string): unknown {
  return JSON.parse(readFileSync(root + '/' + name, 'utf8')) as unknown;
}
const hex = z.string().regex(/^[a-f0-9]{64}$/);
const profile = z
  .object({
    tenantId: z.uuid(),
    shop: z.object({
      site: z.string().regex(/^[0-9]{1,32}$/),
      publicIdSha: hex,
      device: z.string(),
      fn: z.string(),
      reg: z.string(),
      registeredPlaceSha: hex,
      profile: z.strictObject({ innSha: hex }),
    }),
    returnUrl: z.literal(bankReturn),
    encryptionKey: hex,
    lookupKey: hex,
    route: fiscalRoute.refine((r) => r.merchant === 'ffc'),
    previousRoute,
  })
  .refine(compatibleRoutes);
const release = z.strictObject({
  catalog: storefrontCatalog,
  artwork: z.array(
    z.strictObject({
      id: z.uuid(),
      sha: hex,
      x: z.number().min(0).max(85),
      y: z.number().min(0).max(93),
    }),
  ),
  validityStart: z.enum(['ISSUE', 'ACTIVATION']),
  validityDays: z.number().int().positive(),
  activationDeadlineDays: z.number().int().positive().nullable(),
  checkoutKey: hex,
});

export function signedRequest(command: unknown, key: Buffer) {
  const at = String(Date.now());
  const body = JSON.stringify(command);
  return {
    body,
    headers: {
      'Content-Type': 'application/json',
      'X-Gift-Time': at,
      'X-Gift-Signature': createHmac('sha256', key)
        .update(at + '.')
        .update(body)
        .digest('base64'),
    },
  };
}
export function requestDecline(
  input: DeclineRequest,
  key: Buffer,
  socketPath = '/run/padlhub-gift04/orders.sock',
) {
  const { headers, body } = signedRequest(input, key);
  return new Promise<number | null>((resolve, reject) => {
    const req = request(
      {
        socketPath,
        path: '/decline',
        method: 'POST',
        headers,
        agent: false,
        signal: AbortSignal.timeout(3000),
      },
      (res) => {
        let raw = '';
        res.setEncoding('utf8');
        res.on('error', reject);
        res.on('data', (chunk: string) => {
          raw += chunk;
          if (raw.length > 512) res.destroy(Error('DECLINE_SIZE'));
        });
        res.on('end', () => {
          if (!res.complete || res.statusCode !== 200) return resolve(null);
          try {
            const reply = z
              .strictObject({
                orderId: z.literal(input.orderId),
                bankId: z.literal(input.bankId),
                code: declineCode.nullable(),
              })
              .parse(JSON.parse(raw));
            resolve(reply.code);
          } catch {
            resolve(null);
          }
        });
      },
    );
    req.on('error', reject);
    req.end(body);
  });
}

export function registerOrder(command: unknown, key: Buffer) {
  const { headers, body } = signedRequest(command, key);
  return new Promise<null>((resolve, reject) => {
    const req = request(
      {
        socketPath: '/run/padlhub-gift04/orders.sock',
        path: '/orders',
        method: 'POST',
        headers,
        agent: false,
        signal: AbortSignal.timeout(12500),
      },
      (res) => {
        res.on('error', reject);
        res.resume();
        res.on('end', () => {
          if (!res.complete || ![200, 202].includes(res.statusCode ?? 0))
            reject(Error('GIFT04_UNKNOWN'));
          else resolve(null);
        });
      },
    );
    req.on('error', reject);
    req.end(body);
  });
}

export async function makeRenderer(input: unknown, read: (id: string) => Buffer) {
  const cfg = release.parse(input);
  const pictures = new Map<string, Buffer>();
  for (const d of cfg.catalog.designs) {
    const art = cfg.artwork.find((a) => a.id === d.id);
    const bytes = read(d.id);
    if (!art || createHash('sha256').update(bytes).digest('hex') !== art.sha)
      throw Error('ARTWORK');
    pictures.set(d.id, await sharp(bytes, { limitInputPixels: 5000000 }).png().toBuffer());
  }
  const render: Integration['render'] = async (sale, certificate, code) => {
    const id = sale.order.designId;
    const d = cfg.catalog.designs.find((d) => d.id === id);
    const art = cfg.artwork.find((a) => a.id === id);
    const image = pictures.get(id);
    if (!d || !art || !image || sale.order.catalogId !== cfg.catalog.id)
      throw Error('CATALOG_CHANGED');
    const overlay: string[] = [];
    const pdf = await renderGiftCertificatePdf(
      {
        certificateNumber: certificate,
        activationCode: code,
        recipientName: sale.order.recipientName,
        recipientMessage: sale.order.message || null,
        designTitle: d.title,
        amountMinor: sale.amount,
        codeXPercent: art.x,
        codeYPercent: art.y,
        amountXPercent: d.amountXPercent,
        amountYPercent: d.amountYPercent,
        validityStart: cfg.validityStart,
        validityDays: cfg.validityDays,
        activationDeadlineDays: cfg.activationDeadlineDays,
        designImagePng: image,
      },
      overlay,
    );
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1684" height="1084" viewBox="0 0 842 542" fill="white">${overlay.join('')}</svg>`;
    const picture = await sharp(image)
      .resize(1684, 1084, { fit: 'cover' })
      .flatten({ background: '#b9bfd2' })
      .composite([{ input: Buffer.from(svg) }])
      .jpeg({ quality: 92 })
      .toBuffer();
    return { pdf, picture };
  };
  return render;
}

export function message(
  from: string,
  id: string,
  buyer: string,
  pdf: Buffer,
  greeting: string,
  code: string,
  picture: Buffer,
  sixMonths: boolean,
) {
  const text = [
    '💫Самый лучший подарок уже здесь, код сертификата: ' + code,
    'Не забудьте вместе с сертификатом прислать инструкцию, как им воспользоваться:',
    'Чтобы активировать сертификат, позвоните по номеру +7 (499) 110-77-35 для активации через сотрудника или напишите полученный код в наш чат-бот https://max.ru/id7722810381_bot. Также можно задать вопрос в чате в личном кабинете https://padlhub.ru/lk',
    'В боте можно выбрать локацию и услугу. Для помощи к чату подключается специалист.',
    'Сертификатом можно оплатить игру на корте, персональные и групповые тренировки, участие в турнирах и играх полностью или частично с доплатой.',
    'Срок действия сертификата — ' + (sixMonths ? '6 месяцев' : '365 дней') + ' с даты выпуска.',
    ...(greeting ? ['Поздравление\n' + greeting] : []),
  ].join('\n\n');
  const cid = 'gift-' + id + '@padlhub.ru';
  const safe = text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('\n', '<br>');
  const html =
    '<div lang="ru" style="max-width:640px;font:16px/1.5 Arial,sans-serif">' +
    safe
      .replace(
        'https://max.ru/id7722810381_bot',
        '<a href="https://max.ru/id7722810381_bot">https://max.ru/id7722810381_bot</a>',
      )
      .replace(
        'https://padlhub.ru/lk',
        '<a href="https://padlhub.ru/lk">https://padlhub.ru/lk</a>',
      ) +
    '<p><img width="640" style="max-width:100%;height:auto" alt="Подарочный сертификат PadlHub" src="cid:' +
    cid +
    '"></p></div>';
  return {
    from: { name: 'ПадлхАБ', address: from },
    to: { name: '', address: buyer },
    envelope: { from, to: [buyer] },
    subject: 'Ваш подарочный сертификат PadlHub',
    text,
    html,
    messageId: '<' + id + '@' + from.split('@')[1]! + '>',
    attachments: [
      { filename: 'PadlHub.pdf', content: pdf, contentType: 'application/pdf' },
      { filename: 'PadlHub.jpg', content: picture, contentType: 'image/jpeg', cid },
    ],
    disableFileAccess: true,
    disableUrlAccess: true,
  };
}

export async function runStorefront() {
  if (process.env.CREDENTIALS_DIRECTORY !== root || !process.getuid?.()) throw Error('CLOSED');
  const config = profile.parse(credential('profile'));
  const cfg = release.parse(credential('release'));
  const orderKey = hex.parse(readFileSync(root + '/order-key', 'utf8'));
  const keys = new Set([orderKey, config.encryptionKey, config.lookupKey, cfg.checkoutKey]);
  if (keys.size !== 4) throw Error('KEY_SCOPE');
  const smtp = z
    .strictObject({ login: z.email(), password: z.string().min(1) })
    .parse(credential('smtp'));
  const render = await makeRenderer(cfg, (id) => readFileSync('/opt/padlhub-gift06/artwork/' + id));
  const pool = new Pool({
    host: '/run/gift04-pg',
    database: 'gift04',
    user: 'gift06',
    port: 5432,
    ssl: false,
    max: 6,
    connectionTimeoutMillis: 3000,
    statement_timeout: 5000,
    query_timeout: 6000,
    application_name: 'gift06',
  });
  pool.on('error', () => console.error('GIFT06_DB_ERROR'));
  const check = await pool.query<{
    ok: boolean;
  }>(`select current_database()='gift04' and session_user=current_user
    and current_user='gift06' and not (rolsuper or rolbypassrls or rolcreaterole or rolcreatedb)
    and not exists(select from pg_auth_members where member=(select oid from pg_roles where rolname=current_user))
    and not exists(select from pg_class where relnamespace in ('gift04'::regnamespace,'gift06'::regnamespace) and relowner=(select oid from pg_roles where rolname=current_user))
    and not has_table_privilege(current_user,'gift06.checkout','DELETE,TRUNCATE')
    and not has_any_column_privilege(current_user,'gift04.events','INSERT,UPDATE')
    and not has_table_privilege(current_user,'gift04.events','DELETE,TRUNCATE')
    and current_setting('fsync')='on' and inet_server_addr() is null
    and row_security_active('gift04.orders') and row_security_active('gift04.certificates') and row_security_active('gift06.checkout')
    and not has_any_column_privilege(current_user,'gift04.orders','INSERT,UPDATE')
    and not has_any_column_privilege(current_user,'gift04.certificates','INSERT,UPDATE')
    and not has_table_privilege(current_user,'gift04.orders','DELETE,TRUNCATE')
    and not has_table_privilege(current_user,'gift04.certificates','DELETE,TRUNCATE') as ok from pg_roles where rolname=session_user`);
  if (!check.rows[0]?.ok) throw Error('ISOLATION');
  const digest = hash(
    JSON.stringify([
      config.tenantId,
      config.shop,
      config.route,
      ...(config.previousRoute ? [config.previousRoute] : []),
      cfg.catalog,
      cfg.artwork,
      cfg.validityDays,
      cfg.validityStart,
      cfg.activationDeadlineDays,
    ]),
  );
  const auto = process.env.GIFT_CATALOG_MODE === 'approved';
  if (auto && config.route.bankFiscalization !== 'DISABLED') throw Error('PROFILE_MISMATCH');
  const feed = publications(directory, cfg.catalog.documents);
  const published = () => activeSale(feed.current()?.catalog, cfg.catalog);
  const shop = storefront({
    ...(auto
      ? {
          published,
          historical: (id: string) => (id === cfg.catalog.id ? cfg : feed.historical(id)),
        }
      : {}),
    config,
    pool,
    decline: (input) => requestDecline(input, Buffer.from(orderKey, 'hex')),
    start: (command) => registerOrder(command, Buffer.from(orderKey, 'hex')),
    catalog: cfg.catalog,
    artwork: cfg.artwork,
    checkoutKey: Buffer.from(cfg.checkoutKey, 'hex'),
    render: auto
      ? async (sale, certificate, code) => {
          if (sale.order.catalogId === cfg.catalog.id) return render(sale, certificate, code);
          const view = feed.historical(sale.order.catalogId);
          const artwork = view.artwork.filter((a) => a.id === sale.order.designId);
          const designs = view.catalog.designs.filter((d) => d.id === sale.order.designId);
          const pinned = await makeRenderer(
            {
              ...view,
              artwork,
              catalog: { ...view.catalog, designs },
              checkoutKey: cfg.checkoutKey,
            },
            (id) => imageBytes(directory, view.catalog.id, id, artwork[0]!.sha),
          );
          return pinned(sale, certificate, code);
        }
      : render,
    enabled: () => {
      try {
        if (auto && !statSync('/run/padlhub-gift04/orders.sock').isSocket()) return false;
        return (
          readFileSync(
            auto ? '/etc/padlhub-gift06/catalog.open' : '/run/padlhub-gift06-control/open',
            'utf8',
          ).trim() === digest
        );
      } catch {
        return false;
      }
    },
    mail: async (id, buyer, pdf, greeting, code, picture, sixMonths) => {
      const transport = nodemailer.createTransport({
        host: 'smtp.yandex.ru',
        port: 465,
        secure: true,
        requireTLS: true,
        auth: { user: smtp.login, pass: smtp.password },
        tls: { rejectUnauthorized: true, minVersion: 'TLSv1.2' },
        connectionTimeout: 10000,
        greetingTimeout: 10000,
        socketTimeout: 20000,
        disableFileAccess: true,
        disableUrlAccess: true,
        logger: false,
        debug: false,
      });
      try {
        const result = await transport.sendMail(
          message(smtp.login, id, buyer, pdf, greeting, code, picture, sixMonths),
        );
        return (
          result.accepted.length === 1 &&
          result.accepted[0] === buyer &&
          result.rejected.length === 0
        );
      } finally {
        transport.close();
      }
    },
  });
  if (auto) {
    shop.published = published;
    shop.artwork = feed.artwork;
  }
  const route = config.route;
  const gate =
    route.bankFiscalization === 'DISABLED' ? undefined : readFileSync(root + '/gateway-key');
  if (
    route.bankFiscalization !== 'DISABLED' &&
    (!gate ||
      gate.length !== 32 ||
      keys.has(gate.toString('hex')) ||
      createHash('sha256').update(gate).digest('hex') !== route.gatewayKeySha)
  )
    throw Error('OWNER_GATE_REQUIRED');
  const app = await storefrontServer(
    shop,
    gate && route.bankFiscalization !== 'DISABLED'
      ? { key: gate, ownerSha: route.ownerSha }
      : undefined,
  );
  if (process.env.GIFT_PRIVATE_REGISTRY === 'on')
    privateRegistry(async (input) =>
      (input as { action?: unknown } | null)?.action === 'analytics'
        ? shop.analytics(input)
        : shop.registry(input),
    );
  const path = '/run/padlhub-gift06/public.sock';
  await app.listen({ path });
  chmodSync(path, 0o660);
  console.log('GIFT06_LISTENING', digest);
  // The handoff can wait on the bank, and SMTP can wait on a remote server.
  // Keep the PDF queue moving under the existing checkout row lock.
  async function poll(job: () => Promise<string>, failure: string) {
    for (;;) {
      try {
        const result = await job();
        if (result !== 'IDLE') console.log('GIFT06_DELIVERY', result);
        await sleep(result === 'IDLE' ? 1000 : 100);
      } catch {
        console.error(failure);
        await sleep(10000);
      }
    }
  }
  await Promise.all([
    poll(async () => {
      await shop.recover();
      return 'IDLE';
    }, 'GIFT06_HANDOFF_FAILED'),
    poll(shop.deliver, 'GIFT06_DELIVERY_FAILED'),
    poll(shop.deliver, 'GIFT06_DELIVERY_FAILED'),
  ]);
}
