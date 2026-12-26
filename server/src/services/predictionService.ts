import crypto from 'crypto';
import { PoolClient } from 'pg';
import { pool } from '../db/pool';
import {
  BallRecord,
  computeMatchFacts,
  getBucketForRuns,
  isOverLockedForPrediction,
  MatchRecord,
  ORDERED_BUCKETS,
  PredictionBucket,
  scorePrediction,
} from '../domain/cricket';

export class PredictionError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export interface PredictionRecord {
  id: string;
  matchId: string;
  cycle: number;
  userId: string;
  innings: 1 | 2;
  over: number;
  bucket: PredictionBucket;
  pointsAwarded: number | null;
  settledAt: string | null;
  createdAt: string;
}

export interface LeaderboardEntry {
  rank: number;
  userId: string;
  name: string;
  points: number;
  predictionsCount: number;
  exactHits: number;
}

function mapBallRow(row: Record<string, unknown>): BallRecord {
  return {
    seq: Number(row.seq),
    matchId: String(row.match_id),
    cycle: Number(row.cycle),
    innings: Number(row.innings) as 1 | 2,
    overNum: Number(row.over_num),
    ballInOver: Number(row.ball_in_over),
    isLegal: Boolean(row.is_legal),
    batter: String(row.batter),
    nonStriker: String(row.non_striker),
    bowler: String(row.bowler),
    runsBatter: Number(row.runs_batter),
    runsExtras: Number(row.runs_extras),
    extraType: (row.extra_type as BallRecord['extraType']) ?? null,
    totalRuns: Number(row.total_runs),
    isWicket: Boolean(row.is_wicket),
    wicketType: row.wicket_type ? String(row.wicket_type) : null,
    dismissedBatter: row.dismissed_batter ? String(row.dismissed_batter) : null,
    teamRuns: Number(row.team_runs),
    teamWickets: Number(row.team_wickets),
    legalBalls: Number(row.legal_balls),
    overs: `${Math.floor(Number(row.legal_balls) / 6)}.${Number(row.legal_balls) % 6}`,
    runRate:
      Number(row.legal_balls) > 0
        ? Number(((Number(row.team_runs) * 6) / Number(row.legal_balls)).toFixed(2))
        : 0,
    commentary: row.commentary ? String(row.commentary) : null,
    createdAt:
      row.created_at instanceof Date
        ? row.created_at.toISOString()
        : String(row.created_at),
  };
}

export async function placePrediction(input: {
  matchId: string;
  userId: string;
  innings: number;
  over: number;
  bucket: string;
}): Promise<PredictionRecord> {
  const innings = Number(input.innings);
  const over = Number(input.over);
  const bucket = String(input.bucket ?? '') as PredictionBucket;

  if (!ORDERED_BUCKETS.includes(bucket)) {
    throw new PredictionError(400, "Bucket must be one of '0-5', '6-10', or '11+'.");
  }

  const matchRes = await pool.query(`SELECT * FROM matches WHERE id = $1`, [input.matchId]);
  if (matchRes.rowCount === 0) {
    throw new PredictionError(404, 'Match not found.');
  }
  const match = matchRes.rows[0] as MatchRecord;

  const ballsRes = await pool.query(
    `SELECT * FROM balls WHERE match_id = $1 AND cycle = $2 ORDER BY seq ASC`,
    [match.id, match.cycle],
  );
  const cycleBalls = ballsRes.rows.map(mapBallRow);
  const facts = computeMatchFacts(match, cycleBalls);

  const lockCheck = isOverLockedForPrediction(facts, innings, over);
  if (lockCheck.locked) {
    throw new PredictionError(409, lockCheck.reason || 'Over is already locked.');
  }

  try {
    const id = crypto.randomUUID();
    const insertRes = await pool.query(
      `INSERT INTO predictions (id, match_id, cycle, user_id, innings, over_num, bucket)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING *`,
      [id, match.id, match.cycle, input.userId, innings, over, bucket],
    );
    const row = insertRes.rows[0];
    return {
      id: row.id,
      matchId: row.match_id,
      cycle: Number(row.cycle),
      userId: row.user_id,
      innings: Number(row.innings) as 1 | 2,
      over: Number(row.over_num),
      bucket: row.bucket,
      pointsAwarded: row.points_awarded === null ? null : Number(row.points_awarded),
      settledAt: row.settled_at ? row.settled_at.toISOString() : null,
      createdAt: row.created_at.toISOString(),
    };
  } catch (err: unknown) {
    const pgErr = err as { code?: string };
    if (pgErr.code === '23505') {
      throw new PredictionError(
        409,
        `You already submitted a prediction for Innings ${innings} Over ${over}.`,
      );
    }
    throw err;
  }
}

export async function settleOverPredictions(
  client: PoolClient,
  matchId: string,
  cycle: number,
  innings: 1 | 2,
  overNum: number,
  overRuns: number,
): Promise<number> {
  const actualBucket = getBucketForRuns(overRuns);
  const pendingRes = await client.query(
    `SELECT id, bucket
     FROM predictions
     WHERE match_id = $1 AND cycle = $2 AND innings = $3 AND over_num = $4 AND settled_at IS NULL`,
    [matchId, cycle, innings, overNum],
  );

  if (pendingRes.rowCount === 0) return 0;

  let settledCount = 0;
  for (const row of pendingRes.rows) {
    const pts = scorePrediction(row.bucket as PredictionBucket, actualBucket);
    await client.query(
      `UPDATE predictions
       SET points_awarded = $1, settled_at = NOW()
       WHERE id = $2`,
      [pts, row.id],
    );
    settledCount += 1;
  }
  return settledCount;
}

export async function getUserPredictions(
  matchId: string,
  userId: string,
): Promise<PredictionRecord[]> {
  const matchRes = await pool.query(`SELECT cycle FROM matches WHERE id = $1`, [matchId]);
  if (matchRes.rowCount === 0) return [];
  const cycle = Number(matchRes.rows[0].cycle);

  const res = await pool.query(
    `SELECT * FROM predictions
     WHERE match_id = $1 AND cycle = $2 AND user_id = $3
     ORDER BY innings ASC, over_num ASC`,
    [matchId, cycle, userId],
  );
  return res.rows.map((row) => ({
    id: row.id,
    matchId: row.match_id,
    cycle: Number(row.cycle),
    userId: row.user_id,
    innings: Number(row.innings) as 1 | 2,
    over: Number(row.over_num),
    bucket: row.bucket,
    pointsAwarded: row.points_awarded === null ? null : Number(row.points_awarded),
    settledAt: row.settled_at ? row.settled_at.toISOString() : null,
    createdAt: row.created_at.toISOString(),
  }));
}

export async function getLeaderboard(matchId: string): Promise<LeaderboardEntry[]> {
  const res = await pool.query(
    `SELECT
       u.id AS user_id,
       u.name AS name,
       COALESCE(SUM(p.points_awarded), 0)::int AS points,
       COUNT(p.id)::int AS predictions_count,
       COUNT(*) FILTER (WHERE p.points_awarded = 10)::int AS exact_hits
     FROM predictions p
     JOIN users u ON u.id = p.user_id
     WHERE p.match_id = $1
     GROUP BY u.id, u.name
     ORDER BY points DESC, exact_hits DESC, predictions_count DESC, MIN(p.created_at) ASC
     LIMIT 50`,
    [matchId],
  );

  return res.rows.map((row, idx) => ({
    rank: idx + 1,
    userId: row.user_id,
    name: row.name,
    points: Number(row.points),
    predictionsCount: Number(row.predictions_count),
    exactHits: Number(row.exact_hits),
  }));
}
