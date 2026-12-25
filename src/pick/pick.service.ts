import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Pick } from './entities/pick.entity';
import { canonicalCatalogue, canonicalPick } from '../tips/markets';

@Injectable()
export class PicksService {
  constructor(
    @InjectRepository(Pick)
    private readonly pickRepository: Repository<Pick>,
  ) {}

  async findAll(): Promise<Pick[]> {
    return this.pickRepository.find({
      order: { usageCount: 'DESC', name: 'ASC' },
    });
  }

  async getPopularPicks(limit: number = 15): Promise<Pick[]> {
    return this.pickRepository.find({
      order: { usageCount: 'DESC' },
      take: limit,
    });
  }

  /** Atomic upsert: concurrent increments can no longer lose updates or double-insert. */
  async incrementUsage(pickName: string, category: string): Promise<void> {
    const c = canonicalPick(pickName, category);
    pickName = c.pick;
    category = c.category;
    await this.pickRepository.query(
      `INSERT INTO picks (name, category, "usageCount") VALUES ($1, $2, 1)
       ON CONFLICT (name, category) DO UPDATE SET "usageCount" = picks."usageCount" + 1`,
      [pickName, category],
    );
  }

  async seedCommonPicks(): Promise<void> {
    // The canonical catalogue (tips/markets.ts): human labels per market.
    await this.pickRepository
      .createQueryBuilder()
      .insert()
      .values(canonicalCatalogue())
      .orIgnore()
      .execute();
  }
}
