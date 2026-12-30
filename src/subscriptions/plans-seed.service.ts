import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { AppConfigService } from '../config/app-config.service';
import { Plan, PlanInterval } from './entities/plan.entity';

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
  }
}
