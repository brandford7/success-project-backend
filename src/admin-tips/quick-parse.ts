/**
 * Quick-post parser: one free-text line -> a DRAFT tip (never saved).
 *
 *   "Arsenal v Chelsea, home win, 1.85, Sat 15:00"
 *   "Liverpool - Everton - away win - 2.10 - 27 Dec 17:30"
 *   "Hearts of Oak vs Kotoko | over 2.5 | @1.90 | tomorrow 3pm [Ghana Premier League] #vip"
 *
 * Rules (deterministic; the caller passes `now` and our own vocabulary):
 *  - fields are separated by ",", ";", "|" or a spaced dash " - ";
 *  - odds are parsed BEFORE times: a decimal number 1.01-1000, optionally
 *    "@"; a time needs ":" (or "h"), or am/pm, or must follow a date word
 *    in the same field ("Sat 15.30") - so "2.10" is always odds;
 *  - picks go through the shared canonical market model (tips/markets.ts);
 *  - team/league names are NEVER silently replaced: only an exact
 *    (case/accent/"FC"-insensitive) match uses our spelling; anything else is
 *    kept as typed, with suggestions, and the draft needs review;
 *  - kickoff is UTC (Ghana) and must be in the future.
 */
import { canonicalPick, matchProblem } from '../tips/markets';

export interface KnownTeam {
  name: string;
  uses: number;
  league: string | null;
}
export interface KnownLeague {
  name: string;
  country: string | null;
  uses: number;
}
export interface KnownPick {
  name: string;
  category: string;
  uses: number;
}
export interface Vocabulary {
  teams: KnownTeam[];
  leagues: KnownLeague[];
  picks: KnownPick[];
}

export interface DraftTip {
  match: string | null;
  homeTeam: string | null;
  awayTeam: string | null;
  league: string | null;
  country: string | null;
  pick: string | null;
  category: string | null;
  odds: number | null;
  kickoffTime: string | null;
  isVip: boolean;
}

export interface Suggestion {
  field: 'homeTeam' | 'awayTeam' | 'league';
  value: string;
  /** 0..1 similarity to what was typed. */
  score: number;
}

export interface Draft {
  line: string;
  /** No errors AND nothing needs review: safe to post as is. */
  ok: boolean;
  /** A team/league is new or only similar to a known one: confirm first. */
  needsReview: boolean;
  tip: DraftTip;
  /** 0..1 per field; < 0.8 deserves a look before posting. */
  confidence: {
    homeTeam: number;
    awayTeam: number;
    league: number;
    pick: number;
    odds: number;
    kickoffTime: number;
  };
  suggestions: Suggestion[];
  errors: string[];
  warnings: string[];
}

export interface ParseOptions {
  now: Date;
  defaultLeague?: string;
  defaultIsVip?: boolean;
  /** Admin confirmed: unknown teams/leagues are intentional (no review). */
  acceptNewNames?: boolean;
}

// --- fuzzy matching ---------------------------------------------------------

const STOP = new Set(['fc', 'sc', 'afc', 'cf', 'ac', 'the', 'club']);

export function normName(s: string): string {
  return s
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9 ]+/g, ' ')
    .split(/\s+/)
    .filter((w) => w && !STOP.has(w))
    .join(' ');
}

function bigrams(s: string): Map<string, number> {
  const m = new Map<string, number>();
  const t = ` ${s} `;
  for (let i = 0; i < t.length - 1; i++) {
    const g = t.slice(i, i + 2);
    m.set(g, (m.get(g) ?? 0) + 1);
  }
  return m;
}

/** Sørensen-Dice similarity on character bigrams of normalised names (0..1). */
export function similarity(a: string, b: string): number {
  const x = normName(a);
  const y = normName(b);
  if (!x || !y) return 0;
  if (x === y) return 1;
  const A = bigrams(x);
  const B = bigrams(y);
  let inter = 0;
  let total = 0;
  for (const [g, n] of A) {
    inter += Math.min(n, B.get(g) ?? 0);
    total += n;
  }
  for (const n of B.values()) total += n;
  return (2 * inter) / total;
}

/** Exact (normalised) match, else up to 3 similar names (score >= 0.5). */
function resolveName<T extends { name: string; uses: number }>(
  text: string,
  items: T[],
): { exact: T | null; similar: Array<{ item: T; score: number }> } {
  const key = normName(text);
  const exact =
    items
      .filter((i) => normName(i.name) === key)
      .sort((a, b) => b.uses - a.uses)[0] ?? null;
  if (exact) return { exact, similar: [] };
  const similar = items
    .map((item) => ({ item, score: similarity(text, item.name) }))
    .filter((s) => s.score >= 0.5)
    .sort((a, b) => b.score - a.score || b.item.uses - a.item.uses)
    .slice(0, 3);
  return { exact: null, similar };
}

function tidy(s: string): string {
  return s.trim().replace(/\s+/g, ' ');
}

// --- date / time (UTC) ---------------------------------------------------------

const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const MONTHS = [
  'jan',
  'feb',
  'mar',
  'apr',
  'may',
  'jun',
  'jul',
  'aug',
  'sep',
  'oct',
  'nov',
  'dec',
];
const DATE_WORD =
  /\b(today|tonight|tomorrow|tmrw|tmr|sun|mon|tue|wed|thu|fri|sat)[a-z]*\b|\b\d{4}-\d{2}-\d{2}\b|\b\d{1,2}\/\d{1,2}(?:\/\d{2,4})?\b|\b\d{1,2}(?:st|nd|rd|th)?\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b|\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s+\d{1,2}\b/i;
/** A past day-month this many days ago is "in the past", not next year. */
const ROLLOVER_GRACE_DAYS = 60;

interface WhenHit {
  date: Date | null;
  hour: number | null;
  minute: number | null;
  matched: boolean;
  invalidTime?: string;
  note?: string;
}

function parseWhen(segment: string, now: Date): WhenHit {
  const t = segment.toLowerCase();
  const res: WhenHit = { date: null, hour: null, minute: null, matched: false };
  const today = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
  );
  const hasDateWord = DATE_WORD.test(t);

  // time: needs ":"/"h", or am/pm, or a "." time following a date word
  let tm =
    t.match(/\b(\d{1,2})[:h](\d{2})\s*(am|pm)?(?!\d)/) ??
    (hasDateWord ? t.match(/\b(\d{1,2})\.(\d{2})\s*(am|pm)?(?!\d)/) : null);
  let hour: number | null = null;
  let minute = 0;
  let ampm: string | undefined;
  if (tm) {
    hour = Number(tm[1]);
    minute = Number(tm[2]);
    ampm = tm[3];
  } else if ((tm = t.match(/\b(\d{1,2})\s*(am|pm)\b/))) {
    hour = Number(tm[1]);
    ampm = tm[2];
  }
  if (hour !== null) {
    res.matched = true;
    if (ampm === 'pm' && hour < 12) hour += 12;
    if (ampm === 'am' && hour === 12) hour = 0;
    if (hour <= 23 && minute <= 59) {
      res.hour = hour;
      res.minute = minute;
    } else {
      res.invalidTime = tm![0].trim();
    }
  }

  const ymd = (y: number, mo: number, d: number) =>
    new Date(Date.UTC(y, mo, d));
  /** day-month without a year: this year; next year only if long past. */
  const noYear = (mo: number, d: number) => {
    let dt = ymd(now.getUTCFullYear(), mo, d);
    if (dt < today) {
      const ageDays = (today.getTime() - dt.getTime()) / 86_400_000;
      if (ageDays > ROLLOVER_GRACE_DAYS) {
        dt = ymd(now.getUTCFullYear() + 1, mo, d);
        res.note = `Assumed ${dt.getUTCFullYear()} for "${segment.trim()}"`;
      }
    }
    return dt;
  };

  let m: RegExpMatchArray | null;
  if (/\btoday\b|\btonight\b/.test(t)) {
    res.date = today;
  } else if (/\b(tomorrow|tmrw|tmr)\b/.test(t)) {
    res.date = new Date(today.getTime() + 86_400_000);
  } else if ((m = t.match(/\b(\d{4})-(\d{2})-(\d{2})\b/))) {
    res.date = ymd(+m[1], +m[2] - 1, +m[3]);
  } else if ((m = t.match(/\b(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?\b/))) {
    res.date = m[3]
      ? ymd(m[3].length === 2 ? 2000 + +m[3] : +m[3], +m[2] - 1, +m[1])
      : noYear(+m[2] - 1, +m[1]);
  } else if (
    (m = t.match(/\b(\d{1,2})(?:st|nd|rd|th)?\s+([a-z]{3})[a-z]*\b/)) &&
    MONTHS.includes(m[2])
  ) {
    res.date = noYear(MONTHS.indexOf(m[2]), +m[1]);
  } else if (
    (m = t.match(/\b([a-z]{3})[a-z]*\s+(\d{1,2})(?:st|nd|rd|th)?\b/)) &&
    MONTHS.includes(m[1])
  ) {
    res.date = noYear(MONTHS.indexOf(m[1]), +m[2]);
  } else if ((m = t.match(/\b(sun|mon|tue|wed|thu|fri|sat)[a-z]*\b/))) {
    const target = WEEKDAYS.indexOf(m[1]);
    let delta = (target - today.getUTCDay() + 7) % 7;
    if (delta === 0 && res.hour !== null) {
      const atTime = new Date(
        today.getTime() + (res.hour * 60 + (res.minute ?? 0)) * 60_000,
      );
      if (atTime <= now) delta = 7;
    }
    res.date = new Date(today.getTime() + delta * 86_400_000);
  }
  if (res.date) res.matched = true;
  return res;
}

/** Removes date/time tokens, leaving the rest of a mixed field. */
function stripWhen(s: string): string {
  return s
    .replace(/\b\d{1,2}[:h]\d{2}\s*(am|pm)?(?!\d)/gi, ' ')
    .replace(/\b\d{1,2}\.\d{2}\s*(am|pm)?(?!\d)/gi, (x) =>
      DATE_WORD.test(s) ? ' ' : x,
    )
    .replace(/\b\d{1,2}\s*(am|pm)\b/gi, ' ')
    .replace(DATE_WORD, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// --- odds -------------------------------------------------------------------------

const ODDS_FIELD = /^@?\s*(\d{1,4}(?:[.,]\d{1,2})?)$/;

// --- main ----------------------------------------------------------------------

const FIELD_SPLIT = /\s*[,;|]\s*|\s+[-–—]\s+/;
const TEAM_WORD_SPLIT = /\s+(?:vs\.?|v\.?|x)\s+/i;

export function parseQuickLine(
  input: string,
  vocab: Vocabulary,
  opts: ParseOptions,
): Draft {
  const line = input.trim();
  const errors: string[] = [];
  const warnings: string[] = [];
  const suggestions: Suggestion[] = [];
  let needsReview = false;
  const confidence = {
    homeTeam: 0,
    awayTeam: 0,
    league: 0,
    pick: 0,
    odds: 0,
    kickoffTime: 0,
  };
  const tip: DraftTip = {
    match: null,
    homeTeam: null,
    awayTeam: null,
    league: null,
    country: null,
    pick: null,
    category: null,
    odds: null,
    kickoffTime: null,
    isVip: !!opts.defaultIsVip,
  };

  let rest = line;
  // VIP marker
  if (/(^|[\s,|;])#?vip\b/i.test(rest)) {
    tip.isVip = true;
    rest = rest.replace(/(^|[\s,|;])#?vip\b/gi, '$1');
  }
  // [League] or (League)
  let leagueText: string | null = null;
  const br = rest.match(/[[(]([^\])]{2,100})[\])]/);
  if (br) {
    leagueText = br[1].trim();
    rest = rest.replace(br[0], ' ');
  }
  // @odds anywhere (highest precedence)
  let oddsText: string | null = null;
  const at = rest.match(/@\s*(\d{1,4}(?:[.,]\d{1,2})?)/);
  if (at) {
    oddsText = at[1];
    rest = rest.replace(at[0], ' ');
  }

  const fields = rest.split(FIELD_SPLIT).map(tidy).filter(Boolean);

  // teams: "Home v Away" in the first field, or the first two fields
  // when the line itself is dash separated ("Liverpool - Everton - ...").
  let home: string | null = null;
  let away: string | null = null;
  const first = fields.shift() ?? '';
  const pair = first.split(TEAM_WORD_SPLIT);
  if (pair.length === 2) {
    [home, away] = pair.map(tidy);
  } else if (pair.length === 1 && fields.length > 0 && /\s[-–—]\s/.test(rest)) {
    home = first;
    away = fields.shift() ?? null;
  }
  const teamProblem =
    home && away
      ? matchProblem(`${home} vs ${away}`)
      : 'Could not find two teams (use "Home v Away")';
  if (teamProblem) errors.push(teamProblem);
  if (home && away) {
    for (const [side, typed] of [
      ['homeTeam', home],
      ['awayTeam', away],
    ] as const) {
      const r = resolveName(typed, vocab.teams);
      if (r.exact) {
        tip[side] = r.exact.name;
        confidence[side] = 1;
      } else {
        tip[side] = typed; // never auto-substitute
        confidence[side] = 0.6;
        for (const s of r.similar)
          suggestions.push({
            field: side,
            value: s.item.name,
            score: Number(s.score.toFixed(2)),
          });
        if (!opts.acceptNewNames) needsReview = true;
        warnings.push(
          r.similar.length
            ? `"${typed}" is not a known team: did you mean "${r.similar[0].item.name}"?`
            : `New team "${typed}"`,
        );
      }
    }
    tip.match = `${tip.homeTeam} vs ${tip.awayTeam}`;
  }

  // classify the remaining fields: odds > pick > date/time > league
  let whenDate: Date | null = null;
  let hour: number | null = null;
  let minute: number | null = null;
  const unknown: string[] = [];
  for (let i = 0; i < fields.length; i++) {
    const seg = fields[i];
    const om = seg.match(ODDS_FIELD);
    if (om && !oddsText && /[.,@]/.test(seg)) {
      oddsText = om[1];
      continue;
    }
    if (!tip.pick) {
      const p = pickFrom(seg, home, away);
      if (p) {
        tip.pick = p.pick;
        tip.category = p.category;
        confidence.pick = 0.95;
        continue;
      }
    }
    if (om && !oddsText) {
      // a bare integer that is not a pick ("150") is meant as odds
      oddsText = om[1];
      continue;
    }
    const w = parseWhen(seg, opts.now);
    if (w.matched) {
      if (w.date) whenDate = w.date;
      if (w.hour !== null) {
        hour = w.hour;
        minute = w.minute;
      }
      if (w.invalidTime) errors.push(`Invalid time "${w.invalidTime}"`);
      if (w.note) warnings.push(w.note);
      const left = stripWhen(seg);
      if (left && left !== seg) fields.push(left);
      continue;
    }
    if (!leagueText && resolveName(seg, vocab.leagues).exact) {
      leagueText = seg;
      continue;
    }
    unknown.push(seg);
  }

  // odds
  if (oddsText === null) {
    errors.push('Odds missing (e.g. 1.85 or @1.85)');
  } else {
    tip.odds = Number(oddsText.replace(',', '.'));
    if (!(tip.odds >= 1.01 && tip.odds <= 100))
      errors.push(`Odds ${tip.odds} out of range (1.01-100)`);
    else confidence.odds = 1;
  }

  // pick
  if (!tip.pick) {
    const free = unknown.find(
      (u) => !resolveName(u, vocab.leagues).similar.length || leagueText,
    );
    if (free) {
      unknown.splice(unknown.indexOf(free), 1);
      const cp = canonicalPick(free);
      tip.pick = cp.pick;
      tip.category = cp.category === 'Other' ? 'Other' : cp.category;
      confidence.pick = 0.4;
      warnings.push(`Pick "${tip.pick}" not recognised: check the market`);
    } else {
      errors.push('Pick missing (e.g. home win, over 2.5, BTTS)');
    }
  }

  // league: a remaining field may be a league that is only similar
  if (!leagueText && unknown.length) {
    const cand = unknown.find(
      (u) => resolveName(u, vocab.leagues).similar.length,
    );
    if (cand) {
      leagueText = cand;
      unknown.splice(unknown.indexOf(cand), 1);
    }
  }
  const leagueSource = leagueText ?? opts.defaultLeague ?? null;
  if (leagueSource) {
    const r = resolveName(leagueSource, vocab.leagues);
    if (r.exact) {
      tip.league = r.exact.name;
      tip.country = r.exact.country;
      confidence.league = 1;
    } else {
      tip.league = tidy(leagueSource);
      confidence.league = 0.6;
      for (const s of r.similar)
        suggestions.push({
          field: 'league',
          value: s.item.name,
          score: Number(s.score.toFixed(2)),
        });
      if (!opts.acceptNewNames) needsReview = true;
      warnings.push(
        r.similar.length
          ? `"${tip.league}" is not a known league: did you mean "${r.similar[0].item.name}"?`
          : `New league "${tip.league}"`,
      );
    }
  } else {
    const usual =
      vocab.teams.find((t) => t.name === tip.homeTeam)?.league ??
      vocab.teams.find((t) => t.name === tip.awayTeam)?.league ??
      null;
    if (usual) {
      tip.league = usual;
      tip.country =
        vocab.leagues.find((l) => l.name === usual)?.country ?? null;
      confidence.league = 0.7;
      warnings.push(`League taken from team history: "${usual}"`);
    } else {
      errors.push('League missing (add it in [brackets])');
    }
  }

  // kickoff
  if (hour === null) {
    if (!errors.some((e) => e.startsWith('Invalid time')))
      errors.push('Kickoff time missing (e.g. 15:00 or 3pm)');
  } else {
    let date = whenDate;
    const today = new Date(
      Date.UTC(
        opts.now.getUTCFullYear(),
        opts.now.getUTCMonth(),
        opts.now.getUTCDate(),
      ),
    );
    let conf = 0.95;
    if (!date) {
      date = today;
      if (
        new Date(today.getTime() + (hour * 60 + (minute ?? 0)) * 60_000) <=
        opts.now
      ) {
        date = new Date(today.getTime() + 86_400_000);
        warnings.push('No date given: assumed tomorrow');
      } else {
        warnings.push('No date given: assumed today');
      }
      conf = 0.7;
    }
    const kickoff = new Date(
      date.getTime() + (hour * 60 + (minute ?? 0)) * 60_000,
    );
    tip.kickoffTime = kickoff.toISOString();
    confidence.kickoffTime = conf;
    if (kickoff <= opts.now) errors.push('Kickoff is in the past');
  }

  if (unknown.length)
    warnings.push(`Ignored: ${unknown.map((u) => `"${u}"`).join(', ')}`);
  return {
    line,
    ok: errors.length === 0 && !needsReview,
    needsReview,
    tip,
    confidence,
    suggestions,
    errors,
    warnings,
  };
}

/** Pick from one field: team-name wins ("Arsenal win") first, then the canonical model. */
function pickFrom(
  seg: string,
  home: string | null,
  away: string | null,
): { pick: string; category: string } | null {
  const n = normName(seg);
  if (
    home &&
    [
      `${normName(home)} win`,
      `${normName(home)} to win`,
      normName(home),
    ].includes(n)
  )
    return canonicalPick('1');
  if (
    away &&
    [
      `${normName(away)} win`,
      `${normName(away)} to win`,
      normName(away),
    ].includes(n)
  )
    return canonicalPick('2');
  const cp = canonicalPick(seg);
  return cp.recognised ? cp : null;
}
