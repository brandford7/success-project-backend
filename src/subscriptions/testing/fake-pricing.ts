import { PricingService } from '../pricing.service';
import { Plan, PlanInterval } from '../entities/plan.entity';
import { CHECKOUT_GATEWAYS, CURRENCIES, LOCAL_PRICES } from '../pricing';

/**
 * A real PricingService over in-memory rows (test helper): the standard six
 * plans, GHS prices, the NGN/KES/USD launch prices, and the gateway matrix
 * as seeded (GHS on, everything else off) unless `enabled` says otherwise.
 */
export function fakePricing(opts: { enabled?: Array<[string, string]> } = {}) {
  const ghs: Record<string, [number, PlanInterval, number]> = {
    daily: [3000, PlanInterval.DAY, 1],
    weekly: [8000, PlanInterval.DAY, 7],
    monthly: [20000, PlanInterval.MONTH, 1],
    quarterly: [50000, PlanInterval.MONTH, 3],
    semiannual: [90000, PlanInterval.MONTH, 6],
    annual: [150000, PlanInterval.YEAR, 1],
  };
  const plans: Plan[] = Object.entries(ghs).map(
    ([code, [priceMinor, interval, intervalCount]]) =>
      Object.assign(new Plan(), {
        id: `plan-${code}`,
        code,
        name: code,
        priceMinor,
        currency: 'GHS',
        interval,
        intervalCount,
        isActive: true,
        graceDays: 3,
      }),
  );
  const prices = plans.flatMap((p) => [
    { planId: p.id, currency: 'GHS', priceMinor: p.priceMinor, isActive: true },
    ...Object.entries(LOCAL_PRICES[p.code] ?? {}).map(([currency, major]) => ({
      planId: p.id,
      currency,
      priceMinor: major * 100,
      isActive: true,
    })),
  ]);
  const gateways = CURRENCIES.flatMap((currency) =>
    CHECKOUT_GATEWAYS.map((gateway) => ({
      currency,
      gateway,
      enabled:
        currency === 'GHS' ||
        (opts.enabled ?? []).some(([c, g]) => c === currency && g === gateway),
    })),
  );
  const store = new Map<string, unknown>();
  const cache = {
    get: jest.fn((k: string) => Promise.resolve(store.get(k))),
    set: jest.fn((k: string, v: unknown) => {
      store.set(k, v);
      return Promise.resolve();
    }),
  };
  const planRepo = {
    find: jest.fn(() => Promise.resolve(plans)),
    findOne: jest.fn(({ where }: { where: { id?: string } }) =>
      Promise.resolve(plans.find((p) => p.id === where.id) ?? null),
    ),
  };
  const priceRepo = { find: jest.fn(() => Promise.resolve(prices)) };
  const gatewayRepo = {
    find: jest.fn(() => Promise.resolve(gateways)),
    upsert: jest.fn(
      (row: { currency: string; gateway: string; enabled: boolean }) => {
        const g = gateways.find(
          (x) => x.currency === row.currency && x.gateway === row.gateway,
        );
        if (g) g.enabled = row.enabled;
        return Promise.resolve();
      },
    ),
  };
  const service = new PricingService(
    planRepo as never,
    priceRepo as never,
    gatewayRepo as never,
    {} as never,
    cache as never,
  );
  return { service, plans, prices, gateways, cache };
}
