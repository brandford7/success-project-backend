import { parseQuickLine, similarity, type Vocabulary } from './quick-parse';
import { suggestStatus } from './settle-suggest';

// Friday 25 Dec 2026, 10:00 UTC
const now = new Date('2026-12-25T10:00:00Z');
const vocab: Vocabulary = {
  teams: [
    { name: 'Arsenal', uses: 12, league: 'Premier League' },
    { name: 'Chelsea', uses: 10, league: 'Premier League' },
    { name: 'Liverpool', uses: 9, league: 'Premier League' },
    { name: 'Everton', uses: 9, league: 'Premier League' },
    { name: 'Hearts of Oak', uses: 8, league: 'Ghana Premier League' },
    { name: 'Asante Kotoko', uses: 9, league: 'Ghana Premier League' },
    { name: 'QP Quickone', uses: 1, league: 'Premier League' },
    { name: 'QP Quickx', uses: 1, league: 'Premier League' },
  ],
  leagues: [
    { name: 'Premier League', country: null, uses: 30 },
    { name: 'Ghana Premier League', country: 'Ghana', uses: 20 },
    { name: 'Serie A', country: 'Italy', uses: 5 },
  ],
  picks: [],
};
const parse = (line: string, extra = {}) =>
  parseQuickLine(line, vocab, { now, ...extra });

describe('quick-post parser: separators and odds-before-time (H1)', () => {
  const expected = {
    match: 'Arsenal vs Chelsea',
    pick: 'Home win',
    category: 'Full Time',
    odds: 1.85,
    kickoffTime: '2026-12-26T15:00:00.000Z',
  };
  it.each([
    ['comma', 'Arsenal v Chelsea, home win, 1.85, Sat 15:00'],
    ['spaced dash', 'Arsenal v Chelsea - home win - 1.85 - Sat 15:00'],
    ['pipe', 'Arsenal v Chelsea | home win | 1.85 | Sat 15:00'],
    ['semicolon', 'Arsenal v Chelsea; home win; 1.85; Sat 15:00'],
    ['@odds anywhere', 'Arsenal vs Chelsea, home win, Sat 15:00 @1.85'],
    ['mixed field', 'Arsenal x Chelsea, home win Sat 15:00, @1.85'],
    ['dash teams', 'Arsenal - Chelsea - 1 - 1.85 - Sat 3pm'],
  ])('%s', (_name, line) => {
    const d = parse(line);
    expect(d.tip).toMatchObject(expected);
    expect(d.errors).toEqual([]);
  });

  it('QA repro: "Liverpool - Everton - away win - 2.10 - 27 Dec 17:30" keeps odds 2.10 and kickoff 17:30', () => {
    const d = parse('Liverpool - Everton - away win - 2.10 - 27 Dec 17:30');
    expect(d.tip).toMatchObject({
      match: 'Liverpool vs Everton',
      pick: 'Away win',
      odds: 2.1,
      kickoffTime: '2026-12-27T17:30:00.000Z',
    });
    expect(d.ok).toBe(true);
  });

  it('"15.30" alone is odds; after a date word it is a time', () => {
    expect(
      parse('Arsenal v Chelsea, home win, 15.30, Sat 15:00').tip.odds,
    ).toBe(15.3);
    const d = parse('Arsenal v Chelsea, home win, @1.85, Sat 15.30');
    expect(d.tip.kickoffTime).toBe('2026-12-26T15:30:00.000Z');
  });

  it('out-of-range odds and impossible times get precise errors', () => {
    expect(
      parse('Arsenal v Chelsea, home win, 150, Sat 15:00').errors,
    ).toContain('Odds 150 out of range (1.01-100)');
    expect(
      parse('Arsenal v Chelsea, home win, 1.85, Sat 25:00').errors,
    ).toContain('Invalid time "25:00"');
  });
});

describe('quick-post parser: names are never silently replaced (H2)', () => {
  it('exact (case/accent insensitive) names use our spelling and stay ok', () => {
    const d = parse('ARSENAL v chelsea fc, home win, 1.85, Sat 15:00');
    expect(d.tip.match).toBe('Arsenal vs Chelsea');
    expect(d.ok).toBe(true);
    expect(d.needsReview).toBe(false);
  });

  it('QA repro: "QP Quickthree" stays as typed, with a suggestion, and needs review', () => {
    const d = parse(
      'QP Quickthree vs QP Quickfour, over 2.5, @12.50, tomorrow 3pm, VIP',
    );
    expect(d.tip.homeTeam).toBe('QP Quickthree');
    expect(d.tip.awayTeam).toBe('QP Quickfour');
    expect(d.needsReview).toBe(true);
    expect(d.ok).toBe(false);
    expect(d.suggestions[0]).toMatchObject({
      field: 'homeTeam',
      value: 'QP Quickone',
    });
    expect(d.warnings.join(' ')).toContain('did you mean "QP Quickone"?');
    expect(d.tip.isVip).toBe(true);
  });

  it('a genuinely new team reads "New team" and the admin can confirm (acceptNewNames)', () => {
    const d = parse('Zorro United vs Arsenal, draw, 3.4, Sat 15:00');
    expect(d.warnings).toContain('New team "Zorro United"');
    expect(d.ok).toBe(false);
    expect(
      parse('Zorro United vs Arsenal, draw, 3.4, Sat 15:00', {
        acceptNewNames: true,
      }).ok,
    ).toBe(true);
  });

  it('home and away must be two different teams (H4)', () => {
    expect(
      parse('Arsenal v Arsenal, home win, 1.85, Sat 15:00').errors,
    ).toContain('Home and away teams must be different');
    expect(parse('Arsenal, home win, 1.85, Sat 15:00').errors.join()).toContain(
      'Could not find two teams',
    );
  });
});

describe('quick-post parser: dates and picks', () => {
  it('M3: a recent past date is "in the past", not next year', () => {
    const d = parse('Arsenal v Chelsea, home win, 1.85, 24 Dec 15:00');
    expect(d.tip.kickoffTime).toBe('2026-12-24T15:00:00.000Z');
    expect(d.errors).toContain('Kickoff is in the past');
  });
  it('a long-past day-month rolls to next year with a warning', () => {
    const d = parse('Arsenal v Chelsea, home win, 1.85, 3 Jan 15:00');
    expect(d.tip.kickoffTime).toBe('2027-01-03T15:00:00.000Z');
    expect(d.warnings.join(' ')).toContain('Assumed 2027');
  });
  it('canonical picks from aliases, incl. correct score keeping its value (M9)', () => {
    expect(parse('Arsenal v Chelsea, gg, 1.7, Sat 15:00').tip).toMatchObject({
      pick: 'Both teams to score: Yes',
      category: 'BTTS',
    });
    expect(parse('Arsenal v Chelsea, o2.5, 1.9, Sat 15:00').tip).toMatchObject({
      pick: 'Over 2.5',
      category: 'Full Time Goals',
    });
    expect(
      parse('Arsenal v Chelsea, correct score 2-1, 8.5, Sat 15:00').tip,
    ).toMatchObject({ pick: '2-1', category: 'Correct Score' });
    expect(
      parse('Arsenal v Chelsea, Arsenal win, 1.85, Sat 15:00').tip.pick,
    ).toBe('Home win');
  });
  it('similarity is accent/case/suffix insensitive', () => {
    expect(similarity('Atlético Madrid FC', 'atletico madrid')).toBe(1);
  });
});

describe('suggested settlement status works on every canonical alias (H5)', () => {
  it.each([
    ['1', 'Full Time', 2, 1, 'won'],
    ['Home Win', '1X2', 2, 1, 'won'],
    ['Draw', 'Full Time', 2, 1, 'lost'],
    ['1X', 'Double chance', 1, 1, 'won'],
    ['DNB 2', 'DNB', 1, 1, 'void'],
    ['Over 2.5 goals', 'Full Time Goals', 2, 1, 'won'],
    ['Over 2.5 Goals', 'Over/Under', 1, 1, 'lost'],
    ['Under 2.5', 'Full Time Goals', 2, 1, 'lost'],
    ['Both teams to score', 'BTTS', 2, 0, 'lost'],
    ['GG', '', 1, 1, 'won'],
    ['BTTS No', 'BTTS', 2, 0, 'won'],
    ['Over 0.5', 'Home Team Goals', 0, 3, 'lost'],
    ['2-1', 'Correct Score', 2, 1, 'won'],
  ])('%s (%s) at %i-%i -> %s', (pick, cat, h, a, expected) => {
    expect(suggestStatus(pick, cat, h, a)).toBe(expected);
  });
  it('cannot judge half-time markets or free text', () => {
    expect(suggestStatus('Over 1.5', '1st Half Goals', 3, 0)).toBeNull();
    expect(suggestStatus('Home / Home', 'HT/FT', 3, 0)).toBeNull();
    expect(suggestStatus('Corners over 9.5', 'General', 3, 0)).toBeNull();
  });
});
