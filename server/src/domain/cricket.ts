import { getRosterForTeam } from './matchTemplates';

export type ExtraType = 'wide' | 'noball' | 'bye' | 'legbye';
export type PredictionBucket = '0-5' | '6-10' | '11+';

export interface MatchRecord {
  id: string;
  title: string;
  team_a: string;
  team_b: string;
  max_overs: number;
  status: 'live' | 'completed';
  cycle: number;
  next_seq: number;
  current_innings: 1 | 2;
  innings1_team: string;
  innings2_team: string;
  target: number | null;
  result_text: string | null;
}

export interface BallRecord {
  seq: number;
  matchId: string;
  cycle: number;
  innings: 1 | 2;
  overNum: number; // 1-based over number
  ballInOver: number; // 1-6 slot
  isLegal: boolean;
  batter: string;
  nonStriker: string;
  bowler: string;
  runsBatter: number;
  runsExtras: number;
  extraType: ExtraType | null;
  totalRuns: number;
  isWicket: boolean;
  wicketType: string | null;
  dismissedBatter: string | null;
  teamRuns: number;
  teamWickets: number;
  legalBalls: number;
  overs: string;
  runRate: number;
  commentary: string | null;
  createdAt: string;
}

export interface BatterStat {
  name: string;
  runs: number;
  balls: number;
  fours: number;
  sixes: number;
  strikeRate: number;
  out: boolean;
  dismissal: string | null;
  order: number;
}

export interface BowlerStat {
  name: string;
  balls: number;
  overs: string;
  maidens: number;
  runs: number;
  wickets: number;
  economy: number;
}

export interface FallOfWicket {
  wicket: number;
  score: number;
  overs: string;
  batter: string;
  dismissal: string;
}

export interface InningsState {
  innings: 1 | 2;
  battingTeam: string;
  bowlingTeam: string;
  runs: number;
  wickets: number;
  legalBalls: number;
  overs: string;
  runRate: number;
  extras: {
    total: number;
    wide: number;
    noball: number;
    bye: number;
    legbye: number;
  };
  striker: string;
  nonStriker: string;
  currentBowler: string;
  lastBallWasNoBall: boolean;
  ended: boolean;
  batters: BatterStat[];
  bowlers: BowlerStat[];
  fallOfWickets: FallOfWicket[];
  overTotals: Record<number, number>;
  overLegalCounts: Record<number, number>;
  overStarted: Set<number>;
}

export interface MatchFacts {
  matchId: string;
  title: string;
  cycle: number;
  status: 'live' | 'completed';
  maxOvers: number;
  currentInnings: 1 | 2;
  currentOver: number;
  nextPredictableOver: { innings: 1 | 2; over: number } | null;
  target: number | null;
  requiredRuns: number | null;
  requiredRunRate: number | null;
  resultText: string | null;
  innings1: InningsState;
  innings2: InningsState | null;
  topScorers: Array<{ innings: 1 | 2; team: string; name: string; runs: number; balls: number; strikeRate: number }>;
  topWicketTakers: Array<{ innings: 1 | 2; team: string; name: string; wickets: number; runs: number; overs: string; economy: number }>;
  recentBalls: Array<{
    seq: number;
    innings: number;
    overBall: string;
    batter: string;
    bowler: string;
    totalRuns: number;
    extraType: ExtraType | null;
    isWicket: boolean;
    wicketType: string | null;
  }>;
}

export interface SimulatedDeliveryInput {
  runsBatter?: number;
  runsExtras?: number;
  extraType?: ExtraType | null;
  isWicket?: boolean;
  wicketType?: string | null;
}

export const ORDERED_BUCKETS: PredictionBucket[] = ['0-5', '6-10', '11+'];

export function formatOvers(legalBalls: number): string {
  const safeBalls = Math.max(0, Math.trunc(legalBalls));
  return `${Math.floor(safeBalls / 6)}.${safeBalls % 6}`;
}

export function calculateRunRate(runs: number, legalBalls: number): number {
  if (legalBalls <= 0) return 0;
  return Number(((runs * 6) / legalBalls).toFixed(2));
}

export function getBucketForRuns(runs: number): PredictionBucket {
  if (runs <= 5) return '0-5';
  if (runs <= 10) return '6-10';
  return '11+';
}

export function scorePrediction(
  predicted: PredictionBucket,
  actual: PredictionBucket,
): number {
  const predIdx = ORDERED_BUCKETS.indexOf(predicted);
  const actIdx = ORDERED_BUCKETS.indexOf(actual);
  if (predIdx === -1 || actIdx === -1) return 0;
  const diff = Math.abs(predIdx - actIdx);
  if (diff === 0) return 10;
  if (diff === 1) return 3;
  return 0;
}

export function deriveInningsState(
  innings: 1 | 2,
  battingTeam: string,
  bowlingTeam: string,
  maxOvers: number,
  target: number | null,
  inningsBalls: BallRecord[],
): InningsState {
  const battingRoster = getRosterForTeam(battingTeam);
  const bowlingRoster = getRosterForTeam(bowlingTeam);

  let runs = 0;
  let wickets = 0;
  let legalBalls = 0;
  const extras = { total: 0, wide: 0, noball: 0, bye: 0, legbye: 0 };

  let striker = battingRoster.batters[0];
  let nonStriker = battingRoster.batters[1];
  let nextBatterIdx = 2;

  const batterMap = new Map<string, BatterStat>();
  let orderCounter = 1;
  const ensureBatter = (name: string): BatterStat => {
    let entry = batterMap.get(name);
    if (!entry) {
      entry = {
        name,
        runs: 0,
        balls: 0,
        fours: 0,
        sixes: 0,
        strikeRate: 0,
        out: false,
        dismissal: null,
        order: orderCounter++,
      };
      batterMap.set(name, entry);
    }
    return entry;
  };

  ensureBatter(striker);
  ensureBatter(nonStriker);

  const bowlerMap = new Map<string, { balls: number; runs: number; wickets: number; maidens: number }>();
  const ensureBowler = (name: string) => {
    let entry = bowlerMap.get(name);
    if (!entry) {
      entry = { balls: 0, runs: 0, wickets: 0, maidens: 0 };
      bowlerMap.set(name, entry);
    }
    return entry;
  };

  const overTotals: Record<number, number> = {};
  const overBowlerRuns: Record<number, number> = {};
  const overLegalCounts: Record<number, number> = {};
  const overBowlerName: Record<number, string> = {};
  const overStarted = new Set<number>();
  const fallOfWickets: FallOfWicket[] = [];

  let lastBallWasNoBall = false;

  for (const ball of inningsBalls) {
    overStarted.add(ball.overNum);
    overBowlerName[ball.overNum] = ball.bowler;

    // Ensure recorded batters appear accurately even on custom overrides
    if (!batterMap.has(ball.batter)) {
      ensureBatter(ball.batter);
    }
    if (!batterMap.has(ball.nonStriker)) {
      ensureBatter(ball.nonStriker);
    }
    striker = ball.batter;
    nonStriker = ball.nonStriker;

    const batStat = ensureBatter(ball.batter);
    const bowlStat = ensureBowler(ball.bowler);

    runs += ball.totalRuns;
    overTotals[ball.overNum] = (overTotals[ball.overNum] ?? 0) + ball.totalRuns;

    if (ball.extraType) {
      extras.total += ball.runsExtras;
      extras[ball.extraType] += ball.runsExtras;
    }

    // Batter stats: wides are not balls faced; noballs count as ball faced
    if (ball.extraType !== 'wide') {
      batStat.balls += 1;
      batStat.runs += ball.runsBatter;
      if (ball.runsBatter === 4) batStat.fours += 1;
      if (ball.runsBatter === 6) batStat.sixes += 1;
      batStat.strikeRate =
        batStat.balls > 0 ? Number(((batStat.runs * 100) / batStat.balls).toFixed(2)) : 0;
    }

    // Bowler runs exclude byes and legbyes
    const bowlerConceded =
      ball.extraType === 'bye' || ball.extraType === 'legbye'
        ? ball.runsBatter
        : ball.totalRuns;
    bowlStat.runs += bowlerConceded;
    overBowlerRuns[ball.overNum] = (overBowlerRuns[ball.overNum] ?? 0) + bowlerConceded;

    if (ball.isLegal) {
      legalBalls += 1;
      bowlStat.balls += 1;
      overLegalCounts[ball.overNum] = (overLegalCounts[ball.overNum] ?? 0) + 1;
    }

    // Determine runs ran between wickets for strike rotation
    let ranRuns = ball.runsBatter;
    if (ball.extraType === 'wide') {
      ranRuns = Math.max(0, ball.runsExtras - 1);
    } else if (ball.extraType === 'bye' || ball.extraType === 'legbye') {
      ranRuns = ball.runsExtras;
    }

    if (ball.isWicket) {
      wickets += 1;
      const outName = ball.dismissedBatter || striker;
      const outStat = ensureBatter(outName);
      outStat.out = true;
      outStat.dismissal = ball.wicketType || 'out';

      if (ball.wicketType !== 'run out') {
        bowlStat.wickets += 1;
      }

      fallOfWickets.push({
        wicket: wickets,
        score: runs,
        overs: formatOvers(legalBalls),
        batter: outName,
        dismissal: `${ball.wicketType || 'out'} b ${ball.bowler}`,
      });

      if (wickets < 10) {
        const incoming =
          battingRoster.batters[nextBatterIdx] ?? `${battingTeam} Batter ${nextBatterIdx + 1}`;
        nextBatterIdx += 1;
        ensureBatter(incoming);
        if (outName === nonStriker) {
          nonStriker = incoming;
        } else {
          striker = incoming;
        }
      }
    } else if (ranRuns % 2 === 1) {
      [striker, nonStriker] = [nonStriker, striker];
    }

    // Over completion check
    if (ball.isLegal && legalBalls % 6 === 0) {
      if ((overBowlerRuns[ball.overNum] ?? 0) === 0) {
        bowlStat.maidens += 1;
      }
      [striker, nonStriker] = [nonStriker, striker];
    }

    lastBallWasNoBall = ball.extraType === 'noball';
  }

  const completedOvers = Math.floor(legalBalls / 6);
  const currentOverNum = Math.min(maxOvers, completedOvers + 1);
  const currentBowler =
    bowlingRoster.bowlers[(currentOverNum - 1) % bowlingRoster.bowlers.length];

  const batters = Array.from(batterMap.values()).sort((a, b) => a.order - b.order);
  const bowlers: BowlerStat[] = Array.from(bowlerMap.entries()).map(([name, s]) => ({
    name,
    balls: s.balls,
    overs: formatOvers(s.balls),
    maidens: s.maidens,
    runs: s.runs,
    wickets: s.wickets,
    economy: s.balls > 0 ? Number(((s.runs * 6) / s.balls).toFixed(2)) : 0,
  }));

  const ended =
    wickets >= 10 ||
    legalBalls >= maxOvers * 6 ||
    (innings === 2 && target !== null && runs >= target);

  return {
    innings,
    battingTeam,
    bowlingTeam,
    runs,
    wickets,
    legalBalls,
    overs: formatOvers(legalBalls),
    runRate: calculateRunRate(runs, legalBalls),
    extras,
    striker,
    nonStriker,
    currentBowler,
    lastBallWasNoBall,
    ended,
    batters,
    bowlers,
    fallOfWickets,
    overTotals,
    overLegalCounts,
    overStarted,
  };
}

export function computeMatchFacts(match: MatchRecord, cycleBalls: BallRecord[]): MatchFacts {
  const inn1Balls = cycleBalls.filter((b) => b.innings === 1);
  const inn2Balls = cycleBalls.filter((b) => b.innings === 2);

  const innings1 = deriveInningsState(
    1,
    match.innings1_team,
    match.innings2_team,
    match.max_overs,
    null,
    inn1Balls,
  );

  const computedTarget = innings1.ended ? innings1.runs + 1 : match.target;
  const hasInn2Started = match.current_innings === 2 || inn2Balls.length > 0 || innings1.ended;

  const innings2 = hasInn2Started
    ? deriveInningsState(
        2,
        match.innings2_team,
        match.innings1_team,
        match.max_overs,
        computedTarget,
        inn2Balls,
      )
    : null;

  const activeInnings: 1 | 2 =
    innings2 && (match.current_innings === 2 || innings1.ended) ? 2 : 1;
  const activeState = activeInnings === 2 && innings2 ? innings2 : innings1;

  const currentOver = Math.min(
    match.max_overs,
    Math.floor(activeState.legalBalls / 6) + 1,
  );

  let nextPredictableOver: { innings: 1 | 2; over: number } | null = null;
  if (match.status !== 'completed' && !(activeInnings === 2 && activeState.ended)) {
    // Find earliest unstarted over in active innings, or over 1 of innings 2
    let candidate: number | null = null;
    for (let o = 1; o <= match.max_overs; o++) {
      if (!activeState.overStarted.has(o)) {
        candidate = o;
        break;
      }
    }
    if (candidate !== null) {
      nextPredictableOver = { innings: activeInnings, over: candidate };
    } else if (activeInnings === 1) {
      nextPredictableOver = { innings: 2, over: 1 };
    }
  }

  let requiredRuns: number | null = null;
  let requiredRunRate: number | null = null;
  if (activeInnings === 2 && computedTarget !== null && innings2) {
    requiredRuns = Math.max(0, computedTarget - innings2.runs);
    const ballsRemaining = Math.max(0, match.max_overs * 6 - innings2.legalBalls);
    requiredRunRate =
      ballsRemaining > 0 && requiredRuns > 0
        ? Number(((requiredRuns * 6) / ballsRemaining).toFixed(2))
        : 0;
  }

  const topScorers: MatchFacts['topScorers'] = [];
  for (const state of [innings1, innings2].filter(Boolean) as InningsState[]) {
    const sorted = [...state.batters].sort((a, b) => b.runs - a.runs || a.balls - b.balls);
    for (const b of sorted.slice(0, 3)) {
      topScorers.push({
        innings: state.innings,
        team: state.battingTeam,
        name: b.name,
        runs: b.runs,
        balls: b.balls,
        strikeRate: b.strikeRate,
      });
    }
  }
  topScorers.sort((a, b) => b.runs - a.runs || a.balls - b.balls);

  const topWicketTakers: MatchFacts['topWicketTakers'] = [];
  for (const state of [innings1, innings2].filter(Boolean) as InningsState[]) {
    const sorted = [...state.bowlers].sort((a, b) => b.wickets - a.wickets || a.runs - b.runs);
    for (const bw of sorted.slice(0, 3)) {
      topWicketTakers.push({
        innings: state.innings,
        team: state.bowlingTeam,
        name: bw.name,
        wickets: bw.wickets,
        runs: bw.runs,
        overs: bw.overs,
        economy: bw.economy,
      });
    }
  }
  topWicketTakers.sort((a, b) => b.wickets - a.wickets || a.runs - b.runs);

  const recentBalls = cycleBalls.slice(-12).map((b) => ({
    seq: b.seq,
    innings: b.innings,
    overBall: `${b.overNum - 1}.${b.ballInOver}`,
    batter: b.batter,
    bowler: b.bowler,
    totalRuns: b.totalRuns,
    extraType: b.extraType,
    isWicket: b.isWicket,
    wicketType: b.wicketType,
  }));

  return {
    matchId: match.id,
    title: match.title,
    cycle: match.cycle,
    status: match.status,
    maxOvers: match.max_overs,
    currentInnings: activeInnings,
    currentOver,
    nextPredictableOver,
    target: computedTarget,
    requiredRuns,
    requiredRunRate,
    resultText: match.result_text,
    innings1,
    innings2,
    topScorers,
    topWicketTakers,
    recentBalls,
  };
}

export function isOverLockedForPrediction(
  facts: MatchFacts,
  innings: number,
  overNum: number,
): { locked: boolean; reason?: string } {
  if (facts.status === 'completed') {
    return { locked: true, reason: 'Match is already completed.' };
  }
  if (innings !== 1 && innings !== 2) {
    return { locked: true, reason: 'Innings must be 1 or 2.' };
  }
  if (!Number.isInteger(overNum) || overNum < 1 || overNum > facts.maxOvers) {
    return {
      locked: true,
      reason: `Over must be an integer between 1 and ${facts.maxOvers}.`,
    };
  }
  if (innings < facts.currentInnings) {
    return { locked: true, reason: `Innings ${innings} has already concluded.` };
  }
  if (innings === 1 && facts.innings1.ended) {
    return { locked: true, reason: 'Innings 1 has already concluded.' };
  }
  if (innings === 2 && facts.innings2?.ended) {
    return { locked: true, reason: 'Innings 2 has already concluded.' };
  }

  const targetState = innings === 1 ? facts.innings1 : facts.innings2;
  if (targetState) {
    if (targetState.overStarted.has(overNum)) {
      return { locked: true, reason: `Innings ${innings} Over ${overNum} has already started.` };
    }
    const highestStarted = targetState.overStarted.size
      ? Math.max(...Array.from(targetState.overStarted))
      : 0;
    if (overNum <= highestStarted) {
      return { locked: true, reason: `Innings ${innings} Over ${overNum} is locked.` };
    }
  }

  return { locked: false };
}

export function pickRandomDelivery(isFreeHit: boolean): SimulatedDeliveryInput {
  const r = Math.random();
  // Keep extras realistic (~8%) and wickets realistic (~6%, respecting free hits)
  if (r < 0.04) {
    return { runsBatter: 0, runsExtras: 1, extraType: 'wide', isWicket: false };
  }
  if (r < 0.065) {
    const batOnNb = Math.random() < 0.35 ? 4 : Math.random() < 0.5 ? 1 : 0;
    return { runsBatter: batOnNb, runsExtras: 1, extraType: 'noball', isWicket: false };
  }
  if (r < 0.085) {
    return {
      runsBatter: 0,
      runsExtras: 1,
      extraType: Math.random() < 0.5 ? 'bye' : 'legbye',
      isWicket: false,
    };
  }
  if (r < 0.145) {
    if (isFreeHit) {
      return { runsBatter: 1, runsExtras: 0, extraType: null, isWicket: false };
    }
    const wicketTypes = ['caught', 'bowled', 'lbw', 'caught behind', 'run out'];
    const wicketType = wicketTypes[Math.floor(Math.random() * wicketTypes.length)];
    return { runsBatter: 0, runsExtras: 0, extraType: null, isWicket: true, wicketType };
  }
  if (r < 0.40) return { runsBatter: 0, runsExtras: 0, extraType: null, isWicket: false };
  if (r < 0.72) return { runsBatter: 1, runsExtras: 0, extraType: null, isWicket: false };
  if (r < 0.82) return { runsBatter: 2, runsExtras: 0, extraType: null, isWicket: false };
  if (r < 0.93) return { runsBatter: 4, runsExtras: 0, extraType: null, isWicket: false };
  return { runsBatter: 6, runsExtras: 0, extraType: null, isWicket: false };
}

export function buildNextBall(
  match: MatchRecord,
  cycleBalls: BallRecord[],
  seq: number,
  override?: SimulatedDeliveryInput,
): {
  ball: Omit<BallRecord, 'createdAt'>;
  inningsEndedNow: boolean;
  matchEndedNow: boolean;
  overCompletedNow: { innings: 1 | 2; overNum: number; overRuns: number } | null;
  newTarget: number | null;
  resultText: string | null;
} {
  const facts = computeMatchFacts(match, cycleBalls);
  const innings: 1 | 2 =
    facts.innings1.ended && match.current_innings === 1 ? 2 : facts.currentInnings;
  const state = innings === 2 && facts.innings2 ? facts.innings2 : facts.innings1;

  const input = override ?? pickRandomDelivery(state.lastBallWasNoBall);
  const extraType = input.extraType ?? null;
  const isLegal = extraType !== 'wide' && extraType !== 'noball';

  let runsBatter = Math.max(0, Math.trunc(input.runsBatter ?? 0));
  let runsExtras = Math.max(0, Math.trunc(input.runsExtras ?? 0));

  if (extraType === 'wide') {
    runsBatter = 0;
    if (runsExtras < 1) runsExtras = 1;
  } else if (extraType === 'noball') {
    if (runsExtras < 1) runsExtras = 1;
  } else if (extraType === 'bye' || extraType === 'legbye') {
    runsBatter = 0;
    if (runsExtras < 1) runsExtras = 1;
  } else {
    runsExtras = 0;
  }

  const totalRuns = runsBatter + runsExtras;
  const isWicket = Boolean(input.isWicket) && extraType !== 'wide' && extraType !== 'noball';
  const wicketType = isWicket ? input.wicketType || 'caught' : null;
  const dismissedBatter = isWicket ? state.striker : null;

  const overNum = Math.floor(state.legalBalls / 6) + 1;
  const ballInOver = (state.legalBalls % 6) + 1;
  const newLegalBalls = state.legalBalls + (isLegal ? 1 : 0);
  const newTeamRuns = state.runs + totalRuns;
  const newTeamWickets = state.wickets + (isWicket ? 1 : 0);

  const ball: Omit<BallRecord, 'createdAt'> = {
    seq,
    matchId: match.id,
    cycle: match.cycle,
    innings,
    overNum,
    ballInOver,
    isLegal,
    batter: state.striker,
    nonStriker: state.nonStriker,
    bowler: state.currentBowler,
    runsBatter,
    runsExtras,
    extraType,
    totalRuns,
    isWicket,
    wicketType,
    dismissedBatter,
    teamRuns: newTeamRuns,
    teamWickets: newTeamWickets,
    legalBalls: newLegalBalls,
    overs: formatOvers(newLegalBalls),
    runRate: calculateRunRate(newTeamRuns, newLegalBalls),
    commentary: null,
  };

  const target = innings === 2 ? facts.target : null;
  const inningsEndedNow =
    newTeamWickets >= 10 ||
    newLegalBalls >= match.max_overs * 6 ||
    (innings === 2 && target !== null && newTeamRuns >= target);

  const overLegalCountAfter = (state.overLegalCounts[overNum] ?? 0) + (isLegal ? 1 : 0);
  const overRunsAfter = (state.overTotals[overNum] ?? 0) + totalRuns;
  const overCompletedNow =
    (isLegal && overLegalCountAfter >= 6) || inningsEndedNow
      ? { innings, overNum, overRuns: overRunsAfter }
      : null;

  let newTarget: number | null = facts.target;
  if (innings === 1 && inningsEndedNow) {
    newTarget = newTeamRuns + 1;
  }

  let matchEndedNow = false;
  let resultText: string | null = null;
  if (innings === 2 && inningsEndedNow && newTarget !== null) {
    matchEndedNow = true;
    if (newTeamRuns >= newTarget) {
      const wicketsLeft = 10 - newTeamWickets;
      resultText = `${match.innings2_team} won by ${wicketsLeft} wicket${wicketsLeft === 1 ? '' : 's'}`;
    } else if (newTeamRuns === newTarget - 1) {
      resultText = 'Match tied!';
    } else {
      const margin = newTarget - 1 - newTeamRuns;
      resultText = `${match.innings1_team} won by ${margin} run${margin === 1 ? '' : 's'}`;
    }
  }

  return {
    ball,
    inningsEndedNow,
    matchEndedNow,
    overCompletedNow,
    newTarget,
    resultText,
  };
}
