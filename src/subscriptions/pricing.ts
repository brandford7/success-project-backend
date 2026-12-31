/**
 * VIP prices in several currencies: the pure rules (unit-tested in
 * pricing.spec.ts). PricingService loads the rows and applies these.
 *
 *  - A plan has one price per currency (plan_prices). GHS is the base and is
 *    mirrored on plans.priceMinor / plans.currency for older readers.
 *  - Each currency x gateway pair is switched on or off by the admin
 *    (currency_gateways). GHS starts on for every gateway (as before); every
 *    other pair starts off, because the owner has not yet confirmed which
 *    currencies the Paystack and Kora accounts can collect.
 *  - Crypto (NOWPayments) always charges USD: for GHS it converts the GHS
 *    price (the existing path), for any other currency it charges the plan's
 *    own USD price, so it needs an active USD price.
 *  - A currency is offered only when at least one plan can be bought in it
 *    (an active price and an enabled gateway). Otherwise visitors get GHS, so
 *    nothing changes until the owner switches a currency on.
 */

export const CURRENCIES = [
  'GHS',
  'NGN',
  'KES',
  'USD',
  'ZAR',
  'XOF',
  'XAF',
] as const;
export type Currency = (typeof CURRENCIES)[number];
export const BASE_CURRENCY: Currency = 'GHS';

export const CHECKOUT_GATEWAYS = ['paystack', 'kora', 'crypto'] as const;
export type CheckoutGateway = (typeof CHECKOUT_GATEWAYS)[number];

export const isCurrency = (v: unknown): v is Currency =>
  typeof v === 'string' && (CURRENCIES as readonly string[]).includes(v);

export const isCheckoutGateway = (v: unknown): v is CheckoutGateway =>
  typeof v === 'string' && (CHECKOUT_GATEWAYS as readonly string[]).includes(v);

/** Default currency for a visitor's country (ISO alpha-2, or null when unknown). */
export function currencyForCountry(
  country: string | null | undefined,
): Currency {
  switch ((country ?? '').toUpperCase()) {
    case 'GH':
      return 'GHS';
    case 'NG':
      return 'NGN';
    case 'KE':
      return 'KES';
    default:
      return 'USD';
  }
}

/**
 * Admin input in major units ("12", "12.5", "1,250.00") -> minor units.
 * Null when not a positive amount with at most 2 decimals. String maths, so
 * "0.29" never becomes 28 minor units.
 */
export function parseMajorToMinor(input: unknown): number | null {
  const raw =
    typeof input === 'number'
      ? String(input)
      : typeof input === 'string'
        ? input
        : '';
  const s = raw.trim().replace(/,/g, '');
  const m = /^(\d{1,9})(?:\.(\d{1,2}))?$/.exec(s);
  if (!m) return null;
  const minor = Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0'));
  if (!Number.isSafeInteger(minor) || minor <= 0 || minor > 2_000_000_000)
    return null;
  return minor;
}

export interface PlanLike {
  id: string;
  code: string;
  isActive: boolean;
  priceMinor: number;
  currency: string;
}

export interface PriceRow {
  planId: string;
  currency: string;
  priceMinor: number;
  isActive: boolean;
}

export interface GatewayRow {
  currency: string;
  gateway: string;
  enabled: boolean;
}

export interface PricingData {
  plans: PlanLike[];
  prices: PriceRow[];
  gateways: GatewayRow[];
}

/** Active price of a plan in a currency, or null. GHS falls back to the plan's base price when no GHS row exists. */
export function activePrice(
  data: PricingData,
  plan: PlanLike,
  currency: string,
): number | null {
  const row = data.prices.find(
    (p) => p.planId === plan.id && p.currency === currency,
  );
  if (row) return row.isActive && row.priceMinor > 0 ? row.priceMinor : null;
  if (
    currency === BASE_CURRENCY &&
    plan.currency === BASE_CURRENCY &&
    plan.priceMinor > 0
  ) {
    return plan.priceMinor;
  }
  return null;
}

export function gatewayEnabled(
  data: PricingData,
  currency: string,
  gateway: string,
): boolean {
  return data.gateways.some(
    (g) => g.currency === currency && g.gateway === gateway && g.enabled,
  );
}

export interface Charge {
  /** What the visitor sees and chose. */
  displayCurrency: Currency;
  displayAmountMinor: number;
  /** What the gateway is asked to charge (differs only for crypto outside GHS). */
  chargeCurrency: string;
  chargeAmountMinor: number;
}

/** The charge for one plan, currency and gateway, or a reason it cannot be bought. */
export function chargeFor(
  data: PricingData,
  plan: PlanLike,
  currency: Currency,
  gateway: CheckoutGateway,
): { ok: true; charge: Charge } | { ok: false; reason: string } {
  if (!gatewayEnabled(data, currency, gateway)) {
    return {
      ok: false,
      reason: `Paying in ${currency} with ${gateway} is not available`,
    };
  }
  const display = activePrice(data, plan, currency);
  if (display == null) {
    return { ok: false, reason: `This plan has no ${currency} price` };
  }
  if (gateway === 'crypto' && currency !== BASE_CURRENCY) {
    const usd = activePrice(data, plan, 'USD');
    if (usd == null)
      return { ok: false, reason: 'Crypto needs a USD price for this plan' };
    return {
      ok: true,
      charge: {
        displayCurrency: currency,
        displayAmountMinor: display,
        chargeCurrency: 'USD',
        chargeAmountMinor: usd,
      },
    };
  }
  return {
    ok: true,
    charge: {
      displayCurrency: currency,
      displayAmountMinor: display,
      chargeCurrency: currency,
      chargeAmountMinor: display,
    },
  };
}

export interface CataloguePlan {
  planId: string;
  priceMinor: number;
  currency: Currency;
  gateways: CheckoutGateway[];
  /** Crypto's USD charge when it differs from the shown price (null for GHS, which converts at checkout). */
  cryptoUsdMinor: number | null;
}

/** Plans buyable in one currency, with the gateways that can take each. */
export function catalogue(
  data: PricingData,
  currency: Currency,
): CataloguePlan[] {
  const out: CataloguePlan[] = [];
  for (const plan of data.plans) {
    if (!plan.isActive) continue;
    const price = activePrice(data, plan, currency);
    if (price == null) continue;
    const gateways = CHECKOUT_GATEWAYS.filter(
      (g) => chargeFor(data, plan, currency, g).ok,
    );
    if (!gateways.length) continue;
    const crypto = gateways.includes('crypto')
      ? chargeFor(data, plan, currency, 'crypto')
      : null;
    out.push({
      planId: plan.id,
      priceMinor: price,
      currency,
      gateways,
      cryptoUsdMinor:
        crypto &&
        crypto.ok &&
        crypto.charge.chargeCurrency === 'USD' &&
        currency !== 'USD'
          ? crypto.charge.chargeAmountMinor
          : null,
    });
  }
  return out;
}

/** Currencies a visitor can pay in today (at least one buyable plan). GHS first, then the list order. */
export function availableCurrencies(data: PricingData): Currency[] {
  return CURRENCIES.filter((c) => catalogue(data, c).length > 0);
}

/**
 * The currency to show: the requested one if it is available, else the
 * country's default if available, else GHS (today's behaviour).
 */
export function resolveCurrency(
  data: PricingData,
  requested: string | null | undefined,
  country: string | null | undefined,
): Currency {
  const available = availableCurrencies(data);
  const req = typeof requested === 'string' ? requested.toUpperCase() : '';
  if (isCurrency(req) && available.includes(req)) return req;
  const local = currencyForCountry(country);
  if (available.includes(local)) return local;
  return BASE_CURRENCY;
}

/** Launch prices outside Ghana, in major units (same table as migration PlanPrices1796800000000). */
export const LOCAL_PRICES: Record<string, Partial<Record<Currency, number>>> = {
  daily: { USD: 2, NGN: 2000, KES: 200 },
  weekly: { USD: 5, NGN: 5000, KES: 550 },
  monthly: { USD: 12, NGN: 12000, KES: 1300 },
  quarterly: { USD: 30, NGN: 30000, KES: 3300 },
  semiannual: { USD: 55, NGN: 55000, KES: 6000 },
  annual: { USD: 90, NGN: 90000, KES: 9900 },
};
