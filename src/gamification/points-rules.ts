import { Prediction, PredictedOutcome } from './entities/prediction.entity';
import { Tip, TipStatus } from '../tips/entities/tip.entity';

/** Base award for correctly calling a tip's outcome. */
export const BASE_CORRECT_PREDICTION_POINTS = 10;

/** Extra points for guessing the exact final score, on top of the base award. */
export const EXACT_SCORELINE_BONUS_POINTS = 20;

/** Odds-weighted bonus is floor(odds), capped so a 100.00-odds outlier can't dominate. */
export const MAX_ODDS_BONUS_POINTS = 50;

export const DAILY_LOGIN_POINTS = 5;

/** Login-streak milestones (consecutive days) and their one-time bonus. */
export const LOGIN_STREAK_MILESTONES: ReadonlyArray<{
  days: number;
  bonus: number;
}> = [
  { days: 7, bonus: 25 },
  { days: 30, bonus: 150 },
  { days: 100, bonus: 750 },
];

export interface SettlementOutcome {
  isCorrect: boolean;
  isVoid: boolean;
  points: number;
  breakdown: {
    base: number;
    oddsBonus: number;
    scorelineBonus: number;
  };
}

/**
 * The transparent rule engine the mission asks for: every component of a
 * prediction's score is computed here, in one place, so "why did I get N
 * points" always has a one-function answer.
 */
export function scorePrediction(
  prediction: Prediction,
  tip: Tip,
): SettlementOutcome {
  if (tip.status === TipStatus.VOID) {
    return {
      isCorrect: false,
      isVoid: true,
      points: 0,
      breakdown: { base: 0, oddsBonus: 0, scorelineBonus: 0 },
    };
  }

  const actualOutcome =
    tip.status === TipStatus.WON ? PredictedOutcome.WIN : PredictedOutcome.LOSE;
  const isCorrect = prediction.predictedOutcome === actualOutcome;

  if (!isCorrect) {
    return {
      isCorrect: false,
      isVoid: false,
      points: 0,
      breakdown: { base: 0, oddsBonus: 0, scorelineBonus: 0 },
    };
  }

  const base = BASE_CORRECT_PREDICTION_POINTS;
  const oddsBonus = Math.min(
    Math.floor(Number(tip.odds)),
    MAX_ODDS_BONUS_POINTS,
  );

  const guessedScoreline =
    prediction.predictedHomeScore !== null &&
    prediction.predictedAwayScore !== null;
  const actualScoreline = tip.homeScore !== null && tip.awayScore !== null;
  const scorelineBonus =
    guessedScoreline &&
    actualScoreline &&
    prediction.predictedHomeScore === tip.homeScore &&
    prediction.predictedAwayScore === tip.awayScore
      ? EXACT_SCORELINE_BONUS_POINTS
      : 0;

  return {
    isCorrect: true,
    isVoid: false,
    points: base + oddsBonus + scorelineBonus,
    breakdown: { base, oddsBonus, scorelineBonus },
  };
}
