/** Where a partner promotion may appear. Keep in sync with PROMOTIONS_API.md. */
export const PLACEMENTS = [
  'tip_line',
  'home',
  'dashboard',
  'bookmakers',
  'list_row',
  'footer',
] as const;
export type Placement = (typeof PLACEMENTS)[number];

export function isPlacement(v: unknown): v is Placement {
  return typeof v === 'string' && (PLACEMENTS as readonly string[]).includes(v);
}

/**
 * Where a click on /go/:slug may come from: every partner placement, plus
 * two click-only sources that are not partner placements (nothing is listed
 * or counted as a view for them): a booking code's "Open <bookmaker>" link
 * and the registration links on /bookmakers/reward.
 */
export const CLICK_PLACEMENTS = [...PLACEMENTS, 'booking', 'reward'] as const;
export type ClickPlacement = (typeof CLICK_PLACEMENTS)[number];

export function isClickPlacement(v: unknown): v is ClickPlacement {
  return (
    typeof v === 'string' && (CLICK_PLACEMENTS as readonly string[]).includes(v)
  );
}

/** Max partners returned per placement, and how they are ordered. */
export const PLACEMENT_RULES: Record<
  Placement,
  { max: number; order: 'weighted' | 'sort' }
> = {
  tip_line: { max: 3, order: 'weighted' },
  home: { max: 1, order: 'weighted' },
  dashboard: { max: 1, order: 'weighted' },
  bookmakers: { max: 50, order: 'sort' },
  list_row: { max: 1, order: 'weighted' },
  footer: { max: 12, order: 'sort' },
};

/** Default VIP-hidden placements (also the promo_settings column default). */
export const DEFAULT_VIP_HIDE: Placement[] = ['home', 'dashboard', 'list_row'];

/** Logo upload limits. */
export const LOGO_MAX_BYTES = 200 * 1024;
export const LOGO_MIN_PX = 16;
export const LOGO_MAX_PX = 2000;

/** Server-side cache of the eligible partner list per (placement, country, vip). */
export const PROMO_CACHE_TTL_MS = 60_000;
export const PROMO_CACHE_PREFIX = 'promo:v1:';

/** Max items in one POST /promotions/views batch. */
export const VIEW_BATCH_MAX = 20;

/** Throttle for GET /go/:slug (per visitor IP; SSR calls use the forwarded IP). */
export const PROMO_GO_THROTTLE = {
  short: { limit: 20, ttl: 10_000 },
  default: { limit: 60, ttl: 60_000 },
};

/** Throttle for POST /promotions/views (per visitor IP). */
export const PROMO_VIEWS_THROTTLE = {
  short: { limit: 10, ttl: 10_000 },
  default: { limit: 30, ttl: 60_000 },
};

/** Booking codes ("Load this slip"). */
export const BOOKING_CODE_RE = /^[A-Za-z0-9-]{3,40}$/;
export const BOOKING_MAX_TIPS = 30;
/** Slips returned per public request (home, /tips/today, VIP page). Slips hold 3 to 5 tips and a bookmaker that
 * lacks a game makes its own slip, so a full day needs room for many. */
export const BOOKING_MAX_SLIPS = 30;
/** Admin "today's codes": codes that expired less than this long ago still show. */
export const BOOKING_ADMIN_LOOKBACK_MS = 24 * 3_600_000;
/** Tips offered in the admin picker: pending, kicking off within this window. */
export const BOOKING_PICKER_WINDOW_MS = 48 * 3_600_000;

/** Sign-up reward. */
export const REWARD_VIP_DAYS = 7;
export const REWARD_ACCOUNT_ID_RE = /^[A-Za-z0-9-]{3,40}$/;
export const REWARD_NOTE_MAX = 300;
export const REWARD_REASON_MAX = 300;
/**
 * POST /promotions/reward-claims per visitor IP. A member sends one or two, but
 * mobile carriers put many members behind one IP (CGNAT), so the per-IP cap
 * is loose; the service allows one open request per member anyway.
 */
export const REWARD_CLAIM_THROTTLE = {
  default: { limit: 20, ttl: 3_600_000 },
};
