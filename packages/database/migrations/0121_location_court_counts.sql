set local lock_timeout = '5s';
set local statement_timeout = '30s';

alter table locations.profiles
  add column panoramic_court_count smallint,
  add column single_court_count smallint,
  add column outdoor_court_count smallint,
  add constraint location_profile_court_counts_match check (
    (panoramic_court_count is null and single_court_count is null and outdoor_court_count is null)
    or (
      panoramic_court_count is not null
      and single_court_count is not null
      and outdoor_court_count is not null
      and panoramic_court_count between 0 and 999
      and single_court_count between 0 and 999
      and outdoor_court_count between 0 and 999
      and court_count = panoramic_court_count + single_court_count + outdoor_court_count
    )
  );

-- Keep the existing result payload readable by a rolled-back API.
alter table locations.admin_commands add column result_court_counts jsonb;

-- An older API can still edit the total. Discard an obsolete breakdown on that write.
create function locations.clear_outdated_court_counts() returns trigger
language plpgsql
set search_path = pg_catalog
as $$
begin
  new.panoramic_court_count := null;
  new.single_court_count := null;
  new.outdoor_court_count := null;
  return new;
end;
$$;

create trigger location_profile_clear_outdated_court_counts
before update of court_count on locations.profiles
for each row
when (
  old.panoramic_court_count is not null
  and new.court_count is distinct from old.court_count
  and row(new.panoramic_court_count, new.single_court_count, new.outdoor_court_count)
    is not distinct from row(old.panoramic_court_count, old.single_court_count, old.outdoor_court_count)
)
execute function locations.clear_outdated_court_counts();

revoke execute on function locations.clear_outdated_court_counts() from public;
