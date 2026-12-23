import type { ExtraType } from './domain/cricket.js';
import type { PredictionBucket } from './domain/predictions.js';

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
  extraType: ExtraType;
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
  emittedAt: number;
  createdAt: string;
}

export interface CommentaryEvent {
  type: 'commentary';
  matchId: string;
  seq: number;
  commentary: string;
  provider: string;
  createdAt: string;
}

export interface ChatEvent {
  type: 'chat';
  matchId: string;
  id: string;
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

export interface LeaderboardEvent {
  type: 'leaderboard';
  matchId: string;
  leaderboard: LeaderboardEntry[];
  createdAt: string;
}

export interface PredictionScoredEvent {
  type: 'prediction_scored';
  matchId: string;
  innings: number;
  over: number;
  actualRuns: number;
  actualBucket: PredictionBucket;
  scoredCount: number;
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

export interface InningsSummaryEvent {
  type: 'innings_summary';
  matchId: string;
  innings: number;
  summary: InningsSummary;
  createdAt: string;
}

export interface MatchResetEvent {
  type: 'match_reset';
  matchId: string;
  loopCount: number;
  lastSeq: number;
  teamA: string;
  teamB: string;
  status: 'live';
  resultText: string | null;
  createdAt: string;
}

export interface MatchStatusEvent {
  type: 'match_status';
  matchId: string;
  status: 'live' | 'innings_break' | 'completed';
  currentInnings: number;
  currentOver: number;
  battingTeam: string;
  bowlingTeam: string;
  target: number | null;
  resultText?: string | null;
  createdAt: string;
}

export type WsOutboundEvent =
  | BallEvent
  | CommentaryEvent
  | ChatEvent
  | LeaderboardEvent
  | PredictionScoredEvent
  | InningsSummaryEvent
  | MatchResetEvent
  | MatchStatusEvent
  | { type: 'pong'; ts: number };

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

export interface BattingRow {
  name: string;
  runs: number;
  balls: number;
  fours: number;
  sixes: number;
  strikeRate: number;
  out: boolean;
  dismissal: string | null;
}

export interface BowlingRow {
  name: string;
  legalBalls: number;
  overs: string;
  runs: number;
  wickets: number;
  economy: number;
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
  totalLegalBalls: number;
  maxOvers: number;
  battingTable: BattingRow[];
  bowlingTable: BowlingRow[];
  partnerships: Array<{ wicketNumber: number; runs: number; balls: number }>;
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
  fallOfWickets: Array<{ wicketNumber: number; score: number; over: string; batter: string; bowler: string; dismissal: string | null }>;
  topScorer: BattingRow | null;
  bestBowler: BowlingRow | null;
}
