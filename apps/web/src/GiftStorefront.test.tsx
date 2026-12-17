// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen, fireEvent, waitFor } from '@testing-library/react';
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
    expect(vi.mocked(fetch).mock.calls.every(([url]) => url !== '/giftcard/api/v1/catalog')).toBe(
      true,
    );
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
  const send = vi.fn<typeof fetch>().mockResolvedValue(Response.json(catalog));
  vi.stubGlobal('fetch', send);
  const previous = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, 'showModal');
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  try {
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
    const events = () => send.mock.calls.filter(([, init]) => init?.method === 'POST');
    if (expected) {
      await waitFor(() => expect(events()).toHaveLength(1));
      expect(JSON.parse(events()[0]![1]!.body as string)).toEqual({
        catalogId: id,
        designId: designs.find((d) => d.key === expected)!.id,
      });
      fireEvent(document, new Event('visibilitychange'));
      expect(events()).toHaveLength(1);
      const dialog = document.querySelector('dialog')!;
      dialog.open = false;
      fireEvent(dialog, new Event('close'));
      send
        .mockRejectedValueOnce(Error('lost'))
        .mockResolvedValueOnce(new Response(null, { status: 204 }));
      fireEvent.click(screen.getByText('Открыть оформление'));
      await waitFor(() => expect(events()).toHaveLength(3));
      const keys = events().map(([, init]) => new Headers(init?.headers).get('idempotency-key'));
      expect(keys[0]).not.toBe(keys[1]);
      expect(keys[1]).toBe(keys[2]);
    } else expect(events()).toHaveLength(0);
  } finally {
    if (previous) Object.defineProperty(HTMLDialogElement.prototype, 'showModal', previous);
    else Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal');
  }
});
