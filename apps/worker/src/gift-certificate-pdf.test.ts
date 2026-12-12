import { describe, expect, it } from 'vitest';

import {
  formatGiftCertificateArtworkAmount,
  renderGiftCertificatePdf,
} from './gift-certificate-pdf.js';

describe('gift certificate PDF', () => {
  it.each([
    [100_000, '1\u00a0000₽'],
    [5_000_000, '50\u00a0000₽'],
    [100_000_000, '1\u00a0000\u00a0000₽'],
    [100_050, '1\u00a0000,50₽'],
  ])('prints %i kopecks in the artwork amount format', (amount, expected) => {
    expect(formatGiftCertificateArtworkAmount(amount)).toBe(expected);
  });
  it.each(['PHGC-1234-5678-90AB-CDEF-1234-5678', 'PhuL02-ABC123', 'PhuB-5000-A1-_.*9Z'])(
    'renders a bounded, reproducible single-page artwork for code %s',
    async (activationCode) => {
      const input = {
        certificateNumber: 'PH-GC-0123456789ABCDEF',
        activationCode,
        recipientName: 'Александра',
        recipientMessage: 'Пусть каждая игра приносит новые победы!',
        designTitle: 'Энергия корта',
        amountMinor: 500_000,
        codeXPercent: 5.1,
        codeYPercent: 88,
        amountXPercent: 78.3,
        amountYPercent: 88,
        validityStart: 'ISSUE',
        validityDays: 365,
        activationDeadlineDays: null,
      } as const;
      const pdf = await renderGiftCertificatePdf(input);
      const retry = await renderGiftCertificatePdf(input);

      expect(pdf.subarray(0, 5).toString('ascii')).toBe('%PDF-');
      expect(pdf.length).toBeGreaterThan(1_000);
      expect(pdf.length).toBeLessThan(8 * 1_024 * 1_024);
      expect(pdf.toString('latin1').match(/\/Type \/Page\b/g)).toHaveLength(1);
      expect(retry).toEqual(pdf);
    },
  );
});
