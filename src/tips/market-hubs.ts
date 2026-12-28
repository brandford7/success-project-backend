import { CATEGORY, LABEL } from './markets';

/**
 * Public market hubs (/tips/market/<key> on the website): a small, fixed set of
 * popular markets, each one a filter on the CANONICAL category + pick stored on
 * every tip (tips/markets.ts, normalised on write and by the CanonicalPicks
 * migration). Keys are URL slugs and never change once published.
 *
 *   btts           category "BTTS" (Yes and No)
 *   over-2-5       "Full Time Goals" + "Over 2.5"
 *   under-2-5      "Full Time Goals" + "Under 2.5"
 *   home-win       "Full Time" + "Home win"
 *   away-win       "Full Time" + "Away win"
 *   draw           "Full Time" + "Draw"
 *   correct-score  "Correct Score" (any score)
 */
export const TIP_MARKETS = [
  'btts',
  'over-2-5',
  'under-2-5',
  'home-win',
  'away-win',
  'draw',
  'correct-score',
] as const;
export type TipMarket = (typeof TIP_MARKETS)[number];

export const MARKET_FILTERS: Record<
  TipMarket,
  { category: string; pick?: string }
> = {
  btts: { category: CATEGORY.BTTS },
  'over-2-5': { category: CATEGORY.FTG, pick: 'Over 2.5' },
  'under-2-5': { category: CATEGORY.FTG, pick: 'Under 2.5' },
  'home-win': { category: CATEGORY.FT, pick: LABEL.HOME },
  'away-win': { category: CATEGORY.FT, pick: LABEL.AWAY },
  draw: { category: CATEGORY.FT, pick: LABEL.DRAW },
  'correct-score': { category: CATEGORY.CS },
};

export const isTipMarket = (v: unknown): v is TipMarket =>
  typeof v === 'string' && (TIP_MARKETS as readonly string[]).includes(v);

/** WHERE clause + parameters for one market (case-insensitive, parameterised). */
export function marketWhere(market: TipMarket): {
  sql: string;
  params: Record<string, string>;
} {
  const f = MARKET_FILTERS[market];
  const params: Record<string, string> = {
    mktCategory: f.category.toLowerCase(),
  };
  let sql = 'lower(tip.category) = :mktCategory';
  if (f.pick) {
    sql += ' AND lower(tip.pick) = :mktPick';
    params.mktPick = f.pick.toLowerCase();
  }
  return { sql: `(${sql})`, params };
}

const lit = (s: string) => `'${s.toLowerCase().replace(/'/g, "''")}'`;

/**
 * SQL CASE that maps a tip row to its market key (NULL when it is in none of
 * the hubs). Built from the constant table above only, never from input.
 */
export function marketCaseSql(): string {
  const whens = TIP_MARKETS.map((k) => {
    const f = MARKET_FILTERS[k];
    const cond = f.pick
      ? `lower(tip.category) = ${lit(f.category)} AND lower(tip.pick) = ${lit(f.pick)}`
      : `lower(tip.category) = ${lit(f.category)}`;
    return `WHEN ${cond} THEN '${k}'`;
  });
  return `CASE ${whens.join(' ')} END`;
}
