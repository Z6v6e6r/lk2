import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import cookie from '@fastify/cookie';
import { createGiftCertificateSaleRepository } from '@phub/database';
import Fastify, { type FastifyRequest } from 'fastify';
import type { Pool } from 'pg';
import { expect, it, vi } from 'vitest';

import { giftCertificateBankTests } from './gift-certificate-bank-test.js';
import { dispatchGiftFiscalProfile, type FiscalWire } from './gift-certificate-fiscal-test.js';
import { registerGiftCertificateSaleRoutes } from './gift-certificate-sale-routes.js';
import { readGiftTestProfiles } from './gift-certificate-test-profiles.js';

const root = process.env.GIFT_FISCAL_REHEARSAL_ROOT;
const orderRoot = '/public/api/v1/local-padel/gift-certificate-orders';

interface ScratchDb {
  exec(sql: string): Promise<unknown>;
  query<T>(sql: string, values?: readonly unknown[]): Promise<{ rows: T[]; affectedRows?: number }>;
  close(): Promise<void>;
}

function scratchPool(db: ScratchDb) {
  let tail = Promise.resolve();
  return {
    async connect() {
      const current = tail;
      let release!: () => void;
      tail = new Promise((done) => {
        release = done;
      });
      await current;
      return {
        async query(sql: string, values?: readonly unknown[]) {
          const result = await db.query(sql, values);
          return { ...result, rowCount: result.affectedRows ?? result.rows.length };
        },
        release,
      };
    },
  } as unknown as Pool;
}

async function newScratchDb(directory: string): Promise<ScratchDb> {
  const dist = join(directory, 'node_modules', '@electric-sql', 'pglite', 'dist');
  const moduleUrl = (file: string) => pathToFileURL(join(dist, file)).href;
  const { PGlite } = (await import(/* @vite-ignore */ moduleUrl('index.js'))) as {
    PGlite: new (settings: { extensions: Record<string, unknown> }) => ScratchDb;
  };
  const { pgcrypto } = (await import(/* @vite-ignore */ moduleUrl('contrib/pgcrypto.js'))) as {
    pgcrypto: unknown;
  };
  const { pg_trgm } = (await import(/* @vite-ignore */ moduleUrl('contrib/pg_trgm.js'))) as {
    pg_trgm: unknown;
  };
  return new PGlite({ extensions: { pgcrypto, pg_trgm } });
}

async function seed(db: ScratchDb) {
  const directory = 'packages/database/migrations';
  await db.exec(`create table public.schema_migrations (
    filename text primary key, checksum text not null, applied_at timestamptz not null default now()
  )`);
  for (const file of (await readdir(directory)).filter((name) => name.endsWith('.sql')).sort()) {
    const sql = await readFile(join(directory, file), 'utf8');
    await db.exec(`begin; ${sql} commit;`);
    await db.query('insert into public.schema_migrations (filename,checksum) values ($1,$2)', [
      file,
      createHash('sha256').update(sql).digest('hex'),
    ]);
  }
  const tenantId = (
    await db.query<{ id: string }>(
      "select id from identity.tenants where tenant_key = 'local-padel'",
    )
  ).rows[0]!.id;
  const [user, catalogId, designId, denominationId] = [
    randomUUID(),
    randomUUID(),
    randomUUID(),
    randomUUID(),
  ];
  await db.query('insert into identity.users(tenant_id,id) values ($1,$2)', [tenantId, user]);
  await db.query(
    `insert into gift_certificates.catalog_versions (
    tenant_id,id,catalog_number,status,title,public_enabled,flow_steps,validity_start,validity_days,created_by,updated_by,published_at)
    values ($1,$2,1,'PUBLISHED','Fixture',true,'["DESIGN","DENOMINATION","REVIEW"]','ISSUE',365,$3,$3,now())`,
    [tenantId, catalogId, user],
  );
  await db.query(
    `insert into gift_certificates.designs(
    tenant_id,id,catalog_id,design_key,audience,title,image_url,alt_text,active)
    values ($1,$2,$3,'fixture','UNIVERSAL','Fixture','https://fixture.invalid/design.webp','Fixture',true)`,
    [tenantId, designId, catalogId],
  );
  await db.query(
    `insert into gift_certificates.denominations (tenant_id,id,catalog_id,amount_minor,currency)
    values ($1,$2,$3,500000,'RUB')`,
    [tenantId, denominationId, catalogId],
  );
  return { tenantId, catalogId, designId, denominationId };
}

it.skipIf(!root)(
  'runs all four CUP profiles through the certificate routes and migrated database with provider doubles',
  async () => {
    const db = await newScratchDb(root!);
    try {
      const { tenantId, catalogId, designId, denominationId } = await seed(db);
      const repository = createGiftCertificateSaleRepository(scratchPool(db));
      for (const route of ['bank', 'direct'] as const) {
        const bundle = join(root!, 'profiles', route + '.json');
        const profiles = readGiftTestProfiles(bundle);
        expect(profiles.map((profile) => profile.bank).sort()).toEqual(['alfa', 'tbank']);
        for (const profile of profiles) {
          expect(profile.route).toBe(route);
          const provider = profile.bank === 'tbank' ? 'TBANK_TEST' : 'ALFA_TEST';
          const providerPaymentId =
            provider === 'TBANK_TEST' ? (route === 'bank' ? '10001' : '10002') : randomUUID();
          let orderId = '';
          let paymentOperationId = '';
          let checkBank = false;
          const fetcher = vi.fn<typeof fetch>((url, options) => {
            if (typeof url !== 'string') throw new Error('Expected provider URL string');
            const respond = (packet: unknown) => Promise.resolve(Response.json(packet));
            expect(options?.method).toBe('POST');
            if (profile.bank === 'alfa') {
              expect(url).toMatch(/^https:\/\/alfa\.rbsuat\.com\/payment\/rest\//);
              const fields = options?.body as URLSearchParams;
              expect(fields.get('userName')).toBe(profile.account);
              if (url.endsWith('/register.do')) {
                expect(fields.get('amount')).toBe('500000');
                expect(fields.has('orderBundle')).toBe(route === 'bank');
                if (route === 'bank') {
                  expect(JSON.parse(fields.get('orderBundle')!) as unknown).toMatchObject({
                    cartItems: { items: [{ quantity: { measure: '0' } }] },
                  });
                }
                return respond({
                  orderId: providerPaymentId,
                  formUrl:
                    'https://uatpayment2way.com/payment/merchants/demo/pay.html?mdOrder=' +
                    providerPaymentId,
                });
              }
              expect(fields.get('orderId')).toBe(providerPaymentId);
              return respond({
                orderNumber: orderId.replaceAll('-', ''),
                errorCode: '0',
                orderStatus: checkBank ? '2' : '1',
                actionCode: '0',
                amount: 500000,
                currency: '643',
                paymentAmountInfo: {
                  paymentState: 'DEPOSITED',
                  depositedAmount: 500000,
                  refundedAmount: 0,
                },
              });
            }
            expect(url).toMatch(/^https:\/\/securepay\.tinkoff\.ru\/v2\//);
            if (typeof options?.body !== 'string') throw new Error('Expected T-Bank JSON body');
            const fields = JSON.parse(options.body) as Record<string, unknown>;
            expect(fields.TerminalKey).toBe(profile.account);
            const common = {
              Success: true,
              ErrorCode: '0',
              OrderId: orderId,
              Amount: 500000,
              PaymentId: providerPaymentId,
              TerminalKey: profile.account,
            };
            if (url.endsWith('/Init')) {
              expect(fields.Receipt !== undefined).toBe(route === 'bank');
              if (route === 'bank')
                expect(fields.Receipt).toMatchObject({
                  Items: [{ Amount: 500000, PaymentMethod: 'advance' }],
                });
              return respond({
                ...common,
                PaymentURL: 'https://pay.tbank.ru/new/testPayment',
              });
            }
            return respond({ ...common, Status: checkBank ? 'CONFIRMED' : 'AUTHORIZED' });
          });
          const banks = giftCertificateBankTests(
            {
              GIFT_CERTIFICATE_TEST_PROFILE_FILE: bundle,
              GIFT_CERTIFICATE_BANK_TEST_EGRESS_SOCKET: '/run/padlhub-gift-preview-bank.sock',
            },
            fetcher,
          );
          const bank = banks[provider]!;
          let directSubmissions = 0;
          const receiptId = 'synthetic-receipt';
          const wire: FiscalWire = (options, body) => {
            const respond = (packet: unknown) => Promise.resolve({ status: 200, body: packet });
            if (profile.bank === 'alfa') {
              expect(options.hostname).toBe('api.cloudpayments.ru');
              if (options.path === '/kkt/receipt') {
                directSubmissions++;
                expect(JSON.parse(body!)).toMatchObject({
                  InvoiceId: paymentOperationId,
                  CustomerReceipt: { Amounts: { Electronic: 5000 } },
                });
                expect(options.headers).toMatchObject({ 'X-Request-ID': paymentOperationId });
                return respond({ Success: true, Model: { Id: receiptId } });
              }
              expect(JSON.parse(body!)).toEqual({ Id: receiptId });
              if (options.path === '/kkt/receipt/status/get')
                return respond({ Success: true, Model: 'Processed' });
              return respond({
                Success: true,
                Model: {
                  AdditionalData: {
                    Type: 'Income',
                    OrganizationInn: profile.inn,
                    Id: receiptId,
                    InvoiceId: paymentOperationId,
                    Amount: 5000,
                    FiscalNumber: '9999000000000001',
                    DocumentNumber: '11',
                    FiscalSign: '22',
                  },
                },
              });
            }
            expect(options.hostname).toBe('apip.orangedata.ru');
            expect(options.port).toBe(2443);
            if (options.method === 'POST') {
              directSubmissions++;
              expect(options.headers).toHaveProperty('X-Signature');
              expect(JSON.parse(body!)).toMatchObject({
                id: paymentOperationId,
                content: {
                  ffdVersion: 4,
                  checkClose: { payments: [{ type: 2, amount: 5000 }] },
                },
              });
              // The provider received the request, but the client lost the response.
              throw new Error('lost acknowledgement');
            }
            expect(options.path).toBe(
              `/api/v2/documents/${profile.inn}/status/${paymentOperationId}`,
            );
            return respond({
              id: paymentOperationId,
              companyINN: profile.inn,
              fsNumber: '9999000000000001',
              documentNumber: 11,
              fp: '22',
              content: { type: 1, checkClose: { payments: [{ type: 2, amount: 5000 }] } },
            });
          };
          const pinned = bank.profile!;
          let fiscalAvailable = false;
          const installed = {
            ...bank,
            ...(bank.fiscal
              ? {
                  fiscal: {
                    ...bank.fiscal,
                    checkAvailability: () =>
                      fiscalAvailable
                        ? Promise.resolve()
                        : Promise.reject(new Error('test profile not yet enabled')),
                    execute: (command: Parameters<NonNullable<typeof bank.fiscal>['execute']>[0]) =>
                      dispatchGiftFiscalProfile(
                        { reference: pinned.id, ...command },
                        profiles,
                        wire,
                      ),
                  },
                }
              : {}),
          };
          const app = Fastify({ logger: false });
          await app.register(cookie);
          const attachTenant = (request: FastifyRequest, _reply: unknown, done: () => void) => {
            request.tenantId = tenantId;
            done();
          };
          registerGiftCertificateSaleRoutes(app, {
            repository,
            banks: { [provider]: installed },
            artifactsEnabled: false,
            sandboxEnabled: true,
            purchaseSecret: randomBytes(32).toString('hex'),
            secureCookies: true,
            publicTenantHandlers: [attachTenant],
            publicCommandHandlers: [attachTenant],
            authenticatedTenantHandlers: [],
            authenticatedCommandHandlers: [],
          });
          try {
            const create = await app.inject({
              method: 'POST',
              url: orderRoot,
              headers: { 'idempotency-key': randomUUID() },
              payload: {
                catalogId,
                designId,
                denominationId,
                buyerEmail: 'buyer@example.test',
                recipientName: 'Fixture',
                recipientEmail: 'recipient@example.test',
                message: 'Fixture test',
                deliveryMode: 'IMMEDIATE',
                scheduledFor: null,
                termsAccepted: true,
              },
            });
            expect(create.statusCode, create.body).toBe(201);
            orderId = create.json<{ id: string }>().id;
            const header = (create.headers['set-cookie'] as string).split(';')[0]!;
            const createPayment = () =>
              app.inject({
                method: 'POST',
                url: orderRoot + '/' + orderId + '/payment-intents',
                headers: { cookie: header, 'idempotency-key': randomUUID() },
                payload: { provider },
              });
            if (route === 'direct') {
              expect((await createPayment()).statusCode).toBe(503);
              expect(
                (
                  await db.query('select id from commerce.payment_operations where order_id=$1', [
                    orderId,
                  ])
                ).rows,
              ).toHaveLength(0);
              fiscalAvailable = true;
            }
            const submit = await createPayment();
            expect(submit.statusCode, submit.body).toBe(201);
            paymentOperationId = submit.json<{ payment: { id: string } }>().payment.id;
            const reconcile = () =>
              app.inject({
                method: 'POST',
                url: orderRoot + '/' + orderId + '/bank-test-reconcile',
                headers: { cookie: header, 'idempotency-key': randomUUID() },
              });
            expect((await reconcile()).statusCode).toBe(204);
            expect(directSubmissions).toBe(0);
            await db.query(
              'update commerce.payment_operations set bank_status_checked_at = null where id=$1',
              [paymentOperationId],
            );
            installed.profile = { ...pinned, id: 'a'.repeat(64) };
            const callsBefore = fetcher.mock.calls.length;
            expect((await reconcile()).statusCode).toBe(503);
            expect(fetcher.mock.calls).toHaveLength(callsBefore);
            installed.profile = pinned;
            checkBank = true;
            expect((await reconcile()).statusCode).toBe(204);
            await db.query(
              "update commerce.payment_operations set bank_test_receipt_checked_at = now() - interval '9 seconds' where id=$1 and bank_test_receipt_checked_at is not null",
              [paymentOperationId],
            );
            const repeats = await Promise.all([reconcile(), reconcile()]);
            expect(repeats.map((result) => result.statusCode)).toEqual([204, 204]);
            const row = (
              await db.query('select * from commerce.payment_operations where id=$1', [
                paymentOperationId,
              ])
            ).rows[0];
            expect(row).toMatchObject({
              status: 'CONFIRMED',
              bank_payment_id: providerPaymentId,
              bank_test_profile_id: pinned.id,
              bank_test_fiscal_route: route,
              seller_legal_entity: profile.seller,
              bank_test_receipt_state: route === 'bank' ? 'WAITING_BANK' : 'PROCESSED',
              ...(route === 'direct'
                ? {
                    bank_test_receipt_proof: {
                      fiscalNumber: '9999000000000001',
                      documentNumber: '11',
                      fiscalSign: '22',
                    },
                  }
                : {}),
            });
            expect(directSubmissions).toBe(route === 'direct' ? 1 : 0);
            const facts = await db.query(
              'select id from audit.outbox_events where aggregate_id=$1',
              [paymentOperationId],
            );
            expect(facts.rows).toHaveLength(1);
          } finally {
            await app.close();
          }
        }
      }
    } finally {
      await db.close();
    }
  },
  90_000,
);
