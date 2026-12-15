-- phub:reviewed-blocking-index
-- The unique index covers only provider registrations. Bound waiting and execution on the shared table.
set local lock_timeout = '2s';
set local statement_timeout = '15s';

alter table commerce.payment_operations
  drop constraint payment_operations_provider_check,
  add constraint payment_operations_provider_check
    check (provider in ('PADLHUB_SANDBOX', 'TBANK_TEST', 'ALFA_TEST')),
  add column bank_registration_started_at timestamptz,
  add column bank_payment_id text,
  add column bank_form_url text,
  add column bank_status_checked_at timestamptz,
  add constraint payment_operations_bank_registration_check check (
    (bank_payment_id is null and bank_form_url is null)
    or (provider <> 'PADLHUB_SANDBOX' and bank_registration_started_at is not null
        and bank_payment_id is not null and bank_form_url is not null)
  );

create unique index payment_operations_bank_reference_unique
  on commerce.payment_operations (provider, bank_payment_id)
  where bank_payment_id is not null;

alter table gift_certificates.sale_commands
  drop constraint sale_commands_command_type_check,
  add constraint sale_commands_command_type_check
    check (command_type in ('CREATE_ORDER', 'CREATE_PAYMENT', 'CONFIRM_SANDBOX_PAYMENT', 'CONFIRM_BANK_TEST_PAYMENT'));
