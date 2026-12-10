import { PadlHubApiClient } from '@phub/api-sdk';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { GiftCertificatesPage, type GiftCertificateSaleGateway } from './GiftCertificatesPage.js';
import './styles.css';

const base = new URL(import.meta.env.BASE_URL, window.location.origin);
const tenantKey: unknown = import.meta.env.VITE_GIFT_CERTIFICATE_TENANT_KEY;
const client = new PadlHubApiClient({
  baseUrl: base.href,
  tenantKey: typeof tenantKey === 'string' && tenantKey.trim() ? tenantKey.trim() : 'local-padel',
  platform: 'web',
  appVersion: '0.1.0',
});

function publicSiteUrl(value: string): string {
  return value.startsWith('/public/api/') ? new URL(value.slice(1), base).href : value;
}

const gateway: GiftCertificateSaleGateway = {
  async getCatalog() {
    const catalog = await client.getPublicGiftCertificateCatalog();
    return {
      ...catalog,
      designs: catalog.designs.map((design) => ({
        ...design,
        imageUrl: publicSiteUrl(design.imageUrl),
      })),
    };
  },
  recordOpening: (designId, openingId) => client.recordGiftCertificateOpening(designId, openingId),
  createOrder: (input, analyticsOpeningId) =>
    client.createPublicGiftCertificateOrder(input, analyticsOpeningId),
  async createPayment(orderId, provider) {
    const intent = await client.createPublicGiftCertificatePaymentIntent(orderId, provider);
    return {
      ...intent,
      nextAction: { ...intent.nextAction, url: publicSiteUrl(intent.nextAction.url) },
    };
  },
  getBankTestProviders: async () =>
    (await client.getPublicGiftCertificateBankTestProviders()).providers,
  reconcileBankTest: (orderId) => client.reconcilePublicGiftCertificateBankTestPayment(orderId),
  getOrder: (orderId) => client.getPublicGiftCertificateOrder(orderId),
  downloadCertificate: (orderId) => client.downloadPublicGiftCertificate(orderId),
};

const mount = document.getElementById('phub-app');
if (!mount) throw new Error('Gift certificate mount element is missing');

createRoot(mount).render(
  <StrictMode>
    <GiftCertificatesPage gateway={gateway} surface="public" standalone />
  </StrictMode>,
);
