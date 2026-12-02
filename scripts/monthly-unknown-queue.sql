\set ON_ERROR_STOP on

BEGIN READ ONLY;
SET LOCAL statement_timeout = '15s';
SET LOCAL TIME ZONE 'UTC';
SELECT set_config('app.tenant_id', (:'tenant_id'::uuid)::text, true) AS tenant_scope \gset

SELECT json_build_object(
  'operationId', id,
  'state', state,
  'dispatchStartedAt', dispatch_started_at,
  'journalUpdatedAt', updated_at,
  'observedAt', statement_timestamp(),
  'nextAction', CASE state
    WHEN 'UNKNOWN' THEN 'RECONCILE_ORIGINAL'
    WHEN 'DISPATCH_STARTED' THEN 'CHECK_ORIGINAL_DISPATCH'
  END
)::text
FROM commerce.monthly_purchase_attempts
WHERE tenant_id = current_setting('app.tenant_id')::uuid
  AND state IN ('DISPATCH_STARTED', 'UNKNOWN')
ORDER BY dispatch_started_at, id;

ROLLBACK;
