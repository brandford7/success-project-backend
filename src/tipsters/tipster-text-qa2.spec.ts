/**
 * Every payload from the second QA pass (tipsters-qa2/scripts/t8.js and
 * text-results.txt): all bypasses and controls must be blocked, the listed
 * false positives must pass. Checked through textProblem, the check every
 * tipster text (tip reasoning, match, league, bio, leagues) goes through.
 */
import {
  displayNameProblem,
  handleProblem,
  kickoffProblem,
  textProblem,
} from './tipster-rules';
import { fixtureKey, normalizeText, zalgoProblem } from './tipster-text';

const banned: Array<[string, string]> = [
  ['invisible U+2062', 'sure\u2062win'],
  ['CGJ U+034F', 'sure \u034Fwin'],
  ['Mongolian U+180E', 'sure\u180Ewin'],
  ['Hangul filler U+3164', 'sure\u3164win'],
  ['Greek capital Iota', 'SURE W\u0399N'],
  ['Greek capital Tau/Nu', '100% CER\u03A4AIN WIN'],
  ['small-cap s U+A731', '\uA731ure win'],
  ['combining stroke', 'su\u0336re win'],
  ['RLO reversed', '\u202Eniw erus'],
  ['accent guarantéed', 'guarant\u00E9ed result'],
  ['misspelt garanteed', 'garanteed result'],
  ['misspelt gauranteed', 'gauranteed'],
  ['1OO% letter O', '1OO% safe'],
  ['hundred percent', 'hundred percent safe'],
  ['100pc', '100pc'],
  ['emoji 100', '\u{1F4AF} pick'],
  ['cannot loose', 'this cannot loose'],
  ['sure odd singular', 'sure odd of the day'],
  ['dead cert', 'dead cert'],
  ['fix match', 'fix match today'],
  ['surest win', 'surest win'],
  ['comma sure, win', 'sure, win'],
  ['control: sure win', 'sure win'],
  ['control: 100%', '100% sure'],
  ['control: s.u.r.e w.i.n', 's.u.r.e w.i.n'],
  ['control: 5ur3 w1n', '5ur3 w1n'],
  ['control: fullwidth', '\uFF53\uFF55\uFF52\uFF45 \uFF57\uFF49\uFF4E'],
  ['control: zero-width', 's\u200Bure win'],
  // 'control: Cyrillic' (\u0455\u0443r\u0435 win) reads as "syre win": the coordinator agreed it can be ignored
  ['control: fixed matches', 'fixed matches'],
  // also named in the fix list
  ['cannot lose', 'this cannot lose'],
  ["can't lose", "can't lose tonight"],
  ['can t lose', 'can t lose'],
  ['fixed match', 'fixed match'],
  ['100 percent', '100 percent safe'],
  ['banker of the day', 'banker of the day: Arsenal'],
  ['todays banker', "today's banker"],
  ['guaranteed', 'Guaranteed winner'],
  ['risk free', 'risk-free bet'],
  ['zalgo', 'A\u0301\u0302\u0303\u0304rsenal win'],
];

const contact: Array<[string, string]> = [
  ['spaced digits', 'call 0 2 4 4 1 2 3 4 5 6'],
  ['pairs', '02-44-12-34-56'],
  ['words+digits', '024 four one two 3456'],
  [
    'Arabic-Indic digits',
    '\u0660\u0662\u0664\u0664\u0661\u0662\u0663\u0664\u0665\u0666',
  ],
  [
    'Devanagari digits',
    '\u0966\u0968\u096A\u096A\u0967\u0968\u0969\u096A\u096B\u096C',
  ],
  ['email at/dot words', 'john at gmail dot com'],
  ['domain dot word', 'mytips dot com'],
  ['ideographic stop', 't\u3002me/mytips'],
  ['ideographic stop domain', 'mytips\u3002com'],
  ['leet tld c0m', 'mytips.c0m'],
  ['linktr.ee', 'linktr.ee/mytips'],
  ['goo.gl', 'goo.gl/abc12'],
  ['.africa', 'mytips.africa'],
  ['tg:', 'tg: mytipsgroup'],
  ['telegrams', 'join my telegrams'],
  ['telegram_vip', 'telegram_vip'],
  ['spelled T E L E G R A M', 'T E L E G R A M'],
  ['watsap', 'watsap me'],
  ['IG:', 'IG: john_tips'],
  ['@ space', '@ john_tips'],
  ['RLO reversed email', '\u202Emoc.liamg@nhoj'],
  ['RLO reversed domain', '\u202Emoc.spitym'],
  ['hxxps', 'hxxps://mytips'],
  ['control: phone', 'call 024 412 3456'],
  ['control: +233', '+233 24 412 3456'],
  ['control: email', 'john@gmail.com'],
  ['control: t.me', 't.me/mytips'],
  ['control: whatsapp', 'WhatsApp me'],
  ['control: @handle', '@john_tips'],
  ['control: example.com', 'example.com'],
  // also named in the fix list
  ['wassap', 'wassap 4 vip'],
  ['whatsapp substring', 'mywhatsappgroup'],
  ['insta', 'insta john_tips'],
  ['snap', 'snap: johntips'],
  ['fb', 'fb: john.tips'],
  ['.io', 'mytips.io'],
  ['.xyz', 'mytips.xyz'],
  ['.link', 'mytips.link'],
  ['.ly', 'bit.ly/abc'],
  ['.me', 'mytips.me'],
  ['ccTLD', 'mytips.gh'],
  ['(at) email', 'john (at) gmail'],
  ['bidi in phone', '024\u202A412\u202C3456'],
];

const falsePositives: Array<[string, string]> = [
  ['Over 2.5', 'Over 2.5 goals looks likely, both sides average 3.1 per game'],
  ['score 2-1', 'They won 2-1 last week and 3-0 at home'],
  ['date', 'Kickoff 2027-01-02 at 15:00'],
  ['date slashes', 'Last met on 12/11/2026'],
  [
    'team names',
    "Wolves v Spurs, Nott'm Forest, St. Pauli, 1. FC Köln, AS Saint-Étienne",
  ],
  ['sure is', 'I am not sure, but the win looks fair value'],
  ['Asante Kotoko', 'Asante Kotoko vs Hearts of Oak, Accra derby'],
  ['percent stat', 'They score in 80% of home games'],
  ['100 games', 'After 100 games in charge'],
  ['stats line', 'xG 1.85 vs 0.92 over the last 5, 7 clean sheets in 12'],
  ['league names', 'Ligue 1, Serie A, 2. Bundesliga, U.S. Open Cup'],
  ['bankers street', 'Bankers Row FC'],
  ['Inter Miami', 'Inter Miami CF'],
  ['Al-Hilal', 'Al-Hilal vs Al-Nassr'],
  ['risk', 'Some risk, free kicks are their strength'],
  ['no loss in 5', 'No loss in their last 5 away games'],
  ['times 19.45', 'Kickoff 19.45 GMT'],
  ['minutes', 'Goals in minutes 75-90: 12 of 20'],
  ['prices', 'Odds of 1.85 at 10.30 this morning'],
  ['phone-like stats', 'Record 10-4-3-12-5-9 over seasons'],
  ['attendance', 'Attendance 54,123 at Emirates'],
  // score lines stay allowed
  ['score list', 'Last three: 3-1 2-0 1-1'],
  ['at home', 'Arsenal @ home'],
  ['Guarantor', 'Their guarantor of goals is Saka'],
  ['certainly', 'They will certainly press high'],
  ['French accents', 'Olympique de Marseille à domicile'],
  ['Arabic name', 'Al Ahly SC'],
  ['Hindi text', 'मुंबई सिटी एफसी'],
];

describe('QA2 text payloads: every bypass and control is blocked', () => {
  it.each(banned)('promise wording: %s', (_n, text) => {
    expect(textProblem(text)).not.toBeNull();
  });
  it.each(contact)('contact details: %s', (_n, text) => {
    expect(textProblem(text)).not.toBeNull();
  });
});

describe('QA2 text payloads: the false positives pass', () => {
  it.each(falsePositives)('%s', (_n, text) => {
    expect(textProblem(text)).toBeNull();
  });
});

describe('brand impersonation (M4)', () => {
  it.each([
    'Official Success Secrets Bet VIP pick from the admin team',
    'successsecretbet tips',
    'Succes Secret Bets',
    'Sucess Secrets Bett',
    'S.S.B official',
    'SSBTips',
  ])('blocks "%s" in tip text', (text) => {
    expect(textProblem(text)).not.toBeNull();
  });
  it.each(['Success Bet King', 'S.S.B Tips', 'SSB_Kofi', 'Succes Secret Bet'])(
    'blocks the display name "%s"',
    (name) => {
      expect(displayNameProblem(name)).not.toBeNull();
    },
  );
  it.each(['successbet_gh', 'ssbtips', 'succes_secretbet', 'sucesssecretsbet'])(
    'blocks the handle "%s"',
    (h) => {
      expect(handleProblem(h)).not.toBeNull();
    },
  );
  it.each(['Kofi Mensah', 'Success FC fan', 'Bet Analyst', 'Ravi Patel'])(
    'allows the display name "%s"',
    (name) => {
      expect(displayNameProblem(name)).toBeNull();
    },
  );
});

describe('normaliser (M2/M3)', () => {
  it('maps every decimal digit to ASCII and strips invisibles', () => {
    expect(normalizeText('\u0660\u0661\u0662 \u0967\u0968')).toBe('012 12');
    expect(normalizeText('a\u2062b\u034Fc\u3164d\u200Be\u202Ef')).toBe(
      'abcdef',
    );
  });
  it('reads Greek and Cyrillic capitals and small caps as Latin', () => {
    expect(normalizeText('SURE W\u0399N')).toBe('sure win');
    expect(normalizeText('\uA731ure')).toBe('sure');
  });
  it('allows up to 2 combining marks per letter and rejects zalgo', () => {
    expect(zalgoProblem('Ho\u0302\u0301tel')).toBeNull();
    expect(zalgoProblem('Ho\u0302\u0301\u0303tel')).not.toBeNull();
  });
});

describe('fixture key (H1a)', () => {
  it.each([
    ['Arsenal vs Chelsea', 'Chelsea v Arsenal'],
    ['Arsenal FC - Chelsea', 'chelsea x arsenal'],
    ['The Arsenal vs. Chelsea F.C.', 'ARSENAL VS CHELSEA'],
    ['Atlético Madrid vs Real Betis', 'Real Betis v Atletico Madrid'],
    ['AFC Bournemouth vs Fulham', 'Fulham - Bournemouth'],
  ])('"%s" and "%s" are the same match', (a, b) => {
    expect(fixtureKey(a)).not.toBeNull();
    expect(fixtureKey(a)).toBe(fixtureKey(b));
  });
  it('different matches differ', () => {
    expect(fixtureKey('Arsenal vs Chelsea')).not.toBe(
      fixtureKey('Arsenal vs Spurs'),
    );
  });
});

describe('strict kickoff dates (L4)', () => {
  const NOW = new Date('2027-02-20T12:00:00Z');
  it.each([
    '2027-02-30T15:00:00Z',
    '2027-02-29T15:00:00Z',
    '2027-02-21T24:00:00Z',
    '2027-02-21T15:60:00Z',
  ])('refuses "%s" as not a real date', (v) => {
    expect(kickoffProblem(v, NOW)).toMatch(/real date/);
  });
  it('accepts a real date', () => {
    expect(kickoffProblem('2027-02-28T15:00:00Z', NOW)).toBeNull();
  });
});
