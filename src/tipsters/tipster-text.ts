/**
 * Text safety for tipster-written text (pure, no I/O). Keep in sync with
 * frontend utils/tipsters.ts.
 *
 * - bannedPhrase: wording that promises a result, also when disguised with
 *   look-alike letters, leetspeak, invisible characters or separators.
 * - contactProblem: links, messaging apps, @handles, emails, phone numbers.
 * - brandProblem: names that impersonate Success Secrets Bet or its staff.
 */

/** Zero-width and other invisible characters (U+200B-200F, U+2060, U+FEFF, soft hyphen). */
const INVISIBLE = /[\u200B-\u200F\u2060\uFEFF\u00AD]/g;

/** Look-alike letters (Cyrillic, Greek) that render like Latin ones. */
const CONFUSABLES: Record<string, string> = {
  а: 'a',
  е: 'e',
  о: 'o',
  р: 'p',
  с: 'c',
  у: 'y',
  х: 'x',
  і: 'i',
  ј: 'j',
  ѕ: 's',
  ԁ: 'd',
  ӏ: 'l',
  А: 'a',
  В: 'b',
  Е: 'e',
  К: 'k',
  М: 'm',
  Н: 'h',
  О: 'o',
  Р: 'p',
  С: 'c',
  Т: 't',
  Х: 'x',
  І: 'i',
  α: 'a',
  ο: 'o',
  ε: 'e',
  ι: 'i',
  κ: 'k',
  ν: 'v',
  ρ: 'p',
  τ: 't',
  υ: 'u',
  Ο: 'o',
  Α: 'a',
  Ε: 'e',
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

/** NFKC, invisible characters removed, look-alikes mapped, lowercase, apostrophes dropped. */
export function normalizeText(text: string): string {
  return text
    .normalize('NFKC')
    .replace(INVISIBLE, '')
    .replace(/./gu, (c) => CONFUSABLES[c] ?? c)
    .toLowerCase()
    .replace(/['\u2018\u2019\u02BC`]/g, '');
}

/** Digits and symbols read as letters (5ur3 w1n -> sure win). */
function deLeet(text: string): string {
  return text.replace(/[013457@$]/g, (c) => LEET[c] ?? c);
}

/** Letters spelled out one by one ("s u r e  w i n", "g.u.a.r.a.n.t.e.e.d") joined back up. */
function joinSpelledOut(text: string): string {
  return text.replace(
    /(?:^|(?<=[^a-z]))(?:[a-z][\s._/*~|-]+){2,}[a-z](?![a-z])/g,
    (m) => m.replace(/[^a-z]/g, ''),
  );
}

/** Separators allowed between the words of a banned phrase. */
const S = String.raw`[\s._/*~|+-]*`;
const w = (s: string) => s.split(' ').join(S);

/** Wording that promises a result. Tested on normalised text (see bannedPhrase). */
const BANNED: Array<{ label: string; re: RegExp }> = [
  {
    label: 'sure win',
    re: new RegExp(String.raw`\b${w('sure win')}(?:s|ners?|ning)?\b`),
  },
  { label: 'sure odds', re: new RegExp(String.raw`\b${w('sure odds')}\b`) },
  { label: 'sure bet', re: new RegExp(String.raw`\b${w('sure bet')}s?\b`) },
  { label: 'banker', re: /\bbankers?\b/ },
  { label: 'guaranteed', re: /guar[ae]nt(?:ee|ie|y|ed|ing)/ },
  {
    label: '100%',
    re: new RegExp(
      String.raw`\b100${S}(?:%|percent\b|per${S}cent\b|pct\b)|\b${w('one hundred')}${S}(?:percent|per${S}cent|pct)\b`,
    ),
  },
  {
    label: 'fixed match',
    re: new RegExp(String.raw`\bfixed${S}(?:match|game)`),
  },
  { label: 'no loss', re: new RegExp(String.raw`\bno${S}loss`) },
  { label: 'risk free', re: new RegExp(String.raw`\brisk${S}free`) },
  { label: 'zero risk', re: new RegExp(String.raw`\bzero${S}risk`) },
  {
    label: 'lock of the day',
    re: new RegExp(String.raw`\b${w('lock of the day')}\b`),
  },
  {
    label: "can't lose",
    re: new RegExp(String.raw`\b(?:can${S}t|cannot|can${S}not)${S}lose\b`),
  },
  {
    label: 'certain win',
    re: new RegExp(String.raw`\b${w('certain win')}(?:s|ners?)?\b`),
  },
];

/** The first banned phrase found in any of the texts, or null. */
export function bannedPhrase(
  ...texts: Array<string | null | undefined>
): string | null {
  for (const t of texts) {
    if (!t) continue;
    const plain = normalizeText(t);
    const leet = deLeet(plain);
    // "100%" must be read before leetspeak turns it into "ioo%"
    for (const variant of [plain, leet, joinSpelledOut(leet)]) {
      for (const b of BANNED) if (b.re.test(variant)) return b.label;
    }
  }
  return null;
}

export function bannedMessage(phrase: string): string {
  return `Remove "${phrase}": Success Secrets Bet does not allow wording that promises a result (such as "sure win", "guaranteed", "100%", "fixed match", "banker" or "risk free"). Every tip can lose.`;
}

const TLDS =
  'com|net|org|io|co|me|info|biz|xyz|bet|app|site|online|store|shop|link|ly|gg|tv|top|club|vip|live|pro|ng|gh|ke|tz|ug|za|zm|rw|cm|sn|ci|in|pk|bd|lk|np|uk|us|eu|fr|de|ru';

const CONTACT: Array<{ what: string; re: RegExp }> = [
  { what: 'links', re: /\bhttps?:\/\/|\bwww\s*\./ },
  {
    what: 'links',
    re: new RegExp(
      String.raw`[a-z0-9-](?:\.|\s*\[dot\]\s*|\s*\(dot\)\s*)(?:${TLDS})\b(?!\.\d)`,
    ),
  },
  {
    what: 'messaging apps',
    re: /\b(?:t\s*\.\s*me|wa\s*\.\s*me|telegram|tele\s*gram|whats\s*app|watsapp|whatsap|signal\s*app|viber)\b/,
  },
  {
    what: 'email addresses',
    re: /[a-z0-9._%+-]+\s*@\s*[a-z0-9-]+\s*\.\s*[a-z]{2,}/,
  },
  { what: '@handles', re: /(?:^|[^a-z0-9._%+-])@[a-z0-9_.]{2,}/ },
];

/** A run that looks like a phone number: 7+ digits, with at least one group of 3+ digits. */
function hasPhoneNumber(text: string): boolean {
  const runs = text.match(/\+?\(?\d[\d\s().-]*\d/g) ?? [];
  for (const run of runs) {
    const digits = run.replace(/\D/g, '');
    if (digits.length < 7) continue;
    if (/^\d{4}-\d{2}-\d{2}$/.test(run.trim())) continue; // an ISO date
    const groups = run.split(/[^\d]+/).filter(Boolean);
    if (groups.some((g) => g.length >= 3)) return true;
  }
  return false;
}

/** Contact details are not allowed in tipster text: a problem message, or null. */
export function contactProblem(
  ...texts: Array<string | null | undefined>
): string | null {
  for (const t of texts) {
    if (!t) continue;
    const plain = normalizeText(t);
    for (const c of CONTACT)
      if (c.re.test(plain)) return contactMessage(c.what);
    if (hasPhoneNumber(plain)) return contactMessage('phone numbers');
  }
  return null;
}

export function contactMessage(what: string): string {
  return `Remove the contact details: ${what} are not allowed in tipster text. Fans follow you on Success Secrets Bet.`;
}

/** Letters and digits only (after normalising and reading leetspeak). */
function squash(text: string): string {
  return deLeet(normalizeText(text)).replace(/[^a-z0-9]/g, '');
}

const BRAND = [
  'successsecretbet',
  'successsecretsbet',
  'ssbofficial',
  'officialssb',
];

/** Display names and bios must not look like the site itself. */
export function brandProblem(
  ...texts: Array<string | null | undefined>
): string | null {
  for (const t of texts) {
    if (!t) continue;
    const s = squash(t);
    if (BRAND.some((b) => s.includes(b)))
      return 'Do not use the Success Secrets Bet name: tipsters post their own opinions, not the site’s';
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
  const s = squash(name);
  const words = deLeet(normalizeText(name)).split(/[^a-z0-9]+/);
  if (
    NAME_STAFF_WORDS.some((x) => s.includes(x)) ||
    words.includes('ssb') ||
    words.includes('mod')
  )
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
  return handle
    .split(/[-_]+/)
    .some((tok) => tok === 'mod' || deLeet(tok) === 'mod');
}

/** Count of visible letters and digits (any script) after removing invisible characters. */
export function visibleAlnum(text: string): number {
  return (
    text
      .normalize('NFKC')
      .replace(INVISIBLE, '')
      .match(/[\p{L}\p{N}]/gu) ?? []
  ).length;
}
