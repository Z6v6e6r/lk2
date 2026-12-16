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

it.each([
  ['', 'winter'],
  ['?design=summer', 'summer'],
  ['?design=gone', null],
])('pins the linked gift and never substitutes deleted artwork %s', async (query, expected) => {
  history.replaceState(null, '', '/giftcard/' + query);
  const designs = ['winter', 'summer'].map((key) => ({
    ...design,
    id: crypto.randomUUID(),
    key,
    title: key,
    alt: key,
    imageUrl: '/public/api/v1/local-padel/gift-certificate-media/' + crypto.randomUUID(),
  }));
  const catalog = {
    id,
    title: 'Сертификаты клуба',
    designs,
    documents: {
      seller: 'Клуб (приём оплаты — Организация)',
      offerUrl: 'https://padlhub.ru/docs',
      privacyUrl: 'https://padlhub.ru/privacy',
      offerVersion: 'a',
      privacyVersion: 'b',
    },
    denominations: [{ id: crypto.randomUUID(), amountMinor: 750050, currency: 'RUB' }],
  };
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: () => catalog }));
  render(<GiftStorefront />);
  if (expected) {
    const d = designs.find((x) => x.key === expected)!;
    expect(await screen.findByAltText(expected)).toHaveAttribute(
      'src',
      '/giftcard/artwork/' + d.id,
    );
    expect(document.body).toHaveTextContent('продавца Клуб');
    expect(document.body).not.toHaveTextContent('приём оплаты');
    expect(document.body).toHaveTextContent('7 500,50');
  } else {
    expect(await screen.findByRole('alert')).toHaveTextContent('Этот дизайн больше недоступен');
    expect(document.querySelector('form')).toBeNull();
  }
  expect(document.querySelector('select')).toBeNull();
});
