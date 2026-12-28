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
