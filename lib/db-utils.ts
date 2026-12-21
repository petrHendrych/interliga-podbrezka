/* eslint-disable no-console */
import { unstable_cache } from 'next/cache';
import { eq, and, sql as drizzleSql } from 'drizzle-orm';
import { db, sql } from './db';
import { scrapedData, systemStatus } from './db/schema';
import {
  DEFAULT_SEASON_ID,
  INTERLIGA_LEAGUE_IDS,
  POHAR_LEAGUE_IDS,
  TOURNAMENT_FILTER_KEY,
  TOURNAMENT_LEAGUE_IDS,
  getSeasonOpeningBalance,
} from './season-config';
import { SYNCED_DATA_REVALIDATE_SECONDS } from './cache';
import { MatchListItem } from './api';
import type { Fixture } from './payday';
import type { MissingMatch } from './player-matches';
import type { TrainerPaymentRow } from './trainer-matches';

export async function upsertScrapedData(type: string, externalId: number, data: unknown) {
  if (data === undefined) {
    console.error(`Attempted to upsert undefined data for ${type}:${externalId}`);
    return;
  }

  try {
    const payload = typeof data === 'object' && data !== null ? data : { value: data };
    await db
      .insert(scrapedData)
      .values({
        type,
        externalId,
        data: payload as Record<string, unknown>,
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: [scrapedData.type, scrapedData.externalId],
        set: {
          data: payload as Record<string, unknown>,
          updatedAt: new Date(),
        },
        // Finished seasons get re-scraped weekly but never change.
        setWhere: drizzleSql`${scrapedData.data} IS DISTINCT FROM EXCLUDED.data`,
      });
  } catch (error) {
    console.error(`Failed to upsert ${type} for ID ${externalId}:`, error);
    throw error;
  }
}

export async function tryAcquireLock(
  jobName: string,
  timeoutMinutes: number = 30,
): Promise<boolean> {
  const lockName = `lock:${jobName}`;
  const now = new Date();
  const timeoutMs = timeoutMinutes * 60 * 1000;

  try {
    const existing = await db
      .select({ value: systemStatus.value, updatedAt: systemStatus.updatedAt })
      .from(systemStatus)
      .where(eq(systemStatus.name, lockName));

    if (existing.length > 0 && existing[0].updatedAt) {
      const updatedAt = new Date(existing[0].updatedAt);
      const isExpired = (now.getTime() - updatedAt.getTime()) > timeoutMs;

      if (!isExpired && existing[0].value === 'locked') {
        console.log(`Lock ${jobName} is already held and not expired.`);
        return false;
      }
    }

    await db
      .insert(systemStatus)
      .values({
        name: lockName,
        value: 'locked',
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: systemStatus.name,
        set: {
          value: 'locked',
          updatedAt: now,
        },
      });
    return true;
  } catch (error) {
    console.error(`Failed to acquire lock for ${jobName}:`, error);
    return false;
  }
}

/** Reads a job lock without touching it, so the cron can spot a run that died mid-flight. */
export async function getJobLock(
  jobName: string,
): Promise<{ value: string | null; updatedAt: Date | null } | null> {
  const rows = await db
    .select({ value: systemStatus.value, updatedAt: systemStatus.updatedAt })
    .from(systemStatus)
    .where(eq(systemStatus.name, `lock:${jobName}`));

  if (rows.length === 0) return null;

  return {
    value: rows[0].value,
    updatedAt: rows[0].updatedAt ? new Date(rows[0].updatedAt) : null,
  };
}

export async function releaseLock(jobName: string): Promise<void> {
  const lockName = `lock:${jobName}`;
  try {
    await db
      .update(systemStatus)
      .set({ value: 'released', updatedAt: new Date() })
      .where(eq(systemStatus.name, lockName));
  } catch (error) {
    console.error(`Failed to release lock for ${jobName}:`, error);
  }
}

/** With `fields`, projects in Postgres so only those keys cross the wire. */
export async function getScrapedData<T>(
  type: string,
  externalId: number,
  fields?: string[],
): Promise<T | null> {
  const projection = fields && fields.length > 0
    // Keys are parameterised; `fields` cannot inject SQL.
    ? drizzleSql`jsonb_build_object(${drizzleSql.join(
      fields.map((f) => drizzleSql`${f}::text, ${scrapedData.data}->${f}`),
      drizzleSql`, `,
    )})`
    : scrapedData.data;

  try {
    const results = await db
      .select({ data: projection })
      .from(scrapedData)
      .where(and(eq(scrapedData.type, type), eq(scrapedData.externalId, externalId)))
      .limit(1);

    if (results.length === 0) return null;
    return results[0].data as T;
  } catch (error) {
    console.error(`Failed to get scraped data for ${type}:${externalId}`, error);
    throw error;
  }
}

export const getCachedPlayerName = unstable_cache(
  async (externalPlayerId: number) => getScrapedData<{ firstName?: string; lastName?: string }>(
    'player_detail',
    externalPlayerId,
    ['firstName', 'lastName'],
  ),
  ['player-detail'],
  { revalidate: SYNCED_DATA_REVALIDATE_SECONDS, tags: ['player-detail'] },
);

/** Ids come from `season-config`, so a raw list carries no injection risk. */
function idList(ids: number[]) {
  return sql.unsafe(ids.map(Number).join(', '));
}

export function isAllLeagues(leagueKey?: string) {
  return !leagueKey || leagueKey === 'all';
}

/**
 * What a player owes for one result row; expects `match_player_results` aliased as `mpr`.
 * The success gathering is earned across competitions, so it belongs to the season rather
 * than to the league that happened to host the fifth faultless game — league-filtered sums
 * therefore leave it out, and the player detail page surfaces it on its own line.
 */
export function fineAmount(leagueKey?: string) {
  return isAllLeagues(leagueKey)
    ? sql`(COALESCE(mpr.calculated_fine, 0) + COALESCE(mpr.streak_fine, 0))`
    : sql`COALESCE(mpr.calculated_fine, 0)`;
}

/** Withdrawals carry no league, so a league-filtered balance leaves them out. */
export function withdrawalTotal(seasonId: number, leagueKey?: string) {
  return isAllLeagues(leagueKey)
    ? sql`(SELECT COALESCE(SUM(bw.amount), 0) FROM bank_withdrawals bw WHERE bw.season_id = ${seasonId})`
    : sql`0::numeric`;
}

/** The carry-over has no league, like a withdrawal, so a league-filtered balance leaves it out. */
export function openingBalance(seasonId: number, leagueKey?: string) {
  return isAllLeagues(leagueKey)
    ? sql`${getSeasonOpeningBalance(seasonId)}::numeric`
    : sql`0::numeric`;
}

/** Narrows to one league; expects the `matches` table aliased as `m`. */
export function leagueCondition(
  leagueKey?: string,
  { includeUnassigned = false }: { includeUnassigned?: boolean } = {},
) {
  // A fixture the scraper could not stamp has no league id; dropping it would hide exactly
  // the unplayed rounds the calendar is for.
  const unassigned = includeUnassigned ? sql`m.league_id IS NULL OR ` : sql``;
  if (leagueKey === 'interliga') {
    return sql`AND (${unassigned}m.league_id IN (${idList(INTERLIGA_LEAGUE_IDS)}) OR m.league_name ILIKE '%interliga%')`;
  }
  if (leagueKey === 'pohar') {
    // "Svetový pohár" contains "pohár", so the name fallback must skip our tournament ids.
    // COALESCE keeps a NULL id in the fallback, where a bare NOT IN would drop it.
    const notTournament = sql`COALESCE(m.league_id, 0) NOT IN (${idList(TOURNAMENT_LEAGUE_IDS)})`;
    return sql`AND (${unassigned}m.league_id IN (${idList(POHAR_LEAGUE_IDS)}) OR (${notTournament} AND (m.league_name ILIKE '%pohár%' OR m.league_name ILIKE '%pohar%' OR m.league_name ILIKE '%finále%' OR m.league_name ILIKE '%finale%')))`;
  }
  // Manual competitions are always stamped by us, so no name fallback is needed.
  if (leagueKey === TOURNAMENT_FILTER_KEY) {
    return sql`AND m.league_id IN (${idList(TOURNAMENT_LEAGUE_IDS)})`;
  }
  return sql``;
}

/** Narrows to one season; expects the `matches` table aliased as `m`. */
export function seasonCondition(seasonId: number = DEFAULT_SEASON_ID) {
  return sql`m.season_id = ${seasonId}`;
}

/** A linked admin or trainer keeps their own role but owns the scraped
 *  `external_player_id`, so the roster is defined by that id, not by the role alone. */
/**
 * A row that counts as a game in the stats. The minority half of a substituted position keeps
 * only its own faults, so it adds no game, no max and nothing to the average.
 */
export function statRowCondition() {
  return sql`(m.external_id IS NOT NULL AND mpr.substitution_role IS DISTINCT FROM 'minor')`;
}

export function rosterCondition() {
  return sql`u.is_approved = true AND (u.role = 'player' OR u.external_player_id IS NOT NULL)`;
}

export interface DBTrainerStats {
  id: string;
  name: string;
  count3800: number;
  count3900: number;
  count4000: number;
  zeroMisses: number;
  cleanSweeps: number;
  totalPaid: string;
}

export async function getTrainersWithStats(
  seasonId?: number,
  leagueKey?: string,
): Promise<DBTrainerStats[]> {
  const targetSeasonId = seasonId ?? DEFAULT_SEASON_ID;

  const trainers = (await sql`
    SELECT 
      u.id::text, 
      u.name,
      COUNT(CASE WHEN m.external_id IS NOT NULL AND tp.condition_type = 'score_bonus' AND tp.amount = 10 THEN 1 END)::int as count3800,
      COUNT(CASE WHEN m.external_id IS NOT NULL AND tp.condition_type = 'score_bonus' AND tp.amount = 15 THEN 1 END)::int as count3900,
      COUNT(CASE WHEN m.external_id IS NOT NULL AND tp.condition_type = 'score_bonus' AND tp.amount = 20 THEN 1 END)::int as count4000,
      COUNT(CASE WHEN m.external_id IS NOT NULL AND tp.condition_type = 'zero_faults' THEN 1 END)::int as "zeroMisses",
      COUNT(CASE WHEN m.external_id IS NOT NULL AND tp.condition_type = 'clean_sweep' THEN 1 END)::int as "cleanSweeps",
      (COALESCE(SUM(CASE WHEN m.external_id IS NOT NULL THEN tp.amount ELSE 0 END), 0)::text || ' €') as "totalPaid"
    FROM users u
    LEFT JOIN trainer_payments tp ON u.id = tp.user_id
    LEFT JOIN matches m ON tp.match_id = m.external_id 
      AND (m.season_id = ${targetSeasonId})
      ${leagueCondition(leagueKey)}
    WHERE u.role = 'trainer' AND u.is_approved = true
    GROUP BY u.id, u.name
    ORDER BY u.name ASC
  `) as unknown as DBTrainerStats[];
  return trainers;
}

export interface TrainerProfile {
  id: string;
  name: string;
}

export async function getTrainerById(userId: string): Promise<TrainerProfile | null> {
  const rows = await sql`
    SELECT u.id::text AS id, u.name
    FROM users u
    WHERE u.id = ${userId}::uuid AND u.role = 'trainer' AND u.is_approved = true
    LIMIT 1
  `;
  if (rows.length === 0) return null;
  return { id: String(rows[0].id), name: String(rows[0].name || '') };
}

export const getCachedTrainer = unstable_cache(
  async (userId: string) => getTrainerById(userId),
  ['trainer-detail'],
  { revalidate: SYNCED_DATA_REVALIDATE_SECONDS, tags: ['trainer-payments'] },
);

/**
 * Every match of the season, played or still ahead, each joined with the trainer's payment
 * rows (if any). Grouping, summing and ordering are left to `lib/trainer-matches.ts` so they
 * stay unit testable.
 */
export async function getTrainerPaymentRows(
  userId: string,
  seasonId?: number,
  leagueKey?: string,
): Promise<TrainerPaymentRow[]> {
  const targetSeasonId = seasonId ?? DEFAULT_SEASON_ID;

  const rows = await sql`
    SELECT
      m.external_id,
      m.date,
      m.opponent,
      m.is_home,
      m.league_name,
      m.league_id,
      m.team_total_score,
      (m.team_total_score IS NOT NULL) AS is_played,
      tp.condition_type,
      tp.amount,
      tp.is_paid
    FROM matches m
    LEFT JOIN trainer_payments tp
      ON tp.match_id = m.external_id AND tp.user_id = ${userId}::uuid
    WHERE m.season_id = ${targetSeasonId}
      ${leagueCondition(leagueKey, { includeUnassigned: true })}
    ORDER BY m.date DESC
  `;

  return rows.map((r) => ({
    matchId: Number(r.external_id),
    date: r.date ? new Date(r.date as string | Date).toISOString() : null,
    opponent: r.opponent ? String(r.opponent) : null,
    isHome: r.is_home === null ? null : Boolean(r.is_home),
    leagueName: r.league_name ? String(r.league_name) : null,
    leagueId: r.league_id == null ? null : Number(r.league_id),
    teamTotalScore: r.team_total_score == null ? null : Number(r.team_total_score),
    isPlayed: Boolean(r.is_played),
    conditionType: r.condition_type ? String(r.condition_type) : null,
    amount: Number(r.amount || 0),
    isPaid: Boolean(r.is_paid),
  }));
}

export const getCachedTrainerPaymentRows = unstable_cache(
  async (userId: string, seasonId: number, leagueKey: string) => (
    getTrainerPaymentRows(userId, seasonId, leagueKey)
  ),
  ['trainer-payment-rows'],
  { revalidate: SYNCED_DATA_REVALIDATE_SECONDS, tags: ['trainer-payments'] },
);

export interface PlayerBalance {
  totalDue: number;
  totalBonuses: number;
  paidBonuses: number;
  totalPaid: number;
  balance: number;
  /** Season-wide, ignores the league filter — see `fineAmount`. */
  streakFines: number;
  streakFinesPaid: number;
  streakFinesCount: number;
}

export interface PlayerMatchResult {
  matchId: number;
  calculatedFine: number;
  streakFine: number;
  bonusReceived: number;
  isPaid: boolean;
  isBonusPaid: boolean;
  faults: number;
  full: number;
  clean: number;
  total: number;
  avg: number;
  isWorstPlayer: boolean;
  isUnder600: boolean;
  isTeamUnderLimit: boolean;
  isTeamLoss: boolean;
  fullFaultsCount: number;
  secondToLastFaultsCount: number;
  specialFaultsCount: number;
  faultlessStreak: number;
  substitutionRole: 'major' | 'minor' | null;
  date: string | null;
  opponent: string | null;
  isHome: boolean | null;
  leagueName: string | null;
  leagueId: number | null;
}

export interface PlayerSeasonBalance {
  externalPlayerId: number | null;
  name: string;
  userId: string;
  firstName?: string;
  lastName?: string;
  totalDue: number;
  totalBonuses: number;
  totalPaid: number;
  balance: number;
  matchesCount: number;
  avgScore: number;
  maxScore: number;
  totalFaults: number;
}

export async function getPlayerBalances(
  seasonId?: number,
  leagueKey?: string,
): Promise<PlayerSeasonBalance[]> {
  const targetSeasonId = seasonId ?? DEFAULT_SEASON_ID;

  const rows = await sql`
    SELECT 
      u.external_player_id,
      u.name,
      u.id::text as user_id,
      pd.first_name,
      pd.last_name,
      COALESCE(SUM(CASE WHEN m.external_id IS NOT NULL THEN ${fineAmount(leagueKey)} ELSE 0 END), 0)::text as total_due,
      COALESCE(SUM(CASE WHEN m.external_id IS NOT NULL THEN mpr.bonus_received ELSE 0 END), 0)::text as total_bonuses,
      COALESCE(SUM(CASE WHEN m.external_id IS NOT NULL AND mpr.is_paid THEN ${fineAmount(leagueKey)} ELSE 0 END), 0)::text as total_paid,
      (COALESCE(SUM(CASE WHEN m.external_id IS NOT NULL THEN ${fineAmount(leagueKey)} ELSE 0 END), 0) - COALESCE(SUM(CASE WHEN m.external_id IS NOT NULL AND mpr.is_paid THEN ${fineAmount(leagueKey)} ELSE 0 END), 0))::text as balance,
      COUNT(CASE WHEN ${statRowCondition()} THEN 1 END)::text as matches_count,
      COALESCE(MAX(CASE WHEN ${statRowCondition()} THEN mpr.total END), 0)::int as max_score,
      COALESCE(SUM(CASE WHEN m.external_id IS NOT NULL THEN mpr.faults ELSE 0 END), 0)::int as total_faults,
      CASE
        WHEN (
          (CASE WHEN COUNT(CASE WHEN ${statRowCondition()} AND m.is_home = true THEN 1 END) > 0 THEN 1 ELSE 0 END) +
          COUNT(CASE WHEN ${statRowCondition()} AND (m.is_home = false OR m.is_home IS NULL) THEN 1 END)
        ) > 0 THEN (
          (CASE WHEN COUNT(CASE WHEN ${statRowCondition()} AND m.is_home = true THEN 1 END) > 0 THEN
            SUM(CASE WHEN ${statRowCondition()} AND m.is_home = true THEN mpr.total ELSE 0 END)::numeric / COUNT(CASE WHEN ${statRowCondition()} AND m.is_home = true THEN 1 END)
          ELSE 0 END) +
          SUM(CASE WHEN ${statRowCondition()} AND (m.is_home = false OR m.is_home IS NULL) THEN mpr.total ELSE 0 END)::numeric
        ) / (
          (CASE WHEN COUNT(CASE WHEN ${statRowCondition()} AND m.is_home = true THEN 1 END) > 0 THEN 1 ELSE 0 END) +
          COUNT(CASE WHEN ${statRowCondition()} AND (m.is_home = false OR m.is_home IS NULL) THEN 1 END)
        )
        ELSE 0
      END::numeric as avg_score
    FROM users u
    LEFT JOIN LATERAL (
      SELECT sd.data->>'firstName' AS first_name, sd.data->>'lastName' AS last_name
      FROM scraped_data sd
      WHERE sd.type = 'player_detail' AND sd.external_id = u.external_player_id
      LIMIT 1
    ) pd ON true
    LEFT JOIN match_player_results mpr ON u.id = mpr.user_id
    LEFT JOIN matches m ON mpr.match_id = m.external_id
      AND (m.season_id = ${targetSeasonId})
      ${leagueCondition(leagueKey)}
    WHERE ${rosterCondition()}
    GROUP BY u.external_player_id, u.name, u.id, pd.first_name, pd.last_name
    ORDER BY u.name ASC
  `;

  return rows.map((r) => ({
    externalPlayerId: r.external_player_id ? Number(r.external_player_id) : null,
    name: String(r.name || 'Unknown'),
    userId: String(r.user_id),
    firstName: r.first_name ? String(r.first_name) : undefined,
    lastName: r.last_name ? String(r.last_name) : undefined,
    totalDue: Number(r.total_due || 0),
    totalBonuses: Number(r.total_bonuses || 0),
    totalPaid: Number(r.total_paid || 0),
    balance: Number(r.balance || 0),
    matchesCount: Number(r.matches_count || 0),
    avgScore: Math.round(Number(r.avg_score || 0) * 10) / 10,
    maxScore: Number(r.max_score || 0),
    totalFaults: Number(r.total_faults || 0),
  }));
}

export async function getPlayerBalanceByExternalId(
  externalPlayerId: number,
  seasonId?: number,
  leagueKey?: string,
): Promise<PlayerBalance> {
  const targetSeasonId = seasonId ?? DEFAULT_SEASON_ID;

  const rows = await sql`
    SELECT
      COALESCE(SUM(CASE WHEN m.external_id IS NOT NULL THEN ${fineAmount(leagueKey)} ELSE 0 END), 0)::text as total_due,
      COALESCE(SUM(CASE WHEN m.external_id IS NOT NULL THEN mpr.bonus_received ELSE 0 END), 0)::text as total_bonuses,
      COALESCE(SUM(CASE WHEN m.external_id IS NOT NULL AND mpr.is_bonus_paid THEN mpr.bonus_received ELSE 0 END), 0)::text as paid_bonuses,
      COALESCE(SUM(CASE WHEN m.external_id IS NOT NULL AND mpr.is_paid THEN ${fineAmount(leagueKey)} ELSE 0 END), 0)::text as total_paid,
      (COALESCE(SUM(CASE WHEN m.external_id IS NOT NULL THEN ${fineAmount(leagueKey)} ELSE 0 END), 0) - COALESCE(SUM(CASE WHEN m.external_id IS NOT NULL AND mpr.is_paid THEN ${fineAmount(leagueKey)} ELSE 0 END), 0))::text as balance,
      COALESCE((
        SELECT SUM(COALESCE(smpr.streak_fine, 0))
        FROM match_player_results smpr
        JOIN matches sm ON smpr.match_id = sm.external_id
        WHERE smpr.user_id = u.id AND sm.season_id = ${targetSeasonId}
      ), 0)::text as streak_fines,
      COALESCE((
        SELECT SUM(CASE WHEN smpr.is_paid THEN COALESCE(smpr.streak_fine, 0) ELSE 0 END)
        FROM match_player_results smpr
        JOIN matches sm ON smpr.match_id = sm.external_id
        WHERE smpr.user_id = u.id AND sm.season_id = ${targetSeasonId}
      ), 0)::text as streak_fines_paid,
      COALESCE((
        SELECT COUNT(*)
        FROM match_player_results smpr
        JOIN matches sm ON smpr.match_id = sm.external_id
        WHERE smpr.user_id = u.id AND sm.season_id = ${targetSeasonId}
          AND COALESCE(smpr.streak_fine, 0) > 0
      ), 0)::text as streak_fines_count
    FROM users u
    LEFT JOIN match_player_results mpr ON u.id = mpr.user_id
    LEFT JOIN matches m ON mpr.match_id = m.external_id
      AND (m.season_id = ${targetSeasonId})
      ${leagueCondition(leagueKey)}
    WHERE u.external_player_id = ${externalPlayerId}
    GROUP BY u.external_player_id, u.id
  `;
  if (rows.length === 0) {
    return {
      totalDue: 0,
      totalBonuses: 0,
      paidBonuses: 0,
      totalPaid: 0,
      balance: 0,
      streakFines: 0,
      streakFinesPaid: 0,
      streakFinesCount: 0,
    };
  }
  return {
    totalDue: Number(rows[0].total_due || 0),
    totalBonuses: Number(rows[0].total_bonuses || 0),
    paidBonuses: Number(rows[0].paid_bonuses || 0),
    totalPaid: Number(rows[0].total_paid || 0),
    balance: Number(rows[0].balance || 0),
    streakFines: Number(rows[0].streak_fines || 0),
    streakFinesPaid: Number(rows[0].streak_fines_paid || 0),
    streakFinesCount: Number(rows[0].streak_fines_count || 0),
  };
}

export const getCachedPlayerBalance = unstable_cache(
  async (playerId: number, seasonId: number, leagueKey: string) => (
    getPlayerBalanceByExternalId(playerId, seasonId, leagueKey)
  ),
  ['player-balance'],
  { revalidate: SYNCED_DATA_REVALIDATE_SECONDS, tags: ['player-balance'] },
);

export async function getPlayerMatchResultsByExternalId(
  externalPlayerId: number,
  seasonId?: number,
  leagueKey?: string,
): Promise<PlayerMatchResult[]> {
  const targetSeasonId = seasonId ?? DEFAULT_SEASON_ID;

  const rows = await sql`
    SELECT 
      mpr.match_id,
      mpr.calculated_fine,
      COALESCE(mpr.streak_fine, 0) as streak_fine,
      mpr.bonus_received,
      mpr.is_paid,
      mpr.is_bonus_paid,
      mpr.faults,
      mpr."full",
      mpr.clean,
      mpr.total,
      mpr.avg,
      mpr.is_worst_player,
      mpr.is_under_600,
      mpr.is_team_under_limit,
      mpr.is_team_loss,
      COALESCE(mpr.full_faults_count, 0) as full_faults_count,
      COALESCE(mpr.second_to_last_faults_count, 0) as second_to_last_faults_count,
      COALESCE(mpr.special_faults_count, 0) as special_faults_count,
      COALESCE(mpr.faultless_streak, 0) as faultless_streak,
      mpr.substitution_role,
      m.date,
      m.opponent,
      m.is_home,
      m.league_name,
      m.league_id
    FROM match_player_results mpr
    JOIN users u ON mpr.user_id = u.id
    JOIN matches m ON mpr.match_id = m.external_id
    WHERE u.external_player_id = ${externalPlayerId}
      AND (m.season_id = ${targetSeasonId})
      ${leagueCondition(leagueKey)}
    ORDER BY m.date DESC
  `;

  return rows.map((r) => {
    const matchId = Number(r.match_id);
    return {
      matchId,
      calculatedFine: Number(r.calculated_fine || 0),
      streakFine: Number(r.streak_fine || 0),
      bonusReceived: Number(r.bonus_received || 0),
      isPaid: Boolean(r.is_paid),
      isBonusPaid: Boolean(r.is_bonus_paid),
      faults: Number(r.faults || 0),
      full: Number(r.full || 0),
      clean: Number(r.clean || 0),
      total: Number(r.total || 0),
      avg: Number(r.avg || 0),
      isWorstPlayer: Boolean(r.is_worst_player),
      isUnder600: Boolean(r.is_under_600),
      isTeamUnderLimit: Boolean(r.is_team_under_limit),
      isTeamLoss: Boolean(r.is_team_loss),
      fullFaultsCount: Number(r.full_faults_count || 0),
      secondToLastFaultsCount: Number(r.second_to_last_faults_count || 0),
      specialFaultsCount: Number(r.special_faults_count || 0),
      faultlessStreak: Number(r.faultless_streak || 0),
      substitutionRole: r.substitution_role === 'major' || r.substitution_role === 'minor'
        ? r.substitution_role
        : null,
      date: r.date ? new Date(r.date as string | Date).toISOString() : null,
      opponent: (r.opponent as string) || null,
      isHome: r.is_home === null ? null : Boolean(r.is_home),
      leagueName: (r.league_name as string) || null,
      leagueId: r.league_id != null ? Number(r.league_id) : null,
    };
  });
}

export const getCachedPlayerMatchResults = unstable_cache(
  async (playerId: number, seasonId: number, leagueKey: string) => (
    getPlayerMatchResultsByExternalId(playerId, seasonId, leagueKey)
  ),
  ['player-match-results'],
  { revalidate: SYNCED_DATA_REVALIDATE_SECONDS, tags: ['player-match-results'] },
);

/** Season matches this player has no result row for; `team_total_score` says which kind. */
export async function getPlayerMissingMatches(
  externalPlayerId: number,
  seasonId?: number,
  leagueKey?: string,
): Promise<MissingMatch[]> {
  const targetSeasonId = seasonId ?? DEFAULT_SEASON_ID;

  const rows = await sql`
    SELECT
      m.external_id,
      m.date,
      m.opponent,
      m.is_home,
      m.league_name,
      m.league_id,
      (m.team_total_score IS NOT NULL) AS is_played
    FROM matches m
    WHERE m.season_id = ${targetSeasonId}
      AND NOT EXISTS (
        SELECT 1
        FROM match_player_results mpr
        JOIN users u ON mpr.user_id = u.id
        WHERE mpr.match_id = m.external_id
          AND u.external_player_id = ${externalPlayerId}
      )
      ${leagueCondition(leagueKey, { includeUnassigned: true })}
    ORDER BY m.date ASC
  `;

  return rows.map((r) => ({
    matchId: Number(r.external_id),
    date: r.date ? new Date(String(r.date)).toISOString() : null,
    opponent: r.opponent ? String(r.opponent) : null,
    isHome: r.is_home === null ? null : Boolean(r.is_home),
    leagueName: r.league_name ? String(r.league_name) : null,
    leagueId: r.league_id === null ? null : Number(r.league_id),
    isPlayed: Boolean(r.is_played),
  }));
}

export const getCachedPlayerMissingMatches = unstable_cache(
  async (playerId: number, seasonId: number, leagueKey: string) => (
    getPlayerMissingMatches(playerId, seasonId, leagueKey)
  ),
  ['player-missing-matches'],
  { revalidate: SYNCED_DATA_REVALIDATE_SECONDS, tags: ['player-match-results'] },
);

export async function getMatchesByTeamId(
  teamId: number,
  seasonId: number,
  leagueIds?: number[],
  { includeUnassigned = true }: { includeUnassigned?: boolean } = {},
): Promise<MatchListItem[]> {
  let leagueFilter = sql``;
  if (leagueIds && leagueIds.length > 0) {
    // Rows with no league id are kept, as the JS filter this replaced did.
    leagueFilter = includeUnassigned
      ? sql`AND (league_id IS NULL OR league_id IN (${idList(leagueIds)}))`
      : sql`AND league_id IN (${idList(leagueIds)})`;
  }

  const rows = await sql`
    SELECT
      external_id as id,
      date as "startDate",
      opponent,
      is_home,
      location,
      round,
      team_total_score,
      opponent_total_score,
      team_match_points,
      opponent_match_points,
      league_name,
      league_id
    FROM matches
    WHERE season_id = ${seasonId}
    ${leagueFilter}
    ORDER BY date ASC
  `;

  return rows.map((r) => {
    const isHome = Boolean(r.is_home);
    return {
      id: Number(r.id),
      startDate: r.startDate ? new Date(r.startDate as string).toISOString() : '',
      opponent: String(r.opponent || ''),
      isHome,
      location: String(r.location || ''),
      round: r.round ? Number(r.round) : 0,
      teamTotalScore: r.team_total_score != null
        ? Number(r.team_total_score)
        : null,
      opponentTotalScore: r.opponent_total_score != null
        ? Number(r.opponent_total_score)
        : null,
      teamMatchPoints: r.team_match_points != null ? Number(r.team_match_points) : null,
      opponentMatchPoints: r.opponent_match_points != null
        ? Number(r.opponent_match_points)
        : null,
      leagueName: String(r.league_name || ''),
      leagueId: r.league_id ? Number(r.league_id) : undefined,
      // Map to MatchListItem compatibility
      homeName: String(isHome ? 'ŠK Železiarne Podbrezová' : r.opponent),
      awayName: String(isHome ? r.opponent : 'ŠK Železiarne Podbrezová'),
      homeId: isHome ? teamId : 0,
      awayId: isHome ? 0 : teamId,
    };
  });
}

export interface TeamBankBalance {
  total: number;
  /** Portion of the collected money not yet settled; withdrawals stay out of it. */
  unpaid: number;
  bonusesAwarded: number;
  bonusesPaid: number;
  withdrawals: number;
  /** Left over from the previous season; inside `total`, never inside `unpaid`. */
  openingBalance: number;
}

export interface UnpaidDebtor {
  name: string;
  amount: number;
}

export interface UnpaidDebtorAccount {
  userId: string;
  amount: number;
}

/**
 * The same debt as `getUnpaidDebtors()`, keyed by account rather than by display name so a
 * notification can be addressed. Current season, league-wide: the reminder asks what you owe
 * the bank this season, not what you owe it under one filter — which is also why
 * `fineAmount()` is called without a league and therefore counts the success gathering.
 * Debt left over from a closed season is settled by hand, never nagged about.
 */
export async function getUnpaidDebtorsByUser(): Promise<UnpaidDebtorAccount[]> {
  const rows = await sql`
    SELECT user_id::text AS user_id, SUM(amount)::numeric AS amount
    FROM (
      SELECT mpr.user_id AS user_id, ${fineAmount()} AS amount
      FROM match_player_results mpr
      JOIN matches m ON mpr.match_id = m.external_id
      WHERE ${seasonCondition()}
        AND mpr.is_paid = false

      UNION ALL

      SELECT tp.user_id AS user_id, tp.amount AS amount
      FROM trainer_payments tp
      JOIN matches m ON tp.match_id = m.external_id
      WHERE ${seasonCondition()}
        AND tp.is_paid = false
    ) debts
    GROUP BY user_id
    HAVING SUM(amount) > 0
    ORDER BY SUM(amount) DESC
  `;

  return rows.map((r) => ({
    userId: String(r.user_id),
    amount: Number(r.amount || 0),
  }));
}

/** Fixtures still ahead of us, for `nextHomeMatchDate()` to pick the payday out of. */
export async function getUpcomingFixtures(from: Date): Promise<Fixture[]> {
  const rows = await sql`
    SELECT date, is_home, league_id, team_total_score
    FROM matches
    WHERE date >= ${from.toISOString()}
      AND team_total_score IS NULL
    ORDER BY date ASC
  `;

  return rows.map((r) => ({
    date: r.date ? new Date(String(r.date)) : null,
    isHome: r.is_home === null ? null : Boolean(r.is_home),
    leagueId: r.league_id === null ? null : Number(r.league_id),
    teamTotalScore: r.team_total_score === null ? null : Number(r.team_total_score),
  }));
}

export interface UnsettledMatch {
  externalId: number;
  opponent: string | null;
  date: Date | null;
  unpaid: number;
}

/**
 * Played matches of the current season whose fines nobody has settled yet. A match whose
 * misses were never entered looks exactly like this, which is the point: the nag catches
 * both. Older seasons are out of scope — their leftovers would nag forever.
 */
export async function getUnsettledMatches(playedBefore: Date): Promise<UnsettledMatch[]> {
  const rows = await sql`
    SELECT
      m.external_id,
      m.opponent,
      m.date,
      SUM(${fineAmount()})::numeric AS unpaid
    FROM matches m
    JOIN match_player_results mpr ON mpr.match_id = m.external_id
    WHERE ${seasonCondition()}
      AND m.team_total_score IS NOT NULL
      AND m.date < ${playedBefore.toISOString()}
      AND mpr.is_paid = false
    GROUP BY m.external_id, m.opponent, m.date
    HAVING SUM(${fineAmount()}) > 0
    ORDER BY m.date ASC
  `;

  return rows.map((r) => ({
    externalId: Number(r.external_id),
    opponent: r.opponent ? String(r.opponent) : null,
    date: r.date ? new Date(String(r.date)) : null,
    unpaid: Number(r.unpaid || 0),
  }));
}

/** Everyone still owing money to the bank: players' fines plus trainers' payments. */
export async function getUnpaidDebtors(
  seasonId?: number,
  leagueKey?: string,
): Promise<UnpaidDebtor[]> {
  const targetSeasonId = seasonId ?? DEFAULT_SEASON_ID;

  const rows = await sql`
    SELECT name, SUM(amount)::numeric as amount
    FROM (
      SELECT
        COALESCE(NULLIF(CONCAT_WS(' ', pd.first_name, pd.last_name), ''), u.name) as name,
        ${fineAmount(leagueKey)} as amount
      FROM match_player_results mpr
      JOIN users u ON mpr.user_id = u.id
      LEFT JOIN LATERAL (
        SELECT sd.data->>'firstName' AS first_name, sd.data->>'lastName' AS last_name
        FROM scraped_data sd
        WHERE sd.type = 'player_detail' AND sd.external_id = u.external_player_id
        LIMIT 1
      ) pd ON true
      JOIN matches m ON mpr.match_id = m.external_id
      WHERE (m.season_id = ${targetSeasonId})
      ${leagueCondition(leagueKey)}
        AND mpr.is_paid = false

      UNION ALL

      SELECT u.name as name, tp.amount as amount
      FROM trainer_payments tp
      JOIN users u ON tp.user_id = u.id
      JOIN matches m ON tp.match_id = m.external_id
      WHERE (m.season_id = ${targetSeasonId})
      ${leagueCondition(leagueKey)}
        AND tp.is_paid = false
    ) debts
    GROUP BY name
    HAVING SUM(amount) > 0
    ORDER BY SUM(amount) DESC, name ASC
  `;

  return rows.map((r) => ({
    name: String(r.name || 'Unknown'),
    amount: Number(r.amount || 0),
  }));
}

/** Players whose earned bonus the bank has not handed over yet. */
export async function getUnpaidBonusReceivers(
  seasonId?: number,
  leagueKey?: string,
): Promise<UnpaidDebtor[]> {
  const targetSeasonId = seasonId ?? DEFAULT_SEASON_ID;

  const rows = await sql`
    SELECT
      COALESCE(NULLIF(CONCAT_WS(' ', pd.first_name, pd.last_name), ''), u.name) as name,
      SUM(mpr.bonus_received)::numeric as amount
    FROM match_player_results mpr
    JOIN users u ON mpr.user_id = u.id
    LEFT JOIN LATERAL (
      SELECT sd.data->>'firstName' AS first_name, sd.data->>'lastName' AS last_name
      FROM scraped_data sd
      WHERE sd.type = 'player_detail' AND sd.external_id = u.external_player_id
      LIMIT 1
    ) pd ON true
    JOIN matches m ON mpr.match_id = m.external_id
    WHERE (m.season_id = ${targetSeasonId})
    ${leagueCondition(leagueKey)}
      AND mpr.is_bonus_paid = false
      AND mpr.bonus_received > 0
    GROUP BY 1
    ORDER BY SUM(mpr.bonus_received) DESC, 1 ASC
  `;

  return rows.map((r) => ({
    name: String(r.name || 'Unknown'),
    amount: Number(r.amount || 0),
  }));
}

export async function getTeamBankBalance(
  seasonId?: number,
  leagueKey?: string,
): Promise<TeamBankBalance> {
  const targetSeasonId = seasonId ?? DEFAULT_SEASON_ID;

  const result = await sql`
    WITH player_totals AS (
      SELECT
        SUM(CASE WHEN mpr.is_paid THEN ${fineAmount(leagueKey)} ELSE 0 END) as paid_fines,
        SUM(${fineAmount(leagueKey)}) as all_fines,
        SUM(CASE WHEN mpr.is_bonus_paid THEN mpr.bonus_received ELSE 0 END) as paid_bonuses,
        SUM(mpr.bonus_received) as all_bonuses
      FROM match_player_results mpr
      JOIN matches m ON mpr.match_id = m.external_id
      WHERE (m.season_id = ${targetSeasonId})
      ${leagueCondition(leagueKey)}
    ),
    trainer_totals AS (
      SELECT
        SUM(CASE WHEN tp.is_paid THEN tp.amount ELSE 0 END) as paid_payments,
        SUM(tp.amount) as all_payments
      FROM trainer_payments tp
      JOIN matches m ON tp.match_id = m.external_id
      WHERE (m.season_id = ${targetSeasonId})
      ${leagueCondition(leagueKey)}
    ),
    withdrawal_totals AS (
      SELECT ${withdrawalTotal(targetSeasonId, leagueKey)} as withdrawn
    ),
    opening_totals AS (
      SELECT ${openingBalance(targetSeasonId, leagueKey)} as opening
    )
    SELECT
      (COALESCE(o.opening, 0) + COALESCE(p.all_fines, 0) + COALESCE(t.all_payments, 0)
        - COALESCE(p.all_bonuses, 0) - COALESCE(w.withdrawn, 0))::numeric as total,
      -- Unpaid answers who still owes the bank; a withdrawal is money already spent.
      (COALESCE(p.all_fines, 0) + COALESCE(t.all_payments, 0) - COALESCE(p.all_bonuses, 0)
        - (COALESCE(p.paid_fines, 0) + COALESCE(t.paid_payments, 0)
           - COALESCE(p.paid_bonuses, 0)))::numeric as unpaid,
      COALESCE(p.all_bonuses, 0)::numeric as bonuses_awarded,
      COALESCE(p.paid_bonuses, 0)::numeric as bonuses_paid,
      COALESCE(w.withdrawn, 0)::numeric as withdrawals,
      COALESCE(o.opening, 0)::numeric as opening_balance
    FROM player_totals p, trainer_totals t, withdrawal_totals w, opening_totals o
  `;

  return {
    total: Number(result[0].total || 0),
    unpaid: Number(result[0].unpaid || 0),
    bonusesAwarded: Number(result[0].bonuses_awarded || 0),
    bonusesPaid: Number(result[0].bonuses_paid || 0),
    withdrawals: Number(result[0].withdrawals || 0),
    openingBalance: Number(result[0].opening_balance || 0),
  };
}
