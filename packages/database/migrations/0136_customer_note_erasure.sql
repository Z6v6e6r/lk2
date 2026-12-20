-- Restrict the dedicated column grant to erasure. No privilege changes.
set local lock_timeout = '2s';
set local statement_timeout = '30s';
create policy customer_team_erase_only on integration.customer_team_history
 as restrictive for update
 using (kind='NOTE' and body is not null)
 with check (kind='NOTE' and body is null);
