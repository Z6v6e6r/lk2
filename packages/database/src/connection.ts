import { Pool, type PoolClient, type PoolConfig, type QueryResultRow } from 'pg';

export function createDatabasePool(
  connectionString: string,
  options: { readonly max?: number } = {},
): Pool {
  const config: PoolConfig = {
    connectionString,
    application_name: 'phub-platform',
    max: options.max ?? 20,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 3_000,
  };
  return new Pool(config);
}

export async function warmDatabasePool(
  pool: Pool,
  connections: number,
  maximumConnections: number,
): Promise<void> {
  if (
    !Number.isInteger(connections) ||
    !Number.isInteger(maximumConnections) ||
    connections < 1 ||
    maximumConnections < 1 ||
    connections > maximumConnections
  ) {
    throw new Error('DATABASE_POOL_WARM_CONNECTIONS_INVALID');
  }
  const clients = await Promise.all(Array.from({ length: connections }, () => pool.connect()));
  try {
    await Promise.all(clients.map((client) => client.query('select 1')));
  } finally {
    clients.forEach((client) => client.release());
  }
}

export async function checkDatabaseReady(pool: Pool): Promise<boolean> {
  try {
    const result = await pool.query<{ ready: number }>('select 1 as ready');
    return result.rows[0]?.ready === 1;
  } catch {
    return false;
  }
}

export async function withTenantTransaction<TResult>(
  pool: Pool,
  tenantId: string,
  operation: (client: PoolClient) => Promise<TResult>,
  mode?: 'read-snapshot',
): Promise<TResult> {
  const client = await pool.connect();
  try {
    await client.query(
      mode === 'read-snapshot' ? 'begin isolation level repeatable read read only' : 'begin',
    );
    await client.query("select set_config('app.tenant_id', $1, true)", [tenantId]);
    const result = await operation(client);
    await client.query('commit');
    return result;
  } catch (error) {
    await client.query('rollback');
    throw error;
  } finally {
    client.release();
  }
}

export async function queryOne<TRow extends QueryResultRow>(
  client: PoolClient,
  text: string,
  values: readonly unknown[] = [],
): Promise<TRow | undefined> {
  const result = await client.query<TRow>(text, [...values]);
  return result.rows[0];
}
