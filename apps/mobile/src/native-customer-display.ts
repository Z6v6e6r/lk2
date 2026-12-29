import { ApiClientError } from '@phub/api-sdk';
import { canDispatchPaidDisplay } from '../../web/src/monthly-purchase-attempt.js';
import { monthlyUuid } from './native-monthly-purchase-request.js';

// Only the SDK's two canonical bodies. This also rejects duplicate or escaped keys.
const command = new RegExp(
  '^(?:\\{"action":"issue","operationId":"' +
    monthlyUuid +
    '"\\}|\\{"action":"confirm","receiptId":"' +
    monthlyUuid +
    '","templateCode":"PAID","locale":"ru-RU"\\})$(?![\\s\\S])',
);
const uuid = new RegExp('^' + monthlyUuid + '$(?![\\s\\S])');
const allowed = new Set([
  'authorization',
  'accept',
  'content-type',
  'idempotency-key',
  'x-correlation-id',
  'x-app-platform',
  'x-app-version',
  'x-app-build',
]);

export function customerDisplayRequest(
  value: string,
  init: RequestInit | undefined,
  config: { apiBaseUrl: string; tenantKey: string },
  platform: 'android' | 'ios',
): boolean {
  const target = config.apiBaseUrl + '/user/api/v1/' + config.tenantKey + '/customer-displays';
  if (!value.startsWith(target)) return false;
  const headers = new Headers(init?.headers);
  if (
    value !== target ||
    init?.method !== 'POST' ||
    init.cache !== 'no-store' ||
    init.credentials !== 'omit' ||
    init.redirect !== 'error' ||
    typeof init.body !== 'string' ||
    init.body.length > 1024 ||
    !command.test(init.body) ||
    [...headers.keys()].some((key) => !allowed.has(key)) ||
    headers.get('content-type') !== 'application/json' ||
    headers.get('x-app-platform') !== platform ||
    !uuid.test(headers.get('idempotency-key') ?? '') ||
    !uuid.test(headers.get('x-correlation-id') ?? '') ||
    !/^Bearer [A-Za-z0-9._-]{8,8192}$/.test(headers.get('authorization') ?? '') ||
    !canDispatchPaidDisplay(init.signal)
  )
    throw new ApiClientError('Native request rejected', 400, 'NATIVE_REQUEST_REJECTED', 'native');
  return true;
}
