import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { AppConfigService } from '../config/app-config.service';
import { Badge, BadgeRuleType } from './entities/badge.entity';

@Injectable()
export class BadgesSeedService implements OnModuleInit {
  private readonly logger = new Logger(BadgesSeedService.name);

  constructor(
    @InjectRepository(Badge) private readonly badges: Repository<Badge>,
    private readonly config: AppConfigService,
  ) {}

  async onModuleInit(): Promise<void> {
    if (this.config.seedCatalogues) await this.seed();
  }

  async seed(): Promise<void> {
    const defaults: Array<
      Pick<Badge, 'code' | 'name' | 'description' | 'icon' | 'unlockRule'>
    > = [
      {
        code: 'first-win',
        name: 'First Win',
        description: 'Get your first prediction right',
        icon: 'check',
        unlockRule: { type: BadgeRuleType.PREDICTIONS_CORRECT, threshold: 1 },
      },
      {
        code: 'sharp-10',
        name: 'Sharp Shooter',
        description: '10 correct predictions',
        icon: 'target',
        unlockRule: { type: BadgeRuleType.PREDICTIONS_CORRECT, threshold: 10 },
      },
      {
        code: 'sharp-50',
        name: 'Sharpshooter Pro',
        description: '50 correct predictions',
        icon: 'crosshair',
        unlockRule: { type: BadgeRuleType.PREDICTIONS_CORRECT, threshold: 50 },
      },
      {
        code: 'hot-streak-3',
        name: 'Hot Streak',
        description: '3 correct predictions in a row',
        icon: 'flame',
        unlockRule: { type: BadgeRuleType.WIN_STREAK, threshold: 3 },
      },
      {
        code: 'hot-streak-5',
        name: 'On Fire',
        description: '5 correct predictions in a row',
        icon: 'fire',
        unlockRule: { type: BadgeRuleType.WIN_STREAK, threshold: 5 },
      },
      {
        code: 'hot-streak-10',
        name: 'Unstoppable',
        description: '10 correct predictions in a row',
        icon: 'bolt',
        unlockRule: { type: BadgeRuleType.WIN_STREAK, threshold: 10 },
      },
      {
        code: 'regular-7',
        name: 'Regular',
        description: '7-day login streak',
        icon: 'calendar',
        unlockRule: { type: BadgeRuleType.LOGIN_STREAK, threshold: 7 },
      },
      {
        code: 'devoted-30',
        name: 'Devoted',
        description: '30-day login streak',
        icon: 'heart',
        unlockRule: { type: BadgeRuleType.LOGIN_STREAK, threshold: 30 },
      },
      {
        code: 'points-500',
        name: 'Rising Star',
        description: 'Earn 500 points',
        icon: 'star',
        unlockRule: { type: BadgeRuleType.TOTAL_POINTS, threshold: 500 },
      },
      {
        code: 'points-2500',
        name: 'Veteran',
        description: 'Earn 2,500 points',
        icon: 'medal',
        unlockRule: { type: BadgeRuleType.TOTAL_POINTS, threshold: 2500 },
      },
      {
        code: 'points-10000',
        name: 'Legend',
        description: 'Earn 10,000 points',
        icon: 'trophy',
        unlockRule: { type: BadgeRuleType.TOTAL_POINTS, threshold: 10000 },
      },
    ];

    for (const d of defaults) {
      if (!(await this.badges.findOne({ where: { code: d.code } }))) {
        await this.badges.save(this.badges.create(d));
        this.logger.log(`Seeded badge: ${d.code}`);
      }
    }
  }
}
