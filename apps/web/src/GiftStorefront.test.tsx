// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { GiftStorefront } from './GiftStorefront.js';

const id = crypto.randomUUID();
const base = { id, amountMinor: 500000, currency: 'RUB', receipt: 'PENDING' };
const design = { id: crypto.randomUUID(), amountXPercent: 78, amountYPercent: 85 };
const preview = { ...design, x: 5, y: 87, code: 'PhuL02-DEMO01' };

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  sessionStorage.clear();
  history.replaceState(null, '', '/');
});

it.each([
  ['SENT', true, 'Сертификат отправлен на указанные адреса электронной почты.'],
  ['SENT', false, 'Сертификат отправлен на вашу почту.'],
  ['PENDING', true, 'Отправляем сертификат по электронной почте. PDF уже можно скачать.'],
  ['UNKNOWN', true, 'Отправку по почте не удалось подтвердить. Скачайте сертификат здесь.'],
] as const)(
  'shows the paid order before the receipt with mail state %s (two addresses %s)',
  async (delivery, bothAddresses, text) => {
    history.replaceState(null, '', '/giftcard/return');
    sessionStorage.setItem('gift-return', id + ':500000');
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: () => ({ ...base, status: 'READY', delivery, bothAddresses, preview }),
      }),
    );
    render(<GiftStorefront />);
    expect(await screen.findByText(text)).toBeInTheDocument();
    expect(screen.getByText(preview.code)).toBeInTheDocument();
    expect(screen.getByText('Скачать PDF')).toBeEnabled();
    expect(screen.queryByText(/чек/i)).toBeNull();
    expect(sessionStorage.getItem('gift-return')).not.toContain(preview.code);
  },
);

it('does not expose the code or download while preparing the certificate', async () => {
  history.replaceState(null, '', '/giftcard/?orderId=' + id);
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue({ ok: true, json: () => ({ ...base, status: 'PAID', design }) }),
  );
  render(<GiftStorefront />);
  expect(await screen.findByText('Готовим сертификат')).toBeInTheDocument();
  expect(screen.queryByText(/скачать|чек|PhuL02/i)).toBeNull();
});
