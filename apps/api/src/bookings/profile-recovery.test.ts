import { describe, expect, it, vi } from 'vitest';

import { VivaClientPhoneLookupError } from '@phub/viva-adapter';
import { recoverProfileWindow } from './profile-recovery.js';
import { RecoveryCheckError } from './lk1-recovery-check.js';

const candidate = { tenantId: 'tenant', userId: 'viewer', phoneE164: '+79990001122' };
const providerClientId = '11111111-1111-4111-8111-111111111111';
function fixture() {
  return {
    redis: { get: vi.fn().mockResolvedValue('previous'), set: vi.fn().mockResolvedValue('OK') },
    next: vi.fn().mockResolvedValue(candidate),
    lookup: vi.fn().mockResolvedValue({ kind: 'MATCHED', providerClientId }),
    renew: vi.fn().mockResolvedValue(true),
    decline: vi.fn(),
    roster: vi.fn().mockResolvedValue('CLEAR'),
    link: vi.fn().mockResolvedValue('linked'),
    report: vi.fn(),
  };
}

describe('background profile recovery', () => {
  it('passes only a newly recovered internal user to history, with or without a prior roster', async () => {
    const options = fixture();
    expect(await recoverProfileWindow(options, 'correlation')).toBe('viewer');
    expect(options.next).toHaveBeenCalledWith('previous');
    expect(options.roster).toHaveBeenCalledWith({
      phoneE164: candidate.phoneE164,
      providerClientId,
      correlationId: 'correlation',
    });
    expect(options.link).toHaveBeenCalledWith({
      ...candidate,
      correlationId: 'correlation',
      providerClientId,
    });
    options.renew.mockResolvedValueOnce(false);
    expect(await recoverProfileWindow(options, 'lost')).toBeUndefined();
    expect(options.link).toHaveBeenCalledTimes(1);
    options.link.mockResolvedValue('client_conflict');
    expect(await recoverProfileWindow(options, 'race')).toBeUndefined();
    const telemetry = JSON.stringify([options.report.mock.calls, options.redis.set.mock.calls]);
    expect(telemetry).not.toContain(candidate.phoneE164);
    expect(telemetry).not.toContain(providerClientId);
  });
  it('does not contact either service without an eligible verified phone or budget', async () => {
    const options = fixture();
    options.redis.set.mockResolvedValueOnce(null);
    await recoverProfileWindow(options, 'busy');
    expect(options.next).not.toHaveBeenCalled();
    options.next
      .mockResolvedValueOnce({ ...candidate, phoneE164: null })
      .mockResolvedValueOnce(undefined);
    await recoverProfileWindow(options, 'missing');
    await recoverProfileWindow(options, 'rest');
    expect(options.lookup).not.toHaveBeenCalled();
    expect(options.roster).not.toHaveBeenCalled();
    expect(options.link).not.toHaveBeenCalled();
  });
  it('ignores ambiguous results, fails closed on roster conflict or outage, and advances', async () => {
    const options = fixture();
    options.lookup
      .mockResolvedValueOnce({ kind: 'AMBIGUOUS' })
      .mockResolvedValueOnce({ kind: 'NOT_FOUND' });
    for (const id of ['ambiguous', 'absent']) await recoverProfileWindow(options, id);
    expect(options.roster).not.toHaveBeenCalled();
    options.roster
      .mockResolvedValueOnce('CONFLICT')
      .mockResolvedValueOnce('INCOMPLETE')
      .mockRejectedValueOnce(new Error('private'));
    await recoverProfileWindow(options, 'clash');
    await recoverProfileWindow(options, 'incomplete');
    await recoverProfileWindow(options, 'outage');
    expect(options.redis.set).toHaveBeenCalledWith(
      expect.stringMatching(/:after$/),
      'viewer',
      'EX',
      86400,
    );
    expect(options.link).not.toHaveBeenCalled();
    expect(options.decline).toHaveBeenCalledTimes(4);
    expect(options.report.mock.calls.flat()).toEqual([
      'AMBIGUOUS',
      'NOT_FOUND',
      'LK1_CONFLICT',
      'LK1_INCOMPLETE',
      'RECOVERY_UNAVAILABLE',
    ]);
  });
  it.each([401, 403, 429, 503])('isolates LK1 failures from history at %i', async (status) => {
    const options = fixture();
    options.roster.mockRejectedValue(new RecoveryCheckError(status, 720));
    await recoverProfileWindow(options, 'failure');
    expect(options.link).not.toHaveBeenCalled();
    expect(options.redis.set.mock.calls.at(-1)).toEqual([
      'viva:profile-recovery:local-padel',
      ...(status === 401 || status === 403 ? ['stopped'] : ['rest', 'EX', 720]),
    ]);
  });
  it.each([401, 403])('stops only the recovery gate on %i', async (status) => {
    const options = fixture();
    options.lookup.mockRejectedValue(
      new VivaClientPhoneLookupError('CLIENT_PHONE_LOOKUP_UNAVAILABLE', false, status),
    );
    await recoverProfileWindow(options, 'stop');
    expect(options.redis.set).toHaveBeenLastCalledWith(
      'viva:profile-recovery:local-padel',
      'stopped',
    );
    expect(options.link).not.toHaveBeenCalled();
  });
});
