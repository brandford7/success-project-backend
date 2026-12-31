import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { PaymentsService } from './payments.service';
import { PaymentGateway } from './enums/payment-gateway.enum';
import { fakePricing } from '../subscriptions/testing/fake-pricing';

type Price = { amountMinor: number; currency: string };

function build(enabled: Array<[string, string]> = []) {
  const pricing = fakePricing({ enabled });
  const plan = pricing.plans.find((p) => p.code === 'monthly')!;
  const gateway = {
    // echoes what it was asked to charge, like the real adapters
    initialize: jest.fn((r: { price: Price; reference: string }) =>
      Promise.resolve({
        authorizationUrl: 'https://pay.test',
        reference: 'paystack_ref',
        gateway: 'paystack',
        expectedAmountMinor: r.price.amountMinor,
        expectedCurrency: r.price.currency,
      }),
    ),
    verify: jest.fn(),
    handleWebhook: jest.fn(),
  };
  const subs: any = {
    createPendingTransaction: jest.fn().mockResolvedValue({}),
    recordFailedCheckout: jest.fn().mockResolvedValue({}),
    getTransactionByReference: jest.fn(),
    activateFromPayment: jest.fn().mockResolvedValue({ id: 'sub-1' }),
  };
  const service = new PaymentsService(
    gateway as any,
    gateway as any,
    gateway as any,
    subs,
    pricing.service,
  );
  return { service, gateway, subs, plan };
}

describe('PaymentsService', () => {
  describe('initializePayment', () => {
    it('takes the price from the server-side plan, never from the caller', async () => {
      const { service, gateway, subs, plan } = build();
      await service.initializePayment('u1', 'monthly', PaymentGateway.PAYSTACK);

      const req = gateway.initialize.mock.calls[0][0];
      // no currency -> GHS, today's behaviour
      expect(req.price).toEqual({ amountMinor: 20000, currency: 'GHS' });
      expect(req).not.toHaveProperty('amount');
      // The ledger row records what the *gateway* will charge.
      expect(subs.createPendingTransaction).toHaveBeenCalledWith(
        'u1',
        plan,
        PaymentGateway.PAYSTACK,
        'paystack_ref',
        20000,
        'GHS',
      );
    });

    it('charges the NGN price from plan_prices once NGN is switched on for the gateway', async () => {
      const { service, gateway, subs } = build([['NGN', 'paystack']]);
      await service.initializePayment(
        'u1',
        'monthly',
        PaymentGateway.PAYSTACK,
        { currency: 'NGN' },
      );
      expect(gateway.initialize.mock.calls[0][0].price).toEqual({
        amountMinor: 1_200_000,
        currency: 'NGN',
      });
      const call = subs.createPendingTransaction.mock.calls[0];
      expect(call.slice(4)).toEqual([1_200_000, 'NGN']);
    });

    it('refuses a currency/gateway pair that is not switched on (no gateway call, no ledger row)', async () => {
      const { service, gateway, subs } = build([['NGN', 'kora']]);
      await expect(
        service.initializePayment('u1', 'monthly', PaymentGateway.PAYSTACK, {
          currency: 'NGN',
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(gateway.initialize).not.toHaveBeenCalled();
      expect(subs.createPendingTransaction).not.toHaveBeenCalled();
      expect(subs.recordFailedCheckout).not.toHaveBeenCalled();
    });

    it('refuses an unknown currency', async () => {
      const { service, gateway } = build();
      await expect(
        service.initializePayment('u1', 'monthly', PaymentGateway.PAYSTACK, {
          currency: 'EUR',
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(gateway.initialize).not.toHaveBeenCalled();
    });

    it('crypto outside GHS charges the USD price, in USD', async () => {
      const { service, gateway, subs } = build([['NGN', 'crypto']]);
      await service.initializePayment('u1', 'monthly', PaymentGateway.CRYPTO, {
        currency: 'NGN',
      });
      expect(gateway.initialize.mock.calls[0][0].price).toEqual({
        amountMinor: 1200,
        currency: 'USD',
      });
      expect(subs.createPendingTransaction.mock.calls[0].slice(4)).toEqual([
        1200,
        'USD',
      ]);
    });

    it('crypto in GHS still passes the GHS price for conversion', async () => {
      const { service, gateway } = build();
      await service.initializePayment('u1', 'monthly', PaymentGateway.CRYPTO);
      expect(gateway.initialize.mock.calls[0][0].price).toEqual({
        amountMinor: 20000,
        currency: 'GHS',
      });
    });

    it('keeps a FAILED row with the quoted amount and currency when the gateway cannot start', async () => {
      const { service, gateway, subs, plan } = build([['KES', 'kora']]);
      gateway.initialize.mockRejectedValue(
        new BadRequestException('Korapay is not configured'),
      );
      await expect(
        service.initializePayment('u1', 'monthly', PaymentGateway.KORA, {
          currency: 'KES',
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(subs.createPendingTransaction).not.toHaveBeenCalled();
      const [userId, p, gw, ref, amount, currency, reason] =
        subs.recordFailedCheckout.mock.calls[0];
      expect([userId, p, gw, amount, currency, reason]).toEqual([
        'u1',
        plan,
        PaymentGateway.KORA,
        130000,
        'KES',
        'Korapay is not configured',
      ]);
      expect(ref).toMatch(/^kora_/);
    });

    it('rejects an unsupported gateway', async () => {
      const { service } = build();
      await expect(
        service.initializePayment('u1', 'monthly', 'admin' as PaymentGateway),
      ).rejects.toBeInstanceOf(BadRequestException);
    });
  });

  describe('verifyPayment', () => {
    it("refuses to verify another user's reference (IDOR)", async () => {
      const { service, gateway, subs } = build();
      subs.getTransactionByReference.mockResolvedValue({
        userId: 'someone-else',
      });
      await expect(
        service.verifyPayment('u1', 'ref', PaymentGateway.PAYSTACK),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(gateway.verify).not.toHaveBeenCalled();
      expect(subs.activateFromPayment).not.toHaveBeenCalled();
    });

    it('rejects unknown references', async () => {
      const { service, subs } = build();
      subs.getTransactionByReference.mockResolvedValue(null);
      await expect(
        service.verifyPayment('u1', 'ref', PaymentGateway.PAYSTACK),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('does not activate when the gateway says the payment is not successful', async () => {
      const { service, gateway, subs } = build();
      subs.getTransactionByReference.mockResolvedValue({ userId: 'u1' });
      gateway.verify.mockResolvedValue({
        verified: false,
        message: 'abandoned',
      });
      const res = await service.verifyPayment(
        'u1',
        'ref',
        PaymentGateway.PAYSTACK,
      );
      expect(res.verified).toBe(false);
      expect(subs.activateFromPayment).not.toHaveBeenCalled();
    });

    it('activates from gateway-reported facts when verified', async () => {
      const { service, gateway, subs } = build();
      subs.getTransactionByReference.mockResolvedValue({ userId: 'u1' });
      const facts = { gatewayReference: 'ref', paidAmountMinor: 50000 };
      gateway.verify.mockResolvedValue({
        verified: true,
        message: 'ok',
        facts,
      });
      const res = await service.verifyPayment(
        'u1',
        'ref',
        PaymentGateway.PAYSTACK,
      );
      expect(res.verified).toBe(true);
      expect(subs.activateFromPayment).toHaveBeenCalledWith(facts);
    });
  });

  describe('handleWebhook', () => {
    it('ignores non-success events', async () => {
      const { service, gateway, subs } = build();
      gateway.handleWebhook.mockResolvedValue(null);
      await service.handleWebhook(
        PaymentGateway.PAYSTACK,
        Buffer.from('{}'),
        'sig',
      );
      expect(subs.activateFromPayment).not.toHaveBeenCalled();
    });

    it('lets signature failures propagate (so the gateway sees a 4xx)', async () => {
      const { service, gateway } = build();
      gateway.handleWebhook.mockRejectedValue(
        new BadRequestException('Invalid'),
      );
      await expect(
        service.handleWebhook(
          PaymentGateway.PAYSTACK,
          Buffer.from('{}'),
          'bad',
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('permanent failures (mismatch / unknown reference) are acknowledged, not retried', async () => {
      for (const err of [
        new BadRequestException('mismatch'),
        new NotFoundException('unknown ref'),
      ]) {
        const { service, gateway, subs } = build();
        gateway.handleWebhook.mockResolvedValue({ gatewayReference: 'ref' });
        subs.activateFromPayment.mockRejectedValue(err);
        await expect(
          service.handleWebhook(
            PaymentGateway.PAYSTACK,
            Buffer.from('{}'),
            'sig',
          ),
        ).resolves.toBeUndefined();
      }
    });

    it('transient failures are NOT swallowed: 503 so the gateway retries', async () => {
      const transient = [
        new Error('connection terminated unexpectedly'),
        Object.assign(new Error('could not serialize access'), {
          code: '40001',
        }),
        Object.assign(new Error('deadlock detected'), { code: '40P01' }),
      ];
      for (const err of transient) {
        const { service, gateway, subs } = build();
        gateway.handleWebhook.mockResolvedValue({ gatewayReference: 'ref' });
        subs.activateFromPayment.mockRejectedValue(err);
        await expect(
          service.handleWebhook(
            PaymentGateway.PAYSTACK,
            Buffer.from('{}'),
            'sig',
          ),
        ).rejects.toBeInstanceOf(ServiceUnavailableException);
      }
    });

    it('a redelivered webhook after a transient failure activates exactly once (idempotent path)', async () => {
      const { service, gateway, subs } = build();
      gateway.handleWebhook.mockResolvedValue({ gatewayReference: 'ref' });
      subs.activateFromPayment
        .mockRejectedValueOnce(new Error('db blip'))
        .mockResolvedValueOnce({ id: 'sub-1' });
      await expect(
        service.handleWebhook(PaymentGateway.PAYSTACK, Buffer.from('{}'), 's'),
      ).rejects.toBeInstanceOf(ServiceUnavailableException);
      await expect(
        service.handleWebhook(PaymentGateway.PAYSTACK, Buffer.from('{}'), 's'),
      ).resolves.toBeUndefined();
      expect(subs.activateFromPayment).toHaveBeenCalledTimes(2);
    });
  });
});
