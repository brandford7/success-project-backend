import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { canonicalPick, canonicalCatalogue, matchProblem } from './markets';
import { CreateTipDto } from './dto/create-tip.dto';

describe('canonical market model', () => {
  it.each([
    ['1', undefined, 'Home win', 'Full Time'],
    ['home', null, 'Home win', 'Full Time'],
    ['Home Win', '1X2', 'Home win', 'Full Time'],
    ['X', 'Full Time', 'Draw', 'Full Time'],
    ['2', 'Match result', 'Away win', 'Full Time'],
    ['1', '1st Half', 'Home win', '1st Half'],
    ['ht 1x', undefined, 'Home or draw', '1st Half Double Chance'],
    ['x2', 'Double chance', 'Draw or away', 'FT Double Chance'],
    ['12', undefined, 'Home or away', 'FT Double Chance'],
    ['O2.5', undefined, 'Over 2.5', 'Full Time Goals'],
    ['Over 2.5 goals', 'Full Time Goals', 'Over 2.5', 'Full Time Goals'],
    ['Over 2.5 Goals', 'Over/Under', 'Over 2.5', 'Full Time Goals'],
    ['under 1.5', '1st Half Goals', 'Under 1.5', '1st Half Goals'],
    ['1st half over 0.5', undefined, 'Over 0.5', '1st Half Goals'],
    ['home over 1.5', undefined, 'Over 1.5', 'Home Team Goals'],
    ['BTTS', 'BTTS', 'Both teams to score: Yes', 'BTTS'],
    ['Both teams to score', undefined, 'Both teams to score: Yes', 'BTTS'],
    ['NG', undefined, 'Both teams to score: No', 'BTTS'],
    ['yes', 'BTTS', 'Both teams to score: Yes', 'BTTS'],
    ['DNB 1', 'DNB', 'Home (draw no bet)', 'DNB'],
    ['1/1', 'HT/FT', 'Home / Home', 'HT/FT'],
    ['x/2', undefined, 'Draw / Away', 'HT/FT'],
    ['correct score 2-1', undefined, '2-1', 'Correct Score'],
  ])('%s (%s) -> %s / %s', (pick, cat, label, category) => {
    const c = canonicalPick(pick, cat);
    expect(c).toMatchObject({ pick: label, category, recognised: true });
  });

  it('is idempotent: every catalogue label maps to itself', () => {
    for (const { name, category } of canonicalCatalogue()) {
      expect(canonicalPick(name, category)).toMatchObject({
        pick: name,
        category,
      });
    }
  });

  it('keeps unknown picks exactly as typed (nothing is lost)', () => {
    expect(canonicalPick('Asian handicap -1', 'AH')).toMatchObject({
      pick: 'Asian handicap -1',
      category: 'AH',
      recognised: false,
    });
  });
});

describe('match validation (H4)', () => {
  it.each([
    [' vs QP B8', 'Match must be "Home vs Away" with both teams named'],
    ['QP A5 vs QP A5', 'Home and away teams must be different'],
    ['QP Solo', 'Match must be "Home vs Away" with both teams named'],
  ])('%p is rejected', (match, msg) => {
    expect(matchProblem(match)).toBe(msg);
    const dto = plainToInstance(CreateTipDto, {
      match,
      league: 'Premier League',
      pick: '1',
      category: 'Full Time',
      odds: 1.8,
      kickoffTime: '2030-01-01T15:00:00Z',
    });
    expect(
      validateSync(dto).flatMap((e) => Object.values(e.constraints ?? {})),
    ).toContain(msg);
  });
  it('accepts v / vs / x / - separators with two different teams', () => {
    for (const m of ['A v B', 'A vs B', 'A x B', 'A - B'])
      expect(matchProblem(m)).toBeNull();
  });
});
