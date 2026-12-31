import { TipStatus } from './entities/tip.entity';
import {
  byMonth,
  profitStats,
  round2,
  summarize,
  tipProfitCents,
  type SettledTipRow,
} from './tip-stats';

const row = (
  status: TipStatus,
  odds: number | string,
  kickoff: string,
  isVip = false,
): SettledTipRow => ({ status, odds, isVip, kickoffTime: new Date(kickoff) });

describe('tip-stats', () => {
  describe('round2', () => {
    it('rounds half away from zero, including binary edge cases', () => {
      expect(round2(1.005)).toBe(1.01);
      expect(round2(-1.005)).toBe(-1.01);
      expect(round2(2.675)).toBe(2.68);
      expect(round2(33.333333)).toBe(33.33);
      expect(round2(-0.004)).toBe(-0);
      expect(round2(Number.NaN)).toBe(0);
    });
  });

  describe('tipProfitCents', () => {
    it('won = odds - 1, lost = -1, void = 0 (string odds from Postgres too)', () => {
      expect(tipProfitCents(TipStatus.WON, '1.85')).toBe(85);
      expect(tipProfitCents(TipStatus.WON, 2.1)).toBe(110);
      expect(tipProfitCents(TipStatus.LOST, '3.40')).toBe(-100);
      expect(tipProfitCents(TipStatus.VOID, '1.90')).toBe(0);
      expect(tipProfitCents(TipStatus.PENDING, '1.90')).toBe(0);
    });
  });

  describe('summarize', () => {
    it('matches a hand calculation: 3 won, 2 lost, 1 void', () => {
      const s = summarize([
        row(TipStatus.WON, '1.85', '2026-12-01T15:00:00Z'),
        row(TipStatus.WON, '2.10', '2026-12-02T15:00:00Z'),
        row(TipStatus.WON, '1.50', '2026-12-03T15:00:00Z'),
        row(TipStatus.LOST, '1.95', '2026-12-04T15:00:00Z'),
        row(TipStatus.LOST, '2.40', '2026-12-05T15:00:00Z'),
        row(TipStatus.VOID, '1.70', '2026-12-06T15:00:00Z'),
      ]);
      // profit 0.85 + 1.10 + 0.50 - 1 - 1 + 0 = 0.45 units
      expect(s.profit).toBe(0.45);
      expect(s.tips).toBe(6);
      expect(s.settled).toBe(5);
      expect(s.void).toBe(1);
      // ROI = 0.45 / 5 = 9 %
      expect(s.roi).toBe(9);
      // win rate = 3 / 5
      expect(s.winRate).toBe(60);
      // avg odds of won + lost = (1.85 + 2.10 + 1.50 + 1.95 + 2.40) / 5 = 1.96 (void excluded)
      expect(s.avgOdds).toBe(1.96);
      expect(s.form).toEqual(['void', 'lost', 'lost', 'won', 'won', 'won']);
    });

    it('never hides losses: a losing record is negative', () => {
      const s = summarize([
        row(TipStatus.LOST, '1.80', '2026-11-01T12:00:00Z'),
        row(TipStatus.LOST, '1.80', '2026-11-02T12:00:00Z'),
        row(TipStatus.WON, '1.80', '2026-11-03T12:00:00Z'),
      ]);
      expect(s.profit).toBe(-1.2);
      expect(s.roi).toBe(-40);
    });

    it('rounds ROI, win rate and average odds to 2 dp', () => {
      const s = summarize([
        row(TipStatus.WON, '1.91', '2026-10-01T12:00:00Z'),
        row(TipStatus.LOST, '1.87', '2026-10-02T12:00:00Z'),
        row(TipStatus.LOST, '2.05', '2026-10-03T12:00:00Z'),
      ]);
      // profit 0.91 - 2 = -1.09; ROI -1.09 / 3 = -36.333..%
      expect(s.profit).toBe(-1.09);
      expect(s.roi).toBe(-36.33);
      expect(s.winRate).toBe(33.33);
      // (1.91 + 1.87 + 2.05) / 3 = 1.94333
      expect(s.avgOdds).toBe(1.94);
    });

    it('sums without float drift over many tips', () => {
      const rows = Array.from({ length: 100 }, (_, i) =>
        row(
          TipStatus.WON,
          '1.10',
          `2026-09-01T00:00:${String(i % 60).padStart(2, '0')}Z`,
        ),
      );
      expect(summarize(rows).profit).toBe(10);
    });

    it('all void or empty -> zeros, no division by zero', () => {
      const s = summarize([
        row(TipStatus.VOID, '2.00', '2026-08-01T12:00:00Z'),
      ]);
      expect(s).toMatchObject({
        tips: 1,
        settled: 0,
        profit: 0,
        roi: 0,
        winRate: 0,
        avgOdds: 0,
      });
      expect(summarize([])).toMatchObject({ tips: 0, profit: 0, form: [] });
    });

    it('form is the last 10 results, newest first', () => {
      const rows = Array.from({ length: 12 }, (_, i) =>
        row(
          i % 2 ? TipStatus.LOST : TipStatus.WON,
          '2.00',
          `2026-07-${String(i + 1).padStart(2, '0')}T12:00:00Z`,
        ),
      );
      const s = summarize(rows);
      expect(s.form).toHaveLength(10);
      expect(s.form[0]).toBe('lost'); // 12th (index 11) is a loss
      expect(s.form[1]).toBe('won');
    });
  });

  describe('byMonth and profitStats', () => {
    const rows = [
      row(TipStatus.WON, '2.00', '2026-11-30T23:30:00Z'),
      row(TipStatus.LOST, '1.60', '2026-12-01T00:30:00Z', true),
      row(TipStatus.VOID, '1.60', '2026-12-10T12:00:00Z'),
      row(TipStatus.WON, '1.75', '2026-12-11T12:00:00Z', true),
    ];

    it('buckets by UTC month, newest first, with void counted as a tip but not settled', () => {
      expect(byMonth(rows)).toEqual([
        {
          month: '2026-12',
          tips: 3,
          won: 1,
          lost: 1,
          void: 1,
          settled: 2,
          winRate: 50,
          profit: -0.25,
          roi: -12.5,
        },
        {
          month: '2026-11',
          tips: 1,
          won: 1,
          lost: 0,
          void: 0,
          settled: 1,
          winRate: 100,
          profit: 1,
          roi: 100,
        },
      ]);
    });

    it('splits free and VIP, and both add up to the overall', () => {
      const p = profitStats(rows);
      expect(p.free.profit).toBe(1);
      expect(p.vip.profit).toBe(-0.25);
      expect(p.overall.profit).toBe(0.75);
      expect(p.free.tips + p.vip.tips).toBe(p.overall.tips);
    });
  });
});
