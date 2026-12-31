import {
  availableCurrencies,
  catalogue,
  chargeFor,
  currencyForCountry,
  parseMajorToMinor,
  resolveCurrency,
} from './pricing';
import { fakePricing } from './testing/fake-pricing';

/** The pure rules run on the same rows fakePricing builds. */
function data(enabled: Array<[string, string]> = []) {
  const f = fakePricing({ enabled });
  return {
    ...f,
    data: { plans: f.plans, prices: f.prices, gateways: f.gateways },
  };
}

describe('pricing rules', () => {
  it('maps countries to currencies: NG, KE, GH, everyone else USD', () => {
    expect(currencyForCountry('NG')).toBe('NGN');
    expect(currencyForCountry('ke')).toBe('KES');
    expect(currencyForCountry('GH')).toBe('GHS');
    expect(currencyForCountry('IN')).toBe('USD');
    expect(currencyForCountry(null)).toBe('USD');
  });

  describe('parseMajorToMinor (admin price input)', () => {
    it.each([
      ['12', 1200],
      ['12.5', 1250],
      ['12.05', 1205],
      ['0.29', 29],
      ['1,250.00', 125000],
      [90000, 9_000_000],
    ])('%p -> %p', (input, minor) => {
      expect(parseMajorToMinor(input)).toBe(minor);
    });

    it.each(['0', '0.00', '-5', '12.345', 'abc', '', '1e3', null])(
      'refuses %p (zero, negative, more than 2 decimals, not a number)',
      (input) => {
        expect(parseMajorToMinor(input)).toBeNull();
      },
    );
  });

  describe('as seeded (only GHS switched on)', () => {
    const { data: d } = data();

    it('offers GHS only, exactly as before', () => {
      expect(availableCurrencies(d)).toEqual(['GHS']);
      const ghs = catalogue(d, 'GHS');
      expect(ghs.map((p) => p.priceMinor)).toEqual([
        3000, 8000, 20000, 50000, 90000, 150000,
      ]);
      expect(ghs[0].gateways).toEqual(['paystack', 'kora', 'crypto']);
      expect(catalogue(d, 'NGN')).toEqual([]);
    });

    it('falls back to GHS for a Nigerian visitor while NGN is off', () => {
      expect(resolveCurrency(d, null, 'NG')).toBe('GHS');
      expect(resolveCurrency(d, 'NGN', 'NG')).toBe('GHS');
      expect(resolveCurrency(d, null, 'US')).toBe('GHS');
    });

    it('refuses every pair outside GHS', () => {
      const monthly = d.plans.find((p) => p.code === 'monthly')!;
      for (const c of ['NGN', 'KES', 'USD'] as const) {
        for (const g of ['paystack', 'kora', 'crypto'] as const) {
          expect(chargeFor(d, monthly, c, g).ok).toBe(false);
        }
      }
    });
  });

  describe('after NGN is switched on for Paystack', () => {
    const { data: d } = data([['NGN', 'paystack']]);

    it('shows NGN to a Nigerian visitor, with Paystack only', () => {
      expect(availableCurrencies(d)).toEqual(['GHS', 'NGN']);
      expect(resolveCurrency(d, null, 'NG')).toBe('NGN');
      const ngn = catalogue(d, 'NGN');
      expect(ngn.find((p) => p.planId === 'plan-monthly')).toMatchObject({
        priceMinor: 1_200_000,
        currency: 'NGN',
        gateways: ['paystack'],
        cryptoUsdMinor: null,
      });
    });

    it('still gives a Ghanaian GHS, and an unavailable request falls back to the country, then GHS', () => {
      expect(resolveCurrency(d, null, 'GH')).toBe('GHS');
      expect(resolveCurrency(d, 'KES', 'NG')).toBe('NGN');
      expect(resolveCurrency(d, 'KES', 'KE')).toBe('GHS');
      expect(resolveCurrency(d, 'GHS', 'NG')).toBe('GHS');
    });
  });

  describe('crypto', () => {
    it('outside GHS it charges the plan USD price, in USD', () => {
      const { data: d } = data([['KES', 'crypto']]);
      const monthly = d.plans.find((p) => p.code === 'monthly')!;
      expect(chargeFor(d, monthly, 'KES', 'crypto')).toEqual({
        ok: true,
        charge: {
          displayCurrency: 'KES',
          displayAmountMinor: 130000,
          chargeCurrency: 'USD',
          chargeAmountMinor: 1200,
        },
      });
      expect(
        catalogue(d, 'KES').find((p) => p.planId === 'plan-monthly')
          ?.cryptoUsdMinor,
      ).toBe(1200);
    });

    it('needs an active USD price', () => {
      const { data: d } = data([['KES', 'crypto']]);
      d.prices.find(
        (p) => p.planId === 'plan-monthly' && p.currency === 'USD',
      )!.isActive = false;
      const monthly = d.plans.find((p) => p.code === 'monthly')!;
      expect(chargeFor(d, monthly, 'KES', 'crypto').ok).toBe(false);
    });

    it('in GHS it keeps the GHS price for the existing conversion path', () => {
      const { data: d } = data();
      const daily = d.plans.find((p) => p.code === 'daily')!;
      expect(chargeFor(d, daily, 'GHS', 'crypto')).toMatchObject({
        ok: true,
        charge: { chargeCurrency: 'GHS', chargeAmountMinor: 3000 },
      });
    });
  });

  it('an inactive price hides that plan in that currency only', () => {
    const { data: d } = data([['USD', 'kora']]);
    d.prices.find(
      (p) => p.planId === 'plan-daily' && p.currency === 'USD',
    )!.isActive = false;
    expect(catalogue(d, 'USD').map((p) => p.planId)).not.toContain(
      'plan-daily',
    );
    expect(catalogue(d, 'GHS').map((p) => p.planId)).toContain('plan-daily');
  });
});

describe('PricingService', () => {
  it('view(): localised plans, the switcher list and the GHS fallback', async () => {
    const { service } = fakePricing();
    const v = await service.view(null, 'NG');
    expect(v).toMatchObject({
      currency: 'GHS',
      countryCurrency: 'NGN',
      currencies: ['GHS'],
    });
    expect(v.plans[0]).toMatchObject({
      code: 'daily',
      priceMinor: 3000,
      currency: 'GHS',
    });
    expect(typeof v.plans[0].durationDays).toBe('function');
  });

  it('view(): NGN once switched on, cache refreshed by the admin toggle', async () => {
    const { service } = fakePricing();
    expect((await service.view(null, 'NG')).currency).toBe('GHS');
    await service.setGateway({
      currency: 'NGN',
      gateway: 'paystack',
      enabled: true,
    });
    const v = await service.view(null, 'NG');
    expect(v.currency).toBe('NGN');
    expect(v.currencies).toEqual(['GHS', 'NGN']);
    expect(v.plans.find((p) => p.code === 'monthly')).toMatchObject({
      priceMinor: 1_200_000,
      currency: 'NGN',
      gateways: ['paystack'],
    });
  });

  it('quote(): server-side amount; refuses disabled pairs, unknown currencies and gateways', async () => {
    const { service } = fakePricing({ enabled: [['USD', 'kora']] });
    await expect(service.quote('annual', 'USD', 'kora')).resolves.toMatchObject(
      {
        charge: { chargeCurrency: 'USD', chargeAmountMinor: 9000 },
      },
    );
    await expect(
      service.quote('annual', undefined, 'paystack'),
    ).resolves.toMatchObject({
      charge: { chargeCurrency: 'GHS', chargeAmountMinor: 150000 },
    });
    await expect(service.quote('annual', 'USD', 'paystack')).rejects.toThrow(
      /not available/,
    );
    await expect(service.quote('annual', 'EUR', 'kora')).rejects.toThrow(
      /Unsupported currency/,
    );
    await expect(service.quote('annual', 'GHS', 'admin')).rejects.toThrow(
      /Unsupported payment gateway/,
    );
    await expect(service.quote('nope', 'GHS', 'kora')).rejects.toThrow(
      /not found/,
    );
  });

  it('setPrice(): refuses zero, negative and 3-decimal prices', async () => {
    const { service } = fakePricing();
    for (const amount of ['0', '-1', '1.234']) {
      await expect(
        service.setPrice({ planId: 'plan-daily', currency: 'NGN', amount }),
      ).rejects.toThrow(/more than 0 with at most 2 decimals/);
    }
    await expect(
      service.setPrice({ planId: 'plan-daily', currency: 'EUR', amount: '5' }),
    ).rejects.toThrow(/Unsupported currency/);
  });
});
