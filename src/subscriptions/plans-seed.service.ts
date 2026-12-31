import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { AppConfigService } from '../config/app-config.service';
import { Plan, PlanInterval } from './entities/plan.entity';
import { PlanPrice } from './entities/plan-price.entity';
import { CurrencyGateway } from './entities/currency-gateway.entity';
import {
  BASE_CURRENCY,
  CHECKOUT_GATEWAYS,
  CURRENCIES,
  LOCAL_PRICES,
} from './pricing';

/**
 * Seeds the default plan catalogue, mirroring the previous hard-coded
 * `VipDuration` price map so existing VIP pricing doesn't change on upgrade —
 * just becomes data instead of a constant buried in each gateway file.
 */
@Injectable()
export class PlansSeedService implements OnModuleInit {
  private readonly logger = new Logger(PlansSeedService.name);

  constructor(
    @InjectRepository(Plan) private readonly plans: Repository<Plan>,
    @InjectRepository(PlanPrice)
    private readonly prices: Repository<PlanPrice>,
    @InjectRepository(CurrencyGateway)
    private readonly currencyGateways: Repository<CurrencyGateway>,
    private readonly config: AppConfigService,
  ) {}

  async onModuleInit(): Promise<void> {
    if (!this.config.seedCatalogues) return;
    await this.seedDefaultPlans();
  }

  async seedDefaultPlans(): Promise<void> {
    const defaults: Array<Partial<Plan>> = [
      {
        code: 'daily',
        name: 'Daily VIP',
        priceMinor: 3000,
        currency: 'GHS',
        interval: PlanInterval.DAY,
        intervalCount: 1,
        features: ['All VIP tips for 24 hours'],
      },
      {
        // Stored as 7 days: the plan interval is a DB enum (day/month/year).
        // The frontend shows it as "a week" (utils/planPeriod.ts).
        code: 'weekly',
        name: 'Weekly VIP',
        priceMinor: 8000,
        currency: 'GHS',
        interval: PlanInterval.DAY,
        intervalCount: 7,
        features: ['All VIP tips for 7 days', 'Detailed match analysis'],
      },
      {
        code: 'monthly',
        name: 'Monthly VIP',
        priceMinor: 20000,
        currency: 'GHS',
        interval: PlanInterval.MONTH,
        intervalCount: 1,
        isPopular: true,
        features: [
          'All VIP tips',
          'Detailed match analysis',
          'Priority support',
        ],
      },
      {
        code: 'quarterly',
        name: '3-Month VIP',
        priceMinor: 50000,
        currency: 'GHS',
        interval: PlanInterval.MONTH,
        intervalCount: 3,
        features: ['Everything in Monthly', 'Save vs monthly price'],
      },
      {
        code: 'semiannual',
        name: '6-Month VIP',
        priceMinor: 90000,
        currency: 'GHS',
        interval: PlanInterval.MONTH,
        intervalCount: 6,
        features: ['Everything in Monthly', 'Best value per month'],
      },
      {
        code: 'annual',
        name: 'Annual VIP',
        priceMinor: 150000,
        currency: 'GHS',
        interval: PlanInterval.YEAR,
        intervalCount: 1,
        features: ['Everything in Monthly', 'Maximum savings'],
      },
    ];

    for (const planData of defaults) {
      const exists = await this.plans.findOne({
        where: { code: planData.code },
      });
      if (!exists) {
        await this.plans.save(this.plans.create(planData));
        this.logger.log(`Seeded plan: ${planData.code}`);
      }
    }
    await this.seedPrices();
  }

  /**
   * Price rows and gateway switches for an empty database (an existing one
   * gets them from migration PlanPrices1796800000000). Insert-if-missing
   * only, so an admin's edits are never overwritten on boot. New currency x
   * gateway pairs start off; GHS starts on for every gateway, as before.
   */
  async seedPrices(): Promise<void> {
    const plans = await this.plans.find();
    for (const plan of plans) {
      const wanted: Array<[string, number]> = [];
      if (plan.currency === BASE_CURRENCY && plan.priceMinor > 0) {
        wanted.push([BASE_CURRENCY, plan.priceMinor]);
      }
      for (const [currency, major] of Object.entries(
        LOCAL_PRICES[plan.code] ?? {},
      )) {
        wanted.push([currency, major * 100]);
      }
      for (const [currency, priceMinor] of wanted) {
        await this.prices
          .createQueryBuilder()
          .insert()
          .values({ planId: plan.id, currency, priceMinor, isActive: true })
          .orIgnore()
          .execute();
      }
    }
    for (const currency of CURRENCIES) {
      for (const gateway of CHECKOUT_GATEWAYS) {
        await this.currencyGateways
          .createQueryBuilder()
          .insert()
          .values({ currency, gateway, enabled: currency === BASE_CURRENCY })
          .orIgnore()
          .execute();
      }
    }
  }
}
