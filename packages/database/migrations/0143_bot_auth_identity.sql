-- Bot login adds MAX and Telegram external identity providers and records the legal
-- acceptance of that sign-in source. Expand-only: existing VIVA/LOCAL/YANDEX rows stay valid.
set local lock_timeout = '5s';
set local statement_timeout = '30s';

do $$
declare
  constraint_name text;
begin
  for constraint_name in
    select conname
    from pg_constraint
    where conrelid = 'integration.external_identity_map'::regclass
      and contype = 'c'
      and pg_get_constraintdef(oid) ilike '%provider%'
  loop
    execute format(
      'alter table integration.external_identity_map drop constraint %I',
      constraint_name
    );
  end loop;
end
$$;
alter table integration.external_identity_map
  add constraint external_identity_map_provider_check
  check (provider in ('VIVA', 'LOCAL', 'YANDEX', 'MAX', 'TELEGRAM'));

do $$
declare
  constraint_name text;
begin
  for constraint_name in
    select conname
    from pg_constraint
    where conrelid = 'legal.document_acceptances'::regclass
      and contype = 'c'
      and pg_get_constraintdef(oid) ilike '%source%'
  loop
    execute format(
      'alter table legal.document_acceptances drop constraint %I',
      constraint_name
    );
  end loop;
end
$$;
alter table legal.document_acceptances
  add constraint document_acceptances_source_check
  check (source in ('VIVA_OAUTH', 'PHONE_OTP', 'YANDEX_OAUTH', 'MAX_BOT', 'TELEGRAM_BOT'));

-- Rollback: first remove bot mappings and acceptances, then restore the narrower CHECKs.
-- Do not remove bot rows while the wider checks are absent.
