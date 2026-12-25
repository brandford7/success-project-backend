import { BadRequestException } from '@nestjs/common';
import { createHmac } from 'crypto';
import { PaystackGateway } from './paystack.gateway';
import { KoraGateway } from './kora.gateway';
import { CryptoGateway } from './crypto.gateway';
import { PaymentGateway } from '../enums/payment-gateway.enum';

const config: any = {
  paystack: { secretKey: 'sk', webhookSecret: 'paystack-whsec' },
  kora: { secretKey: 'kora-sk' },
  nowPayments: { apiKey: 'k', ipnSecret: 'now-ipn' },
};
const http: any = {};
const users: any = {};

const sign = (algo: string, secret: string, body: string | Buffer) =>
  createHmac(algo, secret).update(body).digest('hex');

describe('Paystack webhook signature', () => {
  const gw = new PaystackGateway(config, http, users);
  const body = Buffer.from(
    JSON.stringify({
      event: 'charge.success',
      data: { reference: 'ref1', amount: 50000, currency: 'GHS' },
    }),
  );

  it('accepts a correct HMAC-SHA512 of the raw body and returns the verified facts', async () => {
    const facts = await gw.handleWebhook(
      body,
      sign('sha512', 'paystack-whsec', body),
    );
    expect(facts).toMatchObject({
      gateway: PaymentGateway.PAYSTACK,
      gatewayReference: 'ref1',
      paidAmountMinor: 50000,
      currency: 'GHS',
    });
  });

  it('rejects a missing signature', async () => {
    await expect(gw.handleWebhook(body, undefined)).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('rejects a signature made with the wrong secret', async () => {
    await expect(
      gw.handleWebhook(body, sign('sha512', 'attacker-secret', body)),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects a tampered body even when the signature was valid for the original', async () => {
    const sig = sign('sha512', 'paystack-whsec', body);
    const tampered = Buffer.from(body.toString().replace('50000', '1'));
    await expect(gw.handleWebhook(tampered, sig)).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('is sensitive to exact bytes (a re-serialised body would NOT verify)', async () => {
    const spaced = Buffer.from(
      JSON.stringify(JSON.parse(body.toString()), null, 2),
    );
    const sigOfOriginal = sign('sha512', 'paystack-whsec', body);
    await expect(
      gw.handleWebhook(spaced, sigOfOriginal),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects malformed (non-hex / wrong-length) signatures without throwing a 500', async () => {
    await expect(gw.handleWebhook(body, 'zzzz')).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(gw.handleWebhook(body, 'ab')).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('ignores validly-signed events that are not successful charges', async () => {
    const other = Buffer.from(
      JSON.stringify({ event: 'charge.failed', data: {} }),
    );
    await expect(
      gw.handleWebhook(other, sign('sha512', 'paystack-whsec', other)),
    ).resolves.toBeNull();
  });
});

describe('Korapay webhook signature (HMAC-SHA256 of data only, keyed with the secret key)', () => {
  const gw = new KoraGateway(config, http, users);
  const data = {
    reference: 'k1',
    status: 'success',
    amount: 500,
    currency: 'GHS',
  };
  const wire = (d: unknown = data) =>
    Buffer.from(JSON.stringify({ event: 'charge.success', data: d }));
  // Signed exactly as Korapay documents: JSON.stringify(req.body.data), hex.
  const documentedSig = (d: unknown, key = 'kora-sk') =>
    sign('sha256', key, JSON.stringify(d));

  it('accepts a payload signed the documented way and converts major units to minor units', async () => {
    const facts = await gw.handleWebhook(wire(), documentedSig(data));
    expect(facts).toMatchObject({
      gateway: PaymentGateway.KORA,
      gatewayReference: 'k1',
      paidAmountMinor: 50000,
      currency: 'GHS',
    });
  });

  it('rejects a signature computed over the whole raw body (the old, wrong scheme)', async () => {
    const body = wire();
    await expect(
      gw.handleWebhook(body, sign('sha256', 'kora-sk', body)),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects tampered data (amount changed after signing)', async () => {
    const sig = documentedSig(data);
    await expect(
      gw.handleWebhook(wire({ ...data, amount: 1 }), sig),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects a signature made with a different key', async () => {
    await expect(
      gw.handleWebhook(wire(), documentedSig(data, 'not-the-secret')),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects missing signature, missing data object, and non-JSON bodies', async () => {
    await expect(gw.handleWebhook(wire(), undefined)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    const noData = Buffer.from(JSON.stringify({ event: 'charge.success' }));
    await expect(
      gw.handleWebhook(noData, sign('sha256', 'kora-sk', 'undefined')),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      gw.handleWebhook(Buffer.from('not json'), 'abcd'),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('is not configured without KORA_SECRET_KEY (no separate webhook secret is needed)', async () => {
    const bare = new KoraGateway({ kora: {} } as any, http, users);
    await expect(
      bare.handleWebhook(wire(), documentedSig(data)),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('precision caveat: a wire number that does not round-trip through JSON.stringify fails closed', async () => {
    // Korapay signs the shortest-form serialisation. If the wire carried
    // "10.50" we re-serialise it as 10.5, so a signature made over the
    // literal wire text does not verify (rejected, never accepted).
    const wireText =
      '{"event":"charge.success","data":{"reference":"k2","status":"success","amount":10.50,"currency":"GHS"}}';
    const literalDataText =
      '{"reference":"k2","status":"success","amount":10.50,"currency":"GHS"}';
    await expect(
      gw.handleWebhook(
        Buffer.from(wireText),
        sign('sha256', 'kora-sk', literalDataText),
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    // ...while the same payload signed the documented (re-serialised) way passes.
    const facts = await gw.handleWebhook(
      Buffer.from(wireText),
      sign(
        'sha256',
        'kora-sk',
        JSON.stringify({
          reference: 'k2',
          status: 'success',
          amount: 10.5,
          currency: 'GHS',
        }),
      ),
    );
    expect(facts?.paidAmountMinor).toBe(1050);
  });

  it('ignores non-charge events after verifying them', async () => {
    const d = { reference: 'k3' };
    const body = Buffer.from(
      JSON.stringify({ event: 'transfer.success', data: d }),
    );
    await expect(gw.handleWebhook(body, documentedSig(d))).resolves.toBeNull();
  });
});

describe('NOWPayments IPN signature', () => {
  const gw = new CryptoGateway(config, http, users);
  const payload = {
    payment_status: 'finished',
    order_id: 'crypto_1',
    price_amount: 7.5,
    price_currency: 'usd',
  };
  // NOWPayments signs the JSON with keys sorted alphabetically.
  const sortedJson = JSON.stringify(
    Object.fromEntries(
      Object.entries(payload).sort(([a], [b]) => a.localeCompare(b)),
    ),
  );

  it('accepts a signature over the key-sorted payload regardless of wire key order', async () => {
    const wire = Buffer.from(
      JSON.stringify({
        price_currency: 'usd',
        order_id: 'crypto_1',
        price_amount: 7.5,
        payment_status: 'finished',
      }),
    );
    const facts = await gw.handleWebhook(
      wire,
      sign('sha512', 'now-ipn', sortedJson),
    );
    expect(facts).toMatchObject({
      gatewayReference: 'crypto_1',
      paidAmountMinor: 750,
      currency: 'USD',
    });
  });

  it('sorts NESTED objects too (e.g. a fee object), matching the NOWPayments guide/SDK', async () => {
    const nested = {
      payment_status: 'finished',
      order_id: 'crypto_2',
      price_amount: 7.5,
      price_currency: 'usd',
      fee: { withdrawalFee: 0, depositFee: 0.1, currency: 'btc' },
    };
    // Recursively key-sorted compact JSON, as NOWPayments signs it.
    const deepSort = (o: any): any =>
      Array.isArray(o)
        ? o.map(deepSort)
        : o && typeof o === 'object'
          ? Object.keys(o)
              .sort()
              .reduce((acc: any, k) => ((acc[k] = deepSort(o[k])), acc), {})
          : o;
    const sig = sign('sha512', 'now-ipn', JSON.stringify(deepSort(nested)));
    const facts = await gw.handleWebhook(
      Buffer.from(JSON.stringify(nested)), // wire order differs from sorted
      sig,
    );
    expect(facts).toMatchObject({ gatewayReference: 'crypto_2' });

    // A top-level-only sort (their short Node sample) is NOT what we verify
    // against: that signature must be rejected.
    const topOnly = JSON.stringify(
      Object.fromEntries(
        Object.entries(nested).sort(([x], [y]) => x.localeCompare(y)),
      ),
    );
    await expect(
      gw.handleWebhook(
        Buffer.from(JSON.stringify(nested)),
        sign('sha512', 'now-ipn', topOnly),
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects a bad signature', async () => {
    await expect(
      gw.handleWebhook(
        Buffer.from(JSON.stringify(payload)),
        sign('sha512', 'x', sortedJson),
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('returns null for non-final payment states', async () => {
    const waiting = { ...payload, payment_status: 'waiting' };
    const sorted = JSON.stringify(
      Object.fromEntries(
        Object.entries(waiting).sort(([a], [b]) => a.localeCompare(b)),
      ),
    );
    await expect(
      gw.handleWebhook(
        Buffer.from(JSON.stringify(waiting)),
        sign('sha512', 'now-ipn', sorted),
      ),
    ).resolves.toBeNull();
  });
});
