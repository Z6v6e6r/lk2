-- Expand only. Existing tenant RLS and composite key cover every field.
-- Self-assessment never grants eligibility or modifies a CUP projection.
set local lock_timeout = '2s';
set local statement_timeout = '30s';
alter table profile.user_summaries
  add column onboarding_first_name text,
  add column onboarding_last_name text,
  add column onboarding_gender text,
  add column onboarding_birth_date date,
  add column onboarding_city text,
  add column onboarding_estimate numeric,
  add column onboarding_receipts jsonb not null default '{}'::jsonb;

-- No heap scan on a hot table. Existing rows have null fields and empty receipts.
alter table profile.user_summaries add constraint user_summaries_onboarding_fields check (
  char_length(btrim(onboarding_first_name)) between 1 and 80
  and char_length(btrim(onboarding_last_name)) between 1 and 80
  and onboarding_gender in ('M','F')
  and onboarding_birth_date between date '1900-01-01' and current_date
  and onboarding_city in ('Москва','Питер','Сочи','Завидово')
  and onboarding_estimate between 1 and 7
  and jsonb_typeof(onboarding_receipts) = 'object'
) not valid;

do $$
begin
  if pg_catalog.to_regrole('phub_runtime') is not null then
    grant select (onboarding_first_name, onboarding_last_name, onboarding_gender,
      onboarding_birth_date, onboarding_city, onboarding_estimate, onboarding_receipts),
      update (onboarding_first_name, onboarding_last_name, onboarding_gender,
      onboarding_birth_date, onboarding_city, onboarding_estimate, onboarding_receipts)
      on profile.user_summaries to phub_runtime;
  end if;
end
$$;
