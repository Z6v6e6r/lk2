import { readFileSync, fstatSync } from 'node:fs';
import { Pool } from 'pg';
import { z } from 'zod';

import {
  createLegacyGiftCertificateSource,
  legacyFields,
} from '../apps/api/src/admin/gift-certificate-legacy-source.js';
import { salesLookup } from './gift-sales-lookup.js';
import { pilotPhoneLookup, verificationServer, verifier } from './gift-verification.js';

const env = process.env;
if (
  env.LISTEN_PID !== String(process.pid) ||
  env.LISTEN_FDS !== '1' ||
  env.LISTEN_FDNAMES !== 'gift-verification' ||
  !fstatSync(3).isSocket()
)
  throw new Error('Private socket required');
const tenant = z.string().uuid().parse(env.GIFT106_TENANT_ID).toLowerCase();
const pool = new Pool({
  host: '/run/giftpg106',
  port: 5432,
  database: 'gift106',
  user: 'giftcheck106',
  max: 4,
  options: '-c default_transaction_read_only=on -c statement_timeout=1500 -c lock_timeout=500',
  connectionTimeoutMillis: 2000,
  query_timeout: 2500,
  application_name: 'gift-verification',
});
pool.on('error', () => console.error('GIFT_DATABASE_UNAVAILABLE'));
function historical() {
  if (!env.GIFT_CERTIFICATE_LEGACY_TENANT_ID) return {};
  if (env.GIFT_CERTIFICATE_LEGACY_TENANT_ID !== tenant) throw new Error('Registry tenant mismatch');
  const config = {
    tenantId: tenant,
    spreadsheetId: z
      .string()
      .regex(/^[a-zA-Z0-9_-]+$/)
      .parse(env.GIFT_CERTIFICATE_LEGACY_SHEET_ID),
    serviceAccountFile: z.string().min(1).parse(env.GIFT_CERTIFICATE_LEGACY_GOOGLE_ACCOUNT_FILE),
    bitrixCategoryIds: z
      .string()
      .regex(/^\d{1,8}(?:,\d{1,8}){0,7}$/)
      .parse(env.GIFT_CERTIFICATE_LEGACY_BITRIX_CATEGORY_IDS)
      .split(','),
    bitrixWebhookBase: readFileSync(z.string().parse(env.GIFT_BITRIX_BASE_FILE), 'utf8').trim(),
    fields: legacyFields.parse(JSON.parse(env.GIFT_BITRIX_FIELDS ?? '{}')),
    onUnavailable: () => console.error('GIFT_HISTORY_UNAVAILABLE'),
  };
  return { legacy: createLegacyGiftCertificateSource(config) };
}
function sales() {
  if (!env.GIFT04_SOCKET_DIR) return {};
  const salesPool = new Pool({
    host: z
      .string()
      .regex(/^\/run\/[a-zA-Z0-9_-]+$/)
      .parse(env.GIFT04_SOCKET_DIR),
    port: 5432,
    database: 'gift04',
    user: 'giftcheck04',
    max: 4,
    options: '-c default_transaction_read_only=on -c statement_timeout=1500 -c lock_timeout=500',
    connectionTimeoutMillis: 2000,
    query_timeout: 2500,
    application_name: 'gift-verification',
  });
  salesPool.on('error', () => console.error('GIFT_SALES_UNAVAILABLE'));
  const phoneKey = readFileSync(z.string().parse(env.GIFT04_PHONE_KEY_FILE));
  return {
    ...(env.GIFT106_PHONE_INDEX_FILE
      ? {
          phoneDigest: pilotPhoneLookup(
            tenant,
            phoneKey,
            JSON.parse(readFileSync(env.GIFT106_PHONE_INDEX_FILE, 'utf8')),
          ),
        }
      : {}),
    sales: salesLookup(
      salesPool,
      readFileSync(z.string().parse(env.GIFT04_LOOKUP_KEY_FILE)),
      phoneKey,
    ),
  };
}
function start() {
  const server = verificationServer(
    verifier({
      tenant,
      pool,
      ...historical(),
      ...sales(),
    }),
  );
  server.listen({ fd: 3 }, () => {
    if (server.address() !== null && typeof server.address() !== 'string') {
      server.close();
      throw new Error('UNIX socket required');
    }
  });
}
try {
  start();
} catch {
  throw new Error('Invalid private registry configuration');
}
