import { createHash } from 'node:crypto';

import type { GiftCertificateIssuanceDocument } from '@phub/database';
import type { ConsumeMessage } from 'amqplib';
import { describe, expect, it, vi } from 'vitest';

import {
  deriveFormattedGiftCertificateCode,
  deriveGiftCertificateActivationCode,
  GIFT_CERTIFICATE_ISSUER_QUEUE,
  registerGiftCertificateIssuerConsumer,
} from './gift-certificate-issuer-consumer.js';

describe('gift certificate issuer consumer', () => {
  it('derives a stable short display code from the tenant and certificate', () => {
    const input = {
      secret: 'test-gift-certificate-activation-secret',
      tenantId: '11111111-1111-4111-8111-111111111111',
      certificateId: '22222222-2222-4222-8222-222222222222',
    };
    const first = deriveGiftCertificateActivationCode(input);
    expect(first).toBe(deriveGiftCertificateActivationCode(input));
    expect(first).toMatch(/^PhuL02-[A-Z0-9]{6}$/);
    expect(
      deriveGiftCertificateActivationCode({ ...input, certificateId: input.tenantId }),
    ).not.toBe(first);
    expect(
      deriveGiftCertificateActivationCode({ ...input, tenantId: input.certificateId }),
    ).not.toBe(first);
    expect(deriveFormattedGiftCertificateCode(input, 'PhuB', 500_000)).toBe('PhuB-5000-2YYRMJFH');
    expect(deriveFormattedGiftCertificateCode(input, 'PhuB', 500_050)).toBe(
      'PhuB-5000.50-2YYRMJFH',
    );
  });

  it.each(['previous', 'short', 'formatted', 'unknown'] as const)(
    'matches a %s saved digest before resuming the PDF',
    async (format) => {
      const tenantId = '11111111-1111-4111-8111-111111111111';
      const certificateId = '22222222-2222-4222-8222-222222222222';
      const orderId = '33333333-3333-4333-8333-333333333333';
      const paymentId = '44444444-4444-4444-8444-444444444444';
      const eventId = '55555555-5555-4555-8555-555555555555';
      const correlationId = 'test-issuance-recovery';
      const activationSecret = 'test-gift-certificate-activation-secret';
      const code = {
        previous: 'PHGC-2134-6543-D670-9AB3-ED03-4530',
        short: deriveGiftCertificateActivationCode({
          secret: activationSecret,
          tenantId,
          certificateId,
        }),
        formatted: 'PhuB-5000.50-2YYRMJFH',
        unknown: 'unexpected-code',
      }[format];
      const document = {
        tenantId,
        eventId,
        correlationId,
        certificateId,
        certificateNumber: 'PH-GC-2222222222224222',
        activationTokenDigest: createHash('sha256').update(code.toUpperCase()).digest('hex'),
        codePrefix: format === 'formatted' ? 'PhuB' : null,
        orderId,
        orderNumber: 'GC-TEST-ORDER',
        recipientName: 'Test',
        recipientEmail: 'recipient@example.test',
        recipientMessage: null,
        designTitle: 'Test',
        designImageUrl: '',
        codeXPercent: 5.1,
        codeYPercent: 88,
        amountXPercent: 78.3,
        amountYPercent: 88,
        amountMinor: format === 'formatted' ? 500_050 : 500_000,
        currency: 'RUB',
        policy: {
          validityStart: 'ISSUE',
          validityDays: 365,
          activationDeadlineDays: null,
          scheduledDeliveryEnabled: false,
          emailAttachmentEnabled: false,
        },
        deliveryAvailableAt: '2026-12-10T12:00:00Z',
      } satisfies GiftCertificateIssuanceDocument;
      const prepareIssuance = vi.fn().mockResolvedValue({ outcome: 'prepared', document });
      const completeIssuance = vi.fn().mockResolvedValue('issued');
      const putPdf = vi.fn().mockResolvedValue(undefined);
      const message = {
        content: Buffer.from(
          JSON.stringify({
            id: eventId,
            type: 'commerce.payment.confirmed.v1',
            aggregateId: orderId,
            tenantId,
            occurredAt: document.deliveryAvailableAt,
            correlationId,
            payload: { orderId, paymentId },
          }),
        ),
      } as ConsumeMessage;
      let deliver: ((message: ConsumeMessage) => void) | undefined;
      const channel = {
        assertQueue: vi.fn(),
        bindQueue: vi.fn(),
        prefetch: vi.fn(),
        consume: vi.fn((_queue: string, handler: (message: ConsumeMessage) => void) => {
          deliver = handler;
          return { consumerTag: 'test' };
        }),
        ack: vi.fn(),
        nack: vi.fn(),
      };
      await registerGiftCertificateIssuerConsumer({
        channel: channel as never,
        repository: { prepareIssuance, completeIssuance } as never,
        store: { putPdf } as never,
        activationSecret,
        logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as never,
      });
      expect(deliver).toBeDefined();
      deliver?.(message);

      if (format === 'unknown') {
        await vi.waitFor(() => expect(channel.nack).toHaveBeenCalledWith(message, false, true));
        expect(putPdf).not.toHaveBeenCalled();
        expect(completeIssuance).not.toHaveBeenCalled();
      } else {
        await vi.waitFor(() => expect(channel.ack).toHaveBeenCalledWith(message));
        expect(putPdf).toHaveBeenCalledOnce();
        expect(completeIssuance).toHaveBeenCalledWith(
          expect.objectContaining({ certificateId, eventId }),
        );
      }
    },
  );

  it('uses a durable bounded queue for verified payment facts only', async () => {
    const channel = {
      assertQueue: vi.fn().mockResolvedValue({}),
      bindQueue: vi.fn().mockResolvedValue({}),
      prefetch: vi.fn().mockResolvedValue(undefined),
      consume: vi.fn().mockResolvedValue({ consumerTag: 'gift-certificate-issuer-test' }),
    };
    await expect(
      registerGiftCertificateIssuerConsumer({
        channel: channel as never,
        repository: {} as never,
        store: {} as never,
        activationSecret: 'test-gift-certificate-activation-secret',
        logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as never,
      }),
    ).resolves.toBe('gift-certificate-issuer-test');
    expect(channel.assertQueue).toHaveBeenCalledWith(GIFT_CERTIFICATE_ISSUER_QUEUE, {
      durable: true,
      arguments: {
        'x-queue-type': 'quorum',
        'x-delivery-limit': 5,
        'x-dead-letter-exchange': 'phub.dead-letter',
      },
    });
    expect(channel.bindQueue).toHaveBeenCalledWith(
      GIFT_CERTIFICATE_ISSUER_QUEUE,
      'phub.events',
      'commerce.payment.confirmed.v1',
    );
  });
});
