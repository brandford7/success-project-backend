import {
  BASE_CORRECT_PREDICTION_POINTS,
  EXACT_SCORELINE_BONUS_POINTS,
  MAX_ODDS_BONUS_POINTS,
  scorePrediction,
} from './points-rules';
import { Prediction, PredictedOutcome } from './entities/prediction.entity';
import { Tip, TipStatus } from '../tips/entities/tip.entity';

const pred = (over: Partial<Prediction> = {}) =>
  Object.assign(new Prediction(), {
    predictedOutcome: PredictedOutcome.WIN,
    predictedHomeScore: null,
    predictedAwayScore: null,
    ...over,
  });
const tip = (over: Partial<Tip> = {}) =>
  Object.assign(new Tip(), {
    status: TipStatus.WON,
    odds: 2.5,
    homeScore: null,
    awayScore: null,
    ...over,
  });

describe('scorePrediction (rule engine)', () => {
  it('awards base + floor(odds) for a correct call', () => {
    const r = scorePrediction(pred(), tip());
    expect(r.isCorrect).toBe(true);
    expect(r.breakdown).toEqual({
      base: BASE_CORRECT_PREDICTION_POINTS,
      oddsBonus: 2,
      scorelineBonus: 0,
    });
    expect(r.points).toBe(12);
  });

  it('adds the scoreline bonus only for an exact match', () => {
    const exact = scorePrediction(
      pred({ predictedHomeScore: 2, predictedAwayScore: 1 }),
      tip({ homeScore: 2, awayScore: 1 }),
    );
    expect(exact.breakdown.scorelineBonus).toBe(EXACT_SCORELINE_BONUS_POINTS);
    const close = scorePrediction(
      pred({ predictedHomeScore: 2, predictedAwayScore: 0 }),
      tip({ homeScore: 2, awayScore: 1 }),
    );
    expect(close.breakdown.scorelineBonus).toBe(0);
  });

  it('gives no scoreline bonus if the real score was never recorded', () => {
    const r = scorePrediction(
      pred({ predictedHomeScore: 0, predictedAwayScore: 0 }),
      tip({ homeScore: null, awayScore: null }),
    );
    expect(r.breakdown.scorelineBonus).toBe(0);
  });

  it('caps the odds bonus so a huge-odds outlier cannot dominate', () => {
    const r = scorePrediction(pred(), tip({ odds: 99.99 }));
    expect(r.breakdown.oddsBonus).toBe(
      MAX_ODDS_BONUS_POINTS === 50 ? 50 : MAX_ODDS_BONUS_POINTS,
    );
    expect(r.breakdown.oddsBonus).toBeLessThanOrEqual(MAX_ODDS_BONUS_POINTS);
  });

  it('handles Postgres decimals arriving as strings', () => {
    const r = scorePrediction(pred(), tip({ odds: '3.40' as any }));
    expect(r.breakdown.oddsBonus).toBe(3);
  });

  it('awards nothing for a wrong call', () => {
    const r = scorePrediction(
      pred({ predictedOutcome: PredictedOutcome.LOSE }),
      tip(),
    );
    expect(r).toMatchObject({ isCorrect: false, isVoid: false, points: 0 });
  });

  it('a correct LOSE call on a lost tip scores', () => {
    const r = scorePrediction(
      pred({ predictedOutcome: PredictedOutcome.LOSE }),
      tip({ status: TipStatus.LOST }),
    );
    expect(r.isCorrect).toBe(true);
  });

  it('void tips score nothing and are flagged void (no streak impact)', () => {
    const r = scorePrediction(pred(), tip({ status: TipStatus.VOID }));
    expect(r).toMatchObject({ isVoid: true, isCorrect: false, points: 0 });
  });
});
