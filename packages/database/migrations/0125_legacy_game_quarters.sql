set local lock_timeout = '2s';
set local statement_timeout = '30s';

-- LK1 schedule ranges use 1/100000 rating units. NULL preserves the grade-only contract.
-- Expand only. Older readers ignore both columns. Populate via the normal legacy import.
alter table games.games
  add column lk1_rating_from integer,
  add column lk1_rating_until integer,
  add constraint games_lk1_rating_bounds check (
    (lk1_rating_from is null and lk1_rating_until is null)
    or (lk1_rating_from is not null and lk1_rating_until is not null
        and lk1_rating_from >= 100000 and lk1_rating_until <= 700001
        and lk1_rating_from < lk1_rating_until)
  ) not valid;
