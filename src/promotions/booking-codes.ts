import {
  allowedInCountry,
  clickUrlFor,
  inDateWindow,
  logoUrlFor,
} from './promo-selection';
import { BOOKING_CODE_RE, BOOKING_MAX_SLIPS } from './promotions.constants';

/**
 * Booking codes: pure rules shared by the service and the tests.
 *
 * Who sees what:
 *  - only codes whose validUntil is still ahead;
 *  - only for partners that are active, inside their date window and allowed
 *    in the visitor's country (the same licensing rule as every promotion);
 *  - VIP codes only for VIP members, never in any other answer;
 *  - a code is dropped when one of its tips was withdrawn, deleted or is not
 *    published yet, so a code never reveals a tip the visitor cannot see.
 */
export const BOOKING_PLACEMENTS = [
  'home',
  'today',
  'dashboard',
  'tip',
  'vip',
] as const;
export type BookingPlacement = (typeof BOOKING_PLACEMENTS)[number];

export function isBookingPlacement(v: unknown): v is BookingPlacement {
  return (
    typeof v === 'string' &&
    (BOOKING_PLACEMENTS as readonly string[]).includes(v)
  );
}

/** Trimmed, inner spaces removed; null when not 3-40 letters, digits or dashes. */
export function normaliseBookingCode(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const c = raw.replace(/\s+/g, '');
  return BOOKING_CODE_RE.test(c) ? c : null;
}

/** Earliest kickoff of the tips: a booking code stops being useful then. */
export function earliestKickoff(
  tips: Array<{ kickoffTime: Date | string }>,
): Date | null {
  let min: number | null = null;
  for (const t of tips) {
    const k = new Date(t.kickoffTime).getTime();
    if (Number.isFinite(k) && (min === null || k < min)) min = k;
  }
  return min === null ? null : new Date(min);
}

/** Latest kickoff (the admin may keep a code up to then, never later). */
export function latestKickoff(
  tips: Array<{ kickoffTime: Date | string }>,
): Date | null {
  let max: number | null = null;
  for (const t of tips) {
    const k = new Date(t.kickoffTime).getTime();
    if (Number.isFinite(k) && (max === null || k > max)) max = k;
  }
  return max === null ? null : new Date(max);
}

/** Accumulator odds: product of the posted odds, 2 decimals. */
export function productOdds(odds: Array<number | string>): number | null {
  if (!odds.length) return null;
  let p = 1;
  for (const o of odds) {
    const n = Number(o);
    if (!Number.isFinite(n) || n <= 1) return null;
    p *= n;
  }
  return Math.round(p * 100) / 100;
}

export function isCodeLive(
  c: { validUntil: Date | string },
  now: Date,
): boolean {
  return new Date(c.validUntil).getTime() > now.getTime();
}

export interface BookingPartnerInfo {
  id: string;
  name: string;
  slug: string;
  active: boolean;
  countries: string[];
  startsAt: Date | string | null;
  endsAt: Date | string | null;
  sortOrder: number;
  logoHash: string | null;
  logoWidth: number | null;
  logoHeight: number | null;
  promoCode: string | null;
}

export interface BookingTipInfo {
  id: string;
  match: string;
  league: string;
  pick: string;
  odds: number;
  kickoffTime: Date;
  isVip: boolean;
  status: string;
}

export interface BookingCodeRow {
  id: string;
  partnerId: string;
  code: string;
  label: string;
  tipIds: string[];
  totalOdds: number | null;
  validUntil: Date;
  isVip: boolean;
  createdAt: Date;
}

export interface PublicSlipCode {
  id: string;
  code: string;
  partner: {
    id: string;
    name: string;
    slug: string;
    logoUrl: string | null;
    logoWidth: number | null;
    logoHeight: number | null;
    promoCode: string | null;
  };
  /** /api/go/<slug>?p=booking[&t=<tipId>]: never the affiliate URL. */
  clickUrl: string;
}

export interface PublicSlip {
  key: string;
  label: string;
  isVip: boolean;
  /** Product of our posted odds (not a bookmaker's price). */
  totalOdds: number | null;
  validUntil: string;
  tips: Array<{
    id: string;
    match: string;
    league: string;
    pick: string;
    odds: number;
    kickoffTime: string;
  }>;
  codes: PublicSlipCode[];
}

export interface SlipQuery {
  placement: BookingPlacement;
  tipId: string | null;
  country: string | null;
  vip: boolean;
  now: Date;
}

/** May this viewer see this code in this placement? (VIP and placement rules only.) */
export function codeMatchesQuery(
  c: Pick<BookingCodeRow, 'isVip' | 'tipIds'>,
  q: Pick<SlipQuery, 'placement' | 'tipId' | 'vip'>,
): boolean {
  if (c.isVip && !q.vip) return false;
  switch (q.placement) {
    case 'vip':
      return c.isVip;
    case 'tip':
      return !!q.tipId && c.tipIds.includes(q.tipId);
    default:
      // home, /tips/today and the dashboard carry the free slip only.
      return !c.isVip;
  }
}

export function partnerShowable(
  p: BookingPartnerInfo | undefined,
  country: string | null,
  now: Date,
): p is BookingPartnerInfo {
  return (
    !!p &&
    p.active &&
    inDateWindow(p, now) &&
    allowedInCountry(p.countries ?? [], country)
  );
}

/**
 * Filter and group codes into slips: codes for the same set of tips (and VIP
 * flag) are one slip with one code per bookmaker.
 */
export function buildSlips(
  codes: BookingCodeRow[],
  partners: Map<string, BookingPartnerInfo>,
  tips: Map<string, BookingTipInfo>,
  q: SlipQuery,
): PublicSlip[] {
  const slips = new Map<string, PublicSlip & { sortKey: number }>();
  const ordered = [...codes].sort(
    (a, b) =>
      new Date(a.validUntil).getTime() - new Date(b.validUntil).getTime() ||
      new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime(),
  );
  for (const c of ordered) {
    if (!isCodeLive(c, q.now) || !codeMatchesQuery(c, q)) continue;
    const partner = partners.get(c.partnerId);
    if (!partnerShowable(partner, q.country, q.now)) continue;
    const slipTips = c.tipIds.map((id) => tips.get(id));
    if (!slipTips.length || slipTips.some((t) => !t)) continue;
    // Defence in depth: a VIP tip never reaches a viewer without VIP.
    if (!q.vip && slipTips.some((t) => t!.isVip)) continue;

    const key = `${c.isVip ? 'vip' : 'free'}:${[...c.tipIds].sort().join(',')}`;
    let slip = slips.get(key);
    if (!slip) {
      slip = {
        key,
        label: c.label,
        isVip: c.isVip,
        totalOdds: c.totalOdds,
        validUntil: new Date(c.validUntil).toISOString(),
        tips: slipTips
          .map((t) => t!)
          .sort((a, b) => a.kickoffTime.getTime() - b.kickoffTime.getTime())
          .map((t) => ({
            id: t.id,
            match: t.match,
            league: t.league,
            pick: t.pick,
            odds: Number(t.odds),
            kickoffTime: new Date(t.kickoffTime).toISOString(),
          })),
        codes: [],
        sortKey: new Date(c.validUntil).getTime(),
      };
      slips.set(key, slip);
    }
    if (slip.totalOdds == null && c.totalOdds != null) {
      slip.totalOdds = c.totalOdds;
    }
    if (slip.codes.some((x) => x.partner.id === partner.id)) continue;
    slip.codes.push({
      id: c.id,
      code: c.code,
      partner: {
        id: partner.id,
        name: partner.name,
        slug: partner.slug,
        logoUrl: logoUrlFor(partner),
        logoWidth: partner.logoWidth,
        logoHeight: partner.logoHeight,
        promoCode: partner.promoCode,
      },
      clickUrl: clickUrlFor(
        partner.slug,
        'booking',
        q.placement === 'tip' ? q.tipId : null,
      ),
    });
  }
  const order = (id: string) => partners.get(id)?.sortOrder ?? 0;
  return [...slips.values()]
    .sort((a, b) => a.sortKey - b.sortKey)
    .slice(0, BOOKING_MAX_SLIPS)
    .map((s) => ({
      key: s.key,
      label: s.label,
      isVip: s.isVip,
      totalOdds: s.totalOdds,
      validUntil: s.validUntil,
      tips: s.tips,
      codes: s.codes.sort(
        (a, b) =>
          order(a.partner.id) - order(b.partner.id) ||
          a.partner.name.localeCompare(b.partner.name),
      ),
    }));
}
