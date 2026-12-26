import { describe, expect, it } from 'vitest';
import {
  BallRecord,
  buildNextBall,
  calculateRunRate,
  computeMatchFacts,
  formatOvers,
  getBucketForRuns,
  isOverLockedForPrediction,
  MatchRecord,
  scorePrediction,
} from '../../src/domain/cricket';

function baseMatch(maxOvers = 6): MatchRecord {
  return {
    id: 'demo',
    title: 'India vs Australia — Live T20',
    team_a: 'India',
    team_b: 'Australia',
    max_overs: maxOvers,
    status: 'live',
    cycle: 1,
    next_seq: 1,
    current_innings: 1,
    innings1_team: 'India',
    innings2_team: 'Australia',
    target: null,
    result_text: null,
  };
}

describe('Cricket Domain Engine', () => {
  it('formats overs using legal balls only and guards zero division on run rate', () => {
    expect(formatOvers(0)).toBe('0.0');
    expect(formatOvers(1)).toBe('0.1');
    expect(formatOvers(6)).toBe('1.0');
    expect(formatOvers(14)).toBe('2.2');
    expect(calculateRunRate(0, 0)).toBe(0);
    expect(calculateRunRate(18, 12)).toBe(9);
  });

  it('does not increment legalBalls on wides and no-balls, but includes runs in over totals', () => {
    const match = baseMatch(2);
    const balls: BallRecord[] = [];

    // Ball 1: Wide (+1)
    const step1 = buildNextBall(match, balls, 1, {
      extraType: 'wide',
      runsExtras: 1,
    });
    expect(step1.ball.isLegal).toBe(false);
    expect(step1.ball.legalBalls).toBe(0);
    expect(step1.ball.overs).toBe('0.0');
    expect(step1.ball.teamRuns).toBe(1);
    balls.push({ ...step1.ball, createdAt: new Date().toISOString() });

    // Ball 2: No-ball with 4 off the bat (+5 total)
    const step2 = buildNextBall(match, balls, 2, {
      extraType: 'noball',
      runsBatter: 4,
      runsExtras: 1,
    });
    expect(step2.ball.isLegal).toBe(false);
    expect(step2.ball.legalBalls).toBe(0);
    expect(step2.ball.totalRuns).toBe(5);
    expect(step2.ball.teamRuns).toBe(6);
    balls.push({ ...step2.ball, createdAt: new Date().toISOString() });

    // Ball 3: Leg-bye (+1, legal ball!)
    const step3 = buildNextBall(match, balls, 3, {
      extraType: 'legbye',
      runsExtras: 1,
    });
    expect(step3.ball.isLegal).toBe(true);
    expect(step3.ball.legalBalls).toBe(1);
    expect(step3.ball.overs).toBe('0.1');
    expect(step3.ball.teamRuns).toBe(7);
    balls.push({ ...step3.ball, createdAt: new Date().toISOString() });

    const facts = computeMatchFacts(match, balls);
    expect(facts.innings1.runs).toBe(7);
    expect(facts.innings1.legalBalls).toBe(1);
    expect(facts.innings1.extras.wide).toBe(1);
    expect(facts.innings1.extras.noball).toBe(1);
    expect(facts.innings1.extras.legbye).toBe(1);
    expect(facts.innings1.overTotals[1]).toBe(7);
  });

  it('completes an over after 6 legal balls, settles overRuns, and rotates strike/bowler', () => {
    const match = baseMatch(2);
    const balls: BallRecord[] = [];
    for (let i = 1; i <= 6; i++) {
      const res = buildNextBall(match, balls, i, { runsBatter: i === 6 ? 4 : 1 });
      balls.push({ ...res.ball, createdAt: new Date().toISOString() });
      if (i < 6) {
        expect(res.overCompletedNow).toBeNull();
      } else {
        expect(res.overCompletedNow).toEqual({ innings: 1, overNum: 1, overRuns: 9 });
      }
    }

    const facts = computeMatchFacts(match, balls);
    expect(facts.innings1.overs).toBe('1.0');
    expect(facts.currentOver).toBe(2);
    expect(facts.nextPredictableOver).toEqual({ innings: 1, over: 2 });
  });

  it('locks predictions once the over starts and scores buckets accurately', () => {
    const match = baseMatch(4);
    const balls: BallRecord[] = [];

    // Before ball 1, Over 1 is open
    let facts = computeMatchFacts(match, balls);
    expect(isOverLockedForPrediction(facts, 1, 1).locked).toBe(false);

    // Bowl first ball (even a wide) -> Over 1 locks immediately, Over 2 remains open
    const step1 = buildNextBall(match, balls, 1, { extraType: 'wide', runsExtras: 1 });
    balls.push({ ...step1.ball, createdAt: new Date().toISOString() });
    facts = computeMatchFacts(match, balls);
    expect(isOverLockedForPrediction(facts, 1, 1).locked).toBe(true);
    expect(isOverLockedForPrediction(facts, 1, 2).locked).toBe(false);

    // Bucket mapping & scoring (10 exact, 3 adjacent, 0 miss)
    expect(getBucketForRuns(0)).toBe('0-5');
    expect(getBucketForRuns(5)).toBe('0-5');
    expect(getBucketForRuns(6)).toBe('6-10');
    expect(getBucketForRuns(10)).toBe('6-10');
    expect(getBucketForRuns(11)).toBe('11+');

    expect(scorePrediction('0-5', '0-5')).toBe(10);
    expect(scorePrediction('0-5', '6-10')).toBe(3);
    expect(scorePrediction('11+', '6-10')).toBe(3);
    expect(scorePrediction('0-5', '11+')).toBe(0);
    expect(scorePrediction('11+', '0-5')).toBe(0);
  });

  it('ends innings 1 at max overs, sets target, and ends match when innings 2 chases target', () => {
    let match = baseMatch(1); // 1 over per innings
    const balls: BallRecord[] = [];

    // Innings 1: 6 balls x 2 runs = 12 runs, target = 13
    for (let i = 1; i <= 6; i++) {
      const res = buildNextBall(match, balls, i, { runsBatter: 2 });
      balls.push({ ...res.ball, createdAt: new Date().toISOString() });
      if (i === 6) {
        expect(res.inningsEndedNow).toBe(true);
        expect(res.newTarget).toBe(13);
      }
    }

    match = { ...match, current_innings: 2, target: 13 };
    // Innings 2: two sixes + 1 single = 13 -> match ends on ball 3!
    const r1 = buildNextBall(match, balls, 7, { runsBatter: 6 });
    balls.push({ ...r1.ball, createdAt: new Date().toISOString() });
    const r2 = buildNextBall(match, balls, 8, { runsBatter: 6 });
    balls.push({ ...r2.ball, createdAt: new Date().toISOString() });
    const r3 = buildNextBall(match, balls, 9, { runsBatter: 1 });
    expect(r3.matchEndedNow).toBe(true);
    expect(r3.resultText).toContain('Australia won by 10 wickets');
  });
});
