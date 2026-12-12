set local lock_timeout = '2s';
set local statement_timeout = '15s';

alter table commerce.payment_operations
  add column bank_test_profile_id text,
  add column bank_test_fiscal_route text,
  add column bank_test_receipt_state text,
  add column bank_test_receipt_id text,
  add column bank_test_receipt_proof jsonb,
  add column bank_test_receipt_checked_at timestamptz,
  add constraint payment_operations_bank_test_profile_check check (
    (bank_test_profile_id is null and bank_test_fiscal_route is null and bank_test_receipt_state is null
      and bank_test_receipt_id is null and bank_test_receipt_checked_at is null)
    or (
      bank_test_profile_id is not null and bank_test_profile_id ~ '^[0-9a-f]{64}$'
      and provider in ('ALFA_TEST', 'TBANK_TEST')
      and bank_test_fiscal_route is not null
      and bank_test_fiscal_route in ('bank', 'direct')
      and (
        (status <> 'CONFIRMED' and bank_test_receipt_state is null)
        or (status = 'CONFIRMED' and bank_test_receipt_state is not null and (
          (bank_test_fiscal_route = 'bank' and bank_test_receipt_state = 'WAITING_BANK')
          or (bank_test_fiscal_route = 'direct' and bank_test_receipt_state in ('READY', 'UNKNOWN', 'QUEUED', 'PROCESSED'))
        ))
      )
      and ((bank_test_receipt_id is not null) = coalesce(bank_test_receipt_state in ('QUEUED', 'PROCESSED'), false))
    )
  ),
  add constraint payment_operations_bank_test_receipt_proof_check check (
    (bank_test_receipt_proof is not null) = coalesce(bank_test_receipt_state = 'PROCESSED', false)
  );
