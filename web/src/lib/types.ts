export type ExtraType = 'wide' | 'noball' | 'bye' | 'legbye';
export type PredictionBucket = '0-5' | '6-10' | '11+';

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  role: 'fan' | 'admin';
}

export interface BallMessage {
  type?: 'ball';
  seq: number;
  matchId: string;
  cycle: number;
  innings: 1 | 2;
  overNum: number;
  over?: number;
  ballInOver: number;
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
  ended: boolean;
  batters: BatterStat[];
  bowlers: BowlerStat[];
  overTotals: Record<number, number>;
}

export interface InningsSummary {
  innings: 1 | 2;
  cycle: number;
  summaryText: string;
  highlights: string[];
  createdAt?: string;
}

export interface MatchSnapshot {
  id: string;
  title: string;
  teamA: string;
  teamB: string;
  maxOvers: number;
  status: 'live' | 'completed';
  cycle: number;
  latestSeq: number;
  currentInnings: 1 | 2;
  currentOver: number;
  nextPredictableOver: { innings: 1 | 2; over: number } | null;
  target: number | null;
  requiredRuns: number | null;
  requiredRunRate: number | null;
  resultText: string | null;
  facts: {
    innings1: InningsState;
    innings2: InningsState | null;
  };
  inningsSummaries: InningsSummary[];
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

export interface ChatMessage {
  id: string;
  matchId: string;
  userId: string;
  userName: string;
  text: string;
  createdAt: string;
}
