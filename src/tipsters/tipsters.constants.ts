/** Tipster marketplace, stage 1 (free tips only). Keep in sync with frontend utils/tipsters.ts. */

export const HANDLE_RE = /^[a-z0-9_-]{3,24}$/;

/** Handles nobody may take: site sections, staff-looking names, routes under /tipsters. */
export const RESERVED_HANDLES = new Set([
  'admin',
  'administrator',
  'api',
  'apply',
  'me',
  'mod',
  'moderator',
  'new',
  'official',
  'root',
  'staff',
  'success',
  'successsecrets',
  'successsecretsbet',
  'ssb',
  'support',
  'help',
  'team',
  'tips',
  'tipster',
  'tipsters',
  'vip',
  'system',
  'settings',
  'dashboard',
  'sitemap',
]);

export const DISPLAY_NAME_MIN = 2;
export const DISPLAY_NAME_MAX = 40;
export const BIO_MAX = 400;
export const LEAGUES_MAX = 10;
export const LEAGUE_MAX = 40;
export const REASON_MAX = 400;
export const REASONING_MAX = 1000;

/** A tip can be posted, edited or deleted only until this long before kickoff. */
export const LOCK_BEFORE_KICKOFF_MS = 5 * 60_000;
/** Kickoff at most this far ahead. */
export const MAX_AHEAD_MS = 14 * 86_400_000;
export const DAILY_TIP_CAP = 10;
export const ODDS_MIN = 1.1;
export const ODDS_MAX = 10;

/** Tipsters with fewer settled (won + lost) tips are listed after the ranked ones as "New". */
export const RANKED_MIN_SETTLED = 10;

/** The markets tipsters can use in stage 1: category -> picks (canonical labels, tips/markets.ts). */
export const TIPSTER_MARKETS: Record<string, readonly string[]> = {
  'Full Time': ['Home win', 'Away win', 'Draw'],
  'Full Time Goals': ['Over 2.5', 'Under 2.5'],
  BTTS: ['Both teams to score: Yes', 'Both teams to score: No'],
};

export const TIPSTER_SORTS = ['profit', 'winRate', 'tips'] as const;
export type TipsterSort = (typeof TIPSTER_SORTS)[number];

export const TIPSTERS_CACHE_TTL_MS = 60_000;
export const TIPSTERS_VERSION_KEY = 'tipsters:version';
