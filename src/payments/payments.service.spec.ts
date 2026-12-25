import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { PaymentsService } from './payments.service';
import { PaymentGateway } from './enums/payment-gateway.enum';
import { Plan, PlanInterval } from '../subscriptions/entities/plan.entity';

const plan = Object.assign(new Plan(), {
  id: 'plan-1',
  code: 'monthly',
  name: 'Monthly VIP',
  priceMinor: 50000,
  currency: 'GHS',
  interval: PlanInterval.MONTH,
  intervalCount: 1,
});

function build() {
  const gateway = {
    initialize: jest.fn().mockResolvedValue({
      authorizationUrl: 'https://pay.test',
      reference: 'paystack_ref',
      gateway: 'paystack',
      expectedAmountMinor: 50000,
      expectedCurrency: 'GHS',
    }),
    verify: jest.fn(),
    handleWebhook: jest.fn(),
  };
  const subs: any = {
    getPlanByCode: jest.fn().mockResolvedValue(plan),
    createPendingTransaction: jest.fn().mockResolvedValue({}),
    getTransactionByReference: jest.fn(),
    activateFromPayment: jest.fn().mockResolvedValue({ id: 'sub-1' }),
  };
  const service = new PaymentsService(
    gateway as any,
    gateway as any,
    gateway as any,
    subs,
  );
  return { service, gateway, subs };
}

describe('PaymentsService', () => {
  describe('initializePayment', () => {
    it('takes the price from the server-side plan, never from the caller', async () => {
      const { service, gateway, subs } = build();
      await service.initializePayment('u1', 'monthly', PaymentGateway.PAYSTACK);

      expect(subs.getPlanByCode).toHaveBeenCalledWith('monthly');
      const req = gateway.initialize.mock.calls[0][0];
      expect(req.plan.priceMinor).toBe(50000);
      expect(req).not.toHaveProperty('amount');
      // The ledger row records what the *gateway* will charge.
      expect(subs.createPendingTransaction).toHaveBeenCalledWith(
        'u1',
        plan,
        PaymentGateway.PAYSTACK,
        'paystack_ref',
        50000,
        'GHS',
      );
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
