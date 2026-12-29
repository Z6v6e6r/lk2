import { readFile, stat } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { z } from 'zod';
import { createDatabasePool, withTenantTransaction } from '@phub/database';
import { reconcileCustomerObject } from '@phub/database/customers';

async function settings(path: string) {
  const file = await stat(path);
  if (!isAbsolute(path) || !file.isFile() || file.size > 8192 || file.mode & 0o077)
    throw new Error('CUSTOMER_SETTINGS');
  return readFile(path, 'utf8');
}
const uuid = z.uuid().regex(/^[0-9a-f-]+$/);
// Independent, bounded sweep. A restart can repeat a page without republishing a business event.
export async function customerProjection(path: string | undefined, failed: () => void) {
  if (!path) return;
  const original = await settings(path);
  const { tenant, station, databaseUrl } = z
    .strictObject({
      tenant: uuid,
      station: uuid,
      databaseUrl: z.string().regex(/^postgres(?:ql)?:\/\//),
    })
    .parse(JSON.parse(original));
  const pool = createDatabasePool(databaseUrl, { max: 2 });
  pool.on('error', failed);
  let stopped = false,
    after: string | null = null;
  const stillCurrent = async () => (await settings(path)) === original && !stopped;
  const run = async () => {
    if (!(await stillCurrent())) return;
    const page = await withTenantTransaction(
      pool,
      tenant,
      async (db) => {
        await db.query("set local statement_timeout='3s'");
        const access =
          await db.query(`select 1 from pg_roles where rolname=current_user and not rolsuper and not rolbypassrls
 and not has_column_privilege('support.tickets','subject','SELECT')
 and not exists(select 1 from unnest(array['integration.customer_card_facts','integration.customer_events',
 'integration.customer_event_subjects','integration.customer_diagnostic_gaps']) t(name)
 where has_table_privilege(name,'DELETE,TRUNCATE,TRIGGER') or has_any_column_privilege(name,'UPDATE'))
 and not exists(select 1 from unnest(array['integration.customer_link_proofs','integration.customer_link_receipts','integration.customer_links','integration.customer_facts',
 'support.tickets','profile.level_history','notifications.booking_notification_projection_fences',
 'notifications.booking_reminder_schedules']) t(name)
 where has_table_privilege(name,'DELETE,TRUNCATE,TRIGGER') or has_any_column_privilege(name,'INSERT,UPDATE'))`);
        if (!access.rowCount) throw new Error('CUSTOMER_ROLE');
        return (
          await db.query<{ object_id: string }>(
            `select distinct f.object_id from integration.customer_facts f
 join integration.customer_links l using(tenant_id,station_id,source_id)
 where f.tenant_id=$1 and f.station_id=$2 and f.candidate_id=l.user_id and l.state='LINKED'
 and f.participant in ('LOGIN_ACTOR','PLAYER') and ($3::uuid is null or f.object_id>$3)
 order by f.object_id limit 25`,
            [tenant, station, after],
          )
        ).rows;
      },
      'read-snapshot',
    );
    for (const { object_id: objectId } of page) {
      if (stopped) return;
      try {
        await reconcileCustomerObject(pool, { tenant, station, objectId, stillCurrent });
      } catch {
        failed();
      }
      after = objectId;
    }
    if (page.length < 25) after = null;
  };
  let pending: Promise<void> | undefined;
  const tick = () => {
    if (!pending && !stopped)
      pending = run()
        .catch(failed)
        .finally(() => {
          pending = undefined;
        });
  };
  const timer = setInterval(tick, 30000);
  timer.unref();
  tick();
  return {
    close: async () => {
      stopped = true;
      clearInterval(timer);
      await pending;
      await pool.end();
    },
  };
}
