set local lock_timeout = '2s';
set local statement_timeout = '30s';

-- The eligibility snapshot is immutable to the runtime role. Keep mutable
-- LK1 checkout state on the same row that owns the seat and its deadline.
alter table games.seat_reservations
  add column lk1_checkout jsonb not null default '{}'::jsonb,
  add constraint seat_lk1_checkout_shape check (
    jsonb_typeof(lk1_checkout) = 'object'
    and (lk1_checkout - array['dispatch','checkout','reconciliation','verifiedAt','paidAt','review']) = '{}'::jsonb
  ) not valid;
