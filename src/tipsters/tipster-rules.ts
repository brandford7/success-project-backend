import { canonicalPick, matchProblem } from '../tips/markets';
import {
  BIO_MAX,
  DISPLAY_NAME_MAX,
  DISPLAY_NAME_MIN,
  HANDLE_RE,
  LEAGUES_MAX,
  LEAGUE_MAX,
  LOCK_BEFORE_KICKOFF_MS,
  MAX_AHEAD_MS,
  ODDS_MAX,
  ODDS_MIN,
  REASONING_MAX,
  RESERVED_HANDLES,
  TIPSTER_MARKETS,
} from './tipsters.constants';

/**
 * Pure rules for the tipster marketplace (no I/O), shared by the service and
 * its tests. Every function returns a problem message, or null when fine.
 */

/** Wording that promises a result. Matched case-insensitively, spaces/hyphens flexible. */
const BANNED: Array<{ label: string; re: RegExp }> = [
  { label: 'sure win', re: /\bsure[\s-]*wins?\b/i },
  { label: 'sure odds', re: /\bsure[\s-]*odds\b/i },
  { label: 'guaranteed', re: /\bguarantee(?:d|s)?\b/i },
  { label: '100%', re: /\b100\s*(?:%|percent\b|per\s+cent\b)/i },
  { label: 'fixed match', re: /\bfixed[\s-]*match(?:es)?\b/i },
  { label: 'no loss', re: /\bno[\s-]*loss(?:es)?\b/i },
  { label: 'risk free', re: /\brisk[\s-]*free\b/i },
];

/** The first banned phrase found in any of the texts, or null. */
export function bannedPhrase(
  ...texts: Array<string | null | undefined>
): string | null {
  for (const t of texts) {
    if (!t) continue;
    // handles use _ and - between words ("sure_win")
    const text = t.replace(/[_]+/g, ' ');
    for (const b of BANNED) if (b.re.test(text)) return b.label;
  }
  return null;
}

export function bannedMessage(phrase: string): string {
  return `Remove "${phrase}": Success Secrets Bet does not allow wording that promises a result (such as "sure win", "guaranteed", "100%", "fixed match", "no loss" or "risk free"). Every tip can lose.`;
}

export function handleProblem(handle: unknown): string | null {
  if (typeof handle !== 'string' || !HANDLE_RE.test(handle))
    return 'Handle must be 3 to 24 characters: lowercase letters, numbers, _ or -';
  if (
    RESERVED_HANDLES.has(handle) ||
    RESERVED_HANDLES.has(handle.replace(/[-_]/g, ''))
  )
    return 'That handle is reserved. Choose another one';
  return null;
}

export function displayNameProblem(name: unknown): string | null {
  if (typeof name !== 'string') return 'Display name is required';
  const n = name.trim();
  if (n.length < DISPLAY_NAME_MIN || n.length > DISPLAY_NAME_MAX)
    return `Display name must be ${DISPLAY_NAME_MIN} to ${DISPLAY_NAME_MAX} characters`;
  return null;
}

export function bioProblem(bio: unknown): string | null {
  if (bio === undefined || bio === null) return null;
  if (typeof bio !== 'string') return 'Bio must be text';
  if (bio.trim().length > BIO_MAX)
    return `Bio must be ${BIO_MAX} characters or fewer`;
  return null;
}

/** Trimmed, de-duplicated (case-insensitive) league list, empty names dropped. */
export function cleanLeagues(leagues: unknown): string[] {
  if (!Array.isArray(leagues)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const l of leagues) {
    if (typeof l !== 'string') continue;
    const t = l.trim().replace(/\s+/g, ' ');
    if (!t || seen.has(t.toLowerCase())) continue;
    seen.add(t.toLowerCase());
    out.push(t);
  }
  return out;
}

export function leaguesProblem(leagues: string[]): string | null {
  if (leagues.length > LEAGUES_MAX)
    return `Choose at most ${LEAGUES_MAX} leagues`;
  if (leagues.some((l) => l.length > LEAGUE_MAX))
    return `League names must be ${LEAGUE_MAX} characters or fewer`;
  return null;
}

/** Locked = no more edits or deletes: kickoff is 5 minutes away or less (or past). */
export function isLocked(kickoff: Date | string, now = new Date()): boolean {
  return new Date(kickoff).getTime() - now.getTime() <= LOCK_BEFORE_KICKOFF_MS;
}

/** When editing stops: 5 minutes before kickoff. */
export function lockTime(kickoff: Date | string): Date {
  return new Date(new Date(kickoff).getTime() - LOCK_BEFORE_KICKOFF_MS);
}

export function kickoffProblem(
  kickoff: unknown,
  now = new Date(),
): string | null {
  const d = new Date(
    typeof kickoff === 'string' || kickoff instanceof Date ? kickoff : NaN,
  );
  if (Number.isNaN(d.getTime())) return 'Kickoff must be a valid date and time';
  if (isLocked(d, now)) return 'Kickoff must be at least 5 minutes from now';
  if (d.getTime() - now.getTime() > MAX_AHEAD_MS)
    return 'Kickoff must be within the next 14 days';
  return null;
}

export function oddsProblem(odds: unknown): string | null {
  const n = typeof odds === 'string' ? Number(odds) : odds;
  if (typeof n !== 'number' || !Number.isFinite(n))
    return 'Odds must be a number';
  if (Math.abs(n * 100 - Math.round(n * 100)) > 1e-6)
    return 'Odds can have at most 2 decimal places';
  if (n < ODDS_MIN || n > ODDS_MAX)
    return `Odds must be between ${ODDS_MIN.toFixed(2)} and ${ODDS_MAX.toFixed(2)}`;
  return null;
}

/** Canonical { category, pick } within the tipster markets, or a problem. */
export function tipsterMarket(
  category: unknown,
  pick: unknown,
): { category: string; pick: string } | { problem: string } {
  if (typeof category !== 'string' || typeof pick !== 'string' || !pick.trim())
    return { problem: 'Choose a market and a pick' };
  const c = canonicalPick(pick, category);
  const allowed = TIPSTER_MARKETS[c.category];
  if (!allowed || !allowed.includes(c.pick))
    return {
      problem:
        'Tipsters can post: Full Time (Home win, Draw, Away win), Full Time Goals (Over 2.5, Under 2.5) or BTTS (Yes, No)',
    };
  return { category: c.category, pick: c.pick };
}

export interface TipsterTipInput {
  match: string;
  league: string;
  kickoffTime: string;
  category: string;
  pick: string;
  odds: number;
  reasoning?: string | null;
}

export interface CleanTipsterTip {
  match: string;
  league: string;
  kickoffTime: Date;
  category: string;
  pick: string;
  odds: number;
  reasoning: string | null;
}

/** Every rule for a tipster's tip; the first problem found, or the cleaned tip. */
export function checkTipsterTip(
  input: TipsterTipInput,
  now = new Date(),
): { tip: CleanTipsterTip } | { problem: string } {
  const match = String(input.match ?? '')
    .trim()
    .replace(/\s+/g, ' ');
  const league = String(input.league ?? '')
    .trim()
    .replace(/\s+/g, ' ');
  const reasoning =
    typeof input.reasoning === 'string' && input.reasoning.trim()
      ? input.reasoning.trim()
      : null;
  const mp =
    match.length > 200
      ? 'Match must be 200 characters or fewer'
      : matchProblem(match);
  if (mp) return { problem: mp };
  if (!league) return { problem: 'League is required' };
  if (league.length > 100)
    return { problem: 'League must be 100 characters or fewer' };
  const kp = kickoffProblem(input.kickoffTime, now);
  if (kp) return { problem: kp };
  const m = tipsterMarket(input.category, input.pick);
  if ('problem' in m) return m;
  const op = oddsProblem(input.odds);
  if (op) return { problem: op };
  if (reasoning && reasoning.length > REASONING_MAX)
    return {
      problem: `Reasoning must be ${REASONING_MAX} characters or fewer`,
    };
  const banned = bannedPhrase(match, league, reasoning);
  if (banned) return { problem: bannedMessage(banned) };
  return {
    tip: {
      match,
      league,
      kickoffTime: new Date(input.kickoffTime),
      category: m.category,
      pick: m.pick,
      odds: Number(input.odds),
      reasoning,
    },
  };
}

/** Start of the UTC day containing `now` (the daily cap resets at 00:00 UTC). */
export function utcDayStart(now = new Date()): Date {
  const d = new Date(now);
  d.setUTCHours(0, 0, 0, 0);
  return d;
}
