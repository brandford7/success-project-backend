import {
  bannedPhrase,
  checkTipsterTip,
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
    expect(handleProblem('a-1')).toBeNull();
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
    expect(kickoffProblem(inMin(4), NOW)).toMatch(/5 minutes/);
    expect(kickoffProblem(inMin(6), NOW)).toBeNull();
    expect(kickoffProblem(inMin(14 * 24 * 60), NOW)).toBeNull();
    expect(kickoffProblem(inMin(14 * 24 * 60 + 1), NOW)).toMatch(/14 days/);
    expect(kickoffProblem('not a date', NOW)).toMatch(/valid/);
  });
});

describe('odds and markets', () => {
  it('odds 1.10 to 20.00, 2 decimals', () => {
    expect(oddsProblem(1.1)).toBeNull();
    expect(oddsProblem(20)).toBeNull();
    expect(oddsProblem(1.09)).toMatch(/between/);
    expect(oddsProblem(20.01)).toMatch(/between/);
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
    [{ kickoffTime: inMin(3) }, /5 minutes/],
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
