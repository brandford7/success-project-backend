import { PaymentsService } from './payments.service';
import { PaymentGateway } from './enums/payment-gateway.enum';
import { TransactionStatus } from '../subscriptions/entities/transaction.entity';
import { fakePricing } from '../subscriptions/testing/fake-pricing';

function build(tx: unknown) {
  const gateway = {
    verify: jest.fn(),
    initialize: jest.fn(),
    handleWebhook: jest.fn(),
  };
  const subs: any = {
    getTransactionByReference: jest.fn().mockResolvedValue(tx),
    getSubscriptionById: jest.fn().mockResolvedValue({ id: 'sub-1' }),
    activateFromPayment: jest.fn(),
  };
  const service = new PaymentsService(
    gateway as any,
    gateway as any,
    gateway as any,
    subs,
    fakePricing().service,
  );
  return { service, gateway, subs };
}

describe('PaymentsService.verifyPayment ledger fast-path', () => {
  it('answers verified:true from the ledger once the webhook has activated (no gateway call, no re-activation)', async () => {
    const { service, gateway, subs } = build({
      userId: 'u1',
      status: TransactionStatus.SUCCEEDED,
      subscriptionId: 'sub-1',
    });
    const res = await service.verifyPayment(
      'u1',
      'crypto_1',
      PaymentGateway.CRYPTO,
    );
    expect(res).toMatchObject({
      verified: true,
      subscription: { id: 'sub-1' },
    });
    expect(gateway.verify).not.toHaveBeenCalled();
    expect(subs.activateFromPayment).not.toHaveBeenCalled();
  });

  it('for a pending crypto payment reports not-yet (webhook-driven), without activating', async () => {
    const { service, gateway, subs } = build({
      userId: 'u1',
      status: TransactionStatus.PENDING,
      subscriptionId: null,
    });
    gateway.verify.mockResolvedValue({
      verified: false,
      message: 'waiting for network',
    });
    const res = await service.verifyPayment(
      'u1',
      'crypto_1',
      PaymentGateway.CRYPTO,
    );
    expect(res).toEqual({ verified: false, message: 'waiting for network' });
    expect(subs.activateFromPayment).not.toHaveBeenCalled();
  });
});
