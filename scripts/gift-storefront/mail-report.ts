import { readFile } from 'node:fs/promises';
import { Client } from 'pg';
import { z } from 'zod';

async function collect() {
  const tenant = z.uuid().parse(process.env.GIFT_REPORT_TENANT);
  const campaign = z
    .string()
    .regex(/^ph_20[0-9]{2}(0[1-9]|1[0-2])_[a-z]{2,20}$/)
    .parse(process.argv[2]);
  const connectionString = z.string().min(1).parse(process.env.GIFT_REPORT_DATABASE_URL);
  const sql = await readFile(new URL('./mail-report.sql', import.meta.url), 'utf8');
  const db = new Client({ connectionString, connectionTimeoutMillis: 5000 });
  await db.connect();
  try {
    await db.query('begin read only');
    await db.query("set local statement_timeout='10s'");
    await db.query("select set_config('gift04.tenant',$1,true)", [tenant]);
    const result = await db.query<{ report: unknown }>(sql, [campaign]);
    if (result.rowCount !== 1) throw Error();
    console.log(JSON.stringify(result.rows[0]!.report));
  } finally {
    await db.end();
  }
}

collect().catch(() => {
  console.error('Нет проверенного отчёта. Проверьте подключение, организацию и кампанию.');
  process.exitCode = 1;
});
