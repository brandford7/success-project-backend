import { ApiProperty } from '@nestjs/swagger';
import { Tip } from '../../tips/entities/tip.entity';
import { Plan } from '../../subscriptions/entities/plan.entity';
import { Subscription } from '../../subscriptions/entities/subscription.entity';
import { Transaction } from '../../subscriptions/entities/transaction.entity';
import { Prediction } from '../../gamification/entities/prediction.entity';
import { Badge } from '../../gamification/entities/badge.entity';
import { LeaderboardPeriod } from '../../gamification/entities/leaderboard-entry.entity';

/**
 * Typed response shapes used ONLY for OpenAPI documentation
 * (`@ApiOkResponse({ type })`). Handlers still return plain objects; these
 * classes describe exactly what is on the wire so `/api/docs-json` can be
 * code-generated against.
 */

export class PaginationMetaDto {
  @ApiProperty({ example: 120 }) total!: number;
  @ApiProperty({ example: 1 }) page!: number;
  @ApiProperty({ example: 20 }) limit!: number;
  @ApiProperty({ example: 6 }) totalPages!: number;
}

// --- tips -------------------------------------------------------------------

/** Public creator reference: id only (email/phone are never exposed). */
export class TipCreatorDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
}

export class PaginatedTipsDto {
  @ApiProperty({ type: () => Tip, isArray: true }) data!: Tip[];
  @ApiProperty({ type: () => PaginationMetaDto }) meta!: PaginationMetaDto;
}

export class TipRecordItemDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ enum: ['won', 'lost', 'void'] }) status!: string;
  @ApiProperty({ type: String, format: 'date-time' }) kickoffTime!: Date;
  @ApiProperty({ example: 'Hearts of Oak vs Kotoko' }) match!: string;
}

export class TipRecordDto {
  @ApiProperty({
    enum: ['free', 'all'],
    description:
      'What was actually counted ("free" unless the caller is VIP/admin and asked for all)',
  })
  access!: 'free' | 'all';
  @ApiProperty() won!: number;
  @ApiProperty() lost!: number;
  @ApiProperty() void!: number;
  @ApiProperty({ description: 'won + lost + void' }) total!: number;
  @ApiProperty({ type: () => TipRecordItemDto, isArray: true })
  recent!: TipRecordItemDto[];
}

export class TipLeagueFacetDto {
  @ApiProperty({ example: 'Premier League' }) league!: string;
  @ApiProperty({
    nullable: true,
    type: String,
    example: 'England',
    description: 'null when the league name exists in more than one country',
  })
  country!: string | null;
  @ApiProperty({ example: 12 }) count!: number;
}

export class TipDayFacetDto {
  @ApiProperty({ example: '2026-12-25', description: 'UTC (= Ghana time) day' })
  date!: string;
  @ApiProperty({ example: 4 }) count!: number;
}

export class TipFacetsDto {
  @ApiProperty({ enum: ['UTC'] }) timezone!: 'UTC';
  @ApiProperty({ description: 'Tips matching the filters except league' })
  total!: number;
  @ApiProperty({
    type: () => TipLeagueFacetDto,
    isArray: true,
    description: 'Sorted by count desc, then name; ignores the selected league',
  })
  leagues!: TipLeagueFacetDto[];
  @ApiProperty({
    type: () => TipDayFacetDto,
    isArray: true,
    description: '15 entries, today-7 .. today+7; ignores startDate/endDate',
  })
  days!: TipDayFacetDto[];
  @ApiProperty({
    type: () => TipMarketFacetDto,
    isArray: true,
    description:
      'Every market hub (btts, over-2-5, under-2-5, home-win, away-win, draw, correct-score) in that order; ignores the selected market',
  })
  markets!: TipMarketFacetDto[];
}

export class TipMarketFacetDto {
  @ApiProperty({ example: 'btts' }) market!: string;
  @ApiProperty({ example: 4 }) count!: number;
}

export class TipStatisticsDto {
  @ApiProperty() total!: number;
  @ApiProperty() won!: number;
  @ApiProperty() lost!: number;
  @ApiProperty() pending!: number;
  @ApiProperty() voided!: number;
  @ApiProperty() settled!: number;
  @ApiProperty({ example: 63.5, description: 'won / (won + lost) * 100' })
  winRate!: number;
  @ApiProperty({
    type: Object,
    description:
      'Flat 1-unit stake: { overall, free, vip } summaries (tips, won, lost, void, settled, winRate, profit, roi, avgOdds, form) and months[] (month, tips, won, lost, void, settled, winRate, profit, roi), newest first',
  })
  profit!: Record<string, unknown>;
}

// --- users (admin) ----------------------------------------------------------

export class SubscriptionSummaryDto {
  @ApiProperty({ enum: ['active', 'past_due'], example: 'past_due' })
  status!: string;
  @ApiProperty({ type: String, format: 'date-time' })
  currentPeriodEnd!: Date;
  @ApiProperty({
    type: String,
    format: 'date-time',
    description: 'VIP access ends (grace end when past_due)',
  })
  accessEndsAt!: Date;
  @ApiProperty({ description: 'past_due but still inside the grace period' })
  inGrace!: boolean;
  @ApiProperty({
    required: false,
    nullable: true,
    type: String,
    example: 'Monthly VIP',
    description: 'Plan name (admin endpoints only)',
  })
  planName?: string | null;
}

export class AdminUserDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ nullable: true, type: String }) email!: string | null;
  @ApiProperty({ nullable: true, type: String }) phoneNumber!: string | null;
  @ApiProperty({ type: [String], example: ['user'] }) roles!: string[];
  @ApiProperty() isVip!: boolean;
  @ApiProperty({ nullable: true, type: String, format: 'date-time' })
  vipExpiresAt!: Date | null;
  @ApiProperty({ type: String, format: 'date-time' }) createdAt!: Date;
  @ApiProperty({ type: String, format: 'date-time' }) updatedAt!: Date;
  @ApiProperty({
    type: () => SubscriptionSummaryDto,
    nullable: true,
    description:
      'Live subscription (list/search endpoints); null = none. Prefer this over isVip/vipExpiresAt.',
  })
  subscription?: SubscriptionSummaryDto | null;
}

export class PaginatedAdminUsersDto {
  @ApiProperty({ type: () => AdminUserDto, isArray: true })
  data!: AdminUserDto[];
  @ApiProperty({ type: () => PaginationMetaDto }) meta!: PaginationMetaDto;
}

export class VipStatsDto {
  @ApiProperty() totalVips!: number;
  @ApiProperty() activeVips!: number;
  @ApiProperty() expiredVips!: number;
}

export class CheckExpiredResponseDto {
  @ApiProperty() message!: string;
  @ApiProperty() movedToPastDue!: number;
  @ApiProperty() expired!: number;
}

// --- subscriptions ----------------------------------------------------------

export class PaginatedTransactionsDto {
  @ApiProperty({ type: () => Transaction, isArray: true })
  data!: Transaction[];
  @ApiProperty({ type: () => PaginationMetaDto }) meta!: PaginationMetaDto;
}

// --- payments ---------------------------------------------------------------

class GatewayPublicKeyDto {
  @ApiProperty({ nullable: true, type: String }) publicKey!: string | null;
}

export class PaymentConfigDto {
  @ApiProperty({ type: () => GatewayPublicKeyDto })
  paystack!: GatewayPublicKeyDto;
  @ApiProperty({ type: () => GatewayPublicKeyDto }) kora!: GatewayPublicKeyDto;
  @ApiProperty({ type: () => GatewayPublicKeyDto })
  crypto!: GatewayPublicKeyDto;
}

export class InitializePaymentResponseDto {
  @ApiProperty({ description: 'Redirect the user here to pay' })
  authorizationUrl!: string;
  @ApiProperty({ description: 'Pass to GET /payments/verify' })
  reference!: string;
  @ApiProperty({ example: 'paystack' }) gateway!: string;
  @ApiProperty({
    example: 50000,
    description: 'Amount the gateway will charge, minor units',
  })
  expectedAmountMinor!: number;
  @ApiProperty({
    example: 'GHS',
    description: 'Settlement currency (USD for crypto)',
  })
  expectedCurrency!: string;
}

export class VerifyPaymentResponseDto {
  @ApiProperty() verified!: boolean;
  @ApiProperty() message!: string;
  @ApiProperty({
    type: () => Subscription,
    required: false,
    nullable: true,
    description: 'Present when verified is true',
  })
  subscription?: Subscription | null;
}

export class WebhookAckDto {
  @ApiProperty({ example: 'success' }) status!: string;
}

// --- picks / health -----------------------------------------------------------

export class PickUsageResponseDto {
  @ApiProperty({ example: true }) success!: boolean;
}

export class HealthCheckResponseDto {
  @ApiProperty({ example: 'ok', enum: ['ok', 'error', 'shutting_down'] })
  status!: string;
  @ApiProperty({
    type: 'object',
    additionalProperties: true,
    description: 'Per-indicator status of the checks that passed',
  })
  info?: Record<string, unknown>;
  @ApiProperty({
    type: 'object',
    additionalProperties: true,
    description: 'Per-indicator status of the checks that failed',
  })
  error?: Record<string, unknown>;
  @ApiProperty({
    type: 'object',
    additionalProperties: true,
    description: 'All indicators (passed + failed)',
  })
  details!: Record<string, unknown>;
}

// --- gamification -----------------------------------------------------------

export class MyStatsDto {
  @ApiProperty() totalPoints!: number;
  @ApiProperty() level!: number;
  @ApiProperty() pointsForNextLevel!: number;
  @ApiProperty() predictionsSettled!: number;
  @ApiProperty() predictionsCorrect!: number;
  @ApiProperty({ example: 62.5, description: 'percent' }) accuracy!: number;
  @ApiProperty() currentWinStreak!: number;
  @ApiProperty() longestWinStreak!: number;
  @ApiProperty() currentLoginStreak!: number;
  @ApiProperty() longestLoginStreak!: number;
  @ApiProperty({ nullable: true, type: Number })
  allTimeRank!: number | null;
}

export class UnlockedBadgeDto extends Badge {
  @ApiProperty({ type: String, format: 'date-time' }) unlockedAt!: Date;
}

export class StreakMilestoneDto {
  @ApiProperty() days!: number;
  @ApiProperty() bonus!: number;
}

export class StreaksDto {
  @ApiProperty() currentLoginStreak!: number;
  @ApiProperty() longestLoginStreak!: number;
  @ApiProperty() checkedInToday!: boolean;
  @ApiProperty() currentWinStreak!: number;
  @ApiProperty() longestWinStreak!: number;
  @ApiProperty({ type: () => StreakMilestoneDto, nullable: true })
  nextMilestone!: StreakMilestoneDto | null;
}

export class CheckInResponseDto {
  @ApiProperty() alreadyCheckedIn!: boolean;
  @ApiProperty() pointsAwarded!: number;
  @ApiProperty() currentLoginStreak!: number;
  @ApiProperty() longestLoginStreak!: number;
}

export class PredictionWithTipDto extends Prediction {}

export class PaginatedPredictionsDto {
  @ApiProperty({ type: () => Prediction, isArray: true })
  data!: Prediction[];
  @ApiProperty({ type: () => PaginationMetaDto }) meta!: PaginationMetaDto;
}

export class LeaderboardRowDto {
  @ApiProperty({
    example: 3,
    description:
      'Competition rank: tied points share a rank and the next skips (1, 2, =3, =3, 5)',
  })
  rank!: number;
  @ApiProperty({
    example: 4,
    description: 'Unique display position (stable order and pagination)',
  })
  position!: number;
  @ApiProperty({
    description: 'True when another entry has the same points (render "=3")',
  })
  tied!: boolean;
  @ApiProperty({ example: 420 }) points!: number;
  @ApiProperty({ format: 'uuid' }) userId!: string;
  @ApiProperty({
    example: 'jo***',
    description: 'Masked email/phone; never the full identifier',
  })
  displayName!: string;
}

export class LeaderboardMeDto {
  @ApiProperty({ description: 'Competition rank (ties share it)' })
  rank!: number;
  @ApiProperty({ description: 'Unique display position' }) position!: number;
  @ApiProperty() points!: number;
  @ApiProperty() tied!: boolean;
}

export class LeaderboardResponseDto {
  @ApiProperty({ enum: LeaderboardPeriod }) period!: LeaderboardPeriod;
  @ApiProperty({ example: '2026-W46', description: "'all' for all_time" })
  periodKey!: string;
  @ApiProperty({ type: () => LeaderboardRowDto, isArray: true })
  data!: LeaderboardRowDto[];
  @ApiProperty({ type: () => PaginationMetaDto }) meta!: PaginationMetaDto;
  @ApiProperty({
    type: () => LeaderboardMeDto,
    nullable: true,
    description: 'Caller rank; null when anonymous or unranked',
  })
  me!: LeaderboardMeDto | null;
}

// Re-exported so controllers import every documented type from one place.
export { Plan, Subscription, Transaction, Tip, Prediction, Badge };
