/**
 * ONE canonical market/selection model, shared by single create/update, bulk
 * create, the quick-post parser, settle suggestions, the pick catalogue and
 * the data migration. Input aliases ("1", "home", "Home Win", "O2.5", "GG",
 * "Over 2.5 goals", category "1X2"...) are normalised to:
 *
 *   category: one of the pick-catalogue market names below (unchanged names,
 *             so the existing frontend market order keeps working)
 *   pick:     a human label ("Home win", "Over 2.5", "Both teams to score: Yes")
 *
 * The stored `pick` IS the display label: clients never translate codes.
 */

export const CATEGORY = {
  FT: 'Full Time',
  DC: 'FT Double Chance',
  HT: '1st Half',
  HTDC: '1st Half Double Chance',
  FTG: 'Full Time Goals',
  HTG: '1st Half Goals',
  H2G: '2nd Half Goals',
  HOMEG: 'Home Team Goals',
  AWAYG: 'Away Team Goals',
  BTTS: 'BTTS',
  HTFT: 'HT/FT',
  DNB: 'DNB',
  CS: 'Correct Score',
} as const;
export type Category = (typeof CATEGORY)[keyof typeof CATEGORY];

export const LABEL = {
  HOME: 'Home win',
  DRAW: 'Draw',
  AWAY: 'Away win',
  DC_1X: 'Home or draw',
  DC_X2: 'Draw or away',
  DC_12: 'Home or away',
  DNB_HOME: 'Home (draw no bet)',
  DNB_AWAY: 'Away (draw no bet)',
  BTTS_YES: 'Both teams to score: Yes',
  BTTS_NO: 'Both teams to score: No',
} as const;

export type MarketKind =
  | 'result'
  | 'double_chance'
  | 'draw_no_bet'
  | 'total_goals'
  | 'btts'
  | 'ht_ft'
  | 'correct_score'
  | 'other';

export interface CanonicalPick {
  category: string;
  pick: string;
  kind: MarketKind;
  /** true when the input was understood (false = kept as typed). */
  recognised: boolean;
  /** Structured selection for settlement. */
  selection?: string; // '1' | 'X' | '2' | '1X' | 'X2' | '12' | 'over' | 'under' | 'yes' | 'no' | 'H/A' | 'h-a'
  line?: number;
}

const CATEGORY_ALIASES: Record<string, Category> = {};
const addAliases = (cat: Category, ...names: string[]) =>
  names.forEach((n) => (CATEGORY_ALIASES[n] = cat));
addAliases(
  CATEGORY.FT,
  'full time',
  'ft',
  '1x2',
  'match result',
  'result',
  'fulltime',
  'match winner',
  'full-time',
  'full time result',
  'ft result',
);
addAliases(
  CATEGORY.DC,
  'ft double chance',
  'double chance',
  'dc',
  'full time double chance',
);
addAliases(
  CATEGORY.HT,
  '1st half',
  'first half',
  'ht',
  'half time',
  'half-time',
  '1st half result',
  'ht result',
  'halftime',
);
addAliases(
  CATEGORY.HTDC,
  '1st half double chance',
  'ht double chance',
  'first half double chance',
);
addAliases(
  CATEGORY.FTG,
  'full time goals',
  'goals',
  'total goals',
  'over/under',
  'o/u',
  'ou',
  'over under',
  'over-under',
  'ft goals',
);
addAliases(
  CATEGORY.HTG,
  '1st half goals',
  'ht goals',
  'first half goals',
  '1st half over/under',
);
addAliases(CATEGORY.H2G, '2nd half goals', 'second half goals', '2h goals');
addAliases(
  CATEGORY.HOMEG,
  'home team goals',
  'home goals',
  'home team over/under',
);
addAliases(
  CATEGORY.AWAYG,
  'away team goals',
  'away goals',
  'away team over/under',
);
addAliases(
  CATEGORY.BTTS,
  'btts',
  'both teams to score',
  'gg/ng',
  'gg',
  'ng',
  'both teams score',
);
addAliases(
  CATEGORY.HTFT,
  'ht/ft',
  'htft',
  'half time/full time',
  'half-time/full-time',
);
addAliases(CATEGORY.DNB, 'dnb', 'draw no bet');
addAliases(CATEGORY.CS, 'correct score', 'cs', 'exact score');

/** Canonical market name for a category alias, or null when unknown/"General". */
export function canonicalCategory(category?: string | null): Category | null {
  if (!category) return null;
  return (
    CATEGORY_ALIASES[category.trim().toLowerCase().replace(/\s+/g, ' ')] ?? null
  );
}

const RESULT: Record<string, '1' | 'X' | '2'> = {
  '1': '1',
  home: '1',
  'home win': '1',
  'win home': '1',
  'home to win': '1',
  h: '1',
  'home team': '1',
  'home team win': '1',
  x: 'X',
  draw: 'X',
  d: 'X',
  tie: 'X',
  '2': '2',
  away: '2',
  'away win': '2',
  'win away': '2',
  'away to win': '2',
  a: '2',
  'away team': '2',
  'away team win': '2',
};
const RESULT_LABEL = {
  '1': LABEL.HOME,
  X: LABEL.DRAW,
  '2': LABEL.AWAY,
} as const;
const DC: Record<string, '1X' | 'X2' | '12'> = {
  '1x': '1X',
  x1: '1X',
  'home or draw': '1X',
  'draw or home': '1X',
  '1 or x': '1X',
  'home/draw': '1X',
  x2: 'X2',
  '2x': 'X2',
  'draw or away': 'X2',
  'away or draw': 'X2',
  'x or 2': 'X2',
  'draw/away': 'X2',
  '12': '12',
  '21': '12',
  'home or away': '12',
  'away or home': '12',
  'no draw': '12',
  '1 or 2': '12',
  'home/away': '12',
};
const DC_LABEL = {
  '1X': LABEL.DC_1X,
  X2: LABEL.DC_X2,
  '12': LABEL.DC_12,
} as const;
const HTFT_WORD: Record<string, '1' | 'X' | '2'> = {
  '1': '1',
  x: 'X',
  '2': '2',
  home: '1',
  draw: 'X',
  away: '2',
  h: '1',
  d: 'X',
  a: '2',
};
const HTFT_LABEL = { '1': 'Home', X: 'Draw', '2': 'Away' } as const;
const BTTS_YES = new Set([
  'btts',
  'gg',
  'both teams to score',
  'both teams score',
  'btts yes',
  'both teams to score yes',
  'both teams to score: yes',
  'bts',
  'btts: yes',
  'gg yes',
  'both to score',
]);
const BTTS_NO = new Set([
  'btts no',
  'ng',
  'no goal',
  'both teams not to score',
  'both teams to score no',
  'both teams to score: no',
  'btts: no',
  'nogoal',
]);

function clean(s: string): string {
  return s.trim().toLowerCase().replace(/\s+/g, ' ');
}

/**
 * Normalise a pick (+ optional category) to the canonical model. Unknown
 * input is kept as typed (`recognised: false`) so nothing is ever lost.
 */
export function canonicalPick(
  rawPick: string,
  rawCategory?: string | null,
): CanonicalPick {
  const original = rawPick.trim().replace(/\s+/g, ' ');
  const cat = canonicalCategory(rawCategory);
  let p = clean(rawPick)
    .replace(/\s+goals?$/, '')
    .replace(/^(the )/, '');

  // period / side prefixes written inside the pick
  let period: 'ht' | '2h' | null = null;
  let side: 'home' | 'away' | null = null;
  const pref = p.match(
    /^(1st half|first half|ht|half time|2nd half|second half|home team|away team|home|away)\s*[:-]?\s+(?=(over|under|o|u)\s*\d|1x|x2|12|1|x|2|draw|home|away)/,
  );
  if (pref) {
    const w = pref[1];
    if (/^(1st|first|ht|half)/.test(w)) period = 'ht';
    else if (/^(2nd|second)/.test(w)) period = '2h';
    else side = w.startsWith('home') ? 'home' : 'away';
    p = p.slice(pref[0].length).trim();
  }
  const isHtCat =
    cat === CATEGORY.HT || cat === CATEGORY.HTDC || period === 'ht';

  // correct score
  const cs = p.match(
    /^(?:(?:correct score|cs|exact score)\s*:?\s*)?(\d{1,2})\s*[-:]\s*(\d{1,2})$/,
  );
  if (
    cs &&
    (cat === CATEGORY.CS ||
      /^(correct score|cs|exact score)/.test(p) ||
      (!cat && !/[:]/.test(p)))
  ) {
    return {
      category: CATEGORY.CS,
      pick: `${+cs[1]}-${+cs[2]}`,
      kind: 'correct_score',
      recognised: true,
      selection: `${+cs[1]}-${+cs[2]}`,
    };
  }

  // HT/FT  ("1/1", "x/2", "home/draw")
  const htft = p.match(
    /^(1|x|2|home|draw|away|h|d|a)\s*\/\s*(1|x|2|home|draw|away|h|d|a)$/,
  );
  // "home/draw", "draw/away", "home/away" without an HT/FT market mean double chance
  const looksLikeDc =
    !!htft &&
    ['home/draw', 'draw/away', 'home/away'].includes(`${htft[1]}/${htft[2]}`);
  if (
    htft &&
    (cat === CATEGORY.HTFT || ((!cat || cat === CATEGORY.FT) && !looksLikeDc))
  ) {
    const a = HTFT_WORD[htft[1]];
    const b = HTFT_WORD[htft[2]];
    return {
      category: CATEGORY.HTFT,
      pick: `${HTFT_LABEL[a]} / ${HTFT_LABEL[b]}`,
      kind: 'ht_ft',
      recognised: true,
      selection: `${a}/${b}`,
    };
  }

  // goals over/under
  let ouWord: string | null = null;
  let ouLine: string | null = null;
  const g1 = p.match(/^(over|under|o|u)\s*(\d+(?:[.,]5)?)$/);
  const g2 = p.match(/^(\d+(?:[.,]5)?)\s*(over|under)$/);
  if (g1) [ouWord, ouLine] = [g1[1], g1[2]];
  else if (g2) [ouWord, ouLine] = [g2[2], g2[1]];
  if (ouWord && ouLine) {
    const sideWord = ouWord.startsWith('o') ? 'Over' : 'Under';
    const line = Number(ouLine.replace(',', '.'));
    const category =
      period === 'ht'
        ? CATEGORY.HTG
        : period === '2h'
          ? CATEGORY.H2G
          : side === 'home'
            ? CATEGORY.HOMEG
            : side === 'away'
              ? CATEGORY.AWAYG
              : cat &&
                  [
                    CATEGORY.HTG,
                    CATEGORY.H2G,
                    CATEGORY.HOMEG,
                    CATEGORY.AWAYG,
                    CATEGORY.FTG,
                  ].includes(cat as never)
                ? cat
                : CATEGORY.FTG;
    const label = `${sideWord} ${Number.isInteger(line) ? line : line.toFixed(1)}`;
    return {
      category,
      pick: label,
      kind: 'total_goals',
      recognised: true,
      selection: sideWord.toLowerCase(),
      line,
    };
  }

  // BTTS
  if (BTTS_YES.has(p) || (cat === CATEGORY.BTTS && (p === 'yes' || p === 'y')))
    return {
      category: CATEGORY.BTTS,
      pick: LABEL.BTTS_YES,
      kind: 'btts',
      recognised: true,
      selection: 'yes',
    };
  if (BTTS_NO.has(p) || (cat === CATEGORY.BTTS && (p === 'no' || p === 'n')))
    return {
      category: CATEGORY.BTTS,
      pick: LABEL.BTTS_NO,
      kind: 'btts',
      recognised: true,
      selection: 'no',
    };

  // draw no bet
  const dnb =
    p.match(/^(?:dnb|draw no bet)\s*[:-]?\s*(1|2|home|away)$/) ??
    p.match(/^(1|2|home|away)\s*(?:dnb|\(dnb\)|\(draw no bet\)|draw no bet)$/);
  if (dnb || (cat === CATEGORY.DNB && RESULT[p] && RESULT[p] !== 'X')) {
    const s = dnb
      ? dnb[1] === '1' || dnb[1] === 'home'
        ? '1'
        : '2'
      : RESULT[p];
    return {
      category: CATEGORY.DNB,
      pick: s === '1' ? LABEL.DNB_HOME : LABEL.DNB_AWAY,
      kind: 'draw_no_bet',
      recognised: true,
      selection: s,
    };
  }

  // double chance
  const dcKey = p.replace(/^(double chance|dc)\s*:?\s*/, '');
  if (
    DC[dcKey] &&
    (dcKey !== '12' ||
      cat === CATEGORY.DC ||
      cat === CATEGORY.HTDC ||
      /^(double chance|dc)/.test(p) ||
      !cat ||
      cat === CATEGORY.FT)
  ) {
    const s = DC[dcKey];
    return {
      category: isHtCat ? CATEGORY.HTDC : CATEGORY.DC,
      pick: DC_LABEL[s],
      kind: 'double_chance',
      recognised: true,
      selection: s,
    };
  }

  // 1X2
  if (
    RESULT[p] &&
    (!cat ||
      cat === CATEGORY.FT ||
      cat === CATEGORY.HT ||
      cat === CATEGORY.HTDC ||
      cat === CATEGORY.DC)
  ) {
    const s = RESULT[p];
    return {
      category: isHtCat ? CATEGORY.HT : CATEGORY.FT,
      pick: RESULT_LABEL[s],
      kind: 'result',
      recognised: true,
      selection: s,
    };
  }

  // already a canonical label inside a known market (idempotence)
  return {
    category: cat ?? (rawCategory?.trim() || 'Other'),
    pick: original,
    kind: 'other',
    recognised: false,
  };
}

/** Display fallback for clients (documented): legacy code -> label. */
export const DISPLAY_FALLBACK: Record<string, string> = {
  '1': LABEL.HOME,
  X: LABEL.DRAW,
  '2': LABEL.AWAY,
  '1X': LABEL.DC_1X,
  X2: LABEL.DC_X2,
  '12': LABEL.DC_12,
  'BTTS Yes': LABEL.BTTS_YES,
  'BTTS No': LABEL.BTTS_NO,
  GG: LABEL.BTTS_YES,
  NG: LABEL.BTTS_NO,
  'DNB 1': LABEL.DNB_HOME,
  'DNB 2': LABEL.DNB_AWAY,
};

/** Canonical pick catalogue (seed): every market with its canonical labels. */
export function canonicalCatalogue(): Array<{
  name: string;
  category: string;
}> {
  const out: Array<{ name: string; category: string }> = [];
  for (const c of [CATEGORY.FT, CATEGORY.HT])
    for (const n of [LABEL.HOME, LABEL.DRAW, LABEL.AWAY])
      out.push({ name: n, category: c });
  for (const c of [CATEGORY.DC, CATEGORY.HTDC])
    for (const n of [LABEL.DC_1X, LABEL.DC_X2, LABEL.DC_12])
      out.push({ name: n, category: c });
  const lines: Array<[Category, number[]]> = [
    [CATEGORY.FTG, [0.5, 1.5, 2.5, 3.5, 4.5, 5.5]],
    [CATEGORY.HTG, [0.5, 1.5, 2.5, 3.5, 4.5]],
    [CATEGORY.H2G, [0.5, 1.5, 2.5, 3.5, 4.5]],
    [CATEGORY.HOMEG, [0.5, 1.5, 2.5, 3.5, 4.5]],
    [CATEGORY.AWAYG, [0.5, 1.5, 2.5, 3.5, 4.5]],
  ];
  for (const [c, ls] of lines)
    for (const l of ls)
      out.push(
        { name: `Over ${l}`, category: c },
        { name: `Under ${l}`, category: c },
      );
  out.push(
    { name: LABEL.BTTS_YES, category: CATEGORY.BTTS },
    { name: LABEL.BTTS_NO, category: CATEGORY.BTTS },
  );
  out.push(
    { name: 'Home / Home', category: CATEGORY.HTFT },
    { name: 'Draw / Home', category: CATEGORY.HTFT },
    { name: 'Away / Away', category: CATEGORY.HTFT },
  );
  out.push(
    { name: LABEL.DNB_HOME, category: CATEGORY.DNB },
    { name: LABEL.DNB_AWAY, category: CATEGORY.DNB },
  );
  return out;
}

// --- teams in a match string ---------------------------------------------------

export const TEAM_SEPARATOR = /\s+(?:vs\.?|v\.?|x|-|–|—)\s+/i;

/** ["Home", "Away"] from "Home vs Away", or null when not exactly two non-empty teams. */
export function splitTeams(match: string): [string, string] | null {
  const parts = (match ?? '').split(TEAM_SEPARATOR).map((s) => s.trim());
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  return [parts[0], parts[1]];
}

/** Reason a match string is invalid, or null when it is "Home vs Away" with two different teams. */
export function matchProblem(match: string): string | null {
  const teams = splitTeams(match);
  if (!teams) return 'Match must be "Home vs Away" with both teams named';
  const norm = (s: string) =>
    s
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '');
  if (norm(teams[0]) === norm(teams[1]))
    return 'Home and away teams must be different';
  return null;
}
