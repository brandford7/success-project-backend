/**
 * Text safety for tipster-written text (pure, no I/O). Keep in sync with
 * frontend utils/tipster-text.ts.
 *
 * Every check runs in linear time on one normalised copy of the text:
 * - invisible characters removed (all Cf, bidi controls, Hangul fillers, CGJ, ...)
 * - every Unicode decimal digit (and circled dingbat digit) mapped to ASCII
 * - NFKC, then accents and other combining marks removed
 * - look-alike letters (Greek, Cyrillic, Armenian, Lisu, Cherokee, small capitals,
 *   regional-indicator and negative-squared letters) mapped to Latin
 * The reversed text is checked too, but only when the input has bidi controls
 * (a right-to-left override can make reversed text display the right way round).
 *
 * Callers check the raw length first (the field limits). The normalised copy
 * may be at most twice the raw length (lengthProblem / textProblem), so text
 * that expands a lot ("ⅷ" -> "viii") is refused before any other check runs.
 *
 * - bannedPhrase: wording that promises a result (also misspelt or disguised)
 * - contactProblem: links, messaging apps, social handles, emails, phone numbers
 * - brandProblem: text that impersonates Success Secrets Bet
 * - zalgoProblem: stacked combining marks
 *
 * No regex here has nested or overlapping unbounded quantifiers: phrases are
 * matched over word tokens, runs of digits are scanned by hand.
 */

/** Invisible characters: every format character (Cf, includes zero-width and bidi controls) plus fillers and CGJ. */
const INVISIBLE =
  /\p{Cf}|\u034F|\u115F|\u1160|\u17B4|\u17B5|\u180B|\u180C|\u180D|\u180E|\u180F|\u2800|\u3164|\uFFA0|\p{Variation_Selector}/gu;

/** Bidi controls: only then is the reversed text checked as well. */
const BIDI = /[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/u;

/** Look-alike letters that render like Latin ones. Applied before and after lower-casing. */
const CONFUSABLES: Record<string, string> = {
  // Cyrillic
  а: 'a',
  в: 'b',
  е: 'e',
  ё: 'e',
  к: 'k',
  м: 'm',
  н: 'h',
  о: 'o',
  р: 'p',
  с: 'c',
  т: 't',
  у: 'y',
  х: 'x',
  і: 'i',
  ї: 'i',
  ј: 'j',
  ѕ: 's',
  ԁ: 'd',
  ӏ: 'l',
  ԛ: 'q',
  ԝ: 'w',
  ү: 'y',
  һ: 'h',
  ɡ: 'g',
  А: 'a',
  В: 'b',
  Е: 'e',
  Ё: 'e',
  К: 'k',
  М: 'm',
  Н: 'h',
  О: 'o',
  Р: 'p',
  С: 'c',
  Т: 't',
  У: 'y',
  Х: 'x',
  І: 'i',
  Ї: 'i',
  Ј: 'j',
  Ѕ: 's',
  Ү: 'y',
  Һ: 'h',
  Ԛ: 'q',
  Ԝ: 'w',
  // Greek
  α: 'a',
  β: 'b',
  ε: 'e',
  η: 'n',
  ι: 'i',
  κ: 'k',
  ν: 'v',
  ο: 'o',
  ρ: 'p',
  τ: 't',
  υ: 'u',
  χ: 'x',
  γ: 'y',
  ω: 'w',
  μ: 'u',
  ς: 's',
  Α: 'a',
  Β: 'b',
  Ε: 'e',
  Ζ: 'z',
  Η: 'h',
  Ι: 'i',
  Κ: 'k',
  Μ: 'm',
  Ν: 'n',
  Ο: 'o',
  Ρ: 'p',
  Τ: 't',
  Υ: 'y',
  Χ: 'x',
  // small capitals and other Latin look-alikes
  ᴀ: 'a',
  ʙ: 'b',
  ᴄ: 'c',
  ᴅ: 'd',
  ᴇ: 'e',
  ꜰ: 'f',
  ɢ: 'g',
  ʜ: 'h',
  ɪ: 'i',
  ᴊ: 'j',
  ᴋ: 'k',
  ʟ: 'l',
  ᴍ: 'm',
  ɴ: 'n',
  ᴏ: 'o',
  ᴘ: 'p',
  ʀ: 'r',
  ꜱ: 's',
  ᴛ: 't',
  ᴜ: 'u',
  ᴠ: 'v',
  ᴡ: 'w',
  ʏ: 'y',
  ᴢ: 'z',
  ı: 'i',
  ȷ: 'j',
  ł: 'l',
  ø: 'o',
  đ: 'd',
  ħ: 'h',
  ŧ: 't',
  ƀ: 'b',
  // dots that stand for "."
  '。': '.',
  '｡': '.',
  '．': '.',
  '․': '.',
  '∙': '.',
  '·': '.',
};

/** More look-alikes (round 3): Cyrillic pe, Armenian, Lisu, Cherokee, extra dots, the Arabic percent sign. */
const MORE_CONFUSABLES: Record<string, string> = {
  п: 'n',
  ԍ: 'g',
  // Armenian
  ս: 'u',
  օ: 'o',
  ո: 'n',
  հ: 'h',
  ց: 'g',
  զ: 'q',
  ե: 'e',
  ա: 'w',
  Ս: 'u',
  Օ: 'o',
  // Lisu capitals
  '\uA4D0': 'b',
  '\uA4D1': 'p',
  '\uA4D2': 'd',
  '\uA4D3': 'd',
  '\uA4D4': 't',
  '\uA4D6': 'g',
  '\uA4D7': 'k',
  '\uA4D9': 'j',
  '\uA4DA': 'c',
  '\uA4DC': 'z',
  '\uA4DD': 'f',
  '\uA4DF': 'm',
  '\uA4E0': 'n',
  '\uA4E1': 'l',
  '\uA4E2': 's',
  '\uA4E3': 'r',
  '\uA4E6': 'v',
  '\uA4E7': 'h',
  '\uA4EA': 'w',
  '\uA4EB': 'x',
  '\uA4EC': 'y',
  '\uA4EE': 'a',
  '\uA4F0': 'e',
  '\uA4F2': 'i',
  '\uA4F3': 'o',
  '\uA4F4': 'u',
  // Cherokee letters that look Latin
  '\u13A0': 'd',
  '\u13A2': 't',
  '\u13A5': 'i',
  '\u13AA': 'a',
  '\u13AC': 'e',
  '\u13B3': 'w',
  '\u13B7': 'm',
  '\u13BB': 'h',
  '\u13C0': 'g',
  '\u13C3': 'z',
  '\u13D2': 'r',
  '\u13D9': 'v',
  '\u13DA': 's',
  '\u13DF': 'c',
  '\u13E2': 'p',
  '\u13F4': 'b',
  // dots that stand for "."
  '\u2027': '.',
  '\u22C5': '.',
  '\u2E31': '.',
  '\u2024': '.',
  // percent signs
  '\u066A': '%',
};

/** Letters and digits written with emoji or dingbat blocks (no NFKC mapping). */
function blockChar(cp: number): string | null {
  const az = (base: number) => String.fromCharCode(97 + cp - base);
  if (cp >= 0x1f1e6 && cp <= 0x1f1ff) return az(0x1f1e6); // regional indicators
  if (cp >= 0x1f170 && cp <= 0x1f189) return az(0x1f170); // negative squared
  if (cp >= 0x1f150 && cp <= 0x1f169) return az(0x1f150); // negative circled
  if (cp >= 0x1f130 && cp <= 0x1f149) return az(0x1f130); // squared
  if (cp >= 0x2776 && cp <= 0x277f) return String(cp - 0x2775); // dingbat negative circled 1-10
  if (cp >= 0x2780 && cp <= 0x2789) return String(cp - 0x277f);
  if (cp >= 0x278a && cp <= 0x2793) return String(cp - 0x2789);
  if (cp === 0x24ff || cp === 0x24ea) return '0';
  return null;
}

const LEET: Record<string, string> = {
  '0': 'o',
  '1': 'i',
  '3': 'e',
  '4': 'a',
  '5': 's',
  '7': 't',
  '@': 'a',
  $: 's',
};

/** Unicode decimal digit (any script) -> ASCII digit. */
function asciiDigit(ch: string): string {
  if (ch >= '0' && ch <= '9') return ch;
  const cp = ch.codePointAt(0)!;
  let v = 0;
  while (v < 9 && /\p{Nd}/u.test(String.fromCodePoint(cp - v - 1))) v++;
  return String(v);
}

const mapConfusables = (s: string) =>
  s.replace(
    /./gsu,
    (c) =>
      CONFUSABLES[c] ??
      MORE_CONFUSABLES[c] ??
      blockChar(c.codePointAt(0)!) ??
      c,
  );

/** Invisible characters removed (what is stored is also cleaned this way). */
export function stripInvisible(text: string): string {
  return text.replace(INVISIBLE, '');
}

const hasBidi = (text: string) => BIDI.test(text);

/** A few recent results: textProblem normalises each text once even though several checks read it. */
const normCache = new Map<string, string>();

/** Normalised copy used by every check (see the file comment). */
export function normalizeText(text: string): string {
  const hit = normCache.get(text);
  if (hit !== undefined) return hit;
  let s = stripInvisible(text.normalize('NFKC'));
  s = s.replace(/\p{Nd}/gu, asciiDigit);
  s = mapConfusables(s);
  s = s.normalize('NFD').replace(/\p{M}/gu, '');
  // a sentence written without a space after the full stop ("form.In", "St.Pauli") is not a domain
  s = s.replace(/(?<=\p{Ll})\.(?=\p{Lu}\p{Ll})/gu, '. ');
  // a capital I inside a lower-case word stands for "l" ("teIegram")
  s = s.replace(/(?<=\p{Ll})I(?=\p{Ll})/gu, 'l');
  s = mapConfusables(s.toLowerCase());
  s = s.replace(/['\u2018\u2019\u02BC`]/g, '');
  if (normCache.size > 32) normCache.clear();
  normCache.set(text, s);
  return s;
}

/** Text as it should be stored: invisible and bidi characters removed, NFC. */
export function cleanStoredText(text: string): string {
  return stripInvisible(text).normalize('NFC');
}

/**
 * Raw length first (the field limit), then the normalised length: at most twice the raw length and within the
 * limit. Special characters that expand ("ⅷ" is "viii") cannot make the checks slow.
 */
export function lengthProblem(
  text: string | null | undefined,
  max: number,
  what = 'Text',
): string | null {
  if (!text) return null;
  if (text.length > max) return `${what} must be ${max} characters or fewer`;
  const n = normalizeText(text).length;
  if (n > max || n > 2 * text.length)
    return `${what} is too long once special characters are counted as the letters they stand for. Use plain letters`;
  return null;
}

/** The longest text any tipster field allows; textProblem refuses longer input without checking it. */
export const TEXT_HARD_MAX = 1000;

/** More than 2 combining marks on one character ("zalgo") is refused. */
export function zalgoProblem(
  ...texts: Array<string | null | undefined>
): string | null {
  for (const t of texts) {
    if (!t) continue;
    if (/\P{M}\p{M}{3,}/u.test(stripInvisible(t).normalize('NFD')))
      return 'Remove the stacked accent marks: they make the text hard to read';
  }
  return null;
}

/** Digits and symbols read as letters (5ur3 w1n -> sure win). */
function deLeet(text: string): string {
  return text.replace(/[013457@$]/g, (c) => LEET[c] ?? c);
}

/** Runs of 3 or more of the same letter shortened to one ("suuure" -> "sure"). */
const collapseRuns = (s: string) => s.replace(/([a-z])\1{2,}/g, '$1');

const reverse = (s: string) => [...s].reverse().join('');

/** Damerau (optimal string alignment) distance: a swap of two letters counts as 1. Three rolling rows. */
export function editDistance(a: string, b: string): number {
  const n = b.length;
  let prev2 = new Array<number>(n + 1).fill(0);
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = new Array<number>(n + 1);
    cur[0] = i;
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1])
        v = Math.min(v, prev2[j - 2] + 1);
      cur[j] = v;
    }
    prev2 = prev;
    prev = cur;
  }
  return prev[n];
}

/** At most one edit apart (insert, delete, change, or swap two neighbours), in one pass. */
export function near(a: string, b: string): boolean {
  if (a === b) return true;
  const la = a.length;
  const lb = b.length;
  if (Math.abs(la - lb) > 1) return false;
  let i = 0;
  while (i < la && i < lb && a[i] === b[i]) i++;
  if (la === lb)
    return (
      a.slice(i + 1) === b.slice(i + 1) ||
      (a[i] === b[i + 1] &&
        a[i + 1] === b[i] &&
        a.slice(i + 2) === b.slice(i + 2))
    );
  return la > lb
    ? a.slice(i + 1) === b.slice(i)
    : a.slice(i) === b.slice(i + 1);
}

/** Smallest edit distance between `needle` and any substring of `hay`: O(hay x needle), the needle is short. */
function substringDistance(hay: string, needle: string): number {
  const n = hay.length;
  let prev = new Int32Array(n + 1);
  let cur = new Int32Array(n + 1);
  for (let i = 1; i <= needle.length; i++) {
    cur[0] = i;
    const c = needle.charCodeAt(i - 1);
    for (let j = 1; j <= n; j++) {
      const sub = prev[j - 1] + (c === hay.charCodeAt(j - 1) ? 0 : 1);
      const del = prev[j] + 1;
      const ins = cur[j - 1] + 1;
      cur[j] = sub < del ? (sub < ins ? sub : ins) : del < ins ? del : ins;
    }
    const t = prev;
    prev = cur;
    cur = t;
  }
  let min = needle.length;
  for (let j = 0; j <= n; j++) if (prev[j] < min) min = prev[j];
  return min;
}

// ---------------------------------------------------------------------------
// tokens
// ---------------------------------------------------------------------------

interface Tok {
  /** letters, digits and % */
  w: string;
  /** punctuation before this token ends a phrase: , ; : ! ? brackets, a full stop then a space, a spaced dash, a new line */
  brk: boolean;
  /** the separator before it was short (spelled-out letters: "s.u.r.e", "S S B") */
  tight: boolean;
}

const BREAK_SEP = /[,;:!?\n()[\]{}"\u2026]|\.\s|\s[-\u2013\u2014]/;

function tokenize(s: string): Tok[] {
  const out: Tok[] = [];
  const re = /[a-z0-9%]+/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(s))) {
    const sep = s.slice(last, m.index);
    out.push({
      w: m[0],
      brk: out.length === 0 || BREAK_SEP.test(sep),
      tight: sep.length <= 3,
    });
    last = m.index + m[0].length;
  }
  return out;
}

/** Letters spelled out one by one ("s u r e w i n", "S.S.B", "T E L E G R A M"), joined: one string per run of 3+. */
function spelledRuns(toks: Tok[]): string[] {
  const out: string[] = [];
  let run = '';
  for (const t of toks) {
    const single = t.w.length === 1 && t.w >= 'a' && t.w <= 'z';
    if (single && (run === '' || t.tight)) run += t.w;
    else {
      if (run.length >= 3) out.push(run);
      run = single ? t.w : '';
    }
  }
  if (run.length >= 3) out.push(run);
  return out;
}

/** Two or three short neighbouring tokens joined ("guaran teed", "whats app", "tele gram", "g uarantee d"). */
function joinedPairs(toks: Tok[]): string[] {
  const out: string[] = [];
  for (let i = 0; i + 1 < toks.length; i++) {
    const a = toks[i];
    const b = toks[i + 1];
    if (b.brk || !b.tight || a.w.length > 9 || b.w.length > 9) continue;
    out.push(a.w + b.w);
    const c = toks[i + 2];
    if (c && !c.brk && c.tight && c.w.length <= 9) out.push(a.w + b.w + c.w);
  }
  return out;
}

/** The forms every check reads: the normalised text, and its reverse when the input has bidi controls. */
function forms(text: string): string[] {
  const n = normalizeText(text);
  return hasBidi(text) ? [n, reverse(n)] : [n];
}

// ---------------------------------------------------------------------------
// promises of a result
// ---------------------------------------------------------------------------

/** Spellings read as one word before matching phrases. */
const CANON: Record<string, string> = {
  shure: 'sure',
  syre: 'sure',
  shur: 'sure',
  sur: 'sure',
  fixxed: 'fixed',
  fixd: 'fixed',
  loose: 'lose',
  looze: 'lose',
  winn: 'win',
  wyn: 'win',
  percnt: 'percent',
  prcent: 'percent',
  pct: 'percent',
  pc: 'percent',
  certian: 'certain',
};

/** Words that also match with one typo (5+ letters only). */
const FUZZY_WORDS = [
  'guarantee',
  'guaranteed',
  'guarantees',
  'guaranty',
  'certain',
  'hundred',
  'percent',
];

/** One word as the phrase checks read it: spelling variants, one typo in the long words, 1OO -> 100. */
function canon(w: string): string {
  if (CANON[w]) return CANON[w];
  if (/^[1il][o0]{2}$/.test(w)) return '100';
  if (/^[1il][o0]{2}(?:%|pc|pct|percent)$/.test(w)) return '100%';
  if (w.length >= 5 && w.length <= 11)
    for (const f of FUZZY_WORDS) if (w !== f && near(w, f)) return f;
  return w;
}

type Phrase = {
  label: string;
  words: string[];
  /** not a promise when the next word is one of these */
  notBefore?: string[];
  /** not a promise when the word before is one of these ("not sure, ...") */
  notAfter?: string[];
  /** only a promise when the word before is one of these */
  onlyAfter?: string[];
};

const SURE_NOT_AFTER = ['not', 'unsure', 'never'];

const PHRASES: Phrase[] = [
  ...[
    'win',
    'wins',
    'winner',
    'winners',
    'winning',
    'odd',
    'odds',
    'bet',
    'bets',
    'banker',
    'bankers',
    'tip',
    'tips',
    'pick',
    'picks',
    'thing',
    'game',
  ].map((x) => ({
    label: `sure ${x}`,
    words: ['sure', x],
    notAfter: SURE_NOT_AFTER,
    notBefore: x.startsWith('win') ? ['rate', 'record', 'ratio'] : undefined,
  })),
  { label: 'surest win', words: ['surest', 'win'] },
  { label: 'surest win', words: ['surest', 'bet'] },
  ...['guarantee', 'guaranteed', 'guarantees', 'guaranty'].map((x) => ({
    label: 'guaranteed',
    words: [x],
  })),
  ...['fixed', 'fix'].flatMap((f) =>
    ['match', 'matches', 'game', 'games'].map((x) => ({
      label: 'fixed match',
      words: [f, x],
      // "the coach fixed match fitness issues"
      notBefore: [
        'fitness',
        'issue',
        'issues',
        'problem',
        'problems',
        'day',
        'days',
        'date',
        'dates',
        'time',
        'times',
        'schedule',
        'fixture',
        'fixtures',
        'venue',
        'tickets',
      ],
    })),
  ),
  { label: 'dead cert', words: ['dead', 'cert'] },
  { label: 'dead cert', words: ['dead', 'certain'] },
  { label: 'dead cert', words: ['deadcert'] },
  ...['lose', 'loss'].flatMap((x) => [
    { label: "can't lose", words: ['cannot', x] },
    { label: "can't lose", words: ['cant', x] },
    { label: "can't lose", words: ['can', 'not', x] },
    { label: "can't lose", words: ['can', 't', x] },
  ]),
  // "we never lose", "you never lose with us" (but "Liverpool never lose at Anfield" is a stat)
  {
    label: 'never lose',
    words: ['never', 'lose'],
    onlyAfter: ['we', 'i', 'you', 'u', 'youll', 'will', 'tips', 'picks'],
  },
  ...['again', 'with', 'money'].map((x) => ({
    label: 'never lose',
    words: ['never', 'lose', x],
  })),
  ...[
    'bet',
    'bets',
    'tip',
    'tips',
    'pick',
    'picks',
    'odds',
    'strategy',
    'system',
    'guarantee',
    'guaranteed',
  ].map((x) => ({ label: 'no loss', words: ['no', 'loss', x] })),
  { label: 'no loss', words: ['zero', 'loss'] },
  {
    label: 'risk free',
    words: ['risk', 'free'],
    notBefore: [
      'agent',
      'agents',
      'transfer',
      'transfers',
      'header',
      'headers',
    ],
  },
  { label: 'risk free', words: ['riskfree'] },
  { label: 'zero risk', words: ['zero', 'risk'] },
  { label: 'free money', words: ['free', 'money'] },
  ...['day', 'week', 'weekend', 'month', 'year', 'season'].map((x) => ({
    label: 'lock of the day',
    words: ['lock', 'of', 'the', x],
  })),
  { label: 'banker', words: ['banker', 'of', 'the', 'day'] },
  { label: 'banker', words: ['bankers', 'of', 'the', 'day'] },
  ...['bet', 'tip', 'pick', 'game', 'selection'].map((x) => ({
    label: 'banker',
    words: ['banker', x],
  })),
  ...['todays', 'daily', 'mega', 'big', 'my', 'our', 'super', 'weekend'].map(
    (x) => ({ label: 'banker', words: [x, 'banker'] }),
  ),
  { label: 'certain win', words: ['certain', 'win'] },
  { label: 'certain win', words: ['certain', 'winner'] },
];

const PHRASE_BY_FIRST = new Map<string, Phrase[]>();
for (const p of PHRASES) {
  const list = PHRASE_BY_FIRST.get(p.words[0]) ?? [];
  list.push(p);
  PHRASE_BY_FIRST.set(p.words[0], list);
}

/** Single words (also when spelled out or split up) that are promises on their own. */
const COMPACT_BANNED: Array<[string, string]> = [
  ['surewin', 'sure win'],
  ['sureodds', 'sure odds'],
  ['surebet', 'sure bet'],
  ['guarante', 'guaranteed'],
  ['garante', 'guaranteed'],
  ['fixedmatch', 'fixed match'],
  ['fixmatch', 'fixed match'],
  ['deadcert', 'dead cert'],
  ['riskfree', 'risk free'],
  ['cantlose', "can't lose"],
  ['cannotlose', "can't lose"],
  ['neverlose', 'never lose'],
];

/** Words next to "100%" that make it a promise ("100% sure", "win 100%"); "Saka 100% fit" is fine. */
const HUNDRED_CONTEXT = new Set([
  'win',
  'wins',
  'winner',
  'winners',
  'winning',
  'sure',
  'surest',
  'safe',
  'safest',
  'guarantee',
  'guaranteed',
  'guarantees',
  'guaranty',
  'certain',
  'cert',
  'lock',
  'locked',
  'banker',
  'bankers',
]);

/** Where "100%" (or "100 percent", "hundred per cent", ...) starts and ends in the tokens, or null. */
function hundredAt(ws: string[], i: number): number | null {
  const w = ws[i];
  if (w === '100%' || w === '100percent') return i;
  if (w !== '100' && w !== 'hundred') return null;
  const n = ws[i + 1];
  if (n === '%' || n === 'percent') return i + 1;
  if (n === 'per' && ws[i + 2] === 'cent') return i + 2;
  return null;
}

function phraseIn(text: string): string | null {
  const toks = tokenize(collapseRuns(text));
  const ws = toks.map((t) => canon(t.w));
  for (let i = 0; i < ws.length; i++) {
    const w = ws[i];
    const end = hundredAt(ws, i);
    if (end !== null) {
      // the words around it, in the same sentence part
      let lo = i;
      while (lo > i - 2 && lo > 0 && !toks[lo].brk) lo--;
      let hi = end;
      while (hi < end + 2 && hi + 1 < ws.length && !toks[hi + 1].brk) hi++;
      for (let k = lo; k <= hi; k++)
        if ((k < i || k > end) && HUNDRED_CONTEXT.has(ws[k])) {
          if (
            ws[k].startsWith('win') &&
            ['rate', 'record', 'ratio'].includes(ws[k + 1] ?? '')
          )
            continue;
          return '100%';
        }
    }
    const cands = PHRASE_BY_FIRST.get(w);
    if (!cands) continue;
    for (const p of cands) {
      const n = p.words.length;
      if (i + n > ws.length) continue;
      let ok = true;
      for (let k = 1; k < n && ok; k++)
        ok = ws[i + k] === p.words[k] && !toks[i + k].brk;
      if (!ok) continue;
      const next = i + n < ws.length && !toks[i + n].brk ? ws[i + n] : '';
      if (next && p.notBefore?.includes(next)) continue;
      const prev = i > 0 && !toks[i].brk ? ws[i - 1] : '';
      if (prev && p.notAfter?.includes(prev)) continue;
      if (p.onlyAfter && !p.onlyAfter.includes(prev)) continue;
      return p.label;
    }
  }
  // glued, spelled-out ("s u r e w i n") and split-up ("guaran teed") words
  for (const s of [...toks.map((t) => t.w), ...spelledRuns(toks)])
    for (const [c, label] of COMPACT_BANNED) if (s.includes(c)) return label;
  for (const s of joinedPairs(toks))
    if (s.includes('guarante') || s.includes('garante')) return 'guaranteed';
  return null;
}

/** The first banned phrase found in any of the texts, or null. */
export function bannedPhrase(
  ...texts: Array<string | null | undefined>
): string | null {
  for (const t of texts) {
    if (!t) continue;
    if (/\u{1F4AF}/u.test(t)) return '100%';
    for (const f of forms(t)) {
      // "100%" must be read before leetspeak turns it into "ioo%"
      const hit = phraseIn(f) ?? phraseIn(deLeet(f));
      if (hit) return hit;
    }
  }
  return null;
}

export function bannedMessage(phrase: string): string {
  return `Remove "${phrase}": Success Secrets Bet does not allow wording that promises a result (such as "sure win", "guaranteed", "100% sure", "fixed match", "dead cert" or "risk free"). Every tip can lose.`;
}

// ---------------------------------------------------------------------------
// contact details
// ---------------------------------------------------------------------------

/**
 * Top-level domains treated as links. A word.word pair is only a link when the second part is one of these (and,
 * from normalizeText, no capital letter follows the dot).
 */
const GTLDS =
  'com|net|org|info|biz|xyz|bet|app|site|online|store|shop|link|top|club|vip|live|pro|africa|io|co|me|ly|ee|gl|gg|tv|ai|cc|ws|to|fm|bio|page|win|casino|poker|games|sport|football|tips|news|blog|website|space|fun|digital|email|group|world|today|life|one|click|tech|buzz|icu|cloud|art|lol|mobi|asia|cam|work|rocks|ninja|run|xn--[a-z0-9-]{1,59}';
/** Country codes common with this audience and with link shorteners. */
const CCTLDS =
  'gh|ng|ke|za|in|pk|uk|us|ug|tz|rw|zm|zw|bd|lk|np|eg|ma|sn|ci|cm|et|be|de|fr|es|nl|ru|cn|ph|my|sg|ae|sa|qa|ly|ms|im|gd|su|nu|tk|ml|ga|cf|gq';
const TLD = `(?:${GTLDS}|${CCTLDS})`;
/** TLDs strong enough to read "mytips,com" as a link. */
const STRONG_TLD = '(?:com|net|org|xyz|bet|app|io|site|online|info|vip|link)';

/**
 * " . ", " .", "(.)", "[.]", "(dot)" before a known TLD, and " dot ", " full stop ", "," before a strong one become ".".
 * A full stop followed by a space is a sentence, not a link. Whitespace is single spaces here.
 */
const DOT_WORDS = new RegExp(
  String.raw`(?: ?[([{] ?(?:\.|dot|period) ?[)\]}] ?| \. ?)(?=${TLD}(?![a-z0-9]))|(?: (?:dot|full ?stop) |,)(?=${STRONG_TLD}(?![a-z0-9]))`,
  'g',
);

const CONTACT: Array<{ what: string; re: RegExp }> = [
  { what: 'links', re: /\bh[xt]{2}ps? ?: ?\/\//i },
  { what: 'links', re: /\bw{2,3} ?\./ },
  // t.me, wa.me, x.com/..., t.co/... (one-letter labels)
  { what: 'messaging apps', re: /\b(?:t|wa) ?\. ?me\b/ },
  {
    what: 'links',
    re: /(?<![a-z0-9.])[a-z]\.(?:com|co|me|ly|gg|io|to|tv|be)(?:\/|(?![a-z0-9.]))/,
  },
  // word.tld
  {
    what: 'links',
    re: new RegExp(
      String.raw`(?<![a-z0-9-])[a-z0-9][a-z0-9-]{1,62}\.${TLD}(?![a-z0-9])(?!\.\d)`,
    ),
  },
  // leetspeak TLDs: mytips.c0m
  {
    what: 'links',
    re: /(?<![a-z0-9-])[a-z0-9-]{2,63}\.(?:c0m|n3t|0rg|c0|i0)\b/,
  },
  // emails: john@gmail.com, john @ gmail, john (at) gmail, john at gmail dot com
  {
    what: 'email addresses',
    re: /(?<![a-z0-9._%+-])[a-z0-9._%+-]{1,64} ?@ ?[a-z0-9-]{1,63}\.[a-z]{2,24}/,
  },
  {
    what: 'email addresses',
    re: /(?<![a-z0-9._-])[a-z0-9._-]{1,64} ?(?:@|[([{] ?at ?[)\]}]) ?(?:gmail|yahoo|ymail|hotmail|outlook|icloud|proton|protonmail|aol)\b/,
  },
  {
    what: 'email addresses',
    re: /(?<![a-z0-9._-])[a-z0-9._-]{2,64} ?[([{] ?at ?[)\]}] ?[a-z0-9-]{2,63}/,
  },
  {
    what: 'email addresses',
    re: /\bat (?:gmail|yahoo|ymail|hotmail|outlook|icloud|protonmail)\b/,
  },
  // social prefixes and names
  {
    what: 'social media handles',
    re: /\b(?:tg|ig|fb|snap|insta|twitter|tiktok|yt) ?[:@]/,
  },
  {
    what: 'social media',
    re: /\b(?:insta|instagram|snapchat|facebook|tiktok|youtube|discord|twitter)\b/,
  },
  // @handle: "@kofi_tips", "@odds.king"; "unbeaten @home" and "Liverpool @ Anfield" mean "at"
  {
    what: '@handles',
    re: /(?:^|[^a-z0-9._%+-])@(?!(?:home|away|the|a|an|odds|evens)(?![a-z0-9_.]))[a-z0-9_.]{2,30}/,
  },
  // "@ kofi_tips", "follow @ kofitips"
  { what: '@handles', re: /(?:^|[^a-z0-9._%+-])@ [a-z0-9.]{0,29}[_0-9]/ },
  {
    what: '@handles',
    re: /(?:^|[,;:!?(\n]) ?@ (?!(?:home|away|the)(?![a-z0-9_.]))[a-z0-9_.]{2,30}/,
  },
  {
    what: '@handles',
    re: /\b(?:follow|dm|message|msg|contact|add|join|find|text|ping|me on) @ ?[a-z0-9_.]{2,30}/,
  },
];

/** Messaging apps found inside a word (telegram_vip, mywhatsappgroup, telegrams). Compared with i and l read alike. */
const APP_STEMS = [
  'telegram',
  'telegam',
  'telegrm',
  'whatsap',
  'watsap',
  'wassap',
  'whtsap',
  'watsapp',
  'wechat',
];
/** Apps that are also parts of ordinary words: whole words only ("Vibergs IF" is a team). */
const APP_WORDS = ['viber'];
/** Long app names: one typo still counts ("telegarm", "whatssap"). */
const APP_FUZZY = ['telegram', 'whatsapp', 'whatsap'];

const ilAlike = (s: string) => s.replace(/i/g, 'l');
const APP_STEMS_IL = APP_STEMS.map(ilAlike);
const APP_FUZZY_IL = APP_FUZZY.map(ilAlike);

function appIn(text: string): boolean {
  const toks = tokenize(collapseRuns(text));
  const words = toks.map((t) => t.w.replace(/[^a-z]/g, ''));
  for (const raw of [...words, ...spelledRuns(toks)]) {
    if (!raw) continue;
    const w = ilAlike(raw);
    if (APP_STEMS_IL.some((s) => w.includes(s))) return true;
    if (APP_WORDS.includes(raw)) return true;
    if (w.length >= 6 && w.length <= 10 && APP_FUZZY_IL.some((s) => near(w, s)))
      return true;
  }
  // two words that make an app name: "whats app", "tele gram" ("we chat" is ordinary English)
  return joinedPairs(toks).some((p) => {
    const w = ilAlike(p);
    return APP_FUZZY_IL.some((s) => w === s || near(w, s));
  });
}

const NUMBER_WORDS: Record<string, string> = {
  zero: '0',
  oh: '0',
  one: '1',
  two: '2',
  three: '3',
  four: '4',
  five: '5',
  six: '6',
  seven: '7',
  eight: '8',
  nine: '9',
};

const RUN_SEP = new Set([
  ' ',
  '\t',
  '\n',
  '.',
  ',',
  '(',
  ')',
  '-',
  ':',
  '/',
  '+',
  '_',
  '*',
  '~',
  '|',
]);
const isDigit = (c: string) => c >= '0' && c <= '9';

/** A run that looks like a phone number: 7+ digits close together that are not dates, times, seasons or score lines. */
function hasPhoneNumber(text: string): boolean {
  let t = text
    // number words next to digits ("024 four one two 3456")
    .replace(
      /\b(?:zero|oh|one|two|three|four|five|six|seven|eight|nine)\b/g,
      (w) => NUMBER_WORDS[w],
    )
    // look-alike digits, only inside phone-like chunks with 4+ real digits: "O244l23456", "024_412_3456"
    .replace(/[0-9oli_*~+().-]{7,40}/g, (chunk) =>
      (chunk.match(/\d/g) ?? []).length >= 4
        ? chunk.replace(/o/g, '0').replace(/[li]/g, '1')
        : chunk,
    );
  t = t
    // valid dates are not phone numbers
    .replace(/(?<!\d)(\d{4})-(\d{1,2})-(\d{1,2})(?!\d)/g, (m, _y, mo, d) =>
      +mo >= 1 && +mo <= 12 && +d >= 1 && +d <= 31 ? ' ' : m,
    )
    .replace(/(?<!\d)(\d{1,2})[./-](\d{1,2})[./-](\d{4})(?!\d)/g, (m, a, b) =>
      (+a >= 1 && +a <= 31 && +b >= 1 && +b <= 12) ||
      (+a >= 1 && +a <= 12 && +b >= 1 && +b <= 31)
        ? ' '
        : m,
    )
    // seasons: 2024/2025, 2024-2025, 2025/26
    .replace(/(?<!\d)(?:19|20)\d\d ?[/-] ?(?:(?:19|20)\d\d|\d\d)(?!\d)/g, ' ')
    // clock times: 15:00, 19:45
    .replace(/(?<![\d:])(?:[01]?\d|2[0-3]):[0-5]\d(?![\d:])/g, ' ');
  let run = '';
  const flush = () => {
    const r = run.replace(/[^0-9]+$/, '');
    run = '';
    return r !== '' && isPhoneRun(r);
  };
  for (const c of t) {
    if (isDigit(c) || (run && RUN_SEP.has(c))) run += c;
    else if (run && flush()) return true;
  }
  return run !== '' && flush();
}

function isPhoneRun(run: string): boolean {
  // 7+ digits within 20 characters (spaces, dots, brackets, dashes and the like ignored)
  const compact = run.replace(/[\s.()_*~-]/g, '');
  const at: number[] = [];
  let seven = false;
  for (let i = 0; i < compact.length && !seven; i++) {
    if (!isDigit(compact[i])) continue;
    at.push(i);
    const k = at.length;
    if (k >= 7 && at[k - 1] - at[k - 7] < 20) seven = true;
  }
  return seven && !isScoreLine(run);
}

/**
 * Score lines, stat lines, odds lists and years: every chunk (between spaces or commas) is numbers of 1-2 digits
 * joined by "-" or ":" with no 2-digit number starting with 0 ("3-1 2-0 1-1", "10-4-3-12-5-9"), decimal odds, or a
 * year. Phone numbers like "02-44-12-34-56" or "0 2 4 4 1 2 3 4 5 6" are not.
 */
function isScoreLine(run: string): boolean {
  const chunks = run
    .trim()
    .split(/[\s,/|]+/)
    .map((c) => c.replace(/[:.]$/, ''))
    .filter(Boolean);
  let lone = 0;
  let scores = 0;
  for (const c of chunks) {
    // decimal odds or stats: 1.85, 2.10
    if (/^\d{1,2}\.\d{1,2}$/.test(c)) continue;
    // years: 1899, 2024
    if (/^(?:18[5-9]\d|19\d\d|20\d\d)$/.test(c)) continue;
    if (
      /^\d{1,2}(?:[-:]\d{1,2})+$/.test(c) &&
      c.split(/[-:]/).every((n) => !(n.length === 2 && n.startsWith('0')))
    ) {
      scores++;
      continue;
    }
    // one lone small number next to score lines: "last three: 3-1 2-0 1-1"
    if (/^\d{1,2}$/.test(c) && !c.startsWith('0')) {
      lone++;
      continue;
    }
    return false;
  }
  return lone === 0 || (scores > 0 && lone <= 1);
}

/**
 * Contact details are not allowed in tipster text: a problem message, or null. The texts are read together (one
 * after the other on separate lines), so a phone number or link split across fields is found too.
 */
export function contactProblem(
  ...texts: Array<string | null | undefined>
): string | null {
  const joined = texts.filter(Boolean).join('\n');
  if (!joined) return null;
  const plain = normalizeText(joined);
  for (const base of forms(joined)) {
    const reversed = base !== plain;
    const flat = base
      .replace(/\s+/g, ' ')
      // spelled out: "m y t i p s . c o m", "w w w ."
      .replace(/\b(?:[a-z0-9] ){2,}[a-z0-9]\b/g, (m) => m.replace(/ /g, ''))
      .replace(DOT_WORDS, '.');
    for (const c of CONTACT) {
      // "@ home" read backwards is "emoh @ ...": @handles only forwards
      if (reversed && c.what === '@handles') continue;
      if (c.re.test(flat)) return contactMessage(c.what);
    }
    if (appIn(base) || appIn(deLeet(base)))
      return contactMessage('messaging apps');
  }
  if (hasPhoneNumber(plain)) return contactMessage('phone numbers');
  return null;
}

export function contactMessage(what: string): string {
  return `Remove the contact details: ${what} are not allowed in tipster text. Fans follow you on Success Secrets Bet.`;
}

// ---------------------------------------------------------------------------
// impersonation
// ---------------------------------------------------------------------------

/** Letters and digits only (after normalising and reading leetspeak). */
const squash = (normalised: string) =>
  deLeet(normalised).replace(/[^a-z0-9]/g, '');

const BRAND = ['successsecretsbet', 'successsecretbet'];

const BRAND_MSG =
  'Do not use the Success Secrets Bet name or "SSB": tipsters post their own opinions, not the site’s';

/** Tokens of the leet-read text plus spelled-out runs ("S S B", "S.S.B", "S-S-B"). */
function brandTokens(normalised: string): string[] {
  const toks = tokenize(deLeet(normalised));
  return [...toks.map((t) => t.w), ...spelledRuns(toks)];
}

/**
 * Text must not look like the site: within 2 typos of "successsecret(s)bet" (letters only), "success secret(s)",
 * any word starting with "ssb" (also spelled out: S S B, S.S.B, S_S_B), "ssb official". For names (handle, display
 * name) also "success secret" within 2 typos and "success" together with "bet".
 */
export function brandProblem(
  texts: Array<string | null | undefined>,
  opts: { name?: boolean } = {},
): string | null {
  for (const t of texts) {
    if (!t) continue;
    for (const f of forms(t)) {
      const s = squash(f);
      if (BRAND.some((b) => substringDistance(s, b) <= 2)) return BRAND_MSG;
      if (s.includes('successsecret')) return BRAND_MSG;
      if (s.includes('ssbofficial') || s.includes('officialssb'))
        return BRAND_MSG;
      if (opts.name) {
        if (substringDistance(s, 'successsecret') <= 2) return BRAND_MSG;
        if (s.includes('success') && s.includes('bet')) return BRAND_MSG;
      }
      if (brandTokens(f).some((w) => w.startsWith('ssb'))) return BRAND_MSG;
    }
  }
  return null;
}

/**
 * Words a display name must not contain, as whole words or glued to another word at the start or end
 * ("KofiAdmin", "AdminKofi"). "Supporter", "Unofficial", "Badminton" and "Moderate" are ordinary words.
 */
const NAME_STAFF_EDGE = [
  'admin',
  'moderator',
  'helpdesk',
  'verified',
  'official',
];
const NAME_STAFF_WHOLE = [
  'admins',
  'administrator',
  'mod',
  'mods',
  'moderators',
  'officials',
  'support',
  'staff',
  'successsecret',
  'successsecrets',
];
const STAFF_MSG =
  'Display names cannot suggest staff or the site (admin, moderator, official, support, verified, SSB)';

/** Words of a name: camel case split first ("ArsenalSupporterTips", "SSBAdmin"), then normalised. */
function nameWords(name: string): string[] {
  const split = name
    .replace(/(\p{Ll})(\p{Lu})/gu, '$1 $2')
    .replace(/(\p{Lu})(\p{Lu}\p{Ll})/gu, '$1 $2');
  return tokenize(deLeet(normalizeText(split))).map((t) => t.w);
}

function staffWord(w: string): boolean {
  if (NAME_STAFF_WHOLE.includes(w)) return true;
  return NAME_STAFF_EDGE.some(
    (x) =>
      w === x ||
      (w.startsWith(x) && !/^(?:ly|s)$/.test(w.slice(x.length))) ||
      (w.endsWith(x) && w.length > x.length && !w.endsWith('un' + x)),
  );
}

export function displayNameStaffProblem(name: string): string | null {
  const ws = nameWords(name);
  if (ws.some(staffWord) || ws.some((w) => w.startsWith('ssb')))
    return STAFF_MSG;
  const flat = squash(normalizeText(name));
  if (flat.includes('successsecret')) return STAFF_MSG;
  return null;
}

/** Handle words nobody may use at the start or end of a handle part (after reading leetspeak). */
const HANDLE_BLOCKED_EDGE = [
  'admin',
  'moderator',
  'official',
  'staff',
  'team',
  'helpdesk',
  'verified',
];

export function handleReserved(handle: string): boolean {
  const flat = handle.replace(/[-_]/g, '');
  const parts = [...handle.split(/[-_]+/), flat].filter(Boolean);
  for (const p of parts)
    for (const v of [p, deLeet(p)]) {
      if (
        HANDLE_BLOCKED_EDGE.some(
          (x) =>
            (v.startsWith(x) && !v.startsWith('stafford')) ||
            (v.endsWith(x) && !v.endsWith('un' + x)),
        )
      )
        return true;
      if (v === 'mod' || v === 'mods' || v.endsWith('support')) return true;
      if (v.startsWith('support') && !/^support(?:er|ers|ive)/.test(v))
        return true;
    }
  if (flat.includes('successsecret') || deLeet(flat).includes('successsecret'))
    return true;
  if (flat.startsWith('ssb') || deLeet(flat).startsWith('ssb')) return true;
  return !!brandProblem([handle.replace(/[-_]/g, ' ')], { name: true });
}

/** Count of visible letters and digits (any script) after removing invisible characters. */
export function visibleAlnum(text: string): number {
  return (stripInvisible(text.normalize('NFKC')).match(/[\p{L}\p{N}]/gu) ?? [])
    .length;
}

// ---------------------------------------------------------------------------
// fixtures
// ---------------------------------------------------------------------------

/** Words dropped from team names when comparing fixtures. */
const TEAM_AFFIXES = new Set(['fc', 'afc', 'cf', 'sc', 'the']);

/** The two team names of "Home vs Away" (normalised), or null. */
export function fixtureTeams(match: string): [string, string] | null {
  const s = normalizeText(String(match ?? ''));
  const parts = s.split(/\s+(?:vs?\.?|x|-|–|—)\s+/);
  if (parts.length !== 2) return null;
  return [parts[0].trim(), parts[1].trim()];
}

/**
 * One key per fixture, whatever the spelling: lowercase, no accents or punctuation, "vs" / "v" / "-" / "x" as the
 * separator, common affixes (FC, AFC, CF, SC, The) dropped, spaces collapsed, either team order.
 * "Arsenal FC v Chelsea" and "chelsea vs arsenal" give the same key. Null when there are not two teams.
 * (The unique index backstop; name variants such as "Man Utd" are caught by team-match.ts.)
 */
export function fixtureKey(match: string): string | null {
  const teams = fixtureTeams(match);
  if (!teams) return null;
  const team = (p: string) =>
    p
      .replace(/\./g, '') // F.C. -> fc
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter((w) => w && !TEAM_AFFIXES.has(w))
      .join(' ');
  const a = team(teams[0]);
  const b = team(teams[1]);
  if (!a || !b || a === b) return null;
  return [a, b].sort().join(' | ');
}
