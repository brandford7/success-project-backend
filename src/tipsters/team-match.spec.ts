import {
  matchTeams,
  sameFixture,
  sameTeam,
  sharedTeam,
  teamName,
  trigramSimilarity,
} from './team-match';

describe('sameTeam: QA3 hedge variants are the same team', () => {
  it.each([
    ['Manchester United', 'Man Utd'],
    ['Manchester United', 'Man United'],
    ['Manchester United', 'Manchester Untd'],
    ['Manchester United', 'Manchester United (ENG)'],
    ['Manchester United', 'MUFC'],
    ['Manchester United', 'Manchester Utd'],
    ['Liverpool', 'Liverpool FC'],
    ['Tottenham Hotspur', 'Spurs'],
    ['Tottenham Hotspur', 'Tottenham'],
    ['Tottenham', 'Spurs'],
    ['Arsenal', 'Arsenal London'],
    ['Arsenal', 'The Arsenal F.C.'],
    ['Wolves', 'Wolverhampton Wanderers'],
    ['Wolves', 'Wolverhampton'],
    ['Villa', 'Aston Villa'],
    ['Forest', "Nott'm Forest"],
    ['Nottingham Forest', 'Forest'],
    ['Boro', 'Middlesbrough'],
    ['Barca', 'FC Barcelona'],
    ['Inter', 'Inter Milan'],
    ['Inter', 'Internazionale'],
    ['PSG', 'Paris Saint-Germain'],
    ['Paris SG', 'Paris St Germain'],
    ['Juve', 'Juventus'],
    ['Atleti', 'Atlético Madrid'],
    ['Atletico de Madrid', 'Atletico Madrid'],
    ['Gladbach', "Borussia M'gladbach"],
    ['Bayern München', 'Bayern Munich'],
    ['Manchester United', 'Manchster United'],
    ['Chelsea', 'Chelsae'],
    ['Asante Kotoko', 'Kotoko'],
  ])('"%s" = "%s"', (a, b) => {
    expect(sameTeam(a, b)).toBe(true);
    expect(sameTeam(b, a)).toBe(true);
  });
});

describe('sameTeam: different clubs stay different', () => {
  it.each([
    ['Manchester United', 'Manchester City'],
    ['Man Utd', 'Man City'],
    ['Real Madrid', 'Real Sociedad'],
    ['Real Madrid', 'Atletico Madrid'],
    ['Real Madrid', 'Real Betis'],
    ['Sheffield United', 'Sheffield Wednesday'],
    ['West Ham', 'West Brom'],
    ['Borussia Dortmund', 'Borussia Monchengladbach'],
    ['Newcastle United', 'Leeds United'],
    ['Sporting CP', 'Sporting Gijon'],
    ['Olympique Lyonnais', 'Olympique Marseille'],
    ['Young Boys', 'Young Africans'],
    ['AC Milan', 'Inter'],
    ['Liverpool', 'Everton'],
    ['Arsenal', 'Chelsea'],
    // decided and documented in team-match.ts: Inter (Internazionale) is not Inter Miami
    ['Inter', 'Inter Miami'],
    ['Inter Milan', 'Inter Miami CF'],
  ])('"%s" != "%s"', (a, b) => {
    expect(sameTeam(a, b)).toBe(false);
    expect(sameTeam(b, a)).toBe(false);
  });
});

describe('teamName', () => {
  it('drops tags, dots and affixes, applies aliases', () => {
    expect(teamName('Manchester United (ENG)').name).toBe('manchester united');
    expect(teamName('Man Utd').name).toBe('manchester united');
    expect(teamName('A.F.C. Bournemouth').name).toBe('bournemouth');
    expect(teamName('Spurs').distinctive).toEqual(['tottenham', 'hotspur']);
    expect(teamName('Manchester City').distinctive).toEqual(['manchester']);
  });
  it('keeps every word when all are generic', () => {
    expect(teamName('Real').distinctive).toEqual(['real']);
  });
  it('trigram similarity is 1 for equal names and low for different ones', () => {
    expect(trigramSimilarity('arsenal', 'arsenal')).toBe(1);
    expect(trigramSimilarity('arsenal', 'chelsea')).toBeLessThan(0.2);
  });
});

describe('fixtures', () => {
  it('splits a match into its two teams', () => {
    expect(matchTeams('Man Utd v Liverpool FC')).toEqual([
      'Man Utd',
      'Liverpool FC',
    ]);
    expect(matchTeams('Arsenal')).toBeNull();
  });
  it('names the shared team as typed in the new tip', () => {
    expect(
      sharedTeam('Man United v Liverpool FC', 'Manchester United vs Everton'),
    ).toBe('Man United');
    expect(sharedTeam('Arsenal vs Chelsea', 'Spurs vs Everton')).toBeNull();
  });
  it('sameFixture needs both teams, either order', () => {
    expect(
      sameFixture('Manchester United vs Liverpool', 'Liverpool FC v Man Utd'),
    ).toBe(true);
    expect(
      sameFixture(
        'Manchester United vs Liverpool',
        'Manchester United vs Everton',
      ),
    ).toBe(false);
    expect(
      sameFixture('Spurs vs Arsenal', 'Tottenham Hotspur - Arsenal London'),
    ).toBe(true);
  });
});
