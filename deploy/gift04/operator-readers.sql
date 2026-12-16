-- Only after the dedicated GIFT-01 and GIFT-02 roles have been provisioned.
begin;
grant usage on schema gift04 to gift04registry,giftcheck04;
grant select on gift04.operator_registry to gift04registry;
grant select on gift04.operator_status to giftcheck04;
commit;
