export interface AuthUser {
  id: string;
  email: string;
  name: string;
  role: 'fan' | 'admin';
}

export interface BallEvent {
  type: 'ball';
  matchId: string;
  seq: number;
  loopCount: number;
  innings: number;
  over: number;
  ballInOver: number;
  batter: string;
  bowler: string;
  runsOffBat: number;
  extras: number;
  extraType: 'wide' | 'noball' | 'bye' | 'legbye' | null;
  totalRuns: number;
  runs: number;
  wickets: number;
  legalBalls: number;
  overs: string;
  runRate: number;
  target: number | null;
  requiredRunRate: number | null;
  outcome: string;
  isLegal: boolean;
  isWicket: boolean;
  dismissalType: string | null;
  commentary: string | null;
  emittedAt?: number;
  createdAt: string;
}

export interface InningsSummary {
  innings: number;
  battingTeam: string;
  bowlingTeam: string;
  runs: number;
  wickets: number;
  overs: string;
  runRate: number;
  highlights: string[];
  topBatter: { name: string; runs: number; balls: number } | null;
  bestBowler: { name: string; wickets: number; runs: number; overs: string } | null;
  endReason: string;
  generatedBy: string;
  createdAt: string;
}

export interface MatchSnapshot {
  id: string;
  title: string;
  teamA: string;
  teamB: string;
  status: 'live' | 'innings_break' | 'completed';
  maxOvers: number;
  currentInnings: number;
  currentOver: number;
  battingTeam: string;
  bowlingTeam: string;
  target: number | null;
  loopCount: number;
  lastSeq: number;
  runs: number;
  wickets: number;
  legalBalls: number;
  overs: string;
  runRate: number;
  requiredRunRate: number | null;
  inningsSummary1: InningsSummary | null;
  inningsSummary2: InningsSummary | null;
  recentBalls: BallEvent[];
  currentStriker: string | null;
  currentBowler: string | null;
  updatedAt: string;
}

export interface ChatMessage {
  id: string;
  matchId: string;
  userId: string;
  userName: string;
  text: string;
  createdAt: string;
}

export interface LeaderboardEntry {
  userId: string;
  name: string;
  points: number;
  exactHits: number;
  adjacentHits: number;
  totalPredictions: number;
  rank: number;
}

export type PredictionBucket = '0-5' | '6-10' | '11+';

export interface UserPrediction {
  id: string;
  innings: number;
  over: number;
  bucket: PredictionBucket;
  points: number | null;
  scored: boolean;
  createdAt: string;
}

export interface GroundedFacts {
  matchId: string;
  title: string;
  status: string;
  currentInnings: number;
  battingTeam: string;
  bowlingTeam: string;
  score: number;
  wickets: number;
  overs: string;
  runRate: number;
  target: number | null;
  requiredRunRate: number | null;
  battingTable: Array<{
    name: string;
    runs: number;
    balls: number;
    fours: number;
    sixes: number;
    strikeRate: number;
    out: boolean;
    dismissal: string | null;
  }>;
  bowlingTable: Array<{
    name: string;
    overs: string;
    runs: number;
    wickets: number;
    economy: number;
  }>;
  last6Balls: Array<{
    seq: number;
    overBall: string;
    batter: string;
    bowler: string;
    outcome: string;
    totalRuns: number;
    isWicket: boolean;
  }>;
  overByOverRuns: Array<{ innings: number; over: number; overNumber: number; runs: number; wickets: number }>;
  topScorer: { name: string; runs: number; balls: number; fours: number; sixes: number; strikeRate: number } | null;
  bestBowler: { name: string; overs: string; runs: number; wickets: number; economy: number } | null;
}

export interface AskResponse {
  answer: string;
  groundedFacts: GroundedFacts;
  refused: boolean;
}

export type ConnectionState = 'connecting' | 'live' | 'reconnecting' | 'offline';
