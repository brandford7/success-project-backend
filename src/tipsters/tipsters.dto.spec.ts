import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { TipsterTipDto, UpdateTipsterTipDto } from './tipsters.dto';

const tip = (kickoffTime: string, odds = 1.85) => ({
  match: 'Arsenal vs Chelsea',
  league: 'Premier League',
  kickoffTime,
  category: 'Full Time',
  pick: 'Home win',
  odds,
});

const errors = (cls: new () => object, body: object) =>
  validateSync(plainToInstance(cls, body)).flatMap((e) =>
    Object.values(e.constraints ?? {}),
  );

describe('tipster DTOs', () => {
  it.each(['2027-03-10', '2027-03-10T14:00', '2027-03-10T14:00:00'])(
    'kickoff "%s" without a time zone is refused (L6)',
    (k) => {
      expect(errors(TipsterTipDto, tip(k)).join(' ')).toMatch(/time zone/);
      expect(errors(UpdateTipsterTipDto, { kickoffTime: k }).join(' ')).toMatch(
        /time zone/,
      );
    },
  );

  it.each(['2027-03-10T14:00:00Z', '2027-03-10T14:00:00.000+01:00'])(
    'kickoff "%s" with a zone is accepted',
    (k) => {
      expect(errors(TipsterTipDto, tip(k))).toEqual([]);
    },
  );

  it('odds above 10.00 are refused', () => {
    expect(
      errors(TipsterTipDto, tip('2027-03-10T14:00:00Z', 10.5)).join(' '),
    ).toMatch(/10.00/);
    expect(errors(UpdateTipsterTipDto, { odds: 10.01 }).join(' ')).toMatch(
      /10.00/,
    );
  });

  it('an edit may send only pick, odds or reasoning', () => {
    expect(errors(UpdateTipsterTipDto, { odds: 2.1 })).toEqual([]);
    expect(
      errors(UpdateTipsterTipDto, { reasoning: 'x', pick: 'Draw' }),
    ).toEqual([]);
  });
});
