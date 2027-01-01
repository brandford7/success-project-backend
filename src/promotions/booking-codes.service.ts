import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { Tip, TipStatus } from '../tips/entities/tip.entity';
import { BookingCode } from './entities/booking-code.entity';
import { Partner } from './entities/partner.entity';
import {
  BookingPartnerInfo,
  BookingPlacement,
  BookingTipInfo,
  buildSlips,
  earliestKickoff,
  latestKickoff,
  normaliseBookingCode,
  productOdds,
  PublicSlip,
} from './booking-codes';
import {
  BOOKING_ADMIN_LOOKBACK_MS,
  BOOKING_PICKER_WINDOW_MS,
} from './promotions.constants';
import type { CreateBookingCodeDto } from './booking.dto';

export interface AdminBookingTip {
  id: string;
  match: string;
  league: string;
  pick: string;
  odds: number;
  kickoffTime: Date;
  isVip: boolean;
  status: string;
  /** Scheduled tip not published yet: its code stays hidden until it is. */
  scheduled: boolean;
}

export interface AdminBookingCodeView {
  id: string;
  code: string;
  label: string;
  isVip: boolean;
  totalOdds: number | null;
  validUntil: Date;
  live: boolean;
  createdAt: Date;
  partner: { id: string; name: string; slug: string; promoCode: string | null };
  tips: AdminBookingTip[];
}

const PARTNER_FIELDS: Array<keyof Partner> = [
  'id',
  'name',
  'slug',
  'active',
  'countries',
  'startsAt',
  'endsAt',
  'sortOrder',
  'logoHash',
  'logoWidth',
  'logoHeight',
  'promoCode',
];

@Injectable()
export class BookingCodesService {
  constructor(
    @InjectRepository(BookingCode)
    private readonly codes: Repository<BookingCode>,
    @InjectRepository(Partner) private readonly partners: Repository<Partner>,
    @InjectRepository(Tip) private readonly tips: Repository<Tip>,
  ) {}

  // ===========================================================================
  // Public
  // ===========================================================================

  async listSlips(opts: {
    placement: BookingPlacement;
    tipId: string | null;
    country: string | null;
    vip: boolean;
    now?: Date;
  }): Promise<{ placement: BookingPlacement; slips: PublicSlip[] }> {
    const now = opts.now ?? new Date();
    const { placement } = opts;
    const empty = { placement, slips: [] as PublicSlip[] };
    if (placement === 'tip' && !opts.tipId) return empty;
    if (placement === 'vip' && !opts.vip) return empty;

    const qb = this.codes
      .createQueryBuilder('c')
      .where('c.validUntil > :now', { now })
      .orderBy('c.validUntil', 'ASC')
      .take(100);
    // VIP codes are never even read for a viewer without VIP.
    if (!opts.vip || (placement !== 'vip' && placement !== 'tip')) {
      qb.andWhere('c.isVip = false');
    }
    if (placement === 'vip') qb.andWhere('c.isVip = true');
    if (placement === 'tip') {
      qb.andWhere(':tipId = ANY(c.tipIds)', { tipId: opts.tipId });
    }
    const rows = await qb.getMany();
    if (!rows.length) return empty;

    const partnerIds = [...new Set(rows.map((r) => r.partnerId))];
    const tipIds = [...new Set(rows.flatMap((r) => r.tipIds))];
    const [partners, tips] = await Promise.all([
      this.partners.find({
        where: { id: In(partnerIds) },
        select: PARTNER_FIELDS,
      }),
      this.tips
        .createQueryBuilder('t')
        .select([
          't.id',
          't.match',
          't.league',
          't.pick',
          't.odds',
          't.kickoffTime',
          't.isVip',
          't.status',
        ])
        .where('t.id IN (:...ids)', { ids: tipIds })
        .andWhere('t.withdrawnAt IS NULL')
        .andWhere('(t.publishAt IS NULL OR t.publishAt <= :now)', { now })
        .getMany(),
    ]);
    const partnerMap = new Map<string, BookingPartnerInfo>(
      partners.map((p) => [p.id, p as BookingPartnerInfo]),
    );
    const tipMap = new Map<string, BookingTipInfo>(
      tips.map((t) => [
        t.id,
        {
          id: t.id,
          match: t.match,
          league: t.league,
          pick: t.pick,
          odds: Number(t.odds),
          kickoffTime: new Date(t.kickoffTime),
          isVip: t.isVip,
          status: t.status,
        },
      ]),
    );
    return {
      placement,
      slips: buildSlips(rows, partnerMap, tipMap, {
        placement,
        tipId: opts.tipId,
        country: opts.country,
        vip: opts.vip,
        now,
      }),
    };
  }

  // ===========================================================================
  // Admin
  // ===========================================================================

  /** Tips the admin can put in a slip: still to play, kicking off within 48 h. */
  async pickerTips(now = new Date()): Promise<{ items: AdminBookingTip[] }> {
    const rows = await this.tips
      .createQueryBuilder('t')
      .where('t.status = :status', { status: TipStatus.PENDING })
      .andWhere('t.withdrawnAt IS NULL')
      .andWhere('t.kickoffTime > :now', { now })
      .andWhere('t.kickoffTime <= :until', {
        until: new Date(now.getTime() + BOOKING_PICKER_WINDOW_MS),
      })
      .orderBy('t.kickoffTime', 'ASC')
      .addOrderBy('t.match', 'ASC')
      .take(200)
      .getMany();
    return { items: rows.map((t) => this.toAdminTip(t, now)) };
  }

  /** Today's codes: live ones and those that expired in the last 24 h. */
  async adminList(
    now = new Date(),
  ): Promise<{ items: AdminBookingCodeView[] }> {
    const rows = await this.codes
      .createQueryBuilder('c')
      .leftJoinAndSelect('c.partner', 'p')
      .where('c.validUntil > :since', {
        since: new Date(now.getTime() - BOOKING_ADMIN_LOOKBACK_MS),
      })
      .orderBy('c.createdAt', 'DESC')
      .take(200)
      .getMany();
    const tipIds = [...new Set(rows.flatMap((r) => r.tipIds))];
    const tips = tipIds.length
      ? await this.tips.find({ where: { id: In(tipIds) } })
      : [];
    const tipMap = new Map(tips.map((t) => [t.id, t]));
    return { items: rows.map((r) => this.toAdmin(r, tipMap, now)) };
  }

  async create(
    dto: CreateBookingCodeDto,
    now = new Date(),
  ): Promise<AdminBookingCodeView> {
    const code = normaliseBookingCode(dto.code);
    if (!code) {
      throw new BadRequestException(
        'Booking code must be 3 to 40 letters, digits or dashes',
      );
    }
    const partner = await this.partners.findOne({
      where: { id: dto.partnerId },
    });
    if (!partner) throw new NotFoundException('Partner not found');

    const ids = [...new Set(dto.tipIds.map((i) => i.toLowerCase()))];
    if (!ids.length) throw new BadRequestException('Tick at least one tip');
    const tips = await this.tips.find({ where: { id: In(ids) } });
    if (tips.length !== ids.length) {
      throw new BadRequestException('A tip in the list does not exist');
    }
    if (tips.some((t) => t.withdrawnAt)) {
      throw new BadRequestException('A tip in the list was withdrawn');
    }
    if (
      tips.some(
        (t) =>
          t.status !== TipStatus.PENDING ||
          new Date(t.kickoffTime).getTime() <= now.getTime(),
      )
    ) {
      throw new BadRequestException(
        'Every tip must still be to play: one has kicked off or is settled',
      );
    }
    const isVip = dto.isVip ?? false;
    if (!isVip && tips.some((t) => t.isVip)) {
      throw new BadRequestException(
        'This slip contains VIP tips. Tick "VIP slip" so only members see the code.',
      );
    }

    const earliest = earliestKickoff(tips)!;
    const latest = latestKickoff(tips)!;
    let validUntil = earliest;
    if (dto.validUntil) {
      validUntil = new Date(dto.validUntil);
      if (Number.isNaN(validUntil.getTime())) {
        throw new BadRequestException('validUntil is not a valid date');
      }
      if (validUntil.getTime() <= now.getTime()) {
        throw new BadRequestException('validUntil must be in the future');
      }
      if (validUntil.getTime() > latest.getTime()) {
        throw new BadRequestException(
          'validUntil cannot be after the last kickoff in the slip',
        );
      }
    }

    const dup = await this.codes
      .createQueryBuilder('c')
      .where('c.partnerId = :pid', { pid: partner.id })
      .andWhere('upper(c.code) = upper(:code)', { code })
      .andWhere('c.validUntil > :now', { now })
      .getCount();
    if (dup > 0) {
      throw new ConflictException(
        `${partner.name} code ${code} is already listed`,
      );
    }

    const totalOdds =
      dto.totalOdds != null
        ? Math.round(dto.totalOdds * 100) / 100
        : productOdds(tips.map((t) => t.odds));
    const saved = await this.codes.save(
      this.codes.create({
        partnerId: partner.id,
        code,
        label: dto.label.trim(),
        // Stored in kickoff order, which is the order shown everywhere.
        tipIds: [...tips]
          .sort(
            (a, b) =>
              new Date(a.kickoffTime).getTime() -
              new Date(b.kickoffTime).getTime(),
          )
          .map((t) => t.id),
        totalOdds,
        validUntil,
        isVip,
      }),
    );
    saved.partner = partner;
    return this.toAdmin(saved, new Map(tips.map((t) => [t.id, t])), now);
  }

  async remove(id: string): Promise<void> {
    const res = await this.codes.delete({ id });
    if (!res.affected) throw new NotFoundException('Booking code not found');
  }

  // ===========================================================================
  // Helpers
  // ===========================================================================

  private toAdminTip(t: Tip, now: Date): AdminBookingTip {
    return {
      id: t.id,
      match: t.match,
      league: t.league,
      pick: t.pick,
      odds: Number(t.odds),
      kickoffTime: t.kickoffTime,
      isVip: t.isVip,
      status: t.status,
      scheduled:
        !!t.publishAt && new Date(t.publishAt).getTime() > now.getTime(),
    };
  }

  private toAdmin(
    c: BookingCode,
    tips: Map<string, Tip>,
    now: Date,
  ): AdminBookingCodeView {
    return {
      id: c.id,
      code: c.code,
      label: c.label,
      isVip: c.isVip,
      totalOdds: c.totalOdds == null ? null : Number(c.totalOdds),
      validUntil: c.validUntil,
      live: new Date(c.validUntil).getTime() > now.getTime(),
      createdAt: c.createdAt,
      partner: {
        id: c.partnerId,
        name: c.partner?.name ?? '',
        slug: c.partner?.slug ?? '',
        promoCode: c.partner?.promoCode ?? null,
      },
      tips: c.tipIds
        .map((id) => tips.get(id))
        .filter((t): t is Tip => !!t)
        .map((t) => this.toAdminTip(t, now)),
    };
  }
}
