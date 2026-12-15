-- phub:reviewed-blocking-index
-- Existing isolated checkout table. Bound lock acquisition and index build.
set local lock_timeout = '2s';
set local statement_timeout = '15s';

-- Optional facts; historical attempts have no seller/receipt/download evidence.
alter table commerce.payment_operations
  add column seller_legal_entity text
    check (char_length(btrim(seller_legal_entity)) between 1 and 200),
  add column bank_last_decline text
    check (bank_last_decline in ('DECLINED_OBSERVED', 'CANCELLATION_OBSERVED')),
  add column fiscal_receipt_url text
    check (fiscal_receipt_url is null or (status = 'CONFIRMED'
      and char_length(fiscal_receipt_url) <= 2048 and fiscal_receipt_url like 'https://%'));

alter table gift_certificates.artifacts
  add column buyer_pdf_served_at timestamptz
    check (buyer_pdf_served_at is null or status = 'READY');

create index gift_certificate_order_journal_idx
  on gift_certificates.orders (tenant_id, created_at desc, id desc);
