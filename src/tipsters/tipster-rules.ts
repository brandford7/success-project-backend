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
  cleanStoredText,
  contactProblem,
  displayNameStaffProblem,
  fixtureKey,
  handleReserved,
  lengthProblem,
  normalizeText,
  TEXT_HARD_MAX,
  visibleAlnum,
  zalgoProblem,
} from './tipster-text';

export {
  bannedMessage,
  bannedPhrase,
  brandProblem,
  cleanStoredText,
  contactProblem,
  fixtureKey,
  lengthProblem,
} from './tipster-text';

/**
 * Every text check for tipster-written free text: length, stacked marks, promises, contact details, the site's name.
 * The texts are the fields of one item (a tip's match, league and reasoning; a bio; a league list): contact details
 * are looked for across them together. Text longer than any field allows, or that grows to more than twice its
 * length when normalised, is refused before the other checks run.
 */
export function textProblem(
  ...texts: Array<string | null | undefined>
): string | null {
  for (const t of texts) {
    if (!t) continue;
    if (t.length > TEXT_HARD_MAX)
      return `Text must be ${TEXT_HARD_MAX} characters or fewer`;
    const n = normalizeText(t).length;
    if (n > TEXT_HARD_MAX || n > 2 * t.length)
      return 'Text is too long once special characters are counted as the letters they stand for. Use plain letters';
  }
  const z = zalgoProblem(...texts);
  if (z) return z;
  const banned = bannedPhrase(...texts);
  if (banned) return bannedMessage(banned);
  return contactProblem(...texts) ?? brandProblem(texts) ?? null;
}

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
  const lp = lengthProblem(n, DISPLAY_NAME_MAX, 'Display name');
  if (lp) return lp;
  if (visibleAlnum(n) < 2)
    return 'Display name needs at least 2 letters or numbers';
  return (
    zalgoProblem(n) ??
    displayNameStaffProblem(n) ??
    brandProblem([n], { name: true }) ??
    textProblem(n)
  );
}

export function bioProblem(bio: unknown): string | null {
  if (bio === undefined || bio === null) return null;
  if (typeof bio !== 'string') return 'Bio must be text';
  return lengthProblem(bio.trim(), BIO_MAX, 'Bio') ?? textProblem(bio);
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
  for (const l of leagues) {
    const lp = lengthProblem(l, LEAGUE_MAX, 'League names');
    if (lp) return lp;
  }
  return textProblem(...leagues);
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

/** The calendar date and time in the string really exist (2027-02-30 or 24:00 do not roll over). */
export function isRealDateTime(value: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?/.exec(
    value.trim(),
  );
  if (!m) return false;
  const [y, mo, d, h, mi, se] = m.slice(1).map((x) => Number(x ?? 0));
  if (mo < 1 || mo > 12 || h > 23 || mi > 59 || se > 59) return false;
  const daysInMonth = new Date(Date.UTC(y, mo, 0)).getUTCDate();
  return d >= 1 && d <= daysInMonth;
}

/**
 * Kickoffs sit on a 5-minute mark (17:00, 17:05, ..., seconds 0). Real
 * fixtures always do, and it stops a hedge from dodging the same-kickoff
 * check with 17:00 / 17:01 / 17:02. Every time zone offset is a multiple of
 * 15 minutes, so the check on UTC time is the same as on local time.
 */
export const KICKOFF_STEP_MS = 5 * 60_000;
export const KICKOFF_STEP_MSG =
  'Kickoff must be on a 5-minute mark, for example 17:00 or 17:05 (no seconds)';

export function kickoffProblem(
  kickoff: unknown,
  now = new Date(),
): string | null {
  if (typeof kickoff === 'string' && !hasZone(kickoff)) return KICKOFF_ZONE_MSG;
  if (typeof kickoff === 'string' && !isRealDateTime(kickoff))
    return 'Kickoff must be a real date and time (that date does not exist)';
  const d = new Date(
    typeof kickoff === 'string' || kickoff instanceof Date ? kickoff : NaN,
  );
  if (Number.isNaN(d.getTime())) return 'Kickoff must be a valid date and time';
  if (d.getTime() % KICKOFF_STEP_MS !== 0) return KICKOFF_STEP_MSG;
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
  fixtureKey: string;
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
  const match = cleanStoredText(String(input.match ?? ''))
    .trim()
    .replace(/\s+/g, ' ');
  const league = cleanStoredText(String(input.league ?? ''))
    .trim()
    .replace(/\s+/g, ' ');
  const reasoning = cleanReasoning(input.reasoning);
  const mp = lengthProblem(match, 200, 'Match') ?? matchProblem(match);
  if (mp) return { problem: mp };
  const key = fixtureKey(match);
  if (!key)
    return {
      problem: 'Write the match as "Home vs Away" with two different teams',
    };
  if (!league) return { problem: 'League is required' };
  const lgp = lengthProblem(league, 100, 'League');
  if (lgp) return { problem: lgp };
  const kp = kickoffProblem(input.kickoffTime, now);
  if (kp) return { problem: kp };
  const m = tipsterMarket(input.category, input.pick);
  if ('problem' in m) return m;
  const op = oddsProblem(input.odds);
  if (op) return { problem: op };
  const rp = lengthProblem(reasoning, REASONING_MAX, 'Reasoning');
  if (rp) return { problem: rp };
  const tp = textProblem(match, league, reasoning);
  if (tp) return { problem: tp };
  return {
    tip: {
      fixtureKey: key,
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

const cleanReasoning = (r: unknown): string | null =>
  typeof r === 'string' && cleanStoredText(r).trim()
    ? cleanStoredText(r).trim()
    : null;

export interface TipsterTipEdit {
  pick?: string;
  odds?: number;
  reasoning?: string | null;
}

/**
 * Only the reasoning can change after posting. Pick, market, odds (and match,
 * league, kickoff) are fixed: sending them back unchanged is fine, a different
 * value is refused. Returns the change (old -> new) and the value to save.
 */
export function checkTipsterEdit(
  current: {
    category: string;
    pick: string;
    odds: number;
    reasoning: string | null;
    /** read with the reasoning, so contact details split across the fields are found */
    match?: string;
    league?: string;
  },
  input: TipsterTipEdit,
):
  | {
      next: { reasoning: string | null };
      changes: Record<string, { from: unknown; to: unknown }>;
    }
  | { problem: string } {
  const fixed: string[] = [];
  if (input.pick !== undefined) {
    const m = tipsterMarket(current.category, input.pick);
    if ('problem' in m || m.pick !== current.pick) fixed.push('pick');
  }
  if (input.odds !== undefined && Number(input.odds) !== Number(current.odds))
    fixed.push('odds');
  if (fixed.length)
    return {
      problem: `The ${fixed.join(' and ')} cannot change after posting: only the reasoning can. Withdraw the tip within 10 minutes of posting if it is wrong`,
    };
  let reasoning = current.reasoning ?? null;
  if (input.reasoning !== undefined) {
    reasoning = cleanReasoning(input.reasoning);
    const rp = lengthProblem(reasoning, REASONING_MAX, 'Reasoning');
    if (rp) return { problem: rp };
    const tp = reasoning
      ? textProblem(current.match, current.league, reasoning)
      : null;
    if (tp) return { problem: tp };
  }
  const changes: Record<string, { from: unknown; to: unknown }> = {};
  if (reasoning !== (current.reasoning ?? null))
    changes.reasoning = { from: current.reasoning ?? null, to: reasoning };
  return { next: { reasoning }, changes };
}

/** Start of the UTC day containing `now` (the daily cap resets at 00:00 UTC). */
export function utcDayStart(now = new Date()): Date {
  const d = new Date(now);
  d.setUTCHours(0, 0, 0, 0);
  return d;
}
