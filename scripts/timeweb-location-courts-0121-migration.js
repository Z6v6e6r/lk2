import { createHash } from 'node:crypto';
import {
  GAME_INVITATIONS_0120,
  validateFreshClosedMigrationBackup,
  validateFreshClosedMigrationRequest,
} from './timeweb-game-invitations-migration.js';

const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
const stop = (reason) => {
  throw new Error(`LOCATION_COURTS_0121_${reason}`);
};

export const LOCATION_COURTS_0121 = Object.freeze({
  filename: '0121_location_court_counts.sql',
  checksum: '3c452df61b4b5127fb1c83e667f59cb25dc34b9d94b5cc8fef2444adbdff42ae',
  before: GAME_INVITATIONS_0120.after,
  after: '77bdcd91e348dc650514d0aa26dd266123873e4ee2a8cad8c3a63a3b0e383cd4',
  catalogSha256: '7beb5fd55b67aff7f7e4e4b4809f4b602230ba8d8144b29dc43722dc255e6d1b',
  backupLedger: 'af52b6141e571b017cbae1b049897bbdaf8b1d41747539bf19b74466790a4872',
  baselineReleaseId: 'c9f1892b56ee49977e26525dfd82c60da9c17aaf-46234867765-1',
  applicationSha: '9f0221c9f4ef81acd619c25c4b268708f461c063',
  restoreDecision: 'OWNER_WAIVED_EXTERNAL_RESTORE_FOR_LOCATION_COURTS_0121',
  restoreMessageSha256: '5c1cac6345c9e6e7173479c32b4e0b333f8a25abf32d54548de90f0aba20667d',
  requestSchema: 'PHUB_TIMEWEB_LOCATION_COURTS_0121_REQUEST_V1',
  backupSchema: 'PHUB_TIMEWEB_LOCATION_COURTS_0121_FRESH_BACKUP_V1',
  backupReceipt: 'PHUB_TIMEWEB_LOCATION_COURTS_0121_FRESH_DUMP_V1',
  backupPolicy: 'LOCATION_COURTS_0121_INTEGRITY_ONLY_V1',
  receiptSchema: 'PHUB_TIMEWEB_LOCATION_COURTS_0121_RECEIPT_V1',
});

export const LOCATION_COURTS_0121_TARGET = Object.freeze({
  database: 'phub_beta',
  operator: 'phub_beta',
  systemIdentifier: '7679125609183186977',
  ledgerOid: 16389,
  schemaOid: 18122,
  profilesOid: 18123,
  commandsOid: 18181,
});

const policy = { ...LOCATION_COURTS_0121, target: LOCATION_COURTS_0121_TARGET, stop };

export function validateLocationCourts0121Request(value, enrollment, now) {
  return validateFreshClosedMigrationRequest(value, enrollment, now, policy);
}

export function validateLocationCourts0121Backup(receipt, archive, expectedPath, now) {
  return validateFreshClosedMigrationBackup(receipt, archive, expectedPath, now, policy);
}

const predecessorImages = Object.freeze({
  api: 'sha256:47145d65808dbd26677e887acb8228a0b3a3758b5a683a5cb9c4f1b2b3054aa1',
  web: 'sha256:d79fe05a332756b0655f004921ca930665384f42612ecdd394ba0612119133bb',
  worker: 'sha256:6f510f4d3c3bec3e99e8bced8e199ff83c67bbdf4f1414edb3989458ee8be478',
  realtime: 'sha256:7e4f30ab2b8e871f459fd103a2856a801cf2796d2fe24910d9e931fda8301fed',
});

export function verifyLocationCourts0121Predecessor(services) {
  for (const [name, digest] of Object.entries(predecessorImages)) {
    const service = services[name];
    if (
      !service ||
      service.imageId !== digest ||
      service.image !== `ghcr.io/z6v6e6r/phub-${name}@${digest}` ||
      (['api', 'web'].includes(name) &&
        service.releaseId !== LOCATION_COURTS_0121.baselineReleaseId)
    )
      stop('APPLICATION_PREDECESSOR');
  }
  return services;
}

const profileColumns = ['panoramic_court_count', 'single_court_count', 'outdoor_court_count'];
const counts = profileColumns.map((column) => `'${column}'`).join(', ');
const checkName = 'location_profile_court_counts_match';
const triggerName = 'location_profile_clear_outdated_court_counts';
const functionName = 'locations.clear_outdated_court_counts()';
const relationNames = `('locations.profiles'::regclass, 'locations.admin_commands'::regclass,
  'public.schema_migrations'::regclass)`;
const newColumns = `((attrelid='locations.profiles'::regclass and attname in (${counts}))
  or (attrelid='locations.admin_commands'::regclass and attname='result_court_counts'))`;
const newConstraint = `(conrelid='locations.profiles'::regclass and conname='${checkName}')`;
const newTrigger = `(tgrelid='locations.profiles'::regclass and tgname='${triggerName}')`;

// This witness deliberately excludes only the objects introduced by 0121.
const witness = `select encode(sha256(convert_to(jsonb_build_object(
  'schemas', (select jsonb_agg(to_jsonb(s) order by oid) from pg_namespace s
    where nspname in ('locations','public')),
  'roles', (select jsonb_agg(to_jsonb(r) order by oid) from pg_roles r
    where rolname in ('phub_beta','phub_migrator','phub_runtime')),
  'membership', (select jsonb_agg(to_jsonb(m) order by roleid,member,grantor)
    from pg_auth_members m),
  'defaultAcl', (select jsonb_agg(to_jsonb(d) order by oid) from pg_default_acl d),
  'relations', (select jsonb_agg(jsonb_build_array(c.oid,c.relowner,c.relacl,
    c.relrowsecurity,c.relforcerowsecurity,c.relkind,c.relpersistence) order by c.oid)
      from pg_class c where oid in ${relationNames}),
  'policies', (select jsonb_agg(to_jsonb(p) order by oid) from pg_policy p
    where polrelid in ${relationNames}),
  'columns', (select jsonb_agg(to_jsonb(a) order by attrelid,attnum) from pg_attribute a
    where attrelid in ${relationNames} and attnum>0 and not (${newColumns})),
  'constraints', (select jsonb_agg(to_jsonb(c) order by oid) from pg_constraint c
    where conrelid in ${relationNames} and not (${newConstraint})),
  'indexes', (select jsonb_agg(to_jsonb(i) order by indexrelid) from pg_index i
    where indrelid in ${relationNames}),
  'triggers', (select jsonb_agg(to_jsonb(t) order by oid) from pg_trigger t
    where tgrelid in ${relationNames} and not (${newTrigger}))
)::text,'UTF8')),'hex')`;
const ledger = `select count(*)::integer,
  encode(sha256(convert_to(string_agg(filename||chr(9)||checksum,chr(10) order by filename)
    ||chr(10),'UTF8')),'hex') from public.schema_migrations`;

const absent = `not exists(select from pg_attribute where ${newColumns})
  and not exists(select from pg_constraint where ${newConstraint})
  and not exists(select from pg_trigger where ${newTrigger})
  and to_regprocedure('${functionName}') is null`;
const postimage = `(
  (select count(*) from pg_attribute where ${newColumns}) = 4
  and (select count(*) from pg_attribute
    where (${newColumns}) and attnum>0 and not attisdropped and not attnotnull
      and not atthasdef and attacl is null and atttypid=case when
        attrelid='locations.profiles'::regclass then 'smallint'::regtype else 'jsonb'::regtype end)=4
  and exists(select from pg_constraint where ${newConstraint} and contype='c' and convalidated
    and pg_get_constraintdef(oid) = 'CHECK ((((panoramic_court_count IS NULL) AND (single_court_count IS NULL) AND (outdoor_court_count IS NULL)) OR ((panoramic_court_count IS NOT NULL) AND (single_court_count IS NOT NULL) AND (outdoor_court_count IS NOT NULL) AND ((panoramic_court_count >= 0) AND (panoramic_court_count <= 999)) AND ((single_court_count >= 0) AND (single_court_count <= 999)) AND ((outdoor_court_count >= 0) AND (outdoor_court_count <= 999)) AND (court_count = ((panoramic_court_count + single_court_count) + outdoor_court_count)))))')
  and exists(select from pg_proc p where p.oid=to_regprocedure('${functionName}')
    and p.proowner='phub_beta'::regrole and p.prorettype='trigger'::regtype
    and p.prolang=(select oid from pg_language where lanname='plpgsql')
    and not p.prosecdef and p.proconfig=array['search_path=pg_catalog']::text[]
    and p.prosrc = $function$
begin
  new.panoramic_court_count := null;
  new.single_court_count := null;
  new.outdoor_court_count := null;
  return new;
end;
$function$
    and not exists(select from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner)))
      where grantee<>p.proowner and privilege_type='EXECUTE'))
  and exists(select from pg_trigger t where ${newTrigger} and not tgisinternal and tgenabled='O'
    and tgfoid=to_regprocedure('${functionName}')
    and pg_get_triggerdef(oid) = 'CREATE TRIGGER ${triggerName} BEFORE UPDATE OF court_count ON locations.profiles FOR EACH ROW WHEN (((old.panoramic_court_count IS NOT NULL) AND (new.court_count IS DISTINCT FROM old.court_count) AND (NOT (((new.panoramic_court_count IS DISTINCT FROM old.panoramic_court_count) OR (new.single_court_count IS DISTINCT FROM old.single_court_count)) OR (new.outdoor_court_count IS DISTINCT FROM old.outdoor_court_count))))) EXECUTE FUNCTION ${functionName}')
)`;

export function buildLocationCourts0121Sql(bytes, target, mode, expectedCatalogSha256) {
  if (hash(bytes) !== LOCATION_COURTS_0121.checksum) stop('SQL_CHECKSUM');
  if (
    target.database !== 'phub_beta' ||
    target.operator !== 'phub_beta' ||
    !/^[1-9][0-9]{18,19}$/.test(target.systemIdentifier) ||
    ![target.ledgerOid, target.schemaOid, target.profilesOid, target.commandsOid].every(
      (oid) => Number.isInteger(oid) && oid > 0 && oid <= 4294967295,
    ) ||
    !['apply', 'readback'].includes(mode)
  )
    stop('TARGET');
  const apply = mode === 'apply';
  if (apply && !/^[a-f0-9]{64}$/.test(expectedCatalogSha256 ?? '')) stop('CATALOG_WITNESS');

  const before = `n=124 and h='${LOCATION_COURTS_0121.before}' and (${absent})`;
  const after = `n=125 and h='${LOCATION_COURTS_0121.after}' and ${postimage}`;
  const setup = `begin${apply ? '' : ' read only'};
set local search_path=pg_catalog, public;
set local lock_timeout='5s';
set local statement_timeout='30s';
set local idle_in_transaction_session_timeout='40s';
do $guard$ begin
  if current_database()<>'${target.database}' or inet_server_addr() is not null
    or current_user<>'${target.operator}' or session_user<>current_user
    or current_setting('role')<>'none' or pg_is_in_recovery()
    or current_setting('server_version_num')::integer / 10000<>16
    or (select system_identifier::text from pg_control_system()) is distinct from '${target.systemIdentifier}'
  then raise exception 'LOCATION_COURTS_0121_TARGET'; end if;
  if not pg_try_advisory_xact_lock(7140221) then
    raise exception 'LOCATION_COURTS_0121_BUSY';
  end if;
end $guard$;
lock table public.schema_migrations in ${apply ? 'exclusive' : 'access share'} mode;
lock table locations.profiles, locations.admin_commands in ${apply ? 'access exclusive' : 'access share'} mode;
do $guard$ begin
  if to_regclass('public.schema_migrations')::oid is distinct from ${target.ledgerOid}::oid
    or to_regnamespace('locations')::oid is distinct from ${target.schemaOid}::oid
    or to_regclass('locations.profiles')::oid is distinct from ${target.profilesOid}::oid
    or to_regclass('locations.admin_commands')::oid is distinct from ${target.commandsOid}::oid
    or (select count(*) from pg_class where oid in (${target.profilesOid},${target.commandsOid})
        and relowner='phub_beta'::regrole and relkind='r' and relpersistence='p'
        and relrowsecurity and relforcerowsecurity)<>2
    or (select count(*) from pg_policy where polrelid in (${target.profilesOid},${target.commandsOid}))<>2
    or not exists(select from pg_class where oid=${target.ledgerOid} and relowner='phub_migrator'::regrole)
    or not exists(select from pg_namespace where oid=${target.schemaOid} and nspowner='phub_beta'::regrole)
    or not has_schema_privilege('phub_beta','locations','CREATE')
    or not has_table_privilege('phub_beta','public.schema_migrations','INSERT')
    or not has_table_privilege('phub_runtime','locations.profiles','SELECT')
    or not has_table_privilege('phub_runtime','locations.admin_commands','SELECT')
    or pg_has_role('phub_runtime','phub_beta','MEMBER')
    or pg_has_role('phub_runtime','phub_migrator','MEMBER')
    or exists(select from pg_inherits where inhrelid in ${relationNames} or inhparent in ${relationNames})
    or exists(select from pg_event_trigger where evtenabled<>'D')
    or exists(select from pg_trigger where tgrelid='public.schema_migrations'::regclass and not tgisinternal and tgenabled<>'D')
  then raise exception 'LOCATION_COURTS_0121_CATALOG'; end if;
end $guard$;
`;
  if (!apply) {
    return (
      setup +
      `select json_build_object(
      'state',case when ${before} then 'PREIMAGE' when ${after} then 'COMMITTED' else 'DRIFT' end,
      'catalogSha256',(${witness})) from (${ledger}) l(n,h);
rollback;
`
    );
  }
  return (
    setup +
    `do $guard$ begin
  if not exists(select from (${ledger}) l(n,h) where ${before})
    or (${witness}) is distinct from '${expectedCatalogSha256}'
  then raise exception 'LOCATION_COURTS_0121_PREIMAGE'; end if;
end $guard$;
${bytes.toString()}
insert into public.schema_migrations(filename,checksum)
  values ('${LOCATION_COURTS_0121.filename}','${LOCATION_COURTS_0121.checksum}');
do $guard$ begin
  if not exists(select from (${ledger}) l(n,h) where ${after})
    or (${witness}) is distinct from '${expectedCatalogSha256}'
  then raise exception 'LOCATION_COURTS_0121_POSTIMAGE'; end if;
end $guard$;
commit;
`
  );
}
