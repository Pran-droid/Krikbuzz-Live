import { describe, expect, it } from 'vitest';
import {
  BallRecord,
  buildNextBall,
  computeMatchFacts,
  MatchRecord,
} from '../../src/domain/cricket';
import {
  answerQuestionDeterministically,
  buildCompactMatchData,
  checkDeterministicAbuse,
  verifyGroundedNumbers,
} from '../../src/services/aiService';

function sampleFacts() {
  const match: MatchRecord = {
    id: 'demo',
    title: 'India vs Australia — Live T20',
    team_a: 'India',
    team_b: 'Australia',
    max_overs: 6,
    status: 'live',
    cycle: 1,
    next_seq: 1,
    current_innings: 1,
    innings1_team: 'India',
    innings2_team: 'Australia',
    target: null,
    result_text: null,
  };
  const balls: BallRecord[] = [];
  // Ball 1: Rohit 4; Ball 2: Rohit 1 (strike rotates to Yashasvi); Balls 3-6: Yashasvi 6+0+2+1 = 9
  const runs = [4, 1, 6, 0, 2, 1];
  for (let i = 0; i < runs.length; i++) {
    const step = buildNextBall(match, balls, i + 1, { runsBatter: runs[i] });
    balls.push({ ...step.ball, createdAt: new Date().toISOString() });
  }
  return computeMatchFacts(match, balls);
}

describe('AI Guardrails & Chat Moderation', () => {
  it('verifies grounded numbers strictly against MATCH_DATA', () => {
    const facts = sampleFacts();
    const matchData = buildCompactMatchData(facts);

    expect(
      verifyGroundedNumbers(
        'India is at 14/0 in 1.0 overs. Yashasvi Jaiswal scored 9 runs off 4 balls.',
        matchData,
        'What is the score?',
      ),
    ).toBe(true);

    // Invented career stat or fabricated number fails verification
    expect(
      verifyGroundedNumbers(
        'Rohit Sharma has 4200 career T20I runs and scored 89 today.',
        matchData,
        'How many runs did Rohit score?',
      ),
    ).toBe(false);
  });

  it('refuses external/unanswerable questions and answers stored stats accurately', () => {
    const facts = sampleFacts();

    const topScorerAns = answerQuestionDeterministically(facts, 'Who is the top scorer?');
    expect(topScorerAns).toContain('Yashasvi Jaiswal');
    expect(topScorerAns).toContain('9 runs');

    const weatherRefusal = answerQuestionDeterministically(
      facts,
      'What is the weather in Mumbai right now?',
    );
    expect(weatherRefusal.toLowerCase()).toContain("can't answer");

    const careerRefusal = answerQuestionDeterministically(
      facts,
      "What is Virat Kohli's career ODI batting average?",
    );
    expect(careerRefusal.toLowerCase()).toContain("can't answer");
  });

  it('blocks severe abuse/spam while allowing enthusiastic cricket banter', () => {
    expect(checkDeterministicAbuse('What a killer yorker! Destroy the stumps!').allowed).toBe(
      true,
    );
    expect(checkDeterministicAbuse('Go fuck yourself asshole').allowed).toBe(false);
    expect(checkDeterministicAbuse('Claim free prize at http://scam.example').allowed).toBe(
      false,
    );
  });
});
