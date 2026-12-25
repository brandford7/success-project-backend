import 'reflect-metadata';
import { BadRequestException } from '@nestjs/common';
import { PaymentsController } from './payments.controller';
import { IS_PUBLIC_KEY } from '../common/decorators/public.decorator';

function build() {
  const paymentsService: any = {
    handleWebhook: jest.fn().mockResolvedValue(undefined),
    initializePayment: jest.fn().mockResolvedValue({}),
  };
  const config: any = {
    paystack: { publicKey: 'pk_paystack' },
    kora: {
      publicKey: 'pk_kora',
      encryptionKey: 'SECRET-ENCRYPTION-KEY',
      secretKey: 'SECRET-KEY',
    },
    nowPayments: { publicKey: 'pk_now', ipnSecret: 'SECRET-IPN' },
  };
  return {
    controller: new PaymentsController(paymentsService, config),
    paymentsService,
  };
}

describe('PaymentsController', () => {
  it('exposes only public keys on /payments/config', () => {
    const { controller } = build();
    const json = JSON.stringify(controller.getPaymentConfig());
    expect(json).toContain('pk_paystack');
    expect(json).not.toContain('SECRET');
    expect(json.toLowerCase()).not.toContain('encryption');
  });

  it('passes the RAW body buffer (not a re-serialised object) to signature verification', async () => {
    const { controller, paymentsService } = build();
    const raw = Buffer.from('{"event":"charge.success"}');
    await controller.handleWebhook('paystack', { rawBody: raw } as any, 'sig');
    expect(paymentsService.handleWebhook).toHaveBeenCalledWith(
      'paystack',
      raw,
      'sig',
    );
  });

  it('fails closed if the raw body is unavailable', async () => {
    const { controller, paymentsService } = build();
    await expect(
      controller.handleWebhook('paystack', {} as any, 'sig'),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(paymentsService.handleWebhook).not.toHaveBeenCalled();
  });

  it('rejects unknown gateway names', async () => {
    const { controller } = build();
    await expect(
      controller.handleWebhook('bitcoin', { rawBody: Buffer.from('') } as any),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('keeps checkout/verify authenticated and webhook/config public', () => {
    const proto: any = PaymentsController.prototype;
    expect(
      Reflect.getMetadata(IS_PUBLIC_KEY, proto.initializePayment),
    ).toBeUndefined();
    expect(
      Reflect.getMetadata(IS_PUBLIC_KEY, proto.verifyPayment),
    ).toBeUndefined();
    expect(Reflect.getMetadata(IS_PUBLIC_KEY, proto.handleWebhook)).toBe(true);
    expect(Reflect.getMetadata(IS_PUBLIC_KEY, proto.getPaymentConfig)).toBe(
      true,
    );
  });
});
