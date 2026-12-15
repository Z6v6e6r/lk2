import {
  createDatabasePool,
  createCupPlayerLevelProjectionRepository,
  createPlayerLevelRepository,
  createProfileSummaryRepository,
  CUP_PLAYER_LEVEL_PROJECTION_EVENT_TYPES,
} from '@phub/database';
import { padelGradeForScore } from '@phub/domain';
import { readFileSync } from 'node:fs';

const pool = createDatabasePool(process.env.DATABASE_URL, { max: 1 });
async function confirmed(c, tenant, id) {
  const result = await c.query(
    `select m.id,m.tenant_id,m.internal_id,m.external_id,m.last_synced_at,
    p.source_event_id,p.source_revision,p.request_hash,p.occurred_at,p.external_mapping_id,
    exists(select 1 from eligibility.cup_player_level_projection_events e where
     e.tenant_id=p.tenant_id and e.player_id=p.player_id and e.sport_code=p.sport_code and
     e.source_event_id=p.source_event_id and e.source_revision=p.source_revision and e.request_hash=p.request_hash) ledger_ok
   from integration.external_entity_map m
   join identity.users u on u.tenant_id=m.tenant_id and u.id=m.internal_id and u.status='ACTIVE'
   join profile.user_summaries s on s.tenant_id=m.tenant_id and s.user_id=m.internal_id
   left join eligibility.cup_player_level_projections p on p.tenant_id=m.tenant_id and p.player_id=m.internal_id and p.sport_code='PADEL'
   where m.tenant_id=$1 and m.external_system='VIVA' and m.entity_type='viva_profile'
     and m.sync_status='synced' and m.sync_error_code is null and m.last_synced_at is not null
     and m.external_id ~* '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$'
     and ($2::uuid is null or m.id=$2)
     and not exists(select 1 from integration.external_entity_map x where x.tenant_id=m.tenant_id
       and x.external_system=m.external_system and x.entity_type=m.entity_type and x.id<>m.id
       and (x.internal_id=m.internal_id or lower(x.external_id)=lower(m.external_id)))
     order by m.id ` + (id ? 'for update of m,u,s' : ''),
    [tenant, id],
  );
  return result.rows;
}

// All three installed repositories use withTenantTransaction. Each inner transaction
// gets a savepoint, so an identity or postcondition failure rolls back the outer write.
function scope(c) {
  let busy = false;
  return {
    connect: async () => {
      check(!busy);
      busy = true;
      let open = false;
      return {
        query: async (sql, params) => {
          const key = sql.trim().toLowerCase();
          if (key === 'begin') {
            check(!open);
            open = true;
            return c.query('savepoint level_call');
          }
          check(open);
          if (key === 'commit' || key === 'rollback') {
            open = false;
            return c.query(
              key === 'commit'
                ? 'release savepoint level_call'
                : 'rollback to savepoint level_call',
            );
          }
          check(/^(select|insert|update)\b/.test(key) && !sql.includes(';'));
          return c.query(sql, params);
        },
        release: () => {
          check(!open);
          busy = false;
        },
      };
    },
  };
}

async function transaction(c, mode, item, deadline) {
  await c.query(
    'begin isolation level serializable ' + (mode === 'list' ? 'read only' : 'read write'),
  );
  try {
    await c.query("set local lock_timeout='1500ms'");
    await c.query("set local statement_timeout='5s'");
    await c.query("set local idle_in_transaction_session_timeout='8s'");
    const tenants = await c.query(
      "select id from identity.tenants where active and tenant_key='local-padel' and current_database()='phub_beta' and not pg_is_in_recovery()",
    );
    check(tenants.rowCount === 1);
    const tenant = tenants.rows[0].id;
    await c.query("select set_config('app.tenant_id',$1,true)", [tenant]);
    check(
      (
        await c.query(
          "select 1 from integration.identity_provider_bindings where tenant_id=$1 and provider='VIVA' and provider_tenant_key='iSkq6G'",
          [tenant],
        )
      ).rowCount === 1,
    );
    if (mode === 'list') {
      const list = (await confirmed(c, tenant, null)).map((r) => ({
        id: r.id,
        client: r.external_id,
        before: fingerprint(r),
      }));
      await c.query('rollback');
      return list;
    }
    const rows = await confirmed(c, tenant, item.id);
    check(rows.length === 1 && fingerprint(rows[0]) === item.before);
    const row = rows[0];
    const { replay, input } = plan(
      row,
      item.event,
      CUP_PLAYER_LEVEL_PROJECTION_EVENT_TYPES,
      padelGradeForScore,
      Date.now(),
    );
    const sub = scope(c);
    const id = row.internal_id;
    if (!replay || mode === 'dry') {
      const out = await createCupPlayerLevelProjectionRepository(sub).apply(input);
      check(out.outcome === (replay ? 'replayed' : 'applied') && out.level.playerId === id);
      if (!replay)
        check(
          (
            await c.query(
              "select 1 from audit.audit_log where tenant_id=$1 and correlation_id=$2 and action='CUP_PLAYER_LEVEL_PROJECTED' and result='SUCCESS'",
              [tenant, input.correlationId],
            )
          ).rowCount === 1,
        );
    }
    const after = (await confirmed(c, tenant, item.id))[0];
    check(
      after.ledger_ok &&
        after.external_mapping_id === row.id &&
        after.source_event_id === input.sourceEventId &&
        Number(after.source_revision) === input.sourceRevision &&
        after.request_hash === input.requestHash,
    );
    const state = await createPlayerLevelRepository(sub).getState(tenant, id, 'PADEL');
    const summary = (
      await createProfileSummaryRepository(sub).getCupProjectedLevels(tenant, [id])
    ).get(id);
    check(
      state.projectionStatus === 'PROJECTED' &&
        state.currentLevel.playerId === id &&
        state.currentLevel.code === input.levelCode &&
        state.currentLevel.numericValue === input.numericValue &&
        summary?.label === input.levelCode &&
        summary.value === input.numericValue,
    );
    check(Date.now() < deadline);
    await c.query(mode === 'apply' && !replay ? 'commit' : 'rollback');
    return replay ? 'unchanged' : mode === 'dry' ? 'planned' : 'applied';
  } catch (e) {
    await c.query('rollback');
    throw e;
  }
}
async function run() {
  check(
    !process.env.CUP_PLAYER_LEVEL_PROJECTION_ENABLED ||
      process.env.CUP_PLAYER_LEVEL_PROJECTION_ENABLED === 'false',
  );
  const { mode, items, deadline } = JSON.parse(readFileSync(0, 'utf8'));
  check(['list', 'dry', 'apply'].includes(mode));
  const c = await pool.connect();
  try {
    if (mode === 'list') return await transaction(c, mode);
    check(Array.isArray(items) && items.length <= 100);
    check(
      Number.isSafeInteger(deadline) && deadline <= Date.now() + 46000 && deadline > Date.now(),
    );
    const limit = setTimeout(() => process.exit(1), deadline - Date.now() + 2500);
    limit.unref();
    check(
      (
        await c.query(
          "select pg_try_advisory_lock(hashtextextended('local-padel:level-pull-v1',0)) as acquired",
        )
      ).rows[0].acquired,
    );
    const totals = { applied: 0, planned: 0, unchanged: 0, refused: 0 };
    for (const item of items) {
      check(Date.now() < deadline);
      try {
        totals[await transaction(c, mode, item, deadline)]++;
      } catch {
        totals.refused++;
      }
    }
    return totals;
  } finally {
    c.release();
  }
}
run()
  .then((data) => process.stdout.write(JSON.stringify(data)))
  .catch(() => {
    process.exitCode = 1;
  })
  .finally(() => pool.end());
