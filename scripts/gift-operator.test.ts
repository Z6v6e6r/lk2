import { createHmac, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { Pool } from 'pg';
import { it, expect } from 'vitest';
import { readActivation } from './gift-activation.js';
import { giftOperator } from './gift-operator.js';

const tenant = randomUUID(),
  lookup = Buffer.alloc(32, 1),
  phones = Buffer.alloc(32, 2);
const actorRef = 'a'.repeat(64),
  phone = '+70000000000';
const confirm = { confirmed: true, amountMinor: 500000, externalReference: 'TEST-101' };
it('requires explicit proof and rejects identity injection and pilot codes before connecting', async () => {
  const handle = giftOperator({} as Pool, tenant, lookup, phones);
  const input = {
    actorRef,
    phone,
    key: randomUUID(),
    action: 'activate',
    certificateId: randomUUID(),
    code: 'PhuL02-ABC123',
    reservationId: randomUUID(),
    ...confirm,
  };
  for (const extra of [
    { confirmed: false },
    { externalReference: input.code },
    { externalReference: input.reservationId },
    { externalReference: phone.slice(1) },
    { confirmed: undefined },
    { externalReference: ' ' },
    { operatorId: 'x' },
    { code: 'ABCDEFGHJKLMNPQRSTUV' },
    { phone: 'invalid' },
    { key: '' },
    { reservationId: undefined },
  ])
    expect(await handle({ ...input, ...extra })).toEqual({ error: 'INPUT' });
});

// Opt in only with a fresh disposable Unix-socket cluster owned by this test session.
it.skipIf(!process.env.GIFT03_TEST_SOCKET)(
  'serializes competing operators, refund and proof against the actual sales schema',
  async () => {
    const host = process.env.GIFT03_TEST_SOCKET!;
    if (!host.startsWith('/') || !host.endsWith('/socket')) throw new Error('test socket required');
    const database = 'synthetic_' + randomUUID().replaceAll('-', '');
    const admin = new Pool({ host, database: 'postgres', user: 'g03', port: 5432 });
    const db = new Pool({ host, database, user: 'g03', port: 5432 });
    const operator = new Pool({ host, database, user: 'giftoperator', port: 5432 });
    try {
      await admin.query('create database ' + database);
      await db.query(
        await readFile(process.env.GIFT03_TEST_SCHEMA ?? 'deploy/gift04/schema.sql', 'utf8'),
      );
      await db.query(await readFile('deploy/gift04/operator.sql', 'utf8'));
      await db.query(
        "do $$ begin if not exists(select from pg_roles where rolname='giftoperator') then create role giftoperator login; end if; end $$",
      );
      await db.query(await readFile('deploy/gift04/operator-grants.sql', 'utf8'));
      await db.query(
        "do $$ begin if not exists(select from pg_roles where rolname='gift04registry') then create role gift04registry; end if; if not exists(select from pg_roles where rolname='giftcheck04') then create role giftcheck04; end if; end $$",
      );
      await db.query('grant select on gift04.registry,gift04.events to gift04registry');
      await db.query(await readFile('deploy/gift04/operator-readers.sql', 'utf8'));
      const handle = giftOperator(operator, tenant, lookup, phones);
      await db.query(await readFile('scripts/gift-storefront/journal.sql', 'utf8'));
      for (const path of ['control-100', 'approved-prices']) {
        const upgrade = (
          await readFile('scripts/gift-storefront/' + path + '.sql', 'utf8')
        ).replace("current_database() <> 'gift04'", "current_database() <> '" + database + "'");
        await db.query(upgrade);
      }
      await db.query(
        "do $$ begin if not exists(select from pg_roles where rolname='gift06') then create role gift06; end if; end $$",
      );
      const migration = await readFile('scripts/gift-storefront/service.sql', 'utf8');
      await db.query(migration);
      await db.query(migration);
      async function issue(code: string, price = 500000, bind = true) {
        const order = randomUUID(),
          certificateId = randomUUID();
        const digest = createHmac('sha256', lookup).update(code).digest('hex');
        await db.query(
          `insert into gift04.orders(tenant_id,order_id,amount_minor,profile_sha,sealed_email)
 values($1,$2,$4,$3,'test')`,
          [tenant, order, 'c'.repeat(64), price],
        );
        await db.query(
          "insert into gift04.certificates(tenant_id,order_id,certificate_id,code_hmac,sealed_code) values($1,$2,$3,$4,'test')",
          [tenant, order, certificateId, digest],
        );
        const call = (action: string, extra = {}) =>
          handle({
            actorRef,
            code,
            action,
            ...(action === 'lookup' ? {} : { key: randomUUID(), phone, certificateId }),
            ...(action === 'activate-local' ? { tenant } : {}),
            ...extra,
          });
        expect(await call('bind-phone')).toEqual({ error: 'UNPAID' });
        await db.query(
          `update gift04.orders set bank_id=gen_random_uuid(),payment_status='PAID',checked_at=clock_timestamp(),
 claimed_at=now(),receipt_status='VERIFIED',receipt_id=replace(gen_random_uuid()::text,'-',''),fd=$1,fp='1',
 issuance_status='ISSUED',certificate_id=$2 where order_id=$3`,
          [order, certificateId, order],
        );
        if (bind)
          expect(await call('bind-phone')).toMatchObject({
            result: 'SUCCESS',
            certificate: { serviceStep: 'reserve' },
          });
        return { call, order, certificateId };
      }
      const low = await issue('PhuL02-ABC999', 1000);
      const small = await low.call('reserve');
      expect(small).toMatchObject({ result: 'SUCCESS', certificate: { amountMinor: 1000 } });
      const { call, order } = await issue('PhuL02-ABC123');
      expect(
        await giftOperator(
          operator,
          randomUUID(),
          lookup,
          phones,
        )({ actorRef, code: 'PhuL02-ABC123', action: 'lookup' }),
      ).toEqual({ error: 'NOT_FOUND' });
      expect(await call('reserve', { phone: '+70000000001' })).toEqual({ error: 'PHONE' });
      await db.query(
        "update gift04.orders set checked_at=now()-interval '61 seconds' where order_id=$1",
        [order],
      );
      expect(await call('reserve')).toEqual({ error: 'STALE' });
      await db.query('update gift04.orders set checked_at=now() where order_id=$1', [order]);
      const race = await Promise.all([
        call('reserve'),
        call('reserve', { actorRef: 'b'.repeat(64) }),
      ]);
      expect(race.filter((r) => 'result' in r)).toHaveLength(1);
      const winner = 'result' in race[0] ? actorRef : 'b'.repeat(64);
      expect(await call('lookup', { actorRef: winner })).toMatchObject({
        certificate: { serviceStep: 'resume', reservationId: undefined },
      });
      expect(await call('resume', { actorRef: winner, phone: '+70000000001' })).toEqual({
        error: 'PHONE',
      });
      const state = await call('resume', { actorRef: winner });
      if (!('certificate' in state)) throw new Error('reservation missing');
      const proof = {
        ...confirm,
        actorRef: winner,
        reservationId: state.certificate.reservationId,
      };
      expect(await call('activate', { ...proof, actorRef: 'f'.repeat(64) })).toEqual({
        error: 'RESERVATION',
      });
      expect(await call('activate', { ...proof, amountMinor: 1000 })).toEqual({ error: 'AMOUNT' });
      const key = randomUUID();
      const same = await Promise.all([
        call('activate', { ...proof, key }),
        call('activate', { ...proof, key }),
      ]);
      expect(same.every((r) => 'result' in r)).toBe(true);
      expect(await call('activate', { ...proof, key, externalReference: 'TEST-102' })).toEqual({
        error: 'CONFLICT',
      });
      expect(await call('activate', proof)).toEqual({ error: 'USED' });
      await expect(
        db.query('update gift04.orders set redemption_reserved=false where order_id=$1', [order]),
      ).rejects.toThrow('OPERATOR_RECONCILIATION_REQUIRED');
      const rollback = await issue('PhuL02-JKL000');
      await db.query(`create function gift04.test_fail() returns trigger language plpgsql as $$
        begin raise exception 'FORCED_ROLLBACK'; end $$;
        create trigger test_fail after update of redemption_reserved on gift04.orders for each row execute function gift04.test_fail();`);
      await expect(rollback.call('reserve')).rejects.toThrow('FORCED_ROLLBACK');
      expect(await rollback.call('lookup')).toMatchObject({
        certificate: { serviceStep: 'reserve' },
      });
      const local = { actorId: 'staff-1', key: randomUUID() };
      const failed = await issue('PhuL02-LCL000', 1000, false);
      await expect(failed.call('activate-local', local)).rejects.toThrow('FORCED_ROLLBACK');
      expect(await failed.call('lookup')).toMatchObject({
        certificate: { bindingStatus: 'UNBOUND', activationStatus: 'NOT_ACTIVATED' },
      });
      await db.query('alter table gift04.orders disable trigger test_fail');
      const second = await issue('PhuL02-DEF456');
      const reserve = await second.call('reserve');
      if (!('certificate' in reserve)) throw new Error('missing');
      const secondProof = { ...confirm, reservationId: reserve.certificate.reservationId };
      expect(await second.call('activate', secondProof)).toEqual({ error: 'REFERENCE' });
      await db.query(
        "update gift04.orders set payment_status='REFUNDED',refunded_minor=1,issuance_status='HOLD' where order_id=$1",
        [second.order],
      );
      expect(
        await second.call('activate', { ...secondProof, externalReference: 'TEST-102' }),
      ).toEqual({ error: 'REFUND' });
      const third = await issue('PhuL02-GHI789');
      const writer = await db.connect();
      await writer.query('begin');
      await writer.query('update gift04.orders set refund_hold=true where order_id=$1', [
        third.order,
      ]);
      const pending = third.call('reserve');
      await writer.query('commit');
      writer.release();
      expect(await pending).toEqual({ error: 'REFUND' });
      const reader = await db.connect();
      await reader.query("select set_config('gift04.tenant',$1,false)", [tenant]);
      const journal = (
        await reader.query<{ payload: { kind: string; result: string } }>(
          'select payload from gift04.operator_history',
        )
      ).rows;
      expect(
        journal.filter((r) => r.payload.kind === 'ACTIVATE' && r.payload.result === 'SUCCESS'),
      ).toHaveLength(1);
      expect(JSON.stringify(journal)).not.toMatch(/PhuL02|70000000000|TEST-101/);
      expect(
        (await reader.query('select * from gift04.operator_status where order_id=$1', [order]))
          .rows,
      ).toMatchObject([
        {
          activation_status: 'ACTIVATED',
          binding_status: 'BOUND',
          phone_hmac: createHmac('sha256', phones).update(phone).digest('hex'),
        },
      ]);
      await reader.query('set role gift04registry');
      const projected = await reader.query<{ activations: string[] }>(
        'select activations from gift04.registry where order_id=$1',
        [order],
      );
      expect(projected.rows[0]?.activations).toHaveLength(1);
      await reader.query('reset role');
      reader.release();
      const page = await handle({ action: 'history', actorRef });
      if (!('items' in page)) throw new Error('registry missing');
      expect(page.items).toHaveLength(journal.length);
      expect(await third.call('activate-local', local)).toEqual({ error: 'REFUND' });
      const past = await issue('PhuL02-LCL003', 1000, false);
      await db.query(
        "update gift04.certificates set issued_at=now()-interval '7 months' where order_id=$1",
        [past.order],
      );
      expect(await past.call('lookup')).toMatchObject({ certificate: { serviceBlock: null } });
      await db.query(
        `insert into gift06.checkout(tenant_id,id,owner_hash,operation,order_id,amount_minor,sealed_input,six_months)
         values($1,gen_random_uuid(),'fixture',gen_random_uuid(),$2,1000,'example',true)`,
        [tenant, past.order],
      );
      expect(await past.call('activate-local', { actorId: 'staff' })).toEqual({
        error: 'DELIVERY',
      });
      await db.query(
        `update gift06.checkout set certificate_id=$1,sealed_pdf='fixture',delivery='SENT',claimed_at=now(),finished_at=now() where order_id=$2`,
        [past.certificateId, past.order],
      );
      expect(await past.call('activate-local', { actorId: 'staff' })).toEqual({ error: 'EXPIRED' });
      expect(await low.call('activate-local', { actorId: 'staff' })).toEqual({ error: 'BUSY' });
      expect(
        await rollback.call('activate-local', { actorId: 'staff', phone: '+70000000001' }),
      ).toEqual({ error: 'PHONE' });
      const fresh = await issue('PhuL02-LCL001', 1000, false);
      const cmd = { ...local, key: randomUUID() };
      expect(await fresh.call('activate-local', { ...cmd, tenant: randomUUID() })).toEqual({
        error: 'INELIGIBLE',
      });
      const attempts = await Promise.all([
        fresh.call('activate-local', cmd),
        fresh.call('activate-local', cmd),
      ]);
      for (const result of attempts)
        expect(result).toMatchObject({
          result: 'SUCCESS',
          certificate: { activationStatus: 'ACTIVATED', bindingStatus: 'BOUND' },
        });
      expect(await fresh.call('activate-local', { ...cmd, phone: '+70000000001' })).toEqual({
        error: 'CONFLICT',
      });
      expect(await fresh.call('activate-local', { ...cmd, key: randomUUID() })).toEqual({
        error: 'USED',
      });
      const audit = await db.query<{
        sealed_activation: Buffer;
        viva_reference: string | null;
        occurred_at: Date;
      }>(
        "select * from gift04.operator_actions where order_id=$1 and kind='ACTIVATE' and result='SUCCESS'",
        [fresh.order],
      );
      expect(audit.rowCount).toBe(1);
      const entry = audit.rows[0]!;
      expect(entry.viva_reference).toBeNull();
      expect(entry.occurred_at).toBeInstanceOf(Date);
      expect(readActivation(lookup, tenant, fresh.certificateId, entry.sealed_activation)).toEqual({
        actorId: cmd.actorId,
        phone,
      });
      expect(() => readActivation(lookup, tenant, randomUUID(), entry.sealed_activation)).toThrow();
      const duel = await issue('PhuL02-LCL002', 1000, false);
      const results = await Promise.all(
        ['a', 'b'].map((id) =>
          duel.call('activate-local', { actorId: id, actorRef: id.repeat(64) }),
        ),
      );
      expect(results.filter((result) => 'result' in result)).toHaveLength(1);
      expect(results).toContainEqual({ error: 'USED' });
      expect(JSON.stringify(page)).not.toMatch(/PhuL02|70000000000|TEST-101|[0-9a-f]{64}/);
    } finally {
      await Promise.all([db.end(), operator.end(), admin.end()]);
    }
  },
  20000,
);
