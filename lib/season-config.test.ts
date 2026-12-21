import { describe, expect, it } from 'vitest';
import {
  INTERLIGA_LEAGUE_IDS,
  MANUAL_MATCH_ID_BASE,
  POHAR_LEAGUE_IDS,
  SEASONS_CONFIG,
  SEASON_OPENING_BALANCES,
  TOURNAMENT_LEAGUE_IDS,
  getAllTeamIds,
  getDisplayRound,
  getLeagueByLeagueId,
  getLeagueConfig,
  getLeagueIdsForKey,
  getManualLeagues,
  getSeasonAndLeagueConfig,
  getSeasonConfig,
  getSeasonIdForDate,
  getSeasonOpeningBalance,
  getTeamIdsForSeason,
  getTeamScoreLimit,
  isInterligaLeague,
  isManualMatchId,
} from '@/lib/season-config';

describe('getSeasonIdForDate', () => {
  it('starts a season on 1 August UTC', () => {
    expect(getSeasonIdForDate(new Date('2025-07-31T23:59:59Z'))).toBeNull();
    expect(getSeasonIdForDate(new Date('2025-08-01T00:00:00Z'))).toBe(12);
    expect(getSeasonIdForDate(new Date('2026-07-31T23:59:59Z'))).toBe(12);
    expect(getSeasonIdForDate(new Date('2026-08-01T00:00:00Z'))).toBe(13);
  });

  it('returns null outside every configured season', () => {
    expect(getSeasonIdForDate(new Date('2019-05-01T00:00:00Z'))).toBeNull();
    expect(getSeasonIdForDate(new Date('2099-01-01T00:00:00Z'))).toBeNull();
  });
});

describe('manual match ids', () => {
  it('starts the reserved range at 900 000 000', () => {
    expect(isManualMatchId(MANUAL_MATCH_ID_BASE - 1)).toBe(false);
    expect(isManualMatchId(MANUAL_MATCH_ID_BASE)).toBe(true);
  });
});

describe('league ids', () => {
  it('derives tournament ids as 9000 + season and 9100 + season', () => {
    SEASONS_CONFIG.forEach((season) => {
      const worldCup = getLeagueConfig(season.id, 'svetovypohar');
      const championsLeague = getLeagueConfig(season.id, 'ligamajstrov');

      expect(worldCup?.leagueId).toBe(9000 + season.id);
      expect(championsLeague?.leagueId).toBe(9100 + season.id);
    });
  });

  it('keeps tournament ids out of the three-digit kolky.sk range', () => {
    TOURNAMENT_LEAGUE_IDS.forEach((id) => expect(id).toBeGreaterThan(999));
    INTERLIGA_LEAGUE_IDS.forEach((id) => expect(id).toBeLessThan(1000));
  });

  it('keeps the retired Finále id 366 in the cup list even though it has no config', () => {
    expect(POHAR_LEAGUE_IDS).toContain(366);
    expect(getLeagueByLeagueId(366)).toBeUndefined();
  });

  it('gives each season its own cup league', () => {
    expect(getLeagueConfig(13, 'pohar')?.leagueId).toBe(379);
    expect(getLeagueConfig(12, 'pohar')?.leagueId).toBe(364);
    expect(POHAR_LEAGUE_IDS).toEqual(expect.arrayContaining([379, 364, 366]));
  });

  it('never lists a tournament among the cup ids', () => {
    TOURNAMENT_LEAGUE_IDS.forEach((id) => expect(POHAR_LEAGUE_IDS).not.toContain(id));
  });

  it('returns an empty list for an unknown key', () => {
    expect(getLeagueIdsForKey('nonsense' as never)).toEqual([]);
  });
});

describe('getDisplayRound', () => {
  it.each([
    [1000, 1],
    [1001, 2],
    [1002, 3],
    [1003, 4],
  ])('reads the cup round %i as round %i', (round, expected) => {
    POHAR_LEAGUE_IDS.forEach((id) => expect(getDisplayRound(id, round)).toBe(expected));
  });

  it('has no round for the cup final tournament, which the API sends as plain round 1', () => {
    POHAR_LEAGUE_IDS.forEach((id) => expect(getDisplayRound(id, 1)).toBeNull());
  });

  it('has no round for a tournament or any match stored without one', () => {
    TOURNAMENT_LEAGUE_IDS.forEach((id) => expect(getDisplayRound(id, 0)).toBeNull());
    expect(getDisplayRound(368, 0)).toBeNull();
  });

  it('leaves the rounds of other leagues alone', () => {
    expect(getDisplayRound(368, 12)).toBe(12);
    expect(getDisplayRound(undefined, 12)).toBe(12);
  });
});

describe('isInterligaLeague', () => {
  it('accepts the Interliga of every season', () => {
    INTERLIGA_LEAGUE_IDS.forEach((id) => expect(isInterligaLeague(id)).toBe(true));
  });

  it.each([
    ['the Slovak Cup', POHAR_LEAGUE_IDS],
    ['a tournament', TOURNAMENT_LEAGUE_IDS],
    ['a missing league', [null, undefined]],
  ])('rejects %s', (_label, ids) => {
    ids.forEach((id) => expect(isInterligaLeague(id)).toBe(false));
  });
});

describe('team ids', () => {
  it('never includes a manual league, which has no team of its own', () => {
    const manualTeamIds = SEASONS_CONFIG
      .flatMap((s) => s.leagues)
      .filter((l) => l.manual)
      .flatMap((l) => l.teamIds);

    expect(manualTeamIds).toEqual([]);
    expect(getAllTeamIds().length).toBeGreaterThan(0);
  });

  it('scrapes both the Interliga and the cup registration of the current season', () => {
    expect(getTeamIdsForSeason(13)).toEqual([5008, 5139]);
    expect(getAllTeamIds()).toContain(5139);
  });

  it('leaves out the B team, which plays in the same cup', () => {
    expect(getAllTeamIds()).not.toContain(5156);
  });

  it('returns an empty list for an unknown season', () => {
    expect(getTeamIdsForSeason(999)).toEqual([]);
    expect(getSeasonConfig(999)).toBeUndefined();
    expect(getManualLeagues(999)).toEqual([]);
  });
});

describe('getSeasonAndLeagueConfig', () => {
  it('matches by team id first', () => {
    const [teamId] = getTeamIdsForSeason(12);
    expect(getSeasonAndLeagueConfig(teamId)?.seasonId).toBe(12);
  });

  it('matches by league id when no team id is given', () => {
    const [leagueId] = INTERLIGA_LEAGUE_IDS;
    expect(getSeasonAndLeagueConfig(undefined, leagueId)?.leagueId).toBe(leagueId);
  });

  it.each([
    ['team id', 5139, undefined],
    ['league id', undefined, 379],
  ])('stamps a cup match by its %s', (_, teamId, leagueId) => {
    expect(getSeasonAndLeagueConfig(teamId, leagueId)).toEqual({
      seasonId: 13, leagueId: 379, leagueName: 'Slovenský pohár',
    });
  });

  it('falls back to a case-insensitive league name', () => {
    const config = getSeasonAndLeagueConfig(undefined, undefined, 'iNTERLIGA');
    expect(config?.leagueName?.toLowerCase()).toContain('interliga');
  });

  it('never resolves a manual league from scraped input', () => {
    const [tournamentId] = TOURNAMENT_LEAGUE_IDS;
    expect(getSeasonAndLeagueConfig(undefined, tournamentId)).toBeNull();
  });

  it('returns null when nothing matches', () => {
    expect(getSeasonAndLeagueConfig()).toBeNull();
    expect(getSeasonAndLeagueConfig(0, 0, 'Bundesliga')).toBeNull();
  });
});

describe('getTeamScoreLimit', () => {
  it.each([
    [11, 3700],
    [12, 3700],
    [13, 3750],
    [14, 3750],
    [null, 3700],
    [undefined, 3700],
  ])('season %o has a limit of %i', (seasonId, limit) => {
    expect(getTeamScoreLimit(seasonId)).toBe(limit);
  });
});

describe('getSeasonOpeningBalance', () => {
  it('carries the leftover money of season 12 into season 13', () => {
    expect(getSeasonOpeningBalance(13)).toBe(204);
    expect(SEASON_OPENING_BALANCES[13]).toBe(204);
  });

  it('gives a configured season without a carry-over nothing', () => {
    expect(getSeasonOpeningBalance(12)).toBe(0);
  });

  it('gives an unknown season nothing instead of throwing', () => {
    expect(getSeasonOpeningBalance(999)).toBe(0);
  });
});
