import { createHmac } from 'crypto';
import { CryptoGateway } from './crypto.gateway';
import { PaymentGateway } from '../enums/payment-gateway.enum';

const config: any = {
  nowPayments: { apiKey: 'k', ipnSecret: 'now-ipn' },
  frontendUrl: 'http://f',
  backendUrl: 'http://b',
};

function sortedJson(o: Record<string, unknown>): string {
  return JSON.stringify(
    Object.fromEntries(
      Object.entries(o).sort(([a], [b]) => a.localeCompare(b)),
    ),
  );
}

function ipn(payload: Record<string, unknown>) {
  const sig = createHmac('sha512', 'now-ipn')
    .update(sortedJson(payload))
    .digest('hex');
  return { body: Buffer.from(JSON.stringify(payload)), sig };
}

const base = {
  order_id: 'crypto_1',
  price_amount: 10,
  price_currency: 'usd',
  pay_amount: 10.2,
};

describe('CryptoGateway', () => {
  const http: any = { get: jest.fn(), post: jest.fn() };
  const gw = new CryptoGateway(config, http, {} as any);

  describe('webhook acceptance rules (regression: underpaid invoices granted full VIP)', () => {
    it('rejects partially_paid outright (never a success state)', async () => {
      const { body, sig } = ipn({
        ...base,
        payment_status: 'partially_paid',
        actually_paid: 5,
      });
      await expect(gw.handleWebhook(body, sig)).resolves.toBeNull();
    });

    it.each(['waiting', 'confirming', 'sending', 'failed', 'expired'])(
      'ignores non-final status %s',
      async (status) => {
        const { body, sig } = ipn({ ...base, payment_status: status });
        await expect(gw.handleWebhook(body, sig)).resolves.toBeNull();
      },
    );

    it('accepts finished + fully paid with the exact invoice price', async () => {
      const { body, sig } = ipn({
        ...base,
        payment_status: 'finished',
        actually_paid: 10.2,
      });
      const facts = await gw.handleWebhook(body, sig);
      expect(facts).toMatchObject({
        gateway: PaymentGateway.CRYPTO,
        gatewayReference: 'crypto_1',
        paidAmountMinor: 1000,
        currency: 'USD',
      });
    });

    it('scales the paid amount DOWN when actually_paid < pay_amount, so activation fails the amount check', async () => {
      const { body, sig } = ipn({
        ...base,
        payment_status: 'finished',
        actually_paid: 5.1, // half of what was requested
      });
      const facts = await gw.handleWebhook(body, sig);
      expect(facts?.paidAmountMinor).toBe(500);
      expect(facts?.paidAmountMinor).toBeLessThan(1000); // != expected 1000
    });

    it('does not treat an over-payment as an underpayment', async () => {
      const { body, sig } = ipn({
        ...base,
        payment_status: 'finished',
        actually_paid: 11,
      });
      expect((await gw.handleWebhook(body, sig))?.paidAmountMinor).toBe(1000);
    });
  });

  describe('verify (webhook-driven)', () => {
    it('never calls NOWPayments and never reports success on its own', async () => {
      const res = await gw.verify('crypto_1');
      expect(res.verified).toBe(false);
      expect(res.facts).toBeUndefined();
      expect(res.message).toMatch(/subscriptions\/me/);
      expect(http.get).not.toHaveBeenCalled();
    });
  });
});
