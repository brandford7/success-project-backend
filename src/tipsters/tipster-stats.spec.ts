import {
  aggregate,
  computeStats,
  finishStats,
  formAndStreak,
  tipProfit,
} from './tipster-stats';
import { roundTo } from './tipster-stats';

const t = (status: string, odds: number, day: number) => ({
  status,
  odds,
  kickoffTime: new Date(Date.UTC(2027, 2, day, 15)),
});

describe('tipster stats (level stakes, 1 unit)', () => {
  it('profit per tip: won odds-1, lost -1, void and pending 0', () => {
    expect(tipProfit('won', 2.5)).toBeCloseTo(1.5);
    expect(tipProfit('won', '1.80')).toBeCloseTo(0.8);
    expect(tipProfit('lost', 3)).toBe(-1);
    expect(tipProfit('void', 3)).toBe(0);
    expect(tipProfit('pending', 3)).toBe(0);
  });

  it('computes win rate, profit, ROI and average odds with void excluded', () => {
    // won 2.00, won 1.50, lost 3.00, void 2.20, pending 1.90
    const s = computeStats([
      t('won', 2, 1),
      t('won', 1.5, 2),
      t('lost', 3, 3),
      t('void', 2.2, 4),
      t('pending', 1.9, 9),
    ]);
    expect(s.total).toBe(5);
    expect(s.pending).toBe(1);
    expect(s.settled).toBe(3); // won + lost only
    expect(s.void).toBe(1);
    expect(s.winRate).toBe(66.7);
    expect(s.profit).toBe(0.5); // 1 + 0.5 - 1
    expect(s.staked).toBe(3);
    expect(s.roi).toBe(16.7); // 0.5 / 3
    expect(s.avgOdds).toBe(2.17); // (2 + 1.5 + 3) / 3
    expect(s.isNew).toBe(true);
  });

  it('form is newest first (W/L/V) and capped at 10', () => {
    const tips = Array.from({ length: 12 }, (_, i) =>
      t(i % 3 === 0 ? 'lost' : 'won', 2, i + 1),
    );
    tips.push(t('void', 2, 20));
    const s = computeStats(tips);
    expect(s.form).toHaveLength(10);
    expect(s.form[0]).toBe('V'); // day 20 is the newest
    expect(s.form.slice(1, 4)).toEqual(['W', 'W', 'L']); // days 12, 11, 10
  });

  it('streak counts wins or losses from the newest, skipping voids', () => {
    expect(formAndStreak(['won', 'void', 'won', 'lost', 'won']).streak).toEqual(
      {
        type: 'W',
        count: 2,
      },
    );
    expect(formAndStreak(['lost', 'lost', 'lost', 'won']).streak).toEqual({
      type: 'L',
      count: 3,
    });
    expect(formAndStreak(['void']).streak).toBeNull();
    expect(formAndStreak([]).form).toEqual([]);
  });

  it('nothing settled: rates are null, not 0', () => {
    const s = computeStats([t('pending', 2, 1), t('void', 2, 2)]);
    expect(s.winRate).toBeNull();
    expect(s.roi).toBeNull();
    expect(s.avgOdds).toBeNull();
    expect(s.profit).toBe(0);
  });

  it('is "New" below 10 settled tips and ranked from 10', () => {
    const nine = Array.from({ length: 9 }, (_, i) => t('won', 2, i + 1));
    expect(computeStats(nine).isNew).toBe(true);
    expect(computeStats([...nine, t('lost', 2, 15)]).isNew).toBe(false);
    // voids do not count towards ranking
    expect(computeStats([...nine, t('void', 2, 15)]).isNew).toBe(true);
  });

  it('finishStats on a SQL-style aggregate matches computeStats', () => {
    const tips = [t('won', 1.85, 1), t('lost', 2.1, 2), t('won', 3.4, 3)];
    const agg = aggregate(tips);
    expect(agg).toEqual({
      total: 3,
      pending: 0,
      won: 2,
      lost: 1,
      void: 0,
      profit: expect.closeTo(0.85 - 1 + 2.4, 6),
      oddsSum: expect.closeTo(7.35, 6),
    });
    expect(finishStats(agg, ['won', 'lost', 'won'])).toEqual(
      computeStats(tips),
    );
  });

  it('profit is rounded to 2 decimals (no float noise)', () => {
    const s = computeStats([
      t('won', 1.1, 1),
      t('won', 1.2, 2),
      t('won', 1.3, 3),
    ]);
    expect(s.profit).toBe(0.6);
  });
});

describe('roundTo (L5)', () => {
  it.each([
    [2.175, 2, 2.18],
    [1.005, 2, 1.01],
    [10.075, 2, 10.08],
    [1.255, 2, 1.26],
    [-2.175, 2, -2.18],
    [0.1 + 0.2, 2, 0.3],
    [61.55, 1, 61.6],
    [19.65, 1, 19.7],
    [-0.004, 2, 0],
  ])('roundTo(%p, %p) = %p', (n, d, want) => {
    expect(roundTo(n, d)).toBe(want);
  });
});
