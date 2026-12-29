-- Pre-provision dedicated NOINHERIT, NOSUPERUSER, NOBYPASSRLS roles with no memberships.
begin;
grant usage on schema gift04 to gift04worker,gift04registry;
grant select on gift04.registry,gift04.events to gift04registry;
grant select,insert(tenant_id,order_id,amount_minor,profile_sha,sealed_email),
 update(bank_id,sealed_form,checked_at,payment_status,refunded_minor,claimed_at,basket_sha,sends,
 receipt_status,receipt_id,fd,fp,issuance_status,certificate_id,reason,failures,due_at)
 on gift04.orders to gift04worker;
grant insert,select(code_hmac) on gift04.certificates to gift04worker;
commit;
