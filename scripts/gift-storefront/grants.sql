-- Prepared only. Existing dedicated NOINHERIT role, no memberships. No access for the Web user.
begin;
grant usage on schema gift04,gift06 to gift06;
grant select(tenant_id,order_id,profile_sha,amount_minor,currency,bank_id,sealed_form,sealed_email,
 payment_status,receipt_status,issuance_status,refund_hold,refunded_minor,redemption_reserved,reason,
 due_at,checked_at,certificate_id) on gift04.orders to gift06;
grant select(tenant_id,order_id,certificate_id,code_hmac,sealed_code) on gift04.certificates to gift06;
grant select,insert(tenant_id,id,owner_hash,operation,order_id,amount_minor,sealed_input),
 update(dispatches,dispatch_at,attempts,retry_at,certificate_id,sealed_pdf,delivery,claimed_at,finished_at)
 on gift06.checkout to gift06;
commit;
