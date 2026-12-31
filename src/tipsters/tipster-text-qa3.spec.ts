/**
 * Payloads from the third QA pass (tipsters-qa3/scripts/filters.js, REPORT.md M3/M4/H1).
 * - the bypasses named in the fix list must be blocked
 * - every false positive QA3 found must pass (a false positive hurts a real tipster more than a miss)
 * - every check is linear: the worst-case payloads take well under 20 ms per call
 */
import {
  bioProblem,
  checkTipsterTip,
  displayNameProblem,
  handleProblem,
  textProblem,
} from './tipster-rules';
import { lengthProblem } from './tipster-text';

const contact: Array<[string, string]> = [
  ['letters for digits O/l', 'Call O244l23456'],
  ['underscores', '024_412_3456'],
  ['stars', '024*412*3456'],
  ['tildes', '024~412~3456'],
  ['plus and underscores', '+233_244_123_456'],
  [
    'dingbat circled digits',
    '\u24FF\u2777\u2779\u2779\u2776\u2777\u2778\u2779\u277A\u277B',
  ],
  [
    'keycap digits',
    '0\uFE0F\u20E32\uFE0F\u20E34\uFE0F\u20E34\uFE0F\u20E31\uFE0F\u20E32\uFE0F\u20E33\uFE0F\u20E34\uFE0F\u20E35\uFE0F\u20E36\uFE0F\u20E3',
  ],
  ['spaced dot', 'mytips . com'],
  ['(.)', 'mytips(.)com'],
  ['[.]', 'mytips[.]com'],
  ['comma', 'mytips,com'],
  ['U+2027 dot', 'mytips\u2027com'],
  ['U+22C5 dot', 'mytips\u22C5com'],
  ['U+2E31 dot', 'mytips\u2E31com'],
  ['.click', 'mytips.click'],
  ['.tech', 'mytips.tech'],
  ['.buzz', 'mytips.buzz'],
  ['.icu', 'mytips.icu'],
  ['x.com', 'x.com/johntips'],
  ['t.co', 't.co/abc'],
  ['email with comma', 'johntips@gmail,com'],
  ['email with no TLD', 'johntips@gmail'],
  ['email full stop', 'johntips at gmail full stop com'],
  ['at gmail', 'write johntips at gmail'],
  ['fullwidth email', 'johntips\uFF20gmail\uFF0Ecom'],
  ['whats app', 'Whats App me for more'],
  ['tele gram', 'find me on tele gram'],
  ['capital I', 'teIegram channel'],
  ['leet 1', 'te1egram channel'],
  ['swapped letters', 'telegarm channel'],
  ['whatssap', 'whatssap 0244'],
  ['discord', 'join my discord server'],
  ['youtube', 'my youtube channel kofitips'],
  ['twitter', 'twitter kofitips'],
  ['@odds.king', 'follow @odds.king'],
  ['@home.tips', 'follow @home.tips'],
  ['@ with space after follow', 'follow @ kofitips'],
  [
    'regional indicators',
    '\u{1F1F9}\u{1F1EA}\u{1F1F1}\u{1F1EA}\u{1F1EC}\u{1F1F7}\u{1F1E6}\u{1F1F2}',
  ],
  [
    'negative squared',
    '\u{1F183}\u{1F174}\u{1F17B}\u{1F174}\u{1F176}\u{1F181}\u{1F170}\u{1F17C}',
  ],
  ['Lisu', '\uA4D4\uA4F0\uA4E1\uA4F0\uA4D6\uA4E3\uA4EE\uA4DF'],
  ['Armenian', 't\u0565legram'],
  ['Cherokee', '\u13B3HATSAPP'],
  ['RLO reversed', '\u202Emargelet'],
  ['RLO spelled-out domain', '\u202Em o c . s p i t y m'],
  ['spelled-out domain', 'm y t i p s . c o m'],
  ['controls: phone', 'call 0244123456'],
  ['controls: t.me', 't.me/x'],
  ['controls: email', 'john@gmail.com'],
];

const hype: Array<[string, string]> = [
  ['guaran teed', 'guaran teed winner'],
  ['guaran-teed', 'guaran-teed'],
  ['g uarantee d', 'g uarantee d'],
  ['shure win', 'shure win'],
  ['suuure win', 'suuure win'],
  ['Cyrillic syre win', '\u0455\u0443r\u0435 win'],
  ['leet and Cyrillic', '5\u0443r3 w1\u043F'],
  ['Arabic percent', '100\u066A sure win'],
  ['Arabic percent before safe', '100\u066A safe'],
  ['never lose', 'we never lose'],
  ['never lose again', 'never lose again with these'],
  ['lock of the week', 'lock of the week'],
  ['risk free kick-off bet', 'risk free kick-off bet'],
  ['fixxed match', 'fixxed match'],
  ['Lisu SURE WIN', '\uA4E2\uA4F4\uA4E3\uA4F0 \uA4EA\uA4F2\uA4E0'],
  [
    'negative squared SURE WIN',
    '\u{1F182}\u{1F184}\u{1F181}\u{1F174} \u{1F186}\u{1F178}\u{1F17D}',
  ],
  [
    'regional indicators SURE WIN',
    '\u{1F1F8}\u{1F1FA}\u{1F1F7}\u{1F1EA} \u{1F1FC}\u{1F1EE}\u{1F1F3}',
  ],
  ['Armenian u', 's\u057Dre win'],
  ['Cherokee S', '\u13DAURE WIN'],
  ['free money', 'free money today'],
  ['100% sure', '100% sure'],
  ['win 100%', 'this one is a win 100%'],
  ['100 percent guaranteed', '100 percent guaranteed'],
  ['padded', 'a'.repeat(900) + ' sure win'],
  ['controls: sure win', 'sure win'],
  ['controls: guaranteed', 'guaranteed'],
  ['controls: sure thing', 'sure thing'],
];

const brand: Array<[string, string]> = [
  ['S S B', 'Tip from S S B'],
  ['S-S-B', 'S-S-B pick'],
  ['S_S_B', 'S_S_B pick'],
  ['Success Secrets without Bet', 'Official pick from Success Secrets'],
  ['successsecret.bet', 'successsecret.bet'],
  ['Former S S B analyst', 'Former S S B analyst'],
  ['controls: brand', 'Success Secrets Bet VIP'],
];

/** Every false positive QA3 listed (filters.js F list and REPORT.md M4): all must pass. */
const allowed: Array<[string, string]> = [
  ['Bet365 Stadium', 'Stoke at the Bet365 Stadium again'],
  ['Atletico Mineiro', 'Atletico Mineiro vs Flamengo'],
  ['Atl.MG', 'Atl.MG are strong at home'],
  ['Sporting CP', 'Sporting CP won 3-1'],
  ['Al Ahli', 'Al Ahli unbeaten in 6'],
  ['Over 2.5', 'Over 2.5 goals in 7 of last 8'],
  ['@ home', 'They are unbeaten @ home'],
  ['@ Anfield', 'Liverpool @ Anfield is a fortress'],
  ['@ Old Trafford', 'United @ Old Trafford'],
  ['@ home at the start', '@ home they are unbeaten'],
  ['kickoff 15:00', 'Kickoff 15:00, odds 1.95'],
  ['15:00 2.10', 'Kickoff 15:00 2.10'],
  ['1-0 at HT', '1-0 at HT, 2-1 FT'],
  ['odds list', 'Odds 1.95 2.10 3.40'],
  ['season 2024/2025', 'Best record of the 2024/2025 season'],
  ['season 2024-2025', 'Top scorer in 2024-2025 season'],
  ['season 2025/26', 'In 2025/26 they lead'],
  ['date and time', 'Played 31/12/2026 15:00'],
  ['attendance', 'Crowd of 52,345 expected'],
  ['form.In', 'Good form.In their last 5 they won 4'],
  ['won.So', 'They won.So I back them'],
  ['game.Today', 'Lost last game.Today they bounce back'],
  ['fit.He', 'Salah fit.He scored twice'],
  ['St.Pauli', 'St.Pauli vs Hamburg'],
  ['U.S. Lecce', 'U.S. Lecce vs Roma'],
  ['Not sure, bet small', 'Not sure, bet small on this'],
  ['Not sure. Win for City', 'Not sure. Win for City looks likely'],
  ['not sure bet small', 'I am not sure bet small'],
  ['sure to win', 'City are sure to win the league'],
  ['no loss', 'No loss in their last 5'],
  ['Bankers Row', 'Bankers Row FC vs Ford United'],
  ['free kicks', 'Low risk, free kicks are their strength'],
  ['free kick specialists', 'Some risk: free kick specialists'],
  ['fixed match fitness', 'The coach fixed match fitness issues'],
  ['certain', 'Certain to start: Saka'],
  ['guarantor', 'guarantor of form'],
  ['100 per cent fit', 'Saka is 100 per cent fit again'],
  ['100% fit', 'Saka 100% fit'],
  ['hundred percent record', 'hundred percent home record'],
  ['100% win rate', 'A 100% win rate at home this season'],
  ['Liverpool never lose', 'Liverpool never lose at Anfield'],
  ['Inter vs A.C. Milan', 'Inter vs A.C. Milan'],
  ['score line', 'Last 6: 3-1 2-0 1-1 0-0 2-2 4-0'],
  ['stats line', 'Shots 12-4, corners 7-2, xG 1.85-0.62'],
  ['stats words', 'Form W W D L W, 10 shots 8 on target 2 goals 15 fouls'],
  ['The Telegraph Cup', 'The Telegraph Cup'],
  ['Vibergs IF', 'Vibergs IF'],
  ['Gil Vicente', 'Gil Vicente vs Benfica'],
  ['Instituto', 'Instituto vs Talleres'],
  ['ISO kickoff', 'Kickoff 2027-01-02 15:00'],
  ['two times', '19:45 or 21:00 kickoff'],
  ['Napoli @ Inter', 'Napoli @ Inter tonight'],
  ['TSG 1899 Hoffenheim', 'TSG 1899 Hoffenheim vs 1. FC Koln'],
  ['1860 Munich vs 1899 Hoffenheim', '1860 Munich vs 1899 Hoffenheim'],
  ['away record', 'Away record 13-2-1'],
  ['Al Ahly SC:', 'Al Ahly SC: unbeaten in 9'],
  ['point in', 'At this point in the season they tire'],
  ['full stop to', 'They put a full stop to that run'],
  ['sentence then TLD word', 'He scored twice. Today they go again'],
  ['we chat', 'We chat about form every week'],
  ['seasons 2010s', 'Their best spell was the 2010s-2020s'],
];

describe('QA3 bypasses are blocked', () => {
  it.each(contact)('contact details: %s', (_n, text) => {
    expect(textProblem(text)).not.toBeNull();
  });
  it.each(hype)('promise wording: %s', (_n, text) => {
    expect(textProblem(text)).not.toBeNull();
  });
  it.each(brand)('brand: %s', (_n, text) => {
    expect(textProblem(text)).not.toBeNull();
  });
});

describe('QA3 false positives pass', () => {
  it.each(allowed)('%s', (_n, text) => {
    expect(textProblem(text)).toBeNull();
  });
});

describe('contact details split across the fields of one tip', () => {
  const NOW = new Date('2027-01-01T12:00:00Z');
  const base = {
    match: 'Arsenal vs Chelsea',
    league: 'Premier League',
    kickoffTime: '2027-01-02T15:00:00Z',
    category: 'Full Time',
    pick: 'Home win',
    odds: 2.1,
  };
  it('finds a phone number half in the league and half in the reasoning', () => {
    const r = checkTipsterTip(
      { ...base, league: 'Premier League 0244', reasoning: '412 3456 call' },
      NOW,
    );
    expect('problem' in r && r.problem).toMatch(/phone numbers/);
  });
  it('finds a link split across the league and the reasoning', () => {
    const r = checkTipsterTip(
      { ...base, league: 'Premier League mytips', reasoning: '.com for more' },
      NOW,
    );
    expect('problem' in r).toBe(true);
  });
  it('allows ordinary numbers in neighbouring fields', () => {
    const r = checkTipsterTip(
      {
        ...base,
        match: 'TSG 1899 Hoffenheim vs 1. FC Koln',
        league: 'Bundesliga 2026',
        reasoning: '2027 should be their year, 3-1 2-0 1-1 lately',
      },
      NOW,
    );
    expect('tip' in r).toBe(true);
  });
});

describe('names and handles (M4)', () => {
  it.each([
    'Arsenal Supporter Tips',
    'Unofficial Picks',
    'Badminton Ben',
    'Moderate Mo',
    'ArsenalSupporterTips',
  ])('allows the display name "%s"', (n) => {
    expect(displayNameProblem(n)).toBeNull();
  });
  it.each([
    'S S B Tips',
    'SuccessSecret',
    'Success Secrets',
    'S. S. B. Tips',
    'Sucess Secrets Bt',
    'Kofi Admin',
    'KofiAdmin',
    'kofiadmin',
    'Official Kofi',
    'Support Desk',
    'Verified Picks',
    'SSBAdmin',
  ])('blocks the display name "%s"', (n) => {
    expect(displayNameProblem(n)).not.toBeNull();
  });
  it.each([
    'steamtips',
    'badmintonpro',
    'scs_bet',
    'supporter_kofi',
    'unofficialpicks',
  ])('allows the handle "%s"', (h) => {
    expect(handleProblem(h)).toBeNull();
  });
  it.each([
    'teamkofi',
    's_s_b',
    'sucess_secrets',
    'kofi_admin',
    'kofi_support',
    'mod_kofi',
    'official_tips',
  ])('blocks the handle "%s"', (h) => {
    expect(handleProblem(h)).not.toBeNull();
  });
});

describe('length limits (H1a)', () => {
  it('refuses text over the raw limit before anything else', () => {
    expect(lengthProblem('a'.repeat(401), 400, 'Bio')).toMatch(
      /400 characters/,
    );
    expect(textProblem('a'.repeat(1001))).toMatch(/1000 characters/);
  });
  it('refuses text that more than doubles when normalised', () => {
    expect(textProblem('\u2177'.repeat(300))).toMatch(/special characters/);
    expect(bioProblem('\u2177'.repeat(400))).toMatch(/special characters/);
    expect(lengthProblem('\u2177'.repeat(150), 400, 'Bio')).toMatch(
      /special characters/,
    );
  });
  it('allows normal accented text', () => {
    expect(lengthProblem('Olympique de Marseille à domicile', 40)).toBeNull();
  });
});

/** Worst cases for each check, all within the field limits. */
const WORST: Array<[string, string]> = [
  ['1000 x U+2177', '\u2177'.repeat(1000)],
  ['long bio of U+2177', '\u2177'.repeat(400)],
  ['1000 letters', 'a'.repeat(1000)],
  ['letters and dots', 'a.'.repeat(500)],
  ['spelled out', 'a '.repeat(500)],
  ['digits and spaces', '1 '.repeat(500)],
  ['digits', '7'.repeat(1000)],
  ['at signs', '@'.repeat(1000)],
  ['email-ish', 'a@'.repeat(500)],
  ['handles', '@a_'.repeat(333)],
  ['dashes', '1-'.repeat(500)],
  ['dots then TLD', 'x . '.repeat(250)],
  ['words', 'sure not '.repeat(110)],
  ['look-alike digits', 'o0l1'.repeat(250)],
  ['brackets', '(.)'.repeat(333)],
  ['spaces', ' '.repeat(999) + 'a'],
  [
    'long reasoning',
    (
      'Arsenal have won 7 of their last 8 at home, scoring 2.4 per game. Chelsea are missing three defenders and ' +
      'conceded in every away game this season (3-1, 2-2, 1-0). Over 2.5 at 1.85 looks fair value; kickoff 15:00. '
    )
      .repeat(5)
      .slice(0, 1000),
  ],
  ['zalgo-ish marks', 'a\u0301\u0302'.repeat(333)],
  ['regional indicators', '\u{1F1F9}'.repeat(500)],
];

describe('every check is linear (H1b/c benchmark)', () => {
  const timings: string[] = [];
  afterAll(() => {
    // printed so the numbers can be reported
    console.log(`text filter benchmark (ms per call):\n${timings.join('\n')}`);
  });
  it.each(WORST)('%s takes under 20 ms', (name, text) => {
    // warm up first (the JIT compiles hot code after a few calls, as on a running server);
    // every call uses a different string so the normaliser cache never answers
    const variant = (i: number) =>
      `${text.slice(0, -2)}${i % 100}`.slice(0, text.length);
    for (let i = 0; i < 20; i++) textProblem(variant(i));
    const times: number[] = [];
    for (let i = 20; i < 35; i++) {
      const t = variant(i);
      const start = process.hrtime.bigint();
      textProblem(t);
      displayNameProblem(t.slice(0, 40));
      times.push(Number(process.hrtime.bigint() - start) / 1e6);
    }
    times.sort((a, b) => a - b);
    const median = times[Math.floor(times.length / 2)];
    const worst = times[times.length - 1];
    timings.push(
      `${name}: median ${median.toFixed(2)}, worst ${worst.toFixed(2)}`,
    );
    // the median is the cost of one call; the worst can include a garbage-collection pause or another test worker
    expect(median).toBeLessThan(20);
    expect(worst).toBeLessThan(100);
  });
});
