// IMP-01 write side. Offline operator command, never an HTTP endpoint.
// Always re-run the signed screen; only an explicit --apply may write.
import { fileURLToPath } from 'node:url';
import { Pool, type PoolClient } from 'pg';
import {
  importCustomerChunk,
  previewCustomerImport,
} from '../packages/database/src/customer-import.js';
import { planLyubertsyImport, readPrivateFile } from './customer-import-preview.js';

const invalid = () => new Error('CUSTOMER_WRITE_INVALID');
const conflict = () => new Error('CUSTOMER_WRITE_STATE_CONFLICT');
const chunkLimit = 500;

type Plan = ReturnType<typeof planLyubertsyImport>;
export type CustomerImportWriteResult = {
  result: 'IMPORTED' | 'ALREADY_IMPORTED';
  rows: number;
  snapshotSha256: string;
  resumedFrom: number;
};

function makePool() {
  const value = process.env.CUSTOMER_IMPORT_DATABASE_URL;
  if (!value) throw invalid();
  try {
    const url = new URL(value);
    if (url.protocol !== 'postgres:' && url.protocol !== 'postgresql:') throw invalid();
  } catch {
    throw invalid();
  }
  return new Pool({
    connectionString: value,
    max: 4,
    connectionTimeoutMillis: 5000,
    application_name: 'phub-customer-import-write',
    options: '-c lock_timeout=15000',
  });
}

type Check = {
  imports: Array<{ batchId: string; nextRow: number; digest: string }>;
  stationLinks: number;
  stationFacts: number;
};

/** Called only inside importCustomerChunk's transaction, under its tenant lock. */
async function inspectState(client: PoolClient, tenant: string, station: string): Promise<Check> {
  const needs: ReadonlyArray<[string, string]> = [
    ['integration.customer_imports', 'SELECT'],
    ['integration.customer_imports', 'INSERT'],
    ['integration.customer_imports', 'UPDATE'],
    ['integration.customer_sources', 'SELECT'],
    ['integration.customer_sources', 'INSERT'],
    ['integration.customer_links', 'SELECT'],
    ['integration.customer_links', 'INSERT'],
    ['integration.customer_links', 'UPDATE'],
    ['integration.customer_facts', 'INSERT'],
    ['audit.outbox_events', 'INSERT'],
    ['audit.audit_log', 'INSERT'],
  ];
  for (const schema of ['integration', 'audit']) {
    const allowed = await client.query<{ ok: boolean }>(
      'select has_schema_privilege(current_user, $1, $2) as ok',
      [schema, 'USAGE'],
    );
    if (!allowed.rows[0]?.ok) throw new Error('CUSTOMER_WRITE_PRIVILEGE');
  }
  for (const [table, privilege] of needs) {
    const allowed = await client.query<{ ok: boolean }>(
      'select has_table_privilege(current_user, $1, $2) as ok',
      [table, privilege],
    );
    if (!allowed.rows[0]?.ok) throw new Error('CUSTOMER_WRITE_PRIVILEGE');
  }
  const imports = await client.query<{ batchId: string; nextRow: number; digest: string }>(
    `select batch_id::text as "batchId", next_row as "nextRow", digest
       from integration.customer_imports where tenant_id=$1`,
    [tenant],
  );
  const stationCounts = await client.query<{ links: number; facts: number }>(
    `select (select count(*)::integer from integration.customer_links
               where tenant_id=$1 and station_id=$2) as links,
            (select count(*)::integer from integration.customer_facts
               where tenant_id=$1 and station_id=$2) as facts`,
    [tenant, station],
  );
  return {
    imports: imports.rows,
    stationLinks: Number(stationCounts.rows[0]?.links ?? 0),
    stationFacts: Number(stationCounts.rows[0]?.facts ?? 0),
  };
}

export async function applyLyubertsyImport(
  pool: Pool,
  plan: Plan,
): Promise<CustomerImportWriteResult> {
  const { report, scope, rows, expires } = plan;
  if (report.result !== 'PREVIEW' || !report.snapshotSha256)
    throw new Error('CUSTOMER_WRITE_NOT_PREVIEW');
  if (Date.now() >= expires) throw new Error('CUSTOMER_PREVIEW_INVALID');
  const expectedDigest = previewCustomerImport(rows).digest;
  let startRow: number | undefined;
  let cursor = 0;
  let complete = false;

  const guard = async (client: PoolClient) => {
    if (Date.now() >= expires) throw new Error('CUSTOMER_PREVIEW_INVALID');
    const state = await inspectState(client, scope.tenant, scope.station);
    if (state.stationLinks > report.stationLinks || state.stationFacts > report.rows)
      throw conflict();
    if (state.imports.length === 0) {
      if (state.stationLinks !== 0 || state.stationFacts !== 0) throw conflict();
    } else if (state.imports.length === 1) {
      const current = state.imports[0]!;
      if (current.batchId !== scope.batch) throw conflict();
      if (current.digest !== expectedDigest) throw new Error('CUSTOMER_BATCH_CHANGED');
      if (
        !Number.isInteger(current.nextRow) ||
        current.nextRow < 0 ||
        current.nextRow > rows.length
      )
        throw conflict();
      if (
        current.nextRow === rows.length &&
        (state.stationLinks !== report.stationLinks || state.stationFacts !== report.rows)
      )
        throw conflict();
    } else {
      throw conflict();
    }
    const nextRow = state.imports[0]?.nextRow ?? 0;
    if (startRow === undefined) {
      startRow = nextRow;
      cursor = nextRow;
    } else if (nextRow !== cursor) {
      throw conflict();
    }
  };

  while (!complete) {
    if (Date.now() >= expires) throw new Error('CUSTOMER_PREVIEW_INVALID');
    const step = await importCustomerChunk(
      pool,
      scope.tenant,
      scope.batch,
      rows,
      chunkLimit,
      guard,
    );
    if (step.next < cursor || step.next > rows.length) throw conflict();
    if (step.next === cursor && !step.complete) throw conflict();
    cursor = step.next;
    complete = step.complete;
  }
  if (cursor !== rows.length || startRow === undefined) throw conflict();

  return {
    result: startRow === rows.length ? 'ALREADY_IMPORTED' : 'IMPORTED',
    rows: rows.length,
    snapshotSha256: report.snapshotSha256,
    resumedFrom: startRow,
  };
}

async function main() {
  const args = process.argv.slice(2);
  const apply = args.filter((arg) => arg === '--apply');
  const paths = args.filter((arg) => arg !== '--apply');
  if (apply.length !== 1 || paths.length !== 3) throw invalid();
  const [config, payload, signature] = paths as [string, string, string];
  const plan = planLyubertsyImport(
    readPrivateFile(config, 4096),
    readPrivateFile(payload, 8 * 1024 * 1024),
    readPrivateFile(signature, 64),
  );
  if (plan.report.result !== 'PREVIEW') {
    console.log(JSON.stringify(plan.report));
    process.exitCode = 2;
    return;
  }
  const pool = makePool();
  try {
    const result = await applyLyubertsyImport(pool, plan);
    console.log(JSON.stringify(result));
  } finally {
    await pool.end();
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error: unknown) => {
    const sqlstate =
      error && typeof error === 'object' ? (error as { code?: string }).code : undefined;
    if (sqlstate === '55P03') {
      console.error('CUSTOMER_WRITE_BUSY');
      process.exitCode = 1;
      return;
    }
    if (sqlstate === '42501') {
      console.error('CUSTOMER_WRITE_PRIVILEGE');
      process.exitCode = 1;
      return;
    }
    const code = error instanceof Error ? error.message : '';
    const allowed = new Set([
      'CUSTOMER_WRITE_INVALID',
      'CUSTOMER_WRITE_STATE_CONFLICT',
      'CUSTOMER_WRITE_PRIVILEGE',
      'CUSTOMER_BATCH_CHANGED',
      'CUSTOMER_PREVIEW_INVALID',
    ]);
    console.error(allowed.has(code) ? code : 'CUSTOMER_WRITE_INVALID');
    process.exitCode = 1;
  });
}
