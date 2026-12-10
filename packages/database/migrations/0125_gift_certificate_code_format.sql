alter table gift_certificates.catalog_versions
  add column code_prefix text check (code_prefix ~ '^[A-Za-z]{2,8}$');

alter table gift_certificates.orders
  add column code_prefix_snapshot text check (code_prefix_snapshot ~ '^[A-Za-z]{2,8}$');
