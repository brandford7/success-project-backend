import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { EmailService } from '../email/email.service';
import { SubscriptionAuditAction } from '../subscriptions/entities/subscription-audit-log.entity';
import { hasVipAccess } from '../subscriptions/entitlement';
import { SubscriptionsService } from '../subscriptions/subscriptions.service';
import { User } from '../users/entities/user.entity';
import { Partner } from './entities/partner.entity';
import {
  RewardClaim,
  type RewardClaimStatus,
} from './entities/reward-claim.entity';
import {
  REWARD_ACCOUNT_ID_RE,
  REWARD_NOTE_MAX,
  REWARD_REASON_MAX,
  REWARD_VIP_DAYS,
} from './promotions.constants';
import type { CreateRewardClaimDto } from './booking.dto';

export interface MyRewardClaimView {
  id: string;
  partner: { id: string; name: string };
  accountId: string;
  status: RewardClaimStatus;
  createdAt: Date;
  reviewedAt: Date | null;
  /** Only for a rejected claim: the reason the member was sent. */
  reason: string | null;
}

export interface AdminRewardClaimView extends MyRewardClaimView {
  note: string | null;
  user: {
    id: string;
    email: string | null;
    phoneNumber: string | null;
    vipExpiresAt: Date | null;
  };
  reviewedBy: string | null;
}

const PAGE_SIZE = 50;

/** "7 VIP days free" for a new bookmaker account opened through our link. */
export function normaliseAccountId(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const v = raw.replace(/\s+/g, '').toUpperCase();
  return REWARD_ACCOUNT_ID_RE.test(v) ? v : null;
}

const isUniqueViolation = (err: unknown) =>
  (err as { code?: string }).code === '23505';

@Injectable()
export class RewardClaimsService {
  private readonly logger = new Logger(RewardClaimsService.name);

  constructor(
    @InjectRepository(RewardClaim)
    private readonly claims: Repository<RewardClaim>,
    @InjectRepository(Partner) private readonly partners: Repository<Partner>,
    @InjectRepository(User) private readonly users: Repository<User>,
    private readonly subscriptions: SubscriptionsService,
    private readonly email: EmailService,
  ) {}

  // ===========================================================================
  // Member
  // ===========================================================================

  async submit(
    user: Pick<User, 'id'>,
    dto: CreateRewardClaimDto,
  ): Promise<MyRewardClaimView> {
    const accountId = normaliseAccountId(dto.accountId);
    if (!accountId) {
      throw new BadRequestException(
        'Account ID must be 3 to 40 letters, digits or dashes',
      );
    }
    const note = dto.note?.trim() ? dto.note.trim() : null;
    if (note && note.length > REWARD_NOTE_MAX) {
      throw new BadRequestException(
        `The note can be at most ${REWARD_NOTE_MAX} characters`,
      );
    }
    const partner = await this.partners.findOne({
      where: { id: dto.partnerId },
    });
    if (!partner || !partner.active) {
      throw new NotFoundException('This bookmaker is not in the reward');
    }

    const mine = await this.claims.find({ where: { userId: user.id } });
    if (mine.some((c) => c.status === 'approved')) {
      throw new ConflictException(
        'You have already received the sign-up reward. It is one per member.',
      );
    }
    if (mine.some((c) => c.status === 'pending')) {
      throw new ConflictException(
        'You already have a request waiting for review. We check requests once a day.',
      );
    }
    const taken = await this.claims
      .createQueryBuilder('c')
      .where('c.partnerId = :pid', { pid: partner.id })
      .andWhere('c.accountId = :acc', { acc: accountId })
      .andWhere(`c.status <> 'rejected'`)
      .getCount();
    if (taken > 0) {
      throw new ConflictException(
        `This ${partner.name} account ID has already been sent.`,
      );
    }

    try {
      const saved = await this.claims.save(
        this.claims.create({
          userId: user.id,
          partnerId: partner.id,
          accountId,
          note,
          status: 'pending',
        }),
      );
      saved.partner = partner;
      return this.toMine(saved);
    } catch (err) {
      // The partial unique indexes close the race between two submits.
      if (isUniqueViolation(err)) {
        throw new ConflictException(
          'This request was already sent. Check the status below.',
        );
      }
      throw err;
    }
  }

  async mine(userId: string): Promise<{ items: MyRewardClaimView[] }> {
    const rows = await this.claims.find({
      where: { userId },
      relations: { partner: true },
      order: { createdAt: 'DESC' },
      take: 20,
    });
    return { items: rows.map((r) => this.toMine(r)) };
  }

  // ===========================================================================
  // Admin
  // ===========================================================================

  async adminList(
    status: RewardClaimStatus | undefined,
    page = 1,
  ): Promise<{
    items: AdminRewardClaimView[];
    total: number;
    page: number;
    pageSize: number;
    pending: number;
  }> {
    const qb = this.claims
      .createQueryBuilder('c')
      .leftJoinAndSelect('c.partner', 'p')
      .leftJoinAndSelect('c.user', 'u')
      .orderBy('c.createdAt', status === 'pending' ? 'ASC' : 'DESC')
      .skip((page - 1) * PAGE_SIZE)
      .take(PAGE_SIZE);
    if (status) qb.where('c.status = :status', { status });
    const [[rows, total], pending] = await Promise.all([
      qb.getManyAndCount(),
      this.claims.count({ where: { status: 'pending' } }),
    ]);
    return {
      items: rows.map((r) => this.toAdmin(r)),
      total,
      page,
      pageSize: PAGE_SIZE,
      pending,
    };
  }

  /**
   * Approve: marks the claim approved (only from pending, atomically), then
   * adds 7 VIP days through the same audited admin grant as
   * POST /users/:id/grant-vip and /extend-vip (a live VIP period is extended
   * from its current end). If the grant fails the claim goes back to pending.
   */
  async approve(
    adminId: string,
    id: string,
  ): Promise<AdminRewardClaimView & { vipEndsAt: Date }> {
    const claim = await this.mustFind(id);
    if (claim.status !== 'pending') {
      throw new ConflictException(`This claim is already ${claim.status}`);
    }
    const already = await this.claims.count({
      where: { userId: claim.userId, status: 'approved' },
    });
    if (already > 0) {
      throw new ConflictException(
        'This member already received the sign-up reward (one per member). Reject this claim instead.',
      );
    }
    const user = await this.users.findOne({ where: { id: claim.userId } });
    if (!user) throw new NotFoundException('User not found');

    let res: { affected?: number | null };
    try {
      res = await this.claims.update(
        { id, status: 'pending' },
        { status: 'approved', reviewedBy: adminId, reviewedAt: new Date() },
      );
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw new ConflictException(
          'This member already has an approved claim for this bookmaker',
        );
      }
      throw err;
    }
    if (!res.affected) {
      throw new ConflictException('This claim was reviewed a moment ago');
    }

    const partnerName = claim.partner?.name ?? 'the bookmaker';
    let vipEndsAt: Date;
    try {
      const sub = await this.subscriptions.adminGrantDuration(
        adminId,
        claim.userId,
        REWARD_VIP_DAYS,
        hasVipAccess(user)
          ? SubscriptionAuditAction.ADMIN_EXTEND
          : SubscriptionAuditAction.ADMIN_GRANT,
        `Sign-up reward: ${partnerName} account ${claim.accountId} (claim ${claim.id})`,
      );
      vipEndsAt = new Date(sub.currentPeriodEnd);
    } catch (err) {
      await this.claims.update(
        { id, status: 'approved' },
        { status: 'pending', reviewedBy: null, reviewedAt: null },
      );
      throw err;
    }

    if (user.email) {
      void this.email
        .sendRewardApprovedEmail(
          user.email,
          partnerName,
          REWARD_VIP_DAYS,
          vipEndsAt,
        )
        .catch((e: unknown) =>
          this.logger.error(
            `Reward approval email failed: ${(e as Error).message}`,
          ),
        );
    }
    const fresh = await this.mustFind(id);
    return { ...this.toAdmin(fresh), vipEndsAt };
  }

  async reject(
    adminId: string,
    id: string,
    reasonRaw: string,
  ): Promise<AdminRewardClaimView> {
    const reason = (reasonRaw ?? '').trim();
    if (reason.length < 3 || reason.length > REWARD_REASON_MAX) {
      throw new BadRequestException(
        `Give a reason (3 to ${REWARD_REASON_MAX} characters); the member is sent it`,
      );
    }
    const claim = await this.mustFind(id);
    if (claim.status !== 'pending') {
      throw new ConflictException(`This claim is already ${claim.status}`);
    }
    const res = await this.claims.update(
      { id, status: 'pending' },
      {
        status: 'rejected',
        reviewedBy: adminId,
        reviewedAt: new Date(),
        reviewNote: reason,
      },
    );
    if (!res.affected) {
      throw new ConflictException('This claim was reviewed a moment ago');
    }
    const email = claim.user?.email;
    if (email) {
      void this.email
        .sendRewardRejectedEmail(
          email,
          claim.partner?.name ?? 'bookmaker',
          reason,
        )
        .catch((e: unknown) =>
          this.logger.error(
            `Reward rejection email failed: ${(e as Error).message}`,
          ),
        );
    }
    return this.toAdmin(await this.mustFind(id));
  }

  // ===========================================================================
  // Helpers
  // ===========================================================================

  private async mustFind(id: string): Promise<RewardClaim> {
    const c = await this.claims.findOne({
      where: { id },
      relations: { partner: true, user: true },
    });
    if (!c) throw new NotFoundException('Claim not found');
    return c;
  }

  private toMine(c: RewardClaim): MyRewardClaimView {
    return {
      id: c.id,
      partner: { id: c.partnerId, name: c.partner?.name ?? '' },
      accountId: c.accountId,
      status: c.status,
      createdAt: c.createdAt,
      reviewedAt: c.reviewedAt,
      reason: c.status === 'rejected' ? c.reviewNote : null,
    };
  }

  private toAdmin(c: RewardClaim): AdminRewardClaimView {
    return {
      ...this.toMine(c),
      note: c.note,
      user: {
        id: c.userId,
        email: c.user?.email ?? null,
        phoneNumber: c.user?.phoneNumber ?? null,
        vipExpiresAt: c.user?.vipExpiresAt ?? null,
      },
      reviewedBy: c.reviewedBy,
    };
  }
}
