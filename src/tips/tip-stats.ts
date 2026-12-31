import { TipStatus } from './entities/tip.entity';

/**
 * Profit and odds maths for the public results page (pure, unit-tested in
 * tip-stats.spec.ts).
 *
 * Flat 1-unit stake on every settled tip, at the odds shown when it was posted:
 *   won  -> +(odds - 1)
 *   lost -> -1
 *   void -> 0 (stake returned)
 *
 * `settled` means won + lost, the same definition the existing statistics use
 * (a void tip is neither a win nor a loss), so:
 *   win rate = won / settled
 *   ROI      = profit / settled (units returned per unit staked)
 *   avg odds = mean odds of won and lost tips
 * Sums run in hundredths (integers) so 2-dp odds never drift, and every
 * figure is rounded half away from zero to 2 dp.
 */

export interface SettledTipRow {
  status: TipStatus;
  /** decimal(5,2) from Postgres arrives as a string. */
  odds: number | string;
  isVip: boolean;
  kickoffTime: Date | string;
}

export type FormResult = 'won' | 'lost' | 'void';

export interface ProfitSummary {
  /** won + lost + void */
  tips: number;
  won: number;
  lost: number;
  void: number;
  /** won + lost */
  settled: number;
  winRate: number;
  profit: number;
  roi: number;
  avgOdds: number;
  /** Up to the 10 most recent results, newest first. */
  form: FormResult[];
}

export interface MonthRow {
  /** "YYYY-MM", by kickoff time in UTC (Ghana time). */
  month: string;
  tips: number;
  won: number;
  lost: number;
  void: number;
  settled: number;
  winRate: number;
  profit: number;
  roi: number;
}

export interface ProfitStats {
  overall: ProfitSummary;
  free: ProfitSummary;
  vip: ProfitSummary;
  /** Newest month first. */
  months: MonthRow[];
}

export const FORM_LENGTH = 10;

/** Round half away from zero to 2 dp (1.005 -> 1.01, -1.005 -> -1.01). */
export function round2(x: number): number {
  if (!Number.isFinite(x)) return 0;
  const sign = x < 0 ? -1 : 1;
  return (sign * Math.round(Math.abs(x) * 100 + 1e-9)) / 100;
}

/** Odds in hundredths (1.85 -> 185). */
const oddsCents = (odds: number | string) => Math.round(Number(odds) * 100);

/** Profit of one tip in hundredths of a unit. */
export function tipProfitCents(status: TipStatus, odds: number | string) {
  if (status === TipStatus.WON) return oddsCents(odds) - 100;
  if (status === TipStatus.LOST) return -100;
  return 0;
}

interface Acc {
  won: number;
  lost: number;
  void: number;
  profitCents: number;
  oddsCents: number;
}

const emptyAcc = (): Acc => ({
  won: 0,
  lost: 0,
  void: 0,
  profitCents: 0,
  oddsCents: 0,
});

function add(acc: Acc, row: SettledTipRow): void {
  if (row.status === TipStatus.WON) acc.won++;
  else if (row.status === TipStatus.LOST) acc.lost++;
  else if (row.status === TipStatus.VOID) acc.void++;
  else return;
  acc.profitCents += tipProfitCents(row.status, row.odds);
  if (row.status !== TipStatus.VOID) acc.oddsCents += oddsCents(row.odds);
}

function figures(acc: Acc) {
  const settled = acc.won + acc.lost;
  const profit = acc.profitCents / 100;
  return {
    tips: settled + acc.void,
    won: acc.won,
    lost: acc.lost,
    void: acc.void,
    settled,
    winRate: settled ? round2((acc.won / settled) * 100) : 0,
    profit: round2(profit),
    roi: settled ? round2((profit / settled) * 100) : 0,
    avgOdds: settled ? round2(acc.oddsCents / settled / 100) : 0,
  };
}

const time = (d: Date | string) => new Date(d).getTime();

/** Summary for one set of tips; `rows` in any order. */
export function summarize(rows: SettledTipRow[]): ProfitSummary {
  const acc = emptyAcc();
  for (const r of rows) add(acc, r);
  const form = rows
    .filter((r) => isSettledStatus(r.status))
    .sort((a, b) => time(b.kickoffTime) - time(a.kickoffTime))
    .slice(0, FORM_LENGTH)
    .map((r) => r.status as FormResult);
  return { ...figures(acc), form };
}

export function isSettledStatus(s: TipStatus): boolean {
  return s === TipStatus.WON || s === TipStatus.LOST || s === TipStatus.VOID;
}

/** Month-by-month table, newest month first. */
export function byMonth(rows: SettledTipRow[]): MonthRow[] {
  const months = new Map<string, Acc>();
  for (const r of rows) {
    if (!isSettledStatus(r.status)) continue;
    const key = new Date(r.kickoffTime).toISOString().slice(0, 7);
    let acc = months.get(key);
    if (!acc) months.set(key, (acc = emptyAcc()));
    add(acc, r);
  }
  return [...months.entries()]
    .sort(([a], [b]) => (a < b ? 1 : a > b ? -1 : 0))
    .map(([month, acc]) => {
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      const { avgOdds, ...f } = figures(acc);
      return { month, ...f };
    });
}

export function profitStats(rows: SettledTipRow[]): ProfitStats {
  return {
    overall: summarize(rows),
    free: summarize(rows.filter((r) => !r.isVip)),
    vip: summarize(rows.filter((r) => r.isVip)),
    months: byMonth(rows),
  };
}
