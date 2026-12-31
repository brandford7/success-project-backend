import {
  bannedPhrase,
  checkTipsterEdit,
  checkTipsterTip,
  contactProblem,
  hasZone,
  cleanLeagues,
  displayNameProblem,
  handleProblem,
  isLocked,
  kickoffProblem,
  leaguesProblem,
  lockTime,
  oddsProblem,
  tipsterMarket,
  utcDayStart,
} from './tipster-rules';

const NOW = new Date('2027-03-10T12:00:00Z');
const inMin = (m: number) => new Date(NOW.getTime() + m * 60_000).toISOString();

const base = {
  match: 'Arsenal vs Chelsea',
  league: 'Premier League',
  kickoffTime: inMin(120),
  category: 'Full Time',
  pick: 'Home win',
  odds: 1.85,
  reasoning: 'Arsenal unbeaten at home in eight.',
};

describe('banned wording', () => {
  it.each([
    'Sure win today',
    'SURE ODDS inside',
    'This is guaranteed',
    'I guarantee it',
    '100% safe',
    '100 % banker',
    'fixed match from source',
    'Fixed matches available',
    'no loss pick',
    'Risk free bet',
    'risk-free',
    'sure_win', // handle style
  ])('rejects "%s"', (text) => {
    expect(bannedPhrase(text)).not.toBeNull();
  });

  it.each([
    'Arsenal to win at home',
    'Strong home form, 100 goals this season',
    'Guarantor Park Rangers', // not "guarantee"
  ])('allows "%s"', (text) => {
    expect(bannedPhrase(text)).toBeNull();
  });

  it('checks every text given and names the phrase', () => {
    expect(bannedPhrase('fine', null, undefined, 'a NO LOSS pick')).toBe(
      'no loss',
    );
  });
});

describe('handle', () => {
  it('accepts lowercase slugs of 3-24 chars', () => {
    expect(handleProblem('kofi_tips')).toBeNull();
    expect(handleProblem('a-12')).toBeNull();
    expect(handleProblem('x'.repeat(24))).toBeNull();
  });
  it.each([
    'ab',
    'x'.repeat(25),
    'Kofi',
    'kofi tips',
    'kofi.tips',
    'ko@fi',
    '',
  ])('rejects %p', (h) => expect(handleProblem(h)).toMatch(/3 to 24/));
  it.each([
    'admin',
    'vip',
    'tips',
    'api',
    'support',
    'success',
    'apply',
    'success-secrets-bet',
  ])('blocks reserved %p', (h) => expect(handleProblem(h)).toMatch(/reserved/));
});

describe('profile fields', () => {
  it('display name 2-40', () => {
    expect(displayNameProblem('K')).not.toBeNull();
    expect(displayNameProblem('Ko')).toBeNull();
    expect(displayNameProblem('x'.repeat(41))).not.toBeNull();
  });
  it('leagues are trimmed, de-duplicated and capped', () => {
    expect(
      cleanLeagues([' Premier  League ', 'premier league', '', 'La Liga', 3]),
    ).toEqual(['Premier League', 'La Liga']);
    expect(
      leaguesProblem(Array.from({ length: 11 }, (_, i) => `L${i}`)),
    ).toMatch(/at most 10/);
    expect(leaguesProblem(['x'.repeat(41)])).toMatch(/40/);
  });
});

describe('lock window', () => {
  it('locks at 5 minutes before kickoff and stays locked', () => {
    expect(isLocked(inMin(6), NOW)).toBe(false);
    expect(isLocked(inMin(5), NOW)).toBe(true);
    expect(isLocked(inMin(1), NOW)).toBe(true);
    expect(isLocked(inMin(-90), NOW)).toBe(true);
  });
  it('lock time is kickoff minus 5 minutes', () => {
    expect(lockTime('2027-03-10T15:00:00Z').toISOString()).toBe(
      '2027-03-10T14:55:00.000Z',
    );
  });
  it('kickoff must be 5+ minutes away and at most 14 days ahead', () => {
    expect(kickoffProblem(inMin(5), NOW)).toMatch(/5 minutes/);
    expect(kickoffProblem(inMin(10), NOW)).toBeNull();
    expect(kickoffProblem(inMin(14 * 24 * 60), NOW)).toBeNull();
    expect(kickoffProblem(inMin(14 * 24 * 60 + 5), NOW)).toMatch(/14 days/);
    expect(kickoffProblem('not a date', NOW)).toMatch(/valid|time zone/);
  });
});

describe('odds and markets', () => {
  it('odds 1.10 to 10.00 for tipsters, 2 decimals', () => {
    expect(oddsProblem(1.1)).toBeNull();
    expect(oddsProblem(10)).toBeNull();
    expect(oddsProblem(1.09)).toMatch(/between/);
    expect(oddsProblem(10.01)).toMatch(/between 1.10 and 10.00/);
    expect(oddsProblem(20)).toMatch(/between/);
    expect(oddsProblem(1.555)).toMatch(/2 decimal/);
    expect(oddsProblem('abc')).toMatch(/number/);
  });
  it('accepts the seven stage-1 picks (and their aliases), canonicalised', () => {
    expect(tipsterMarket('Full Time', 'Home win')).toEqual({
      category: 'Full Time',
      pick: 'Home win',
    });
    expect(tipsterMarket('Full Time', 'Draw')).toEqual({
      category: 'Full Time',
      pick: 'Draw',
    });
    expect(tipsterMarket('Full Time', 'Away win')).toEqual({
      category: 'Full Time',
      pick: 'Away win',
    });
    expect(tipsterMarket('Full Time Goals', 'Over 2.5')).toEqual({
      category: 'Full Time Goals',
      pick: 'Over 2.5',
    });
    expect(tipsterMarket('Full Time Goals', 'Under 2.5')).toEqual({
      category: 'Full Time Goals',
      pick: 'Under 2.5',
    });
    expect(tipsterMarket('BTTS', 'Both teams to score: Yes')).toEqual({
      category: 'BTTS',
      pick: 'Both teams to score: Yes',
    });
    expect(tipsterMarket('BTTS', 'Both teams to score: No')).toEqual({
      category: 'BTTS',
      pick: 'Both teams to score: No',
    });
    expect(tipsterMarket('1X2', '1')).toEqual({
      category: 'Full Time',
      pick: 'Home win',
    });
  });
  it('rejects markets outside the stage-1 list', () => {
    expect(tipsterMarket('Correct Score', '2-1')).toHaveProperty('problem');
    expect(tipsterMarket('Full Time Goals', 'Over 3.5')).toHaveProperty(
      'problem',
    );
    expect(tipsterMarket('FT Double Chance', 'Home or draw')).toHaveProperty(
      'problem',
    );
    expect(tipsterMarket('Full Time', '')).toHaveProperty('problem');
  });
});

describe('checkTipsterTip', () => {
  it('cleans a valid tip', () => {
    const r = checkTipsterTip(
      { ...base, match: '  Arsenal   vs  Chelsea ' },
      NOW,
    );
    expect(r).toEqual({
      tip: expect.objectContaining({
        match: 'Arsenal vs Chelsea',
        category: 'Full Time',
        pick: 'Home win',
        odds: 1.85,
        kickoffTime: new Date(base.kickoffTime),
      }),
    });
  });
  it('empty reasoning becomes null', () => {
    const r = checkTipsterTip({ ...base, reasoning: '   ' }, NOW);
    expect('tip' in r && r.tip.reasoning).toBeNull();
  });
  it.each([
    [{ match: 'Arsenal' }, /Home vs Away/],
    [{ match: 'Arsenal vs arsenal' }, /different/],
    [{ league: ' ' }, /League/],
    [{ kickoffTime: inMin(5) }, /5 minutes from now/],
    [{ kickoffTime: inMin(3) }, /5-minute mark/],
    [{ kickoffTime: '2027-03-10T17:01:00Z' }, /5-minute mark/],
    [{ kickoffTime: '2027-03-10T17:05:30Z' }, /5-minute mark/],
    [{ kickoffTime: '2027-03-10T22:32:00+05:30' }, /5-minute mark/],
    [{ odds: 25 }, /between/],
    [{ pick: 'Over 1.5', category: 'Full Time Goals' }, /Tipsters can post/],
    [{ reasoning: 'x'.repeat(1001) }, /1000/],
    [{ reasoning: 'This one is a sure win' }, /sure win/],
    [{ match: 'Fixed Match FC vs Chelsea' }, /fixed match/],
  ])('rejects %p', (over, msg) => {
    const r = checkTipsterTip({ ...base, ...over }, NOW);
    expect('problem' in r && r.problem).toMatch(msg);
  });
});

it('utcDayStart is 00:00 UTC of the same UTC day', () => {
  expect(utcDayStart(new Date('2027-03-10T23:59:00Z')).toISOString()).toBe(
    '2027-03-10T00:00:00.000Z',
  );
});

describe('banned wording: disguised (L1)', () => {
  it.each([
    'sure\u200Bwin', // zero-width space
    'su\u200Dre w\uFEFFin',
    'ѕurе win', // Cyrillic look-alikes
    'guаrаnteed', // Cyrillic а
    '5ur3 w1n', // leetspeak
    'gu4r4nt33d',
    'r1sk fr33',
    's.u.r.e w.i.n',
    's u r e   w i n',
    'g-u-a-r-a-n-t-e-e-d',
    'sure.win',
    'Ｓｕｒｅ Ｗｉｎ', // full-width (NFKC)
    'sure bet of the week',
    'my BANKER today',
    'Lock of the day',
    "can't lose",
    'cant lose',
    'you cannot lose',
    'zero risk',
    'certain win',
    'one hundred percent sure',
    '100 pct safe',
    'fixed game',
    'fixed games weekly',
    'guarantees',
    'guaranty',
    '100% win',
  ])('rejects "%s"', (text) => {
    expect(bannedPhrase(text)).not.toBeNull();
  });

  it.each([
    'Make sure wingers track back', // "sure win" only as whole words
    'Leisure winners',
    'Club Guaraní (Paraguay)',
    'Over 2.5 goals at 1.85',
    'Both teams scored 3-1 2-0 1-1 4-2 in the last four',
    'Arsenal 1 0 Chelsea last time',
    'A.C. Milan vs Inter',
    // 100% is only a promise next to win, sure, safe, guaranteed, certain or lock words (round 3)
    '100%',
    'one hundred percent',
    'Saka 100% fit',
  ])('allows "%s"', (text) => {
    expect(bannedPhrase(text)).toBeNull();
  });
});

describe('contact details (M2)', () => {
  it.each([
    'see https://example.org',
    'www.mytips.com',
    'mytips.com for more',
    'mytips[dot]net',
    'join t.me/kofitips',
    'Telegram: kofitips',
    'WhatsApp me',
    'wa.me/233241234567',
    'follow @kofi_tips',
    'kofi@example.com',
    'call +233 24 123 4567',
    'call 024-123-4567',
    '0241234567',
  ])('refuses "%s"', (text) => {
    expect(contactProblem(text)).not.toBeNull();
  });

  it.each([
    'Arsenal vs Chelsea',
    'Odds 1.85, 2.10 and 3.40 across books',
    'Scores 3-1 2-0 1-1 4-2 in a row',
    'Dreams F.C. vs Medeama S.C.',
    '1. FC Köln vs Mainz',
    'Kickoff 20:45, they won 4 of 6',
    'Arsenal @ home',
  ])('allows "%s"', (text) => {
    expect(contactProblem(text)).toBeNull();
  });

  it('is checked on match, league and reasoning of a tip', () => {
    expect(
      checkTipsterTip({ ...base, reasoning: 'More on t.me/abc' }, NOW),
    ).toEqual({ problem: expect.stringMatching(/contact/) });
    expect(checkTipsterTip({ ...base, league: 'www.league.com' }, NOW)).toEqual(
      { problem: expect.stringMatching(/contact/) },
    );
  });
});

describe('brand, staff and reserved names (M2, M3, L2)', () => {
  it.each([
    'Success Secrets Bet',
    'success secret bet tips',
    'SuccessSecretBet',
    '5ucce55 5ecret5 bet',
    'SSB Official',
    'Kofi (Admin)',
    'Site Moderator',
    'Official Tips',
    'SSB tips',
    'Support Desk',
    'Verified Kofi',
  ])('display name "%s" refused', (name) => {
    expect(displayNameProblem(name)).not.toBeNull();
  });

  it.each(['Kofi Mensah', 'Amara O.', 'Team Kofi', 'Rāvi K'])(
    'display name "%s" allowed',
    (name) => {
      expect(displayNameProblem(name)).toBeNull();
    },
  );

  it('display name needs 2 visible letters or digits', () => {
    expect(displayNameProblem('\u200B\u200B\u200B')).toMatch(
      /2 letters|characters/,
    );
    expect(displayNameProblem('..')).toMatch(/2 letters/);
    expect(displayNameProblem('K\u200B.')).toMatch(/2 letters/);
    expect(displayNameProblem('Jo')).toBeNull();
  });

  it.each([
    'kofi_admin',
    'the-moderator',
    'official-kofi',
    'support24',
    'ssb_kofi',
    'ssbtips',
    'staff-picks',
    'teamkofi',
    'successsecrets_fan',
    'helpdesk',
    'verified_tips',
    'kofi_mod',
    'mod-kofi',
    'adm1n_kofi', // leetspeak
  ])('handle "%s" reserved', (h) => {
    expect(handleProblem(h)).toMatch(/reserved/);
  });

  it.each(['kofi_tips', 'modest_picks', 'amara-o', 'modric_fan'])(
    'handle "%s" allowed',
    (h) => {
      expect(handleProblem(h)).toBeNull();
    },
  );

  it('handle needs 3 letters or digits', () => {
    expect(handleProblem('___')).toMatch(/3 letters/);
    expect(handleProblem('a-1')).toMatch(/3 letters/);
    expect(handleProblem('-_-_-')).toMatch(/3 letters/);
  });
});

describe('kickoff needs a time zone (L6)', () => {
  it.each([
    '2027-03-10',
    '2027-03-10T14:00',
    '2027-03-10T14:00:00',
    '2027-03-10 14:00Z',
  ])('refuses "%s"', (v) => {
    expect(hasZone(v)).toBe(false);
    expect(kickoffProblem(v, NOW)).toMatch(/time zone/);
  });
  it.each([
    '2027-03-10T14:00:00Z',
    '2027-03-10T14:00:00.000Z',
    '2027-03-10T14:00+01:00',
    '2027-03-10T14:00:00-0500',
  ])('accepts "%s"', (v) => {
    expect(hasZone(v)).toBe(true);
    expect(kickoffProblem(v, NOW)).toBeNull();
  });
});

describe('editing a posted tip (H1)', () => {
  const current = {
    category: 'Full Time',
    pick: 'Home win',
    odds: 1.85,
    reasoning: 'Old reason',
  };
  it('changes only the reasoning, and reports the change', () => {
    const r = checkTipsterEdit(current, { reasoning: 'New reason' });
    expect(r).toEqual({
      next: { reasoning: 'New reason' },
      changes: { reasoning: { from: 'Old reason', to: 'New reason' } },
    });
  });
  it('refuses any change of pick or odds (H1b: fixed once posted)', () => {
    expect(checkTipsterEdit(current, { pick: 'Draw' })).toEqual({
      problem: expect.stringMatching(/pick cannot change/),
    });
    expect(checkTipsterEdit(current, { pick: 'Over 2.5' })).toEqual({
      problem: expect.stringMatching(/pick cannot change/),
    });
    expect(checkTipsterEdit(current, { odds: 3.2 })).toEqual({
      problem: expect.stringMatching(/odds cannot change/),
    });
    expect(checkTipsterEdit(current, { pick: 'Away win', odds: 2.1 })).toEqual({
      problem: expect.stringMatching(/pick and odds/),
    });
  });
  it('accepts pick and odds sent back unchanged', () => {
    expect(
      checkTipsterEdit(current, {
        pick: 'Home win',
        odds: 1.85,
        reasoning: 'x y z',
      }),
    ).toMatchObject({ next: { reasoning: 'x y z' } });
  });
  it('refuses banned, contact, brand or zalgo wording in the reasoning', () => {
    expect(checkTipsterEdit(current, { reasoning: 'sure win' })).toEqual({
      problem: expect.stringMatching(/sure win/),
    });
    expect(checkTipsterEdit(current, { reasoning: 'wa.me/1' })).toEqual({
      problem: expect.stringMatching(/contact/),
    });
    expect(
      checkTipsterEdit(current, {
        reasoning: 'Official Success Secrets Bet VIP pick',
      }),
    ).toEqual({ problem: expect.any(String) });
  });
  it('no change -> no changes', () => {
    expect(checkTipsterEdit(current, { odds: 1.85 })).toMatchObject({
      changes: {},
    });
  });
});

describe('kickoff on a 5-minute mark (QA4 M1)', () => {
  it.each([
    '2027-03-10T17:00:00Z',
    '2027-03-10T17:05:00Z',
    '2027-03-10T22:30:00+05:30',
    '2027-03-10T22:45:00+05:45',
  ])('%s is fine', (k) => expect(kickoffProblem(k, NOW)).toBeNull());
  it.each([
    '2027-03-10T17:01:00Z',
    '2027-03-10T17:02:00Z',
    '2027-03-10T17:00:01Z',
  ])('%s is refused', (k) =>
    expect(kickoffProblem(k, NOW)).toMatch(/5-minute mark/),
  );
});
