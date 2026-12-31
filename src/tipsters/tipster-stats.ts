/**
 * Tipster track record at level stakes of 1 unit per tip (pure, unit tested).
 *
 *  - settled  = won + lost (void is excluded from the win rate and from stakes)
 *  - winRate  = won / settled, in % (null with nothing settled)
 *  - profit   = sum over won (odds - 1) + sum over lost (-1); void = 0
 *  - roi      = profit / staked, in %, where staked = won + lost units
 *  - avgOdds  = mean odds of won + lost tips
 *  - form     = last 10 resulted tips, newest first: W / L / V
 *  - streak   = current run of wins or losses (voids skipped), newest first
 *
 * The SQL aggregate in TipstersService computes the same `TipsterAggregate`
 * (profit with the same CASE), so list and profile always agree.
 */

export type Result = 'won' | 'lost' | 'void';
export type FormLetter = 'W' | 'L' | 'V';

export interface TipsterAggregate {
  total: number;
  pending: number;
  won: number;
  lost: number;
  void: number;
  /** sum of (odds - 1) over won + (-1) over lost */
  profit: number;
  /** sum of odds over won + lost */
  oddsSum: number;
}

export interface TipsterStats {
  total: number;
  pending: number;
  won: number;
  lost: number;
  void: number;
  settled: number;
  winRate: number | null;
  profit: number;
  staked: number;
  roi: number | null;
  avgOdds: number | null;
  form: FormLetter[];
  streak: { type: 'W' | 'L'; count: number } | null;
  /** fewer than the ranking minimum of settled tips */
  isNew: boolean;
}

/**
 * Half away from zero at `places` decimals, immune to binary noise:
 * 2.175 * 100 is 217.49999999999997 in floating point, so it is read back at
 * 12 significant digits (217.5) before rounding. roundTo(2.175, 2) === 2.18.
 */
export function roundTo(n: number, places: number): number {
  const f = 10 ** places;
  const scaled = Number((Math.abs(n) * f).toPrecision(12));
  const r = (Math.sign(n) * Math.round(scaled)) / f;
  return Object.is(r, -0) ? 0 : r;
}
const round2 = (n: number) => roundTo(n, 2);
const round1 = (n: number) => roundTo(n, 1);

/** Level-stake profit of one tip: won odds - 1, lost -1, void and pending 0. */
export function tipProfit(status: string, odds: number | string): number {
  if (status === 'won') return Number(odds) - 1;
  if (status === 'lost') return -1;
  return 0;
}

/** Sum the rows of one tipster (any order). */
export function aggregate(
  tips: Array<{ status: string; odds: number | string }>,
): TipsterAggregate {
  const a: TipsterAggregate = {
    total: 0,
    pending: 0,
    won: 0,
    lost: 0,
    void: 0,
    profit: 0,
    oddsSum: 0,
  };
  for (const t of tips) {
    a.total++;
    if (t.status === 'won' || t.status === 'lost') {
      a[t.status]++;
      a.oddsSum += Number(t.odds);
      a.profit += tipProfit(t.status, t.odds);
    } else if (t.status === 'void') a.void++;
    else a.pending++;
  }
  return a;
}

/** Results newest first -> form letters (max 10) and the current win/loss streak. */
export function formAndStreak(resultsNewestFirst: string[]): {
  form: FormLetter[];
  streak: { type: 'W' | 'L'; count: number } | null;
} {
  const letters = resultsNewestFirst
    .filter((r) => r === 'won' || r === 'lost' || r === 'void')
    .map((r): FormLetter => (r === 'won' ? 'W' : r === 'lost' ? 'L' : 'V'));
  let streak: { type: 'W' | 'L'; count: number } | null = null;
  for (const l of letters) {
    if (l === 'V') continue;
    if (!streak) streak = { type: l, count: 1 };
    else if (streak.type === l) streak.count++;
    else break;
  }
  return { form: letters.slice(0, 10), streak };
}

export function finishStats(
  agg: TipsterAggregate,
  resultsNewestFirst: string[],
  rankedMin = 10,
): TipsterStats {
  const settled = agg.won + agg.lost;
  const profit = round2(agg.profit);
  const { form, streak } = formAndStreak(resultsNewestFirst);
  return {
    total: agg.total,
    pending: agg.pending,
    won: agg.won,
    lost: agg.lost,
    void: agg.void,
    settled,
    winRate: settled ? round1((agg.won / settled) * 100) : null,
    profit,
    staked: settled,
    roi: settled ? round1((agg.profit / settled) * 100) : null,
    avgOdds: settled ? round2(agg.oddsSum / settled) : null,
    form,
    streak,
    isNew: settled < rankedMin,
  };
}

/** Full stats from every tip of one tipster. */
export function computeStats(
  tips: Array<{
    status: string;
    odds: number | string;
    kickoffTime: Date | string;
  }>,
  rankedMin = 10,
): TipsterStats {
  const resulted = tips
    .filter((t) => t.status !== 'pending')
    .sort((a, b) => +new Date(b.kickoffTime) - +new Date(a.kickoffTime))
    .map((t) => t.status);
  return finishStats(aggregate(tips), resulted, rankedMin);
}
