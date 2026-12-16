-- Private sales DB only, after creating the isolated peer-authenticated role.
begin;
grant usage on schema gift04 to giftoperator;
grant select(tenant_id,order_id,certificate_id,amount_minor,currency,payment_status,receipt_status,
 issuance_status,refunded_minor,refund_hold,redemption_reserved,checked_at),
 update(redemption_reserved) on gift04.orders to giftoperator;
grant select(tenant_id,order_id,certificate_id,issued_at,code_hmac) on gift04.certificates to giftoperator;
grant insert,select on gift04.operator_actions to giftoperator;
grant select on gift04.operator_history to giftoperator;
commit;
