import { readFileSync, statSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import type { FastifyInstance, FastifyRequest, preHandlerHookHandler } from 'fastify';
import { z } from 'zod';
import { createDatabasePool } from '@phub/database';
import { createCustomerPurchaseObserver } from '@phub/database/customers';
import { sendApiError } from '../http-errors.js';

const id = z.uuid().regex(/^[a-f0-9-]+$/);
const body = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('issue'), operationId: id }),
  z.strictObject({
    action: z.literal('confirm'),
    receiptId: id,
    templateCode: z.literal('PAID'),
    locale: z.literal('ru-RU'),
  }),
]);
export type Observer = ReturnType<typeof createCustomerPurchaseObserver>;

export async function customerObserver(path: string | undefined, failed: () => void) {
  if (!path) return;
  const file = statSync(path);
  if (!isAbsolute(path) || !file.isFile() || file.size > 8192 || file.mode & 0o077)
    throw new Error('CUSTOMER_SETTINGS');
  const config = z
    .strictObject({
      tenant: id,
      station: id,
      databaseUrl: z.string().regex(/^postgres(?:ql)?:\/\//),
    })
    .parse(JSON.parse(readFileSync(path, 'utf8')));
  const pool = createDatabasePool(config.databaseUrl, { max: 3 });
  pool.on('error', failed);
  try {
    const role = await pool.query(
      `select 1 from pg_roles where rolname=current_user and not rolsuper and not rolbypassrls
       and not has_table_privilege('commerce.monthly_purchase_attempts','DELETE,TRUNCATE,TRIGGER')
       and not has_any_column_privilege('commerce.monthly_purchase_attempts','INSERT,UPDATE')
       and not exists(select 1 from information_schema.columns c
        where c.table_schema='commerce' and c.table_name='monthly_purchase_attempts'
        and c.column_name not in ('tenant_id','id','actor_user_id','originating_session_id','dispatch_started_at','updated_at','state')
        and has_column_privilege('commerce.monthly_purchase_attempts',c.column_name,'SELECT'))`,
    );
    if (!role.rowCount) throw new Error('CUSTOMER_ROLE');
    return { observer: createCustomerPurchaseObserver(pool, config), close: () => pool.end() };
  } catch (error) {
    await pool.end();
    throw error;
  }
}

function context(r: FastifyRequest) {
  const tenantId = r.tenantId,
    claims = r.padlHubClaims,
    checker = r.server.accessSessionChecker;
  if (!tenantId || !claims?.sub || !claims.sid || !claims.roles?.includes('client') || !checker)
    return;
  const session = { tenantId, userId: claims.sub, sessionId: claims.sid };
  const platform = r.headers['x-app-platform'];
  const channel =
    platform === 'ios'
      ? 'IOS'
      : platform === 'android'
        ? 'ANDROID'
        : platform === 'web'
          ? 'LK2_WEB'
          : undefined;
  if (!channel) return;
  return { ...session, channel, stillCurrent: () => checker(session) } as const;
}

export function registerCustomerDisplay(
  app: FastifyInstance,
  observer: Observer,
  handlers: preHandlerHookHandler[],
) {
  let pending = 0;
  // Observe committed runtime results only. Never delay or replace the purchase response.
  app.addHook('preSerialization', async (request, _reply, payload) => {
    if (
      !request.routeOptions.url?.startsWith(
        '/user/api/v1/:tenantKey/subscription-purchase-operations',
      )
    )
      return payload;
    try {
      const value = z
        .object({ operationId: id, status: z.enum(['PAID', 'UNKNOWN', 'PAYMENT_PENDING']) })
        .safeParse(payload);
      const actor = context(request);
      if (value.success && actor) {
        if (pending >= 12) {
          request.log.warn('Customer observation dropped');
          return payload;
        }
        pending++;
        void observer
          .observe(actor, value.data.operationId)
          .catch(() => request.log.warn('Customer observation unavailable'))
          .finally(() => {
            pending--;
          });
      }
    } catch {
      request.log.warn('Customer observation unavailable');
    }
    return payload;
  });
  app.post(
    '/user/api/v1/:tenantKey/customer-displays',
    { preHandler: handlers, bodyLimit: 1024 },
    async (r, p) => {
      p.header('Cache-Control', 'no-store');
      const input = body.safeParse(r.body),
        actor = context(r);
      if (
        !input.success ||
        !id.safeParse(r.headers['idempotency-key']).success ||
        Object.keys(r.query ?? {}).length
      )
        return sendApiError(r, p, 400, 'CUSTOMER_SIGNAL_INVALID', 'Проверьте параметры.');
      if (actor)
        try {
          const signal = input.data;
          return signal.action === 'issue'
            ? await observer.issue(actor, signal.operationId)
            : await observer.confirm(actor, {
                receiptId: signal.receiptId,
                templateCode: signal.templateCode,
                locale: signal.locale,
              });
        } catch {
          /* Same response for missing, expired, wrong actor or unavailable data. */
        }
      return sendApiError(r, p, 403, 'CUSTOMER_SIGNAL_DENIED', 'Сигнал недоступен.');
    },
  );
}
