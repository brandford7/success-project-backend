import { createHash, createHmac } from 'crypto';
import {
  ClickPlacement,
  PLACEMENT_RULES,
  Placement,
} from './promotions.constants';

/**
 * Cache-safe snapshot of a partner (plain JSON: dates as ISO strings, so it
 * survives a Redis round trip). Never contains the affiliate URL or logo bytes.
 */
export interface PartnerSnapshot {
  id: string;
  name: string;
  slug: string;
  logoHash: string | null;
  logoWidth: number | null;
  logoHeight: number | null;
  promoCode: string | null;
  bonusHeadline: string | null;
  bonusTerms: string | null;
  paymentMethods: string[];
  countries: string[];
  weight: number;
  sortOrder: number;
  startsAt: string | null;
  endsAt: string | null;
}

export interface PublicPromo {
  id: string;
  name: string;
  slug: string;
  logoUrl: string | null;
  logoWidth: number | null;
  logoHeight: number | null;
  promoCode: string | null;
  bonusHeadline: string | null;
  bonusTerms: string | null;
  paymentMethods: string[];
  placement: Placement;
  clickUrl: string;
}

export interface PublicPromoList {
  placement: Placement;
  items: PublicPromo[];
}

/** Inside [startsAt, endsAt) at `now` (null bounds are open). */
export function inDateWindow(
  p: { startsAt: string | Date | null; endsAt: string | Date | null },
  now: Date,
): boolean {
  const t = now.getTime();
  if (p.startsAt && new Date(p.startsAt).getTime() > t) return false;
  if (p.endsAt && new Date(p.endsAt).getTime() <= t) return false;
  return true;
}

/**
 * Country rule: an empty list = everywhere. A non-empty list needs a KNOWN
 * visitor country that is on it (unknown never matches a restricted offer).
 */
export function allowedInCountry(
  countries: string[],
  country: string | null,
): boolean {
  if (!countries || countries.length === 0) return true;
  return !!country && countries.includes(country);
}

export function filterEligible(
  partners: PartnerSnapshot[],
  country: string | null,
  now: Date,
): PartnerSnapshot[] {
  return partners.filter(
    (p) => inDateWindow(p, now) && allowedInCountry(p.countries, country),
  );
}

/**
 * Weighted random sample without replacement (Efraimidis-Spirakis: key =
 * u^(1/w), highest keys win). A partner with weight 30 is picked first about
 * three times as often as one with weight 10. `rand` is injectable for tests.
 */
export function weightedPick<T extends { weight: number }>(
  items: T[],
  count: number,
  rand: () => number = Math.random,
): T[] {
  return items
    .map((item) => {
      const w = Math.max(1, item.weight || 1);
      const u = Math.min(Math.max(rand(), Number.EPSILON), 1);
      return { item, key: Math.pow(u, 1 / w) };
    })
    .sort((a, b) => b.key - a.key)
    .slice(0, Math.max(0, count))
    .map((x) => x.item);
}

/** Order and cap a placement's eligible partners. */
export function arrangeForPlacement(
  placement: Placement,
  eligible: PartnerSnapshot[],
  rand: () => number = Math.random,
): PartnerSnapshot[] {
  const rule = PLACEMENT_RULES[placement];
  if (rule.order === 'weighted') return weightedPick(eligible, rule.max, rand);
  return [...eligible]
    .sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name))
    .slice(0, rule.max);
}

export function logoUrlFor(p: {
  id: string;
  logoHash: string | null;
}): string | null {
  return p.logoHash ? `/api/promotions/logo/${p.id}/${p.logoHash}` : null;
}

export function clickUrlFor(
  slug: string,
  placement: ClickPlacement,
  tipId?: string | null,
): string {
  const q = new URLSearchParams({ p: placement });
  if (tipId) q.set('t', tipId);
  return `/api/go/${encodeURIComponent(slug)}?${q.toString()}`;
}

export function toPublicPromo(
  p: PartnerSnapshot,
  placement: Placement,
  tipId?: string | null,
): PublicPromo {
  return {
    id: p.id,
    name: p.name,
    slug: p.slug,
    logoUrl: logoUrlFor(p),
    logoWidth: p.logoWidth,
    logoHeight: p.logoHeight,
    promoCode: p.promoCode,
    bonusHeadline: p.bonusHeadline,
    bonusTerms: p.bonusTerms,
    paymentMethods: p.paymentMethods ?? [],
    placement,
    clickUrl: clickUrlFor(p.slug, placement, tipId),
  };
}

/** UTC calendar day, `YYYY-MM-DD`. */
export function utcDay(d: Date): string {
  return d.toISOString().slice(0, 10);
}

/**
 * Pseudonymous visitor id for click logs. The salt is HMAC(serverSecret,
 * day), so it rotates every UTC day and cannot be recomputed without the
 * secret; the raw IP is never stored.
 */
export function visitorHash(ip: string, secret: string, now: Date): string {
  const salt = createHmac('sha256', secret)
    .update(`promo-visitor-salt:${utcDay(now)}`)
    .digest('hex');
  return createHash('sha256').update(`${salt}:${ip}`).digest('hex');
}
