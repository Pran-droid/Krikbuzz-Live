import crypto from 'crypto';
import { pool, withTransaction } from '../db/pool';
import {
  BallRecord,
  buildNextBall,
  calculateRunRate,
  computeMatchFacts,
  formatOvers,
  MatchFacts,
  MatchRecord,
  SimulatedDeliveryInput,
} from '../domain/cricket';
import { MatchWsHub, serializeBallMessage } from '../ws/hub';
import {
  generateBallCommentary,
  generateInningsSummary,
  hasRecentViewerActivity,
} from './aiService';
import { getLeaderboard, settleOverPredictions } from './predictionService';
import { notifyWicketPush } from './pushService';

export class MatchError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export interface InningsSummaryRecord {
  innings: 1 | 2;
  cycle: number;
  summaryText: string;
  highlights: string[];
  createdAt: string;
}

function mapBallRow(row: Record<string, unknown>): BallRecord {
  const legalBalls = Number(row.legal_balls);
  const teamRuns = Number(row.team_runs);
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
    teamRuns,
    teamWickets: Number(row.team_wickets),
    legalBalls,
    overs: formatOvers(legalBalls),
    runRate: calculateRunRate(teamRuns, legalBalls),
    commentary: row.commentary ? String(row.commentary) : null,
    createdAt:
      row.created_at instanceof Date
        ? row.created_at.toISOString()
        : String(row.created_at),
  };
}

function mapMatchRow(row: Record<string, unknown>): MatchRecord {
  return {
    id: String(row.id),
    title: String(row.title),
    team_a: String(row.team_a),
    team_b: String(row.team_b),
    max_overs: Number(row.max_overs),
    status: row.status === 'completed' ? 'completed' : 'live',
    cycle: Number(row.cycle),
    next_seq: Number(row.next_seq),
    current_innings: Number(row.current_innings) === 2 ? 2 : 1,
    innings1_team: String(row.innings1_team),
    innings2_team: String(row.innings2_team),
    target: row.target === null || row.target === undefined ? null : Number(row.target),
    result_text: row.result_text ? String(row.result_text) : null,
  };
}

export async function getBallsSince(matchId: string, sinceSeq: number) {
  const matchCheck = await pool.query(`SELECT id FROM matches WHERE id = $1`, [matchId]);
  if (matchCheck.rowCount === 0) {
    throw new MatchError(404, 'Match not found.');
  }

  const res = await pool.query(
    `SELECT * FROM balls WHERE match_id = $1 AND seq > $2 ORDER BY seq ASC`,
    [matchId, sinceSeq],
  );
  return res.rows.map((r) => serializeBallMessage(mapBallRow(r)));
}

export async function getInningsSummaries(
  matchId: string,
  cycle: number,
): Promise<InningsSummaryRecord[]> {
  const res = await pool.query(
    `SELECT innings, cycle, summary_text, highlights, created_at
     FROM innings_summaries
     WHERE match_id = $1 AND cycle = $2
     ORDER BY innings ASC`,
    [matchId, cycle],
  );
  return res.rows.map((row) => ({
    innings: Number(row.innings) as 1 | 2,
    cycle: Number(row.cycle),
    summaryText: String(row.summary_text),
    highlights: Array.isArray(row.highlights) ? row.highlights.map(String) : [],
    createdAt: row.created_at.toISOString(),
  }));
}

export async function getMatchFactsById(matchId: string): Promise<{
  match: MatchRecord;
  facts: MatchFacts;
  summaries: InningsSummaryRecord[];
}> {
  const matchRes = await pool.query(`SELECT * FROM matches WHERE id = $1`, [matchId]);
  if (matchRes.rowCount === 0) {
    throw new MatchError(404, 'Match not found.');
  }
  const match = mapMatchRow(matchRes.rows[0]);
  const ballsRes = await pool.query(
    `SELECT * FROM balls WHERE match_id = $1 AND cycle = $2 ORDER BY seq ASC`,
    [match.id, match.cycle],
  );
  const cycleBalls = ballsRes.rows.map(mapBallRow);
  const facts = computeMatchFacts(match, cycleBalls);
  const summaries = await getInningsSummaries(match.id, match.cycle);
  return { match, facts, summaries };
}

export async function listMatchesWithSnapshot() {
  const res = await pool.query(
    `SELECT * FROM matches ORDER BY CASE WHEN id = 'demo' THEN 0 ELSE 1 END, id ASC`,
  );

  const items = await Promise.all(
    res.rows.map(async (raw) => {
      const match = mapMatchRow(raw);
      const ballsRes = await pool.query(
        `SELECT * FROM balls WHERE match_id = $1 AND cycle = $2 ORDER BY seq ASC`,
        [match.id, match.cycle],
      );
      const cycleBalls = ballsRes.rows.map(mapBallRow);
      const facts = computeMatchFacts(match, cycleBalls);
      const summaries = await getInningsSummaries(match.id, match.cycle);
      const latestSeq = Math.max(0, match.next_seq - 1);

      return {
        id: match.id,
        title: match.title,
        teamA: match.team_a,
        teamB: match.team_b,
        maxOvers: match.max_overs,
        status: match.status,
        cycle: match.cycle,
        latestSeq,
        currentInnings: facts.currentInnings,
        currentOver: facts.currentOver,
        nextPredictableOver: facts.nextPredictableOver,
        target: facts.target,
        requiredRuns: facts.requiredRuns,
        requiredRunRate: facts.requiredRunRate,
        resultText: facts.resultText,
        facts,
        inningsSummaries: summaries,
      };
    }),
  );

  return items;
}

export async function resetMatchCycle(
  matchId: string,
  hub?: MatchWsHub,
): Promise<{ cycle: number; seq: number }> {
  const result = await withTransaction(async (client) => {
    const matchRes = await client.query(
      `SELECT * FROM matches WHERE id = $1 FOR UPDATE`,
      [matchId],
    );
    if (matchRes.rowCount === 0) {
      throw new MatchError(404, 'Match not found.');
    }
    const match = mapMatchRow(matchRes.rows[0]);
    const newCycle = match.cycle + 1;

    await client.query(
      `UPDATE matches
       SET cycle = $2,
           status = 'live',
           current_innings = 1,
           target = NULL,
           result_text = NULL,
           updated_at = NOW()
       WHERE id = $1`,
      [matchId, newCycle],
    );

    // Keep current & immediately preceding cycle for short reconnects; prune older cycles so ?since=0 stays small
    await client.query(
      `DELETE FROM balls WHERE match_id = $1 AND cycle < $2`,
      [matchId, newCycle - 1],
    );

    return { cycle: newCycle, seq: Math.max(0, match.next_seq - 1) };
  });

  if (hub) {
    await hub.publishEvent(matchId, 'match_reset', {
      type: 'match_reset',
      matchId,
      cycle: result.cycle,
      seq: result.seq,
    });
  }

  return result;
}

export async function emitSimulatedBall(input: {
  matchId: string;
  override?: SimulatedDeliveryInput;
  hub?: MatchWsHub;
}): Promise<{
  ball: ReturnType<typeof serializeBallMessage>;
  facts: MatchFacts;
}> {
  const txResult = await withTransaction(async (client) => {
    let matchRes = await client.query(
      `SELECT * FROM matches WHERE id = $1 FOR UPDATE`,
      [input.matchId],
    );
    if (matchRes.rowCount === 0) {
      throw new MatchError(404, 'Match not found.');
    }

    let match = mapMatchRow(matchRes.rows[0]);

    // If match was already completed, seamlessly loop to next cycle
    if (match.status === 'completed') {
      const nextCycle = match.cycle + 1;
      await client.query(
        `UPDATE matches
         SET cycle = $2,
             status = 'live',
             current_innings = 1,
             target = NULL,
             result_text = NULL,
             updated_at = NOW()
         WHERE id = $1`,
        [match.id, nextCycle],
      );
      await client.query(
        `DELETE FROM balls WHERE match_id = $1 AND cycle < $2`,
        [match.id, nextCycle - 1],
      );
      matchRes = await client.query(`SELECT * FROM matches WHERE id = $1`, [match.id]);
      match = mapMatchRow(matchRes.rows[0]);
    }

    const ballsRes = await client.query(
      `SELECT * FROM balls WHERE match_id = $1 AND cycle = $2 ORDER BY seq ASC`,
      [match.id, match.cycle],
    );
    const cycleBalls = ballsRes.rows.map(mapBallRow);

    const seq = match.next_seq;
    const built = buildNextBall(match, cycleBalls, seq, input.override);
    const b = built.ball;

    const insertRes = await client.query(
      `INSERT INTO balls (
         match_id, cycle, seq, innings, over_num, ball_in_over, is_legal,
         batter, non_striker, bowler, runs_batter, runs_extras, extra_type,
         total_runs, is_wicket, wicket_type, dismissed_batter,
         team_runs, team_wickets, legal_balls
       )
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)
       RETURNING created_at`,
      [
        b.matchId,
        b.cycle,
        b.seq,
        b.innings,
        b.overNum,
        b.ballInOver,
        b.isLegal,
        b.batter,
        b.nonStriker,
        b.bowler,
        b.runsBatter,
        b.runsExtras,
        b.extraType,
        b.totalRuns,
        b.isWicket,
        b.wicketType,
        b.dismissedBatter,
        b.teamRuns,
        b.teamWickets,
        b.legalBalls,
      ],
    );

    const createdAt = insertRes.rows[0].created_at.toISOString();
    const fullBall: BallRecord = { ...b, createdAt };

    const nextInnings =
      b.innings === 1 && built.inningsEndedNow ? 2 : b.innings;
    const nextStatus = built.matchEndedNow ? 'completed' : 'live';

    await client.query(
      `UPDATE matches
       SET next_seq = $2,
           current_innings = $3,
           target = $4,
           status = $5,
           result_text = $6,
           updated_at = NOW()
       WHERE id = $1`,
      [
        match.id,
        seq + 1,
        nextInnings,
        built.newTarget,
        nextStatus,
        built.resultText,
      ],
    );

    let settledPredictions = 0;
    if (built.overCompletedNow) {
      settledPredictions = await settleOverPredictions(
        client,
        match.id,
        match.cycle,
        built.overCompletedNow.innings,
        built.overCompletedNow.overNum,
        built.overCompletedNow.overRuns,
      );
    }

    const updatedMatch: MatchRecord = {
      ...match,
      next_seq: seq + 1,
      current_innings: nextInnings,
      target: built.newTarget,
      status: nextStatus,
      result_text: built.resultText,
    };

    const updatedCycleBalls = [...cycleBalls, fullBall];
    const facts = computeMatchFacts(updatedMatch, updatedCycleBalls);

    return {
      fullBall,
      facts,
      inningsEndedNow: built.inningsEndedNow,
      overCompletedNow: built.overCompletedNow,
      settledPredictions,
    };
  });

  const ballMessage = serializeBallMessage(txResult.fullBall);

  // 1. Broadcast ball immediately (< 1s guarantee; zero LLM blocking)
  if (input.hub) {
    await input.hub.publishEvent(
      input.matchId,
      'ball',
      ballMessage,
      ballMessage.seq,
    );
  }

  // 2. Broadcast live leaderboard update if an over finished
  if (txResult.overCompletedNow && input.hub) {
    void getLeaderboard(input.matchId)
      .then((leaderboard) =>
        input.hub?.publishEvent(input.matchId, 'leaderboard', {
          type: 'leaderboard',
          matchId: input.matchId,
          leaderboard,
        }),
      )
      .catch(() => {});
  }

  // 3. Fire non-blocking AI commentary generation (only hit external LLM when viewers/tests are active)
  void (async () => {
    try {
      const activeAudience =
        (input.hub?.getConnectedCount(input.matchId) ?? 0) > 0 ||
        hasRecentViewerActivity() ||
        Boolean(input.override);
      const commentary = await generateBallCommentary(txResult.fullBall, {
        allowLlm: activeAudience,
      });
      await pool.query(
        `UPDATE balls SET commentary = $1 WHERE match_id = $2 AND seq = $3`,
        [commentary, input.matchId, txResult.fullBall.seq],
      );
      if (input.hub) {
        await input.hub.publishEvent(input.matchId, 'commentary', {
          type: 'commentary',
          matchId: input.matchId,
          seq: txResult.fullBall.seq,
          commentary,
        });
      }
    } catch (err) {
      console.warn('[ai] Ball commentary async error:', (err as Error).message);
    }
  })();

  // 4. Fire G2 AI innings summary with 3 highlights when innings ends
  if (txResult.inningsEndedNow) {
    void (async () => {
      try {
        const summary = await generateInningsSummary(
          txResult.facts,
          txResult.fullBall.innings,
        );
        await pool.query(
          `INSERT INTO innings_summaries (id, match_id, cycle, innings, summary_text, highlights)
           VALUES ($1, $2, $3, $4, $5, $6::jsonb)
           ON CONFLICT (match_id, cycle, innings) DO NOTHING`,
          [
            crypto.randomUUID(),
            input.matchId,
            txResult.fullBall.cycle,
            txResult.fullBall.innings,
            summary.summaryText,
            JSON.stringify(summary.highlights),
          ],
        );
        if (input.hub) {
          await input.hub.publishEvent(input.matchId, 'innings_summary', {
            type: 'innings_summary',
            matchId: input.matchId,
            cycle: txResult.fullBall.cycle,
            innings: txResult.fullBall.innings,
            summaryText: summary.summaryText,
            highlights: summary.highlights,
          });
        }
      } catch (err) {
        console.warn('[ai] Innings summary error:', (err as Error).message);
      }
    })();
  }

  // 5. Fire Bonus Web Push notification on wicket
  if (txResult.fullBall.isWicket) {
    void notifyWicketPush(txResult.fullBall);
  }

  return { ball: ballMessage, facts: txResult.facts };
}
