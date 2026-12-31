import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import type { Cache } from 'cache-manager';
import { DataSource, Repository } from 'typeorm';
import { Plan } from './entities/plan.entity';
import { PlanPrice } from './entities/plan-price.entity';
import { CurrencyGateway } from './entities/currency-gateway.entity';
import {
  BASE_CURRENCY,
  CHECKOUT_GATEWAYS,
  CURRENCIES,
  availableCurrencies,
  catalogue,
  chargeFor,
  currencyForCountry,
  isCheckoutGateway,
  isCurrency,
  parseMajorToMinor,
  resolveCurrency,
  type Charge,
  type CheckoutGateway,
  type Currency,
  type PricingData,
} from './pricing';

const VERSION_KEY = 'pricing:version';
const VERSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const DATA_TTL_MS = 5 * 60 * 1000;
const newGeneration = () =>
  Date.now() * 1000 + Math.floor(Math.random() * 1000);

/** A plan as the public catalogue shows it in one currency. */
export type LocalisedPlan = Plan & {
  /** Gateways that can take this plan in this currency. */
  gateways: CheckoutGateway[];
  /** Crypto's USD charge when it differs from the shown price, else null. */
  cryptoUsdMinor: number | null;
};

export interface PricingView {
  currency: Currency;
  /** Currency the visitor's country maps to (before availability). */
  countryCurrency: Currency;
  currencies: Currency[];
  plans: LocalisedPlan[];
}

export interface Quote {
  plan: Plan;
  gateway: CheckoutGateway;
  charge: Charge;
}

/**
 * Plan prices per currency and the currency x gateway switches. Reads are
 * cached under a version key (same pattern as the tips cache), bumped by
 * every admin edit.
 */
@Injectable()
export class PricingService {
  constructor(
    @InjectRepository(Plan) private readonly plans: Repository<Plan>,
    @InjectRepository(PlanPrice)
    private readonly prices: Repository<PlanPrice>,
    @InjectRepository(CurrencyGateway)
    private readonly gateways: Repository<CurrencyGateway>,
    private readonly dataSource: DataSource,
    @Inject(CACHE_MANAGER) private readonly cache: Cache,
  ) {}

  // --- cache -----------------------------------------------------------------

  private async version(): Promise<number> {
    const v = await this.cache.get<number>(VERSION_KEY);
    if (typeof v === 'number') return v;
    const fresh = newGeneration();
    await this.cache.set(VERSION_KEY, fresh, VERSION_TTL_MS);
    return fresh;
  }

  async invalidate(): Promise<void> {
    const prev = (await this.cache.get<number>(VERSION_KEY)) ?? 0;
    await this.cache.set(
      VERSION_KEY,
      Math.max(newGeneration(), prev + 1),
      VERSION_TTL_MS,
    );
  }

  /**
   * Every plan (active or not), price row and gateway switch. Cached for the
   * catalogue; `fresh` (checkout) always reads the database, so a pair the
   * admin just switched off is refused at once on every instance.
   */
  private async data(
    fresh = false,
  ): Promise<{ data: PricingData; plans: Plan[] }> {
    const key = `pricing:data:${await this.version()}`;
    if (!fresh) {
      const hit = await this.cache.get<{ data: PricingData; plans: Plan[] }>(
        key,
      );
      if (hit) return hit;
    }
    const [plans, prices, gateways] = await Promise.all([
      this.plans.find({ order: { priceMinor: 'ASC' } }),
      this.prices.find(),
      this.gateways.find(),
    ]);
    const value = {
      plans,
      data: {
        plans: plans.map((p) => ({
          id: p.id,
          code: p.code,
          isActive: p.isActive,
          priceMinor: p.priceMinor,
          currency: p.currency,
        })),
        prices: prices.map((p) => ({
          planId: p.planId,
          currency: p.currency,
          priceMinor: p.priceMinor,
          isActive: p.isActive,
        })),
        gateways: gateways.map((g) => ({
          currency: g.currency,
          gateway: g.gateway,
          enabled: g.enabled,
        })),
      },
    };
    if (!fresh) await this.cache.set(key, value, DATA_TTL_MS);
    return value;
  }

  // --- public ----------------------------------------------------------------

  /**
   * The catalogue in the visitor's currency: the requested currency when it
   * is available, else the country's, else GHS. Only buyable plans.
   */
  async view(
    requested: string | null | undefined,
    country: string | null | undefined,
  ): Promise<PricingView> {
    const { data, plans } = await this.data();
    const currency = resolveCurrency(data, requested, country);
    const byId = new Map(plans.map((p) => [p.id, p]));
    const localised: LocalisedPlan[] = catalogue(data, currency)
      .map((c) => {
        const plan = byId.get(c.planId)!;
        return Object.assign(Object.create(Plan.prototype) as Plan, plan, {
          priceMinor: c.priceMinor,
          currency: c.currency,
          gateways: c.gateways,
          cryptoUsdMinor: c.cryptoUsdMinor,
        });
      })
      .sort((a, b) => a.priceMinor - b.priceMinor);
    return {
      currency,
      countryCurrency: currencyForCountry(country),
      currencies: availableCurrencies(data),
      plans: localised,
    };
  }

  /**
   * The server-side price for a checkout. Refuses a currency/gateway pair the
   * admin has not switched on and a plan without an active price in that
   * currency. The client never supplies an amount.
   */
  async quote(
    planCode: string,
    currency: string | null | undefined,
    gateway: string,
  ): Promise<Quote> {
    const cur = (currency ?? BASE_CURRENCY).toUpperCase();
    if (!isCurrency(cur)) {
      throw new BadRequestException(`Unsupported currency: ${cur}`);
    }
    if (!isCheckoutGateway(gateway)) {
      throw new BadRequestException(`Unsupported payment gateway: ${gateway}`);
    }
    const { data, plans } = await this.data(true);
    const plan = plans.find((p) => p.code === planCode && p.isActive);
    if (!plan) {
      throw new NotFoundException(`Plan "${planCode}" not found or inactive`);
    }
    const result = chargeFor(data, plan, cur, gateway);
    if (!result.ok) throw new BadRequestException(result.reason);
    return { plan, gateway, charge: result.charge };
  }

  // --- admin -----------------------------------------------------------------

  async adminOverview() {
    const [plans, prices, gateways] = await Promise.all([
      this.plans.find({ order: { priceMinor: 'ASC' } }),
      this.prices.find(),
      this.gateways.find(),
    ]);
    const data: PricingData = {
      plans,
      prices,
      gateways,
    };
    return {
      currencies: CURRENCIES,
      gateways: CHECKOUT_GATEWAYS,
      // admin-grant plans (custom-Nd, priced 0) are not for sale
      plans: plans
        .filter((p) => !p.code.startsWith('custom-'))
        .map((p) => ({
          id: p.id,
          code: p.code,
          name: p.name,
          isActive: p.isActive,
          interval: p.interval,
          intervalCount: p.intervalCount,
          prices: Object.fromEntries(
            CURRENCIES.map((c) => {
              const row = prices.find(
                (r) => r.planId === p.id && r.currency === c,
              );
              return [
                c,
                row
                  ? { priceMinor: row.priceMinor, isActive: row.isActive }
                  : null,
              ];
            }),
          ),
        })),
      matrix: CURRENCIES.flatMap((currency) =>
        CHECKOUT_GATEWAYS.map((gateway) => ({
          currency,
          gateway,
          enabled: gateways.some(
            (g) =>
              g.currency === currency && g.gateway === gateway && g.enabled,
          ),
        })),
      ),
      available: availableCurrencies(data),
    };
  }

  /**
   * Creates or updates one plan price. `amount` is in major units with at
   * most 2 decimals and must be positive. A GHS edit is mirrored onto
   * plans.priceMinor (the base price older readers use).
   */
  async setPrice(input: {
    planId: string;
    currency: string;
    amount?: string | number;
    isActive?: boolean;
  }) {
    if (!isCurrency(input.currency)) {
      throw new BadRequestException(`Unsupported currency: ${input.currency}`);
    }
    const plan = await this.plans.findOne({ where: { id: input.planId } });
    if (!plan) throw new NotFoundException('Plan not found');
    const currency = input.currency;
    let priceMinor: number | undefined;
    if (input.amount !== undefined) {
      const parsed = parseMajorToMinor(input.amount);
      if (parsed == null) {
        throw new BadRequestException(
          'Price must be more than 0 with at most 2 decimals',
        );
      }
      priceMinor = parsed;
    }

    const saved = await this.dataSource.transaction(async (m) => {
      const repo = m.getRepository(PlanPrice);
      let row = await repo.findOne({ where: { planId: plan.id, currency } });
      if (!row) {
        if (priceMinor === undefined) {
          throw new BadRequestException(
            `Set a ${currency} price before switching it on`,
          );
        }
        row = repo.create({
          planId: plan.id,
          currency,
          priceMinor,
          isActive: input.isActive ?? true,
        });
      } else {
        if (priceMinor !== undefined) row.priceMinor = priceMinor;
        if (input.isActive !== undefined) row.isActive = input.isActive;
      }
      row = await repo.save(row);
      if (currency === BASE_CURRENCY && priceMinor !== undefined) {
        await m
          .getRepository(Plan)
          .update({ id: plan.id }, { priceMinor, currency: BASE_CURRENCY });
      }
      return row;
    });
    await this.invalidate();
    return {
      planId: saved.planId,
      currency: saved.currency,
      priceMinor: saved.priceMinor,
      isActive: saved.isActive,
    };
  }

  async setGateway(input: {
    currency: string;
    gateway: string;
    enabled: boolean;
  }) {
    if (!isCurrency(input.currency)) {
      throw new BadRequestException(`Unsupported currency: ${input.currency}`);
    }
    if (!isCheckoutGateway(input.gateway)) {
      throw new BadRequestException(`Unsupported gateway: ${input.gateway}`);
    }
    await this.gateways.upsert(
      {
        currency: input.currency,
        gateway: input.gateway,
        enabled: input.enabled,
      },
      ['currency', 'gateway'],
    );
    await this.invalidate();
    return {
      currency: input.currency,
      gateway: input.gateway,
      enabled: input.enabled,
    };
  }
}
