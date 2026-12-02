set local lock_timeout = '5s';
set local statement_timeout = '30s';

-- Native and previously stored anchors continue to use their existing game-level rule.
-- An imported snapshot can bind an exact range or an explicit absence of a local range.
alter table integration.game_level_d04_anchors
  add column individual_rule_bound boolean not null default false,
  add column individual_min_level numeric(6,5),
  add column individual_max_level numeric(6,5),
  add constraint game_level_d04_anchor_individual_rule check (
    (individual_min_level is null and individual_max_level is null)
    or (
      individual_rule_bound
      and individual_min_level is not null and individual_max_level is not null
      and individual_min_level between 1 and 7 and individual_max_level between 1 and 7
      and individual_min_level <= individual_max_level
    )
  );
