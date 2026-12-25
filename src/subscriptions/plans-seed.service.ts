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
        priceMinor: 5000,
        currency: 'GHS',
        interval: PlanInterval.DAY,
        intervalCount: 1,
        features: ['All VIP tips for 24 hours'],
      },
      {
        code: 'monthly',
        name: 'Monthly VIP',
        priceMinor: 50000,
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
        priceMinor: 100000,
        currency: 'GHS',
        interval: PlanInterval.MONTH,
        intervalCount: 3,
        features: ['Everything in Monthly', 'Save vs monthly price'],
      },
      {
        code: 'semiannual',
        name: '6-Month VIP',
        priceMinor: 200000,
        currency: 'GHS',
        interval: PlanInterval.MONTH,
        intervalCount: 6,
        features: ['Everything in Monthly', 'Best value per month'],
      },
      {
        code: 'annual',
        name: 'Annual VIP',
        priceMinor: 400000,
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
