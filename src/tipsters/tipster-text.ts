/**
 * Text safety for tipster-written text (pure, no I/O). Keep in sync with
 * frontend utils/tipster-text.ts.
 *
 * Every check runs on a normalised copy of the text:
 * - invisible characters removed (all Cf, bidi controls, Hangul fillers, CGJ, ...)
 * - every Unicode decimal digit mapped to ASCII
 * - NFKC, then accents and other combining marks removed
 * - look-alike letters (Greek, Cyrillic, small capitals) mapped to Latin
 * and on the reversed text too (a right-to-left override can make reversed
 * text display the right way round).
 *
 * - bannedPhrase: wording that promises a result (also misspelt or disguised)
 * - contactProblem: links, messaging apps, social handles, emails, phone numbers
 * - brandProblem: text that impersonates Success Secrets Bet
 * - zalgoProblem: stacked combining marks
 */

/** Invisible characters: every format character (Cf, includes zero-width and bidi controls) plus fillers and CGJ. */
const INVISIBLE =
  /\p{Cf}|\u034F|\u115F|\u1160|\u17B4|\u17B5|\u180B|\u180C|\u180D|\u180E|\u180F|\u2800|\u3164|\uFFA0|\p{Variation_Selector}/gu;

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
  s.replace(/./gu, (c) => CONFUSABLES[c] ?? c);

/** Invisible characters removed (what is stored is also cleaned this way). */
export function stripInvisible(text: string): string {
  return text.replace(INVISIBLE, '');
}

/** Normalised copy used by every check (see the file comment). */
export function normalizeText(text: string): string {
  let s = stripInvisible(text.normalize('NFKC'));
  s = s.replace(/\p{Nd}/gu, asciiDigit);
  s = mapConfusables(s);
  s = s.normalize('NFD').replace(/\p{M}/gu, '');
  s = mapConfusables(s.toLowerCase());
  return s.replace(/['\u2018\u2019\u02BC`]/g, '');
}

/** Text as it should be stored: invisible and bidi characters removed, NFC. */
export function cleanStoredText(text: string): string {
  return stripInvisible(text).normalize('NFC');
}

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

/** Letters spelled out one by one ("s u r e  w i n", "g.u.a.r.a.n.t.e.e.d") joined back up. */
function joinSpelledOut(text: string): string {
  return text.replace(
    /(?:^|(?<=[^a-z]))(?:[a-z][\s._/*~|,-]+){2,}[a-z](?![a-z])/g,
    (m) => m.replace(/[^a-z]/g, ''),
  );
}

const reverse = (s: string) => [...s].reverse().join('');

/** Damerau (optimal string alignment) distance: a swap of two letters counts as 1. */
export function editDistance(a: string, b: string): number {
  const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) =>
    Array.from({ length: b.length + 1 }, (_, j) =>
      i === 0 ? j : j === 0 ? i : 0,
    ),
  );
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(
        d[i - 1][j] + 1,
        d[i][j - 1] + 1,
        d[i - 1][j - 1] + cost,
      );
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1])
        d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  return d[a.length][b.length];
}

/** Smallest edit distance between `needle` and any substring of `hay`. */
function substringDistance(hay: string, needle: string): number {
  const m = needle.length;
  let prev = Array.from({ length: hay.length + 1 }, () => 0);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= hay.length; j++) {
      const cost = needle[i - 1] === hay[j - 1] ? 0 : 1;
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
    }
    prev = cur;
  }
  return Math.min(...prev);
}

// ---------------------------------------------------------------------------
// promises of a result
// ---------------------------------------------------------------------------

/** Words that also match with one typo (5+ letters only). */
const FUZZY_WORDS = new Set([
  'guarantee',
  'guaranteed',
  'guarantees',
  'guaranty',
  'certain',
  'hundred',
  'percent',
]);

/** Phrases as word sequences. Commas, dots and other separators between the words do not matter. */
const PHRASES: Array<{ label: string; words: string[]; notBefore?: string[] }> =
  [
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
      'tip',
      'pick',
      'thing',
      'game',
    ].map((x) => ({ label: `sure ${x}`, words: ['sure', x] })),
    { label: 'surest win', words: ['surest', 'win'] },
    { label: 'surest win', words: ['surest', 'bet'] },
    ...['guarantee', 'guaranteed', 'guarantees', 'guaranty'].map((x) => ({
      label: 'guaranteed',
      words: [x],
    })),
    { label: 'fixed match', words: ['fixed', 'match'] },
    { label: 'fixed match', words: ['fixed', 'matches'] },
    { label: 'fixed match', words: ['fix', 'match'] },
    { label: 'fixed match', words: ['fix', 'matches'] },
    { label: 'fixed match', words: ['fixed', 'game'] },
    { label: 'fixed match', words: ['fixed', 'games'] },
    { label: 'dead cert', words: ['dead', 'cert'] },
    { label: 'dead cert', words: ['dead', 'certain'] },
    { label: 'dead cert', words: ['deadcert'] },
    ...['lose', 'loose', 'loss'].flatMap((x) => [
      { label: "can't lose", words: ['cannot', x] },
      { label: "can't lose", words: ['cant', x] },
      { label: "can't lose", words: ['can', 'not', x] },
      { label: "can't lose", words: ['can', 't', x] },
    ]),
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
    // "some risk, free kicks are their strength" is not a promise
    {
      label: 'risk free',
      words: ['risk', 'free'],
      notBefore: [
        'kick',
        'kicks',
        'kicking',
        'kicker',
        'kickers',
        'agent',
        'agents',
        'transfer',
        'header',
        'headers',
      ],
    },
    { label: 'risk free', words: ['riskfree'] },
    { label: 'zero risk', words: ['zero', 'risk'] },
    { label: 'lock of the day', words: ['lock', 'of', 'the', 'day'] },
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
    { label: '100%', words: ['hundred', 'percent'] },
    { label: '100%', words: ['hundred', 'per', 'cent'] },
    { label: '100%', words: ['hundred', 'pc'] },
    { label: '100%', words: ['100', 'percent'] },
    { label: '100%', words: ['100', 'per', 'cent'] },
    { label: '100%', words: ['100', 'pc'] },
    { label: '100%', words: ['100', 'pct'] },
    { label: '100%', words: ['100pc'] },
    { label: '100%', words: ['100pct'] },
    { label: '100%', words: ['100percent'] },
  ];

/** Regexes on the normalised text (symbols the word scan cannot see). */
const BANNED_RE: Array<{ label: string; re: RegExp }> = [
  { label: '100%', re: /(?<![\d.])[1il][o0]{2}\s*(?:%|pc\b|pct\b|percent)/ },
  { label: 'sure win', re: /\bsure[\s._/*~|+,-]*win(?:s|ners?|ning)?\b/ },
  { label: 'fixed match', re: /\bfixe?d?match/ },
];

const wordMatches = (word: string, want: string) =>
  word === want ||
  (FUZZY_WORDS.has(want) && word.length >= 5 && editDistance(word, want) <= 1);

function phraseIn(text: string): string | null {
  for (const b of BANNED_RE) if (b.re.test(text)) return b.label;
  const words = text.split(/[^a-z0-9]+/).filter(Boolean);
  for (let i = 0; i < words.length; i++)
    for (const p of PHRASES) {
      if (i + p.words.length > words.length) continue;
      if (!p.words.every((w, k) => wordMatches(words[i + k], w))) continue;
      const next = words[i + p.words.length];
      if (next && p.notBefore?.includes(next)) continue;
      return p.label;
    }
  return null;
}

/** The first banned phrase found in any of the texts, or null. */
export function bannedPhrase(
  ...texts: Array<string | null | undefined>
): string | null {
  for (const t of texts) {
    if (!t) continue;
    if (/\u{1F4AF}/u.test(t)) return '100%';
    const plain = normalizeText(t);
    const leet = deLeet(plain);
    // "100%" must be read before leetspeak turns it into "ioo%"
    for (const base of [plain, reverse(plain)]) {
      const l = base === plain ? leet : deLeet(base);
      for (const variant of [
        base,
        l,
        joinSpelledOut(l),
        joinSpelledOut(base),
      ]) {
        const hit = phraseIn(variant);
        if (hit) return hit;
      }
    }
  }
  return null;
}

export function bannedMessage(phrase: string): string {
  return `Remove "${phrase}": Success Secrets Bet does not allow wording that promises a result (such as "sure win", "guaranteed", "100%", "fixed match", "dead cert" or "risk free"). Every tip can lose.`;
}

// ---------------------------------------------------------------------------
// contact details
// ---------------------------------------------------------------------------

/** Generic TLDs people use for tip channels; every two-letter country code is also treated as a TLD. */
const GTLDS =
  'com|net|org|info|biz|xyz|bet|app|site|online|store|shop|link|top|club|vip|live|pro|africa|io|co|me|ly|ee|gl|gg|tv|ai|cc|ws|to|fm|bio|page|win|casino|poker|games|sport|football|tips|news|blog|website|space|fun|digital|email|group|world|today|life|one|xn--[a-z0-9-]+';

const TLD = `(?:${GTLDS}|[a-z]{2})`;

const CONTACT: Array<{ what: string; re: RegExp }> = [
  { what: 'links', re: /\bh[xt]{2}ps?\s*:\s*\/\//i },
  { what: 'links', re: /\bwww\s*\./ },
  // t.me, wa.me (one-letter labels)
  { what: 'messaging apps', re: /\b(?:t|wa)\s*\.\s*me\b/ },
  // word.tld (no space before the TLD)
  {
    what: 'links',
    re: new RegExp(
      String.raw`(?<![a-z0-9])[a-z0-9-]{2,}(?:\.|\s*\[dot\]\s*|\s*\(dot\)\s*)${TLD}(?![a-z0-9])(?!\.\d)`,
    ),
  },
  // leetspeak TLDs: mytips.c0m
  { what: 'links', re: /[a-z0-9-]{2,}\.(?:c0m|n3t|0rg|c0|i0)\b/ },
  // "mytips dot com", "mytips [dot] com"
  {
    what: 'links',
    re: new RegExp(
      String.raw`[a-z0-9-]{2,}\s*[([{]?\s*dot\s*[)\]}]?\s*(?:${GTLDS})\b`,
    ),
  },
  // "john at gmail dot com", "john (at) gmail"
  {
    what: 'email addresses',
    re: /\b[a-z0-9._-]{2,}\s*[([{]\s*at\s*[)\]}]\s*[a-z0-9-]{2,}/,
  },
  {
    what: 'email addresses',
    re: /\b[a-z0-9._-]{2,}\s+at\s+[a-z0-9-]{2,}\s*[([{]?\s*dot\s*[)\]}]?\s*[a-z]{2,}\b/,
  },
  {
    what: 'email addresses',
    re: /[a-z0-9._%+-]+\s*@\s*[a-z0-9-]+\s*\.\s*[a-z]{2,}/,
  },
  // social prefixes and names
  {
    what: 'social media handles',
    re: /\b(?:tg|ig|fb|sc|snap|insta|twitter|tiktok|tt|yt)\s*[:@]/,
  },
  {
    what: 'social media',
    re: /\b(?:insta|instagram|snapchat|facebook|tiktok)\b/,
  },
  // @handle, also "@ handle" (but "@ home" means at home)
  {
    what: '@handles',
    re: /(?:^|[^a-z0-9._%+-])@\s*(?!(?:home|away|the|a|an|odds|evens)\b)[a-z0-9_.]{2,}/,
  },
];

/** Messaging apps, matched inside the text with letters only (T E L E G R A M, telegram_vip, telegrams). */
const APP_STEMS = [
  'telegram',
  'telegam',
  'telegrm',
  'whatsap',
  'watsap',
  'wassap',
  'whtsap',
  'watsapp',
  'viber',
  'wechat',
];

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

/** A run that looks like a phone number: 7+ digits that are not dates or score lines. */
function hasPhoneNumber(text: string): boolean {
  // number words next to digits ("024 four one two 3456")
  const t = text
    .replace(
      /\b(zero|oh|one|two|three|four|five|six|seven|eight|nine)\b/g,
      (w) => NUMBER_WORDS[w],
    )
    // valid dates are not phone numbers
    .replace(/\b(\d{4})-(\d{1,2})-(\d{1,2})\b/g, (m, _y, mo, d) =>
      +mo >= 1 && +mo <= 12 && +d >= 1 && +d <= 31 ? ' ' : m,
    )
    .replace(/\b(\d{1,2})[./-](\d{1,2})[./-](\d{4})\b/g, (m, a, b) =>
      (+a >= 1 && +a <= 31 && +b >= 1 && +b <= 12) ||
      (+a >= 1 && +a <= 12 && +b >= 1 && +b <= 31)
        ? ' '
        : m,
    );
  const runs = t.match(/[+(]?\d[\d\s().,:/+-]*\d/g) ?? [];
  for (const run of runs) {
    const digits = run.replace(/\D/g, '');
    if (digits.length < 7) continue;
    // 7+ digits within a 20-character window (separators ignored)
    if (!windowHas7(run)) continue;
    if (isScoreLine(run)) continue;
    return true;
  }
  return false;
}

function windowHas7(run: string): boolean {
  const compact = run.replace(/[\s.()-]/g, '');
  for (let i = 0; i < compact.length; i++) {
    const w = compact.slice(i, i + 20);
    if ((w.match(/\d/g) ?? []).length >= 7) return true;
  }
  return false;
}

/**
 * Score lines and stat lines: every chunk (between spaces or commas) is numbers of 1-2 digits joined by "-" or ":",
 * with no 2-digit number starting with 0 ("3-1 2-0 1-1", "10-4-3-12-5-9"). Phone numbers like "02-44-12-34-56" or
 * "0 2 4 4 1 2 3 4 5 6" are not.
 */
function isScoreLine(run: string): boolean {
  const chunks = run
    .trim()
    .split(/[\s,/]+/)
    .map((c) => c.replace(/[:.]$/, ''))
    .filter(Boolean);
  let lone = 0;
  let scores = 0;
  for (const c of chunks) {
    // decimal odds or stats: 1.85, 2.10
    if (/^\d{1,2}\.\d{1,2}$/.test(c)) continue;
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

/** Contact details are not allowed in tipster text: a problem message, or null. */
export function contactProblem(
  ...texts: Array<string | null | undefined>
): string | null {
  for (const t of texts) {
    if (!t) continue;
    const plain = normalizeText(t);
    for (const base of [plain, reverse(plain)]) {
      const reversed = base !== plain;
      for (const c of CONTACT) {
        // "@ home" read backwards is "emoh @ ...": @handles only forwards
        if (reversed && c.what === '@handles') continue;
        if (c.re.test(base)) return contactMessage(c.what);
      }
      // inside each word (telegram_vip, telegrams, watsap) and in spelled-out text (T E L E G R A M)
      const leet = deLeet(base);
      const chunks = [
        ...leet.split(/\s+/),
        ...joinSpelledOut(leet).split(/\s+/),
      ].map((w) => w.replace(/[^a-z]/g, ''));
      if (chunks.some((w) => APP_STEMS.some((s) => w.includes(s))))
        return contactMessage('messaging apps');
    }
    if (hasPhoneNumber(plain)) return contactMessage('phone numbers');
  }
  return null;
}

export function contactMessage(what: string): string {
  return `Remove the contact details: ${what} are not allowed in tipster text. Fans follow you on Success Secrets Bet.`;
}

// ---------------------------------------------------------------------------
// impersonation
// ---------------------------------------------------------------------------

/** Letters and digits only (after normalising and reading leetspeak). */
function squash(text: string): string {
  return deLeet(normalizeText(text)).replace(/[^a-z0-9]/g, '');
}

/** Words after removing dots between letters ("S.S.B" -> "ssb"). */
function words(text: string): string[] {
  return deLeet(normalizeText(text))
    .replace(/(?<=[a-z0-9])\.(?=[a-z0-9])/g, '')
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

const BRAND = ['successsecretsbet', 'successsecretbet'];

const BRAND_MSG =
  'Do not use the Success Secrets Bet name or "SSB": tipsters post their own opinions, not the site’s';

/**
 * Text must not look like the site: within 2 typos of "successsecret(s)bet" (letters only), any word starting with
 * "ssb" (dots removed: S.S.B, SSBTips), "ssb official". For names (handle, display name) also "success secret" and
 * "success" together with "bet".
 */
export function brandProblem(
  texts: Array<string | null | undefined>,
  opts: { name?: boolean } = {},
): string | null {
  for (const t of texts) {
    if (!t) continue;
    for (const s of [squash(t), reverse(squash(t))]) {
      if (BRAND.some((b) => substringDistance(s, b) <= 2)) return BRAND_MSG;
      if (s.includes('ssbofficial') || s.includes('officialssb'))
        return BRAND_MSG;
      if (opts.name) {
        if (substringDistance(s, 'successsecret') <= 2) return BRAND_MSG;
        if (s.includes('success') && s.includes('bet')) return BRAND_MSG;
      }
    }
    if (words(t).some((w) => w.startsWith('ssb'))) return BRAND_MSG;
  }
  return null;
}

/** Words a display name must not contain: it would look like staff or the site. */
const NAME_STAFF_WORDS = [
  'admin',
  'moderator',
  'official',
  'support',
  'staff',
  'helpdesk',
  'verified',
  'successsecret',
];

export function displayNameStaffProblem(name: string): string | null {
  const flat = squash(name);
  const ws = words(name);
  for (const s of [flat, reverse(flat)])
    if (NAME_STAFF_WORDS.some((x) => s.includes(x)))
      return 'Display names cannot suggest staff or the site (admin, moderator, official, support, verified, SSB)';
  if (ws.includes('mod') || ws.some((w) => w.startsWith('ssb')))
    return 'Display names cannot suggest staff or the site (admin, moderator, official, support, verified, SSB)';
  return null;
}

/** Handles nobody may take (substring, after removing _ and -). */
const HANDLE_BLOCKED_PARTS = [
  'admin',
  'moderator',
  'official',
  'support',
  'staff',
  'team',
  'successsecret',
  'helpdesk',
  'verified',
];

export function handleReserved(handle: string): boolean {
  const flat = handle.replace(/[-_]/g, '');
  const read = deLeet(flat);
  if (HANDLE_BLOCKED_PARTS.some((p) => flat.includes(p) || read.includes(p)))
    return true;
  if (flat.startsWith('ssb') || read.startsWith('ssb')) return true;
  if (brandProblem([handle.replace(/[-_]/g, ' ')], { name: true })) return true;
  return handle
    .split(/[-_]+/)
    .some((tok) => tok === 'mod' || deLeet(tok) === 'mod');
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

/**
 * One key per fixture, whatever the spelling: lowercase, no accents or punctuation, "vs" / "v" / "-" / "x" as the
 * separator, common affixes (FC, AFC, CF, SC, The) dropped, spaces collapsed, either team order.
 * "Arsenal FC v Chelsea" and "chelsea vs arsenal" give the same key. Null when there are not two teams.
 */
export function fixtureKey(match: string): string | null {
  const s = normalizeText(String(match ?? ''));
  const parts = s.split(/\s+(?:vs?\.?|x|-|–|—)\s+/);
  if (parts.length !== 2) return null;
  const team = (p: string) =>
    p
      .replace(/\./g, '') // F.C. -> fc
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter((w) => w && !TEAM_AFFIXES.has(w))
      .join(' ');
  const a = team(parts[0]);
  const b = team(parts[1]);
  if (!a || !b || a === b) return null;
  return [a, b].sort().join(' | ');
}
