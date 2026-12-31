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

/** QA4 (tipsters-qa4/scripts/teams.js): second post after the first, by one tipster. */
describe('QA4 pairs', () => {
  const caught: Array<[string, string]> = [
    ['Al Hilal vs Al Nassr', 'Al-Hilal vs Al-Nassr'],
    ['Al Hilal vs Al Nassr', 'Al Hilal SFC vs Al Nassr FC'],
    ['Al Hilal vs Al Nassr', 'Hilal vs Nassr'],
    ['Al Hilal vs Al Nassr', 'Al Hilal Riyadh vs Al Nassr Riyadh'],
    ['Al Ittihad vs Al Ahli', 'Al Etihad vs Al Ahli'],
    ['Manchester United vs Liverpool', 'Man Utd vs Liverpool'],
    ['Manchester United vs Liverpool', 'Manchester Utd vs Liverpool FC'],
    ['Manchester United vs Liverpool', 'United Manchester vs Liverpool'],
    [
      'Manchester United vs Liverpool',
      'Man United (England) vs Liverpool (England)',
    ],
    [
      'Manchester United vs Liverpool',
      'Manchester United Premier League vs Liverpool',
    ],
    ['Manchester United vs Liverpool', 'Manchester Utd. vs Liverpool F.C.'],
    [
      'Manchester United vs Liverpool',
      'Manchester United England vs Liverpool England',
    ],
    ['Manchester United vs Liverpool', 'Mancheter United vs Liverpol'],
    ['Arsenal vs Chelsea', 'Arsenal London vs Chelsea London'],
    ['Arsenal vs Chelsea', 'Arsenal FC (ENG) vs Chelsea FC (ENG)'],
    ['Bayern Munich vs Borussia Dortmund', 'FC Bayern München vs BVB 09'],
    ['Bayern Munich vs Borussia Dortmund', 'Bayern vs Dortmund'],
    ['Bayern Munich vs Borussia Dortmund', 'FCB vs BVB'],
    ['Red Star Belgrade vs Partizan', 'Crvena Zvezda vs Partizan Belgrade'],
    ['FC Koln vs Union Berlin', 'Cologne vs Union Berlin'],
    ['Napoli vs Lazio', 'Naples vs Lazio'],
    ['Sporting CP vs Benfica', 'Sporting Clube de Portugal vs Benfica'],
    ['Sporting CP vs Benfica', 'Sporting Lisbon vs SL Benfica'],
    ['Olympiacos vs Panathinaikos', 'Olympiakos vs Panathinaikos'],
    ['Zamalek vs Al Ahly', 'Zamalik vs Ahly'],
    ['Young Africans vs Simba SC', 'Yanga vs Simba'],
    ['Young Africans vs Simba SC', 'Yanga SC vs Simba Sports Club'],
    ['Asante Kotoko vs Hearts of Oak', 'Kotoko vs Accra Hearts of Oak'],
    ['Asante Kotoko vs Hearts of Oak', 'Kumasi Asante Kotoko vs Hearts'],
    ['Enyimba vs Kano Pillars', 'Enyimba FC vs Kano Pillars FC'],
    ['Paris Saint-Germain vs Marseille', 'PSG vs OM'],
    ['Paris Saint-Germain vs Marseille', 'Paris SG vs Olympique de Marseille'],
    ['Inter vs AC Milan', 'Internazionale vs Milan'],
    ['Inter vs AC Milan', 'Inter Milan vs Milan AC'],
    ['Juventus vs Torino', 'Juve vs Toro'],
    ['Atletico Madrid vs Real Madrid', 'Atleti vs Madrid'],
    ['Manchester United vs Liverpool', 'Manchester United VS. Liverpool'],
    // same club by name: "Wydad AC" is Wydad, "Raja CA" is Raja
    ['Wydad vs Raja', 'Wydad AC vs Raja CA'],
    // controls
    ['Brighton vs Chelsea', 'Brighton vs Chelsea'],
    ['Manchester City vs Chelsea', 'Man City vs Spurs'],
    ['Liverpool vs Everton', 'Liverpool vs Brentford'],
    ['Bayern Munich II vs Unterhaching', 'Bayern Munchen II vs 1860 Munich'],
    ['Arsenal Women vs Chelsea Women', 'Arsenal Ladies vs Spurs Ladies'],
  ];
  const allowed: Array<[string, string]> = [
    ['Manchester United vs Liverpool', 'Manchester City vs Chelsea'],
    ['Al Ahli vs Al Hilal', 'Al Ahly vs Zamalek'],
    ['Real Madrid vs Getafe', 'Real Betis vs Sevilla'],
    ['Sporting CP vs Benfica', 'Sporting Gijon vs Oviedo'],
    ['Inter vs Juventus', 'Inter Miami vs LA Galaxy'],
    ['Arsenal vs Chelsea', 'Arsenal Tula vs Torpedo Moscow'],
    ['Paris Saint-Germain vs Lyon', 'Paris FC vs Nice'],
    ['PSG vs Lyon', 'Paris FC vs Nice'],
    ['Rangers vs Celtic', 'Queens Park Rangers vs Watford'],
    ['Rangers vs Celtic', 'QPR vs Watford'],
    ['Hearts vs Hibernian', 'Hearts of Oak vs Asante Kotoko'],
    ['Barcelona vs Girona', 'Barcelona SC vs Emelec'],
    ['FC Barcelona vs Girona', 'Barcelona SC vs Emelec'],
    ['Liverpool vs Everton', 'Liverpool Montevideo vs Nacional'],
    ['Newcastle United vs Wolves', 'Newcastle Jets vs Sydney FC'],
    ['Sheffield United vs Leeds', 'Sheffield Wednesday vs Hull'],
    ['Atletico Madrid vs Sevilla', 'Atletico Mineiro vs Flamengo'],
    ['Racing Club vs Boca Juniors', 'Racing Santander vs Eibar'],
    ['Bayern Munich vs Mainz', 'Bayern Munich II vs Unterhaching'],
    ['Bayern Munich vs Mainz', 'Bayern Munich U19 vs Unterhaching U19'],
    ['Manchester United vs Fulham', 'Manchester United Women vs Arsenal Women'],
    ['Arsenal vs Fulham', 'Arsenal (W) vs Chelsea (W)'],
    ['Chelsea vs Fulham', 'Chelsea U21 vs Leeds U21'],
    ['Chelsea U21 vs Leeds U21', 'Chelsea U23 vs Wolves U23'],
    ['Real Madrid vs Getafe', 'Real Madrid B vs Getafe B'],
    ['Simba SC vs Azam', 'Simba Queens vs JKT Queens'],
    ['Al Ittihad vs Al Nassr', 'Ittihad Alexandria vs Smouha'],
    ['Al Hilal vs Al Fateh', 'Al Hilal Omdurman vs Al Merrikh'],
    ['Nacional vs Penarol', 'Nacional Madeira vs Maritimo'],
    ['Union Berlin vs Hoffenheim', 'Union Saint-Gilloise vs Anderlecht'],
    ['Coastal Union vs KMC', 'Union Berlin vs Hoffenheim'],
    ['Dynamo Kyiv vs Shakhtar', 'Dinamo Zagreb vs Hajduk'],
    ['Everton vs Burnley', 'Everton de Vina vs Colo Colo'],
    ['Arsenal vs Chelsea', 'Arsenal de Sarandi vs Tigre'],
    ['Celtic vs Aberdeen', 'Bohemians vs Shamrock Rovers'],
    ['Al Ahli vs Al Taawoun', 'Al Ahli Doha vs Al Sadd'],
    ['Inter vs Juventus', 'Internacional vs Gremio'],
  ];
  it.each(caught)('"%s" then "%s": same team', (a, b) => {
    expect(sharedTeam(b, a)).not.toBeNull();
  });
  it.each(allowed)('"%s" then "%s": different teams', (a, b) => {
    expect(sharedTeam(b, a)).toBeNull();
    expect(sharedTeam(a, b)).toBeNull();
  });
});
