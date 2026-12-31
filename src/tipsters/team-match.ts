/**
 * Is this the same team, whatever the spelling? Pure, no I/O. Used to stop a
 * tipster hedging one match under several names ("Man Utd", "Manchester
 * United (ENG)", "Manchester Untd") and by the admin settle checks.
 *
 * 1. Normalise (tipster-text normalizeText: case, accents, look-alikes), drop
 *    bracketed tags such as "(ENG)", dots ("F.C.") and FC / AFC / CF / SC /
 *    The, then apply the alias map in team-aliases.ts ("spurs" ->
 *    "tottenham hotspur") and the word aliases ("utd" -> "united").
 * 2. Drop generic words ("united", "city", "real", "sporting", ...): what is
 *    left are the distinctive words.
 * 3. Same team when a distinctive word of 4+ letters is shared (one typo
 *    allowed), unless both names also have a word the other lacks
 *    ("Manchester United" / "Manchester City", "Real Madrid" / "Atletico
 *    Madrid", "Sheffield United" / "Sheffield Wednesday"); or when the trigram
 *    similarity of the two names is 0.75 or more.
 *
 * Never the same team: the pairs in DIFFERENT_CLUBS (team-aliases.ts: "PSG"
 * / "Paris FC", "Hearts" / "Hearts of Oak", "Al Ahli" / "Al Ahly", ...), and a
 * reserve, youth or women's side against another kind of side (SIDE_MARKERS:
 * "Bayern Munich II", "Arsenal U21", "Manchester United Women").
 *
 * Decided: "Inter" (Internazionale, by alias) and "Inter Miami" are different
 * teams. Short names with no word of 4+ letters ("AEK") only match by trigram.
 */
import {
  DIFFERENT_CLUBS,
  GENERIC_TOKENS,
  SIDE_MARKERS,
  TEAM_ALIASES,
  TOKEN_ALIASES,
} from './team-aliases';
import { near, normalizeText } from './tipster-text';

const AFFIXES = new Set(['fc', 'afc', 'cf', 'sc', 'the']);

export interface TeamName {
  /** the canonical name, words joined by single spaces */
  name: string;
  words: string[];
  /** words that are not generic (all words when every word is generic) */
  distinctive: string[];
  /** every word seen: as typed (affixes kept), and after aliases */
  allWords: Set<string>;
  /** reserve / youth / women's side markers, sorted ("" for a first team) */
  side: string;
}

const cleanWords = (s: string) =>
  normalizeText(s)
    .replace(/\./g, '')
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean);

/** Each different-club pair: the longer club's words, and the words it adds to the shorter name. */
const CLUB_EXCEPTIONS = DIFFERENT_CLUBS.map(([short, long]) => {
  const s = new Set(cleanWords(short));
  const all = cleanWords(long);
  return { all, extra: all.filter((w) => !s.has(w)) };
});

/** One name is the longer club of a pair and the other lacks the words that make it that club. */
function differentClubs(a: TeamName, b: TeamName): boolean {
  const has = (t: TeamName, ws: string[]) => ws.every((w) => t.allWords.has(w));
  return CLUB_EXCEPTIONS.some(
    (e) =>
      (has(a, e.all) && !has(b, e.extra)) ||
      (has(b, e.all) && !has(a, e.extra)),
  );
}

export function teamName(raw: string): TeamName {
  const typed = cleanWords(String(raw ?? '').slice(0, 120));
  const side = [...new Set(typed.map((w) => SIDE_MARKERS[w]).filter(Boolean))]
    .sort()
    .join(' ');
  const base = normalizeText(String(raw ?? '').slice(0, 120))
    .replace(/\([^)]{0,40}\)|\[[^\]]{0,40}\]/g, ' ')
    .replace(/\./g, '')
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
  const stripped = base
    .split(' ')
    .filter((w) => w && !AFFIXES.has(w))
    .join(' ');
  let words: string[];
  const whole = TEAM_ALIASES[stripped] ?? TEAM_ALIASES[base];
  if (whole) words = whole.split(' ');
  else {
    words = stripped
      .split(' ')
      .filter(Boolean)
      .map((w) => TOKEN_ALIASES[w] ?? w);
    const again = TEAM_ALIASES[words.join(' ')];
    if (again) words = again.split(' ');
  }
  words = words.filter((w) => !SIDE_MARKERS[w] || words.length === 1);
  const distinctive = words.filter((w) => !GENERIC_TOKENS.has(w));
  return {
    name: words.join(' '),
    words,
    distinctive: distinctive.length ? distinctive : words,
    allWords: new Set([...typed, ...words]),
    side,
  };
}

const sameWord = (a: string, b: string) =>
  a === b || (a.length >= 4 && b.length >= 4 && near(a, b));

function trigrams(s: string): Set<string> {
  const p = ` ${s} `;
  const out = new Set<string>();
  for (let i = 0; i + 3 <= p.length; i++) out.add(p.slice(i, i + 3));
  return out;
}

/** Jaccard similarity of the two names' letter trigrams (0..1). */
export function trigramSimilarity(a: string, b: string): number {
  const x = trigrams(a);
  const y = trigrams(b);
  let both = 0;
  for (const g of x) if (y.has(g)) both++;
  const union = x.size + y.size - both;
  return union ? both / union : 0;
}

export function sameTeam(a: string | TeamName, b: string | TeamName): boolean {
  const ta = typeof a === 'string' ? teamName(a) : a;
  const tb = typeof b === 'string' ? teamName(b) : b;
  if (!ta.name || !tb.name) return false;
  if (ta.side !== tb.side) return false;
  if (differentClubs(ta, tb)) return false;
  if (ta.name === tb.name) return true;
  const shared = ta.distinctive.some(
    (x) => x.length >= 4 && tb.distinctive.some((y) => sameWord(x, y)),
  );
  if (shared) {
    const extraA = ta.words.some((x) => !tb.words.some((y) => sameWord(x, y)));
    const extraB = tb.words.some((y) => !ta.words.some((x) => sameWord(x, y)));
    if (!(extraA && extraB)) return true;
  }
  return trigramSimilarity(ta.name, tb.name) >= 0.75;
}

/** The two teams of "Home vs Away" as typed (trimmed), or null. */
export function matchTeams(match: string): [string, string] | null {
  const parts = String(match ?? '').split(/\s+(?:vs?\.?|x|-|–|—)\s+/i);
  if (parts.length !== 2) return null;
  const a = parts[0].trim();
  const b = parts[1].trim();
  return a && b ? [a, b] : null;
}

/** The team of `match` that is also in `other` (as typed in `match`), or null. */
export function sharedTeam(match: string, other: string): string | null {
  const m = matchTeams(match);
  const o = matchTeams(other);
  if (!m || !o) return null;
  const on = o.map(teamName);
  for (const t of m) {
    const tn = teamName(t);
    if (on.some((x) => sameTeam(tn, x))) return t;
  }
  return null;
}

/** The two teams of a match, worked out once (for comparing one match with many). */
export function fixtureTeamNames(match: string): [TeamName, TeamName] | null {
  const t = matchTeams(match);
  return t ? [teamName(t[0]), teamName(t[1])] : null;
}

/** Both teams the same (either order): the same fixture under another spelling. */
export function sameFixture(
  a: string | [TeamName, TeamName] | null,
  b: string | [TeamName, TeamName] | null,
): boolean {
  const x = typeof a === 'string' ? fixtureTeamNames(a) : a;
  const y = typeof b === 'string' ? fixtureTeamNames(b) : b;
  if (!x || !y) return false;
  const [x0, x1] = x;
  const [y0, y1] = y;
  return (
    (sameTeam(x0, y0) && sameTeam(x1, y1)) ||
    (sameTeam(x0, y1) && sameTeam(x1, y0))
  );
}
