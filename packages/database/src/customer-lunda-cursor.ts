import type { Pool } from 'pg';
import { z } from 'zod';
import { withTenantTransaction } from './connection.js';
import { current } from './customer-events-common.js';

// Only the scheduler may ask for its bound stream. Do not round the partner timestamp
// through JS Date: a one-microsecond difference is significant to the importer's CAS.
export function createLundaCursorReader(
  pool: Pool,
  policy: {
    tenant: string;
    station: string;
    account: string;
    stillCurrent: () => Promise<boolean>;
  },
) {
  const { tenant, station, account, stillCurrent } = policy;
  const uuid = z.uuid().regex(/^[a-f0-9-]+$/);
  if (![tenant, station, account].every((v) => uuid.safeParse(v).success))
    throw new Error('CUSTOMER_LUNDA_CURSOR_INVALID');
  return async (signal: AbortSignal): Promise<string | null> => {
    const verify = async () => {
      if (signal.aborted || !(await current(stillCurrent)) || signal.aborted)
        throw new Error('CUSTOMER_LUNDA_CURSOR_DENIED');
    };
    await verify();
    return withTenantTransaction(pool, tenant, async (db) => {
      await db.query("set local statement_timeout='2s'");
      const result = await db.query<{ position: string }>(
        `select to_char(position at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as position
         from integration.customer_lunda_cursors
         where tenant_id=$1 and station_id=$2 and account_id=$3`,
        [tenant, station, account],
      );
      await verify();
      if (!result.rows.length) return null;
      const value = result.rows[0]?.position;
      if (!value || !z.iso.datetime({ precision: 6 }).safeParse(value).success)
        throw new Error('CUSTOMER_LUNDA_CURSOR_INVALID');
      return value;
    });
  };
}
