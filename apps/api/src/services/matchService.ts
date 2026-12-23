import crypto from 'node:crypto';
import type { Database, QueryExecutor } from '../db/index.js';
import {
  applyDelivery,
  computeRequiredRunRate,
  computeRunRate,
  formatBallOutcome,
  formatOvers,
  type ExtraType,
  type RawDelivery,
} from '../domain/cricket.js';
import { scorePrediction, type PredictionBucket } from '../domain/predictions.js';
import type {
  BallEvent,
  BattingRow,
  BowlingRow,
  GroundedFacts,
  InningsSummary,
  LeaderboardEntry,
  MatchSnapshot,
} from '../types.js';

interface MatchRow {
  id: string;
  title: string;
  team_a: string;
  team_b: string;
  status: 'live' | 'innings_break' | 'completed';
  max_overs: number;
  current_innings: number;
  current_over: number;
  batting_team: string;
  bowling_team: string;
  target: number | null;
  innings_summary_1: InningsSummary | null;
  innings_summary_2: InningsSummary | null;
  loop_count: number;
  last_seq: number;
  updated_at: string | Date;
}

interface BallRow {
  match_id: string;
  seq: number;
  loop_count: number;
  innings: number;
  over: number;
  ball_in_over: number;
  batter: string;
  bowler: string;
  runs_off_bat: number;
  extras: number;
  extra_type: ExtraType;
  total_runs: number;
  is_legal: boolean;
  is_wicket: boolean;
  dismissal_type: string | null;
  score_runs: number;
  score_wickets: number;
  legal_balls_total: number;
  overs_display: string;
  run_rate: string | number;
  commentary: string | null;
  created_at: string | Date;
}

function toIso(value: string | Date): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

export function mapBallRow(row: BallRow, target: number | null, maxOvers: number): BallEvent {
  const runs = Number(row.score_runs);
  const legalBalls = Number(row.legal_balls_total);
  const createdIso = toIso(row.created_at);
  return {
    type: 'ball',
    matchId: row.match_id,
    seq: Number(row.seq),
    loopCount: Number(row.loop_count),
    innings: Number(row.innings),
    over: Number(row.over),
    ballInOver: Number(row.ball_in_over),
    batter: row.batter,
    bowler: row.bowler,
    runsOffBat: Number(row.runs_off_bat),
    extras: Number(row.extras),
    extraType: row.extra_type ?? null,
    totalRuns: Number(row.total_runs),
    runs,
    wickets: Number(row.score_wickets),
    legalBalls,
    overs: row.overs_display,
    runRate: Number(row.run_rate),
    target,
    requiredRunRate: computeRequiredRunRate(target, runs, legalBalls, maxOvers),
    outcome: formatBallOutcome({
      runsOffBat: Number(row.runs_off_bat),
      extras: Number(row.extras),
      extraType: row.extra_type ?? null,
      isWicket: Boolean(row.is_wicket),
    }),
    isLegal: Boolean(row.is_legal),
    isWicket: Boolean(row.is_wicket),
    dismissalType: row.dismissal_type ?? null,
    commentary: row.commentary ?? null,
    emittedAt: new Date(createdIso).getTime(),
    createdAt: createdIso,
  };
}

export async function matchExists(db: Database, matchId: string): Promise<boolean> {
  const res = await db.query<{ id: string }>('SELECT id FROM matches WHERE id = $1', [matchId]);
  return res.rows.length > 0;
}

export async function getMatchRow(db: QueryExecutor, matchId: string): Promise<MatchRow | null> {
  const res = await db.query<MatchRow>('SELECT * FROM matches WHERE id = $1', [matchId]);
  return res.rows[0] ?? null;
}

export async function getBallsSince(
  db: Database,
  matchId: string,
  since: number,
  limit = 500,
): Promise<BallEvent[]> {
  const match = await getMatchRow(db, matchId);
  if (!match) return [];

  const res = await db.query<BallRow>(
    `SELECT * FROM balls
     WHERE match_id = $1 AND seq > $2
     ORDER BY seq ASC
     LIMIT $3`,
    [matchId, since, limit],
  );
  return res.rows.map((r) =>
    mapBallRow(r, Number(r.innings) === 2 ? match.target : null, Number(match.max_overs)),
  );
}

export async function getRecentLoopBalls(
  db: Database,
  matchId: string,
  loopCount: number,
  innings: number,
  limit = 18,
): Promise<BallEvent[]> {
  const match = await getMatchRow(db, matchId);
  if (!match) return [];

  const res = await db.query<BallRow>(
    `SELECT * FROM balls
     WHERE match_id = $1 AND loop_count = $2 AND innings = $3
     ORDER BY seq DESC
     LIMIT $4`,
    [matchId, loopCount, innings, limit],
  );
  return res.rows
    .reverse()
    .map((r) => mapBallRow(r, innings === 2 ? match.target : null, Number(match.max_overs)));
}

export async function getMatchSnapshot(db: Database, matchId: string): Promise<MatchSnapshot | null> {
  const match = await getMatchRow(db, matchId);
  if (!match) return null;

  const recentBalls = await getRecentLoopBalls(
    db,
    matchId,
    Number(match.loop_count),
    Number(match.current_innings),
    24,
  );
  const lastBall = recentBalls[recentBalls.length - 1] ?? null;
  const runs = lastBall ? lastBall.runs : 0;
  const wickets = lastBall ? lastBall.wickets : 0;
  const legalBalls = lastBall ? lastBall.legalBalls : 0;
  const target = match.target === null ? null : Number(match.target);

  return {
    id: match.id,
    title: match.title,
    teamA: match.team_a,
    teamB: match.team_b,
    status: match.status,
    maxOvers: Number(match.max_overs),
    currentInnings: Number(match.current_innings),
    currentOver: Number(match.current_over),
    battingTeam: match.batting_team,
    bowlingTeam: match.bowling_team,
    target,
    loopCount: Number(match.loop_count),
    lastSeq: Number(match.last_seq),
    runs,
    wickets,
    legalBalls,
    overs: formatOvers(legalBalls),
    runRate: computeRunRate(runs, legalBalls),
    requiredRunRate: computeRequiredRunRate(target, runs, legalBalls, Number(match.max_overs)),
    inningsSummary1: match.innings_summary_1 ?? null,
    inningsSummary2: match.innings_summary_2 ?? null,
    recentBalls,
    currentStriker: lastBall?.batter ?? null,
    currentBowler: lastBall?.bowler ?? null,
    updatedAt: toIso(match.updated_at),
  };
}

export async function getAllMatchSnapshots(db: Database): Promise<MatchSnapshot[]> {
  const res = await db.query<{ id: string }>('SELECT id FROM matches ORDER BY id ASC');
  const snapshots: MatchSnapshot[] = [];
  for (const row of res.rows) {
    const snap = await getMatchSnapshot(db, row.id);
    if (snap) snapshots.push(snap);
  }
  return snapshots;
}

export async function getBallsCountInOver(
  db: Database,
  matchId: string,
  loopCount: number,
  innings: number,
  over: number,
): Promise<number> {
  const res = await db.query<{ cnt: string }>(
    `SELECT COUNT(*)::text AS cnt FROM balls
     WHERE match_id = $1 AND loop_count = $2 AND innings = $3 AND over = $4`,
    [matchId, loopCount, innings, over],
  );
  return Number.parseInt(res.rows[0]?.cnt ?? '0', 10);
}

export async function getLeaderboard(db: Database, matchId: string): Promise<LeaderboardEntry[]> {
  const scoped = await db.query<{
    user_id: string;
    name: string;
    points: string;
    exact_hits: string;
    adjacent_hits: string;
    total_predictions: string;
  }>(
    `SELECT
       p.user_id,
       u.name,
       COALESCE(SUM(p.points), 0)::text AS points,
       COUNT(*) FILTER (WHERE p.scored = TRUE AND p.points = 10)::text AS exact_hits,
       COUNT(*) FILTER (WHERE p.scored = TRUE AND p.points = 3)::text AS adjacent_hits,
       COUNT(*)::text AS total_predictions
     FROM predictions p
     JOIN users u ON u.id = p.user_id
     WHERE p.match_id = $1
     GROUP BY p.user_id, u.name
     ORDER BY COALESCE(SUM(p.points), 0) DESC,
              COUNT(*) FILTER (WHERE p.scored = TRUE AND p.points = 10) DESC,
              u.name ASC`,
    [matchId],
  );

  return scoped.rows.map((row, idx) => ({
    userId: row.user_id,
    name: row.name,
    points: Number.parseInt(row.points, 10),
    exactHits: Number.parseInt(row.exact_hits, 10),
    adjacentHits: Number.parseInt(row.adjacent_hits, 10),
    totalPredictions: Number.parseInt(row.total_predictions, 10),
    rank: idx + 1,
  }));
}

export async function getUserPredictions(db: Database, matchId: string, userId: string) {
  const res = await db.query<{
    id: string;
    innings: number;
    over: number;
    bucket: PredictionBucket;
    points: number | null;
    scored: boolean;
    created_at: string | Date;
  }>(
    `SELECT id, innings, over, bucket, points, scored, created_at
     FROM predictions
     WHERE match_id = $1 AND user_id = $2
     ORDER BY innings DESC, over DESC`,
    [matchId, userId],
  );
  return res.rows.map((r) => ({
    id: r.id,
    innings: Number(r.innings),
    over: Number(r.over),
    bucket: r.bucket,
    points: r.points === null ? null : Number(r.points),
    scored: Boolean(r.scored),
    createdAt: toIso(r.created_at),
  }));
}

export interface RecordBallInput extends RawDelivery {
  batter: string;
  bowler: string;
}

export interface RecordBallResult {
  ball: BallEvent;
  overScored: {
    innings: number;
    over: number;
    actualRuns: number;
    actualBucket: PredictionBucket;
    scoredCount: number;
  } | null;
  inningsEnded: boolean;
  inningsEndReason: 'all_out' | 'max_overs' | 'target_chased' | null;
  matchStatus: 'live' | 'innings_break' | 'completed';
  target: number | null;
  battingTeam: string;
  bowlingTeam: string;
  loopCount: number;
  innings: number;
  resultText: string | null;
}

/**
 * Persists a single ball, advances match state, and scores any completed over's
 * predictions atomically inside ONE PostgreSQL transaction.
 */
export async function recordBallTransaction(
  db: Database,
  matchId: string,
  input: RecordBallInput,
): Promise<RecordBallResult> {
  return db.withTransaction(async (tx) => {
    // 1. Lock match row & atomically increment monotonic seq counter
    const matchRes = await tx.query<MatchRow>(
      `UPDATE matches
       SET last_seq = last_seq + 1, updated_at = NOW()
       WHERE id = $1
       RETURNING *`,
      [matchId],
    );
    const match = matchRes.rows[0];
    if (!match) {
      throw new Error(`Match not found: ${matchId}`);
    }

    const seq = Number(match.last_seq);
    const loopCount = Number(match.loop_count);
    const innings = Number(match.current_innings);
    const maxOvers = Number(match.max_overs);
    const target = innings === 2 && match.target !== null ? Number(match.target) : null;

    // 2. Read current innings totals from latest ball in this loop & innings
    const lastRes = await tx.query<{
      score_runs: number;
      score_wickets: number;
      legal_balls_total: number;
    }>(
      `SELECT score_runs, score_wickets, legal_balls_total
       FROM balls
       WHERE match_id = $1 AND loop_count = $2 AND innings = $3
       ORDER BY seq DESC
       LIMIT 1`,
      [matchId, loopCount, innings],
    );

    const prevState = lastRes.rows[0]
      ? {
          runs: Number(lastRes.rows[0].score_runs),
          wickets: Number(lastRes.rows[0].score_wickets),
          legalBalls: Number(lastRes.rows[0].legal_balls_total),
        }
      : { runs: 0, wickets: 0, legalBalls: 0 };

    // 3. Compute exact deterministic cricket transition
    const next = applyDelivery(prevState, input, maxOvers, target);
    const emittedAt = Date.now();
    const createdAtIso = new Date(emittedAt).toISOString();

    // 4. Insert ball row
    await tx.query(
      `INSERT INTO balls (
         match_id, seq, loop_count, innings, over, ball_in_over,
         batter, bowler, runs_off_bat, extras, extra_type, total_runs,
         is_legal, is_wicket, dismissal_type,
         score_runs, score_wickets, legal_balls_total, overs_display, run_rate,
         commentary, created_at
       ) VALUES (
         $1, $2, $3, $4, $5, $6,
         $7, $8, $9, $10, $11, $12,
         $13, $14, $15,
         $16, $17, $18, $19, $20,
         NULL, $21
       )`,
      [
        matchId,
        seq,
        loopCount,
        innings,
        next.over,
        next.ballInOver,
        input.batter,
        input.bowler,
        input.runsOffBat,
        input.extras,
        input.extraType,
        next.totalRuns,
        next.isLegal,
        input.isWicket,
        input.dismissalType,
        next.scoreRuns,
        next.scoreWickets,
        next.legalBallsTotal,
        next.oversDisplay,
        next.runRate,
        createdAtIso,
      ],
    );

    // 5. Score predictions for this over if over completed or innings ended
    let overScored: RecordBallResult['overScored'] = null;
    if (next.overCompleted || next.inningsEnded) {
      const overRunsRes = await tx.query<{ sum_runs: string }>(
        `SELECT COALESCE(SUM(total_runs), 0)::text AS sum_runs
         FROM balls
         WHERE match_id = $1 AND loop_count = $2 AND innings = $3 AND over = $4`,
        [matchId, loopCount, innings, next.over],
      );
      const actualRuns = Number.parseInt(overRunsRes.rows[0]?.sum_runs ?? '0', 10);

      const unscoredRes = await tx.query<{ id: string; bucket: PredictionBucket }>(
        `SELECT id, bucket
         FROM predictions
         WHERE match_id = $1 AND innings = $2 AND over = $3 AND scored = FALSE`,
        [matchId, innings, next.over],
      );

      let actualBucket: PredictionBucket = '0-5';
      if (actualRuns > 10) actualBucket = '11+';
      else if (actualRuns > 5) actualBucket = '6-10';

      for (const pred of unscoredRes.rows) {
        const result = scorePrediction(pred.bucket, actualRuns);
        actualBucket = result.actualBucket;
        await tx.query(
          `UPDATE predictions SET points = $1, scored = TRUE WHERE id = $2`,
          [result.points, pred.id],
        );
      }

      overScored = {
        innings,
        over: next.over,
        actualRuns,
        actualBucket,
        scoredCount: unscoredRes.rows.length,
      };
    }

    // 6. Update match state (handle innings break / match completion)
    let newStatus: 'live' | 'innings_break' | 'completed' = 'live';
    let newTarget: number | null = match.target === null ? null : Number(match.target);
    let newCurrentOver = Math.floor(next.legalBallsTotal / 6);
    let resultText: string | null = null;

    if (next.inningsEnded) {
      newCurrentOver = Math.min(maxOvers, next.over + 1);
      if (innings === 1) {
        newStatus = 'innings_break';
        newTarget = next.scoreRuns + 1;
      } else {
        newStatus = 'completed';
        if (target !== null && next.scoreRuns >= target) {
          const wicketsLeft = Math.max(1, 10 - next.scoreWickets);
          resultText = `${match.batting_team} won by ${wicketsLeft} wicket${wicketsLeft === 1 ? '' : 's'}`;
        } else if (target !== null && next.scoreRuns === target - 1) {
          resultText = 'Match tied!';
        } else if (target !== null) {
          const margin = target - 1 - next.scoreRuns;
          resultText = `${match.bowling_team} won by ${margin} run${margin === 1 ? '' : 's'}`;
        }
      }
    }

    await tx.query(
      `UPDATE matches
       SET status = $2, current_over = $3, target = $4, updated_at = NOW()
       WHERE id = $1`,
      [matchId, newStatus, newCurrentOver, newTarget],
    );

    const ballEvent: BallEvent = {
      type: 'ball',
      matchId,
      seq,
      loopCount,
      innings,
      over: next.over,
      ballInOver: next.ballInOver,
      batter: input.batter,
      bowler: input.bowler,
      runsOffBat: input.runsOffBat,
      extras: input.extras,
      extraType: input.extraType,
      totalRuns: next.totalRuns,
      runs: next.scoreRuns,
      wickets: next.scoreWickets,
      legalBalls: next.legalBallsTotal,
      overs: next.oversDisplay,
      runRate: next.runRate,
      target,
      requiredRunRate: computeRequiredRunRate(target, next.scoreRuns, next.legalBallsTotal, maxOvers),
      outcome: next.outcome,
      isLegal: next.isLegal,
      isWicket: input.isWicket,
      dismissalType: input.dismissalType,
      commentary: null,
      emittedAt,
      createdAt: createdAtIso,
    };

    return {
      ball: ballEvent,
      overScored,
      inningsEnded: next.inningsEnded,
      inningsEndReason: next.inningsEndReason,
      matchStatus: newStatus,
      target: newTarget,
      battingTeam: match.batting_team,
      bowlingTeam: match.bowling_team,
      loopCount,
      innings,
      resultText,
    };
  });
}

export async function startSecondInnings(db: Database, matchId: string): Promise<MatchRow | null> {
  const res = await db.query<MatchRow>(
    `UPDATE matches
     SET status = 'live',
         current_innings = 2,
         current_over = 0,
         batting_team = team_b,
         bowling_team = team_a,
         updated_at = NOW()
     WHERE id = $1 AND status = 'innings_break'
     RETURNING *`,
    [matchId],
  );
  return res.rows[0] ?? null;
}

/**
 * Resets match scoreboard for the next live demo loop while keeping `last_seq`
 * STRICTLY monotonically increasing so reconnecting clients never see seq collisions.
 */
export async function resetMatchForNextLoop(db: Database, matchId: string): Promise<MatchRow | null> {
  return db.withTransaction(async (tx) => {
    await tx.query('DELETE FROM predictions WHERE match_id = $1', [matchId]);
    const res = await tx.query<MatchRow>(
      `UPDATE matches
       SET status = 'live',
           current_innings = 1,
           current_over = 0,
           batting_team = team_a,
           bowling_team = team_b,
           target = NULL,
           innings_summary_1 = NULL,
           innings_summary_2 = NULL,
           loop_count = loop_count + 1,
           updated_at = NOW()
       WHERE id = $1
       RETURNING *`,
      [matchId],
    );
    return res.rows[0] ?? null;
  });
}

export async function saveBallCommentary(
  db: Database,
  matchId: string,
  seq: number,
  commentary: string,
): Promise<void> {
  await db.query(
    `UPDATE balls SET commentary = $3 WHERE match_id = $1 AND seq = $2`,
    [matchId, seq, commentary],
  );
}

export async function saveInningsSummary(
  db: Database,
  matchId: string,
  innings: number,
  summary: InningsSummary,
): Promise<void> {
  const col = innings === 1 ? 'innings_summary_1' : 'innings_summary_2';
  await db.query(
    `UPDATE matches SET ${col} = $2::jsonb, updated_at = NOW() WHERE id = $1`,
    [matchId, JSON.stringify(summary)],
  );
}

export async function saveChatMessage(
  db: Database,
  matchId: string,
  userId: string,
  userName: string,
  text: string,
) {
  const id = crypto.randomUUID();
  const res = await db.query<{
    id: string;
    match_id: string;
    user_id: string;
    user_name: string;
    text: string;
    created_at: string | Date;
  }>(
    `INSERT INTO chat_messages (id, match_id, user_id, user_name, text)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING *`,
    [id, matchId, userId, userName, text],
  );
  const row = res.rows[0];
  return {
    id: row.id,
    matchId: row.match_id,
    userId: row.user_id,
    userName: row.user_name,
    text: row.text,
    createdAt: toIso(row.created_at),
  };
}

export async function getRecentChatMessages(db: Database, matchId: string, limit = 50) {
  const res = await db.query<{
    id: string;
    match_id: string;
    user_id: string;
    user_name: string;
    text: string;
    created_at: string | Date;
  }>(
    `SELECT * FROM chat_messages
     WHERE match_id = $1
     ORDER BY created_at DESC
     LIMIT $2`,
    [matchId, limit],
  );
  return res.rows.reverse().map((row) => ({
    id: row.id,
    matchId: row.match_id,
    userId: row.user_id,
    userName: row.user_name,
    text: row.text,
    createdAt: toIso(row.created_at),
  }));
}

/**
 * Pure aggregation of authoritative cricket facts strictly from PostgreSQL.
 * Zero LLM math — every single number passed to /ask or G2 summary comes from here.
 */
export async function computeGroundedFacts(
  db: Database,
  matchId: string,
  overrideInnings?: number,
): Promise<GroundedFacts | null> {
  const match = await getMatchRow(db, matchId);
  if (!match) return null;

  const loopCount = Number(match.loop_count);
  const targetInnings = overrideInnings ?? Number(match.current_innings);
  const maxOvers = Number(match.max_overs);
  const target = targetInnings === 2 && match.target !== null ? Number(match.target) : null;

  const res = await db.query<BallRow>(
    `SELECT * FROM balls
     WHERE match_id = $1 AND loop_count = $2 AND innings = $3
     ORDER BY seq ASC`,
    [matchId, loopCount, targetInnings],
  );
  const rows = res.rows;

  const battingMap = new Map<string, BattingRow>();
  const bowlingMap = new Map<string, BowlingRow>();
  const overMap = new Map<string, { innings: number; over: number; overNumber: number; runs: number; wickets: number }>();
  const fallOfWickets: GroundedFacts['fallOfWickets'] = [];
  const partnerships: GroundedFacts['partnerships'] = [];

  let currentPartnershipRuns = 0;
  let currentPartnershipBalls = 0;
  let wicketCounter = 0;

  for (const r of rows) {
    const runsOffBat = Number(r.runs_off_bat);
    const totalRuns = Number(r.total_runs);
    const isLegal = Boolean(r.is_legal);
    const isWicket = Boolean(r.is_wicket);
    const extraType = r.extra_type;

    // Batting stats (wides do not count as balls faced)
    let bat = battingMap.get(r.batter);
    if (!bat) {
      bat = { name: r.batter, runs: 0, balls: 0, fours: 0, sixes: 0, strikeRate: 0, out: false, dismissal: null };
      battingMap.set(r.batter, bat);
    }
    bat.runs += runsOffBat;
    if (extraType !== 'wide') bat.balls += 1;
    if (runsOffBat === 4) bat.fours += 1;
    if (runsOffBat === 6) bat.sixes += 1;
    bat.strikeRate = bat.balls > 0 ? Number(((bat.runs / bat.balls) * 100).toFixed(1)) : 0;
    if (isWicket) {
      bat.out = true;
      bat.dismissal = r.dismissal_type ?? 'out';
    }

    // Bowling stats (byes/legbyes are not charged to bowler)
    let bowl = bowlingMap.get(r.bowler);
    if (!bowl) {
      bowl = { name: r.bowler, legalBalls: 0, overs: '0.0', runs: 0, wickets: 0, economy: 0 };
      bowlingMap.set(r.bowler, bowl);
    }
    if (isLegal) bowl.legalBalls += 1;
    if (extraType !== 'bye' && extraType !== 'legbye') {
      bowl.runs += totalRuns;
    }
    if (isWicket && r.dismissal_type !== 'run out') {
      bowl.wickets += 1;
    }
    bowl.overs = formatOvers(bowl.legalBalls);
    bowl.economy = computeRunRate(bowl.runs, bowl.legalBalls);

    // Over-by-over summary
    const overKey = `${r.innings}-${r.over}`;
    let ov = overMap.get(overKey);
    if (!ov) {
      ov = { innings: Number(r.innings), over: Number(r.over), overNumber: Number(r.over) + 1, runs: 0, wickets: 0 };
      overMap.set(overKey, ov);
    }
    ov.runs += totalRuns;
    if (isWicket) ov.wickets += 1;

    // Partnerships & Fall of Wickets
    currentPartnershipRuns += totalRuns;
    if (isLegal) currentPartnershipBalls += 1;
    if (isWicket) {
      wicketCounter += 1;
      partnerships.push({ wicketNumber: wicketCounter, runs: currentPartnershipRuns, balls: currentPartnershipBalls });
      fallOfWickets.push({
        wicketNumber: wicketCounter,
        score: Number(r.score_runs),
        over: r.overs_display,
        batter: r.batter,
        bowler: r.bowler,
        dismissal: r.dismissal_type ?? 'out',
      });
      currentPartnershipRuns = 0;
      currentPartnershipBalls = 0;
    }
  }

  // Push active unbroken partnership if balls have been bowled
  if (currentPartnershipRuns > 0 || currentPartnershipBalls > 0) {
    partnerships.push({
      wicketNumber: wicketCounter + 1,
      runs: currentPartnershipRuns,
      balls: currentPartnershipBalls,
    });
  }

  const battingTable = Array.from(battingMap.values()).sort((a, b) => b.runs - a.runs || a.balls - b.balls);
  const bowlingTable = Array.from(bowlingMap.values()).sort(
    (a, b) => b.wickets - a.wickets || a.economy - b.economy || a.runs - b.runs,
  );

  const lastRow = rows[rows.length - 1] ?? null;
  const score = lastRow ? Number(lastRow.score_runs) : 0;
  const wickets = lastRow ? Number(lastRow.score_wickets) : 0;
  const legalBalls = lastRow ? Number(lastRow.legal_balls_total) : 0;

  const last6Balls = rows.slice(-6).map((r) => ({
    seq: Number(r.seq),
    overBall: `${Number(r.over)}.${Number(r.ball_in_over)}`,
    batter: r.batter,
    bowler: r.bowler,
    outcome: formatBallOutcome({
      runsOffBat: Number(r.runs_off_bat),
      extras: Number(r.extras),
      extraType: r.extra_type ?? null,
      isWicket: Boolean(r.is_wicket),
    }),
    totalRuns: Number(r.total_runs),
    isWicket: Boolean(r.is_wicket),
  }));

  const battingTeam = targetInnings === 1 ? match.team_a : match.team_b;
  const bowlingTeam = targetInnings === 1 ? match.team_b : match.team_a;

  return {
    matchId: match.id,
    title: match.title,
    status: match.status,
    currentInnings: targetInnings,
    battingTeam,
    bowlingTeam,
    score,
    wickets,
    overs: formatOvers(legalBalls),
    runRate: computeRunRate(score, legalBalls),
    target,
    requiredRunRate: computeRequiredRunRate(target, score, legalBalls, maxOvers),
    totalLegalBalls: legalBalls,
    maxOvers,
    battingTable,
    bowlingTable,
    partnerships,
    last6Balls,
    overByOverRuns: Array.from(overMap.values()).sort((a, b) => a.over - b.over),
    fallOfWickets,
    topScorer: battingTable[0] ?? null,
    bestBowler: bowlingTable[0] ?? null,
  };
}
