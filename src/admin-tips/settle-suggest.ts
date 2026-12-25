import { CATEGORY, canonicalPick } from '../tips/markets';

/**
 * Suggested result from the final score, for every canonical market that the
 * full-time score can decide. A HELPER only: the admin confirms (submits)
 * the status; nothing is ever auto-settled from this. Returns null =
 * "cannot judge" (1st/2nd-half markets, HT/FT, free-text picks...).
 * Accepts any alias ("1", "Home Win", "Over 2.5 goals", "GG"...): input is
 * normalised through the shared canonical model first.
 */
export type SettleStatus = 'won' | 'lost' | 'void';

export function suggestStatus(
  pick: string,
  category: string,
  home: number,
  away: number,
): SettleStatus | null {
  const cp = canonicalPick(pick, category);
  if (!cp.recognised) return null;
  const total = home + away;
  const result = home > away ? '1' : home < away ? '2' : 'X';
  const ou = (goals: number) =>
    (cp.selection === 'over' ? goals > cp.line! : goals < cp.line!)
      ? 'won'
      : 'lost';

  switch (cp.category) {
    case CATEGORY.FT:
      return cp.selection === result ? 'won' : 'lost';
    case CATEGORY.DC:
      return cp.selection!.includes(result) ? 'won' : 'lost';
    case CATEGORY.DNB:
      if (result === 'X') return 'void';
      return cp.selection === result ? 'won' : 'lost';
    case CATEGORY.FTG:
      return ou(total);
    case CATEGORY.HOMEG:
      return ou(home);
    case CATEGORY.AWAYG:
      return ou(away);
    case CATEGORY.BTTS: {
      const both = home > 0 && away > 0;
      return (cp.selection === 'yes') === both ? 'won' : 'lost';
    }
    case CATEGORY.CS:
      return cp.selection === `${home}-${away}` ? 'won' : 'lost';
    default:
      return null; // half-time / HT-FT / unknown: needs more than the FT score
  }
}
