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
import {
  bannedMessage,
  bannedPhrase,
  brandProblem,
  contactProblem,
  displayNameStaffProblem,
  handleReserved,
  visibleAlnum,
} from './tipster-text';

export { bannedMessage, bannedPhrase, contactProblem } from './tipster-text';

/**
 * Pure rules for the tipster marketplace (no I/O), shared by the service and
 * its tests. Every function returns a problem message, or null when fine.
 */

export function handleProblem(handle: unknown): string | null {
  if (typeof handle !== 'string' || !HANDLE_RE.test(handle))
    return 'Handle must be 3 to 24 characters: lowercase letters, numbers, _ or -';
  if ((handle.match(/[a-z0-9]/g) ?? []).length < 3)
    return 'Handle needs at least 3 letters or numbers';
  if (
    RESERVED_HANDLES.has(handle) ||
    RESERVED_HANDLES.has(handle.replace(/[-_]/g, '')) ||
    handleReserved(handle)
  )
    return 'That handle is reserved. Choose another one';
  return null;
}

export function displayNameProblem(name: unknown): string | null {
  if (typeof name !== 'string') return 'Display name is required';
  const n = name.trim();
  if (n.length < DISPLAY_NAME_MIN || n.length > DISPLAY_NAME_MAX)
    return `Display name must be ${DISPLAY_NAME_MIN} to ${DISPLAY_NAME_MAX} characters`;
  if (visibleAlnum(n) < 2)
    return 'Display name needs at least 2 letters or numbers';
  return (
    displayNameStaffProblem(n) ?? brandProblem(n) ?? contactProblem(n) ?? null
  );
}

export function bioProblem(bio: unknown): string | null {
  if (bio === undefined || bio === null) return null;
  if (typeof bio !== 'string') return 'Bio must be text';
  if (bio.trim().length > BIO_MAX)
    return `Bio must be ${BIO_MAX} characters or fewer`;
  return brandProblem(bio) ?? contactProblem(bio) ?? null;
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
  return contactProblem(...leagues);
}

/** Locked = no more edits or deletes: kickoff is 5 minutes away or less (or past). */
export function isLocked(kickoff: Date | string, now = new Date()): boolean {
  return new Date(kickoff).getTime() - now.getTime() <= LOCK_BEFORE_KICKOFF_MS;
}

/** When editing stops: 5 minutes before kickoff. */
export function lockTime(kickoff: Date | string): Date {
  return new Date(new Date(kickoff).getTime() - LOCK_BEFORE_KICKOFF_MS);
}

/** ISO date-time with a time zone: ...T..:..(:..)(.fff) then Z or +hh:mm / -hhmm. */
const ZONED_ISO =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:?\d{2})$/i;
export const KICKOFF_ZONE_MSG =
  'Kickoff must be a full date and time with a time zone (for example 2027-01-02T15:00:00Z)';
export function hasZone(value: string): boolean {
  return ZONED_ISO.test(value.trim());
}

export function kickoffProblem(
  kickoff: unknown,
  now = new Date(),
): string | null {
  if (typeof kickoff === 'string' && !hasZone(kickoff)) return KICKOFF_ZONE_MSG;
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
  const contact = contactProblem(match, league, reasoning);
  if (contact) return { problem: contact };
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

export interface TipsterTipEdit {
  pick?: string;
  odds?: number;
  reasoning?: string | null;
}

/**
 * An edit may change only the pick (within the same market), the odds and the
 * reasoning. Match, league, kickoff and market are fixed once posted.
 * Returns the changed fields (old -> new) and the values to save.
 */
export function checkTipsterEdit(
  current: {
    category: string;
    pick: string;
    odds: number;
    reasoning: string | null;
  },
  input: TipsterTipEdit,
):
  | {
      next: { pick: string; odds: number; reasoning: string | null };
      changes: Record<string, { from: unknown; to: unknown }>;
    }
  | { problem: string } {
  let pick = current.pick;
  if (input.pick !== undefined) {
    const m = tipsterMarket(current.category, input.pick);
    if ('problem' in m) return m;
    if (m.category !== current.category)
      return {
        problem:
          'The market cannot change after posting: delete the tip and post a new one',
      };
    pick = m.pick;
  }
  let odds = Number(current.odds);
  if (input.odds !== undefined) {
    const op = oddsProblem(input.odds);
    if (op) return { problem: op };
    odds = Number(input.odds);
  }
  let reasoning = current.reasoning ?? null;
  if (input.reasoning !== undefined) {
    reasoning =
      typeof input.reasoning === 'string' && input.reasoning.trim()
        ? input.reasoning.trim()
        : null;
    if (reasoning && reasoning.length > REASONING_MAX)
      return {
        problem: `Reasoning must be ${REASONING_MAX} characters or fewer`,
      };
    const banned = bannedPhrase(reasoning);
    if (banned) return { problem: bannedMessage(banned) };
    const contact = contactProblem(reasoning);
    if (contact) return { problem: contact };
  }
  const changes: Record<string, { from: unknown; to: unknown }> = {};
  if (pick !== current.pick) changes.pick = { from: current.pick, to: pick };
  if (odds !== Number(current.odds))
    changes.odds = { from: Number(current.odds), to: odds };
  if (reasoning !== (current.reasoning ?? null))
    changes.reasoning = { from: current.reasoning ?? null, to: reasoning };
  return { next: { pick, odds, reasoning }, changes };
}

/** Start of the UTC day containing `now` (the daily cap resets at 00:00 UTC). */
export function utcDayStart(now = new Date()): Date {
  const d = new Date(now);
  d.setUTCHours(0, 0, 0, 0);
  return d;
}
