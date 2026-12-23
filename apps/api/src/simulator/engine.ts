import { config } from '../config.js';
import type { Database } from '../db/index.js';
import type { ExtraType } from '../domain/cricket.js';
import {
  computeGroundedFacts,
  getLeaderboard,
  getMatchRow,
  recordBallTransaction,
  resetMatchForNextLoop,
  saveBallCommentary,
  saveInningsSummary,
  startSecondInnings,
} from '../services/matchService.js';
import { generateBallCommentary, generateInningsSummary } from '../services/ai.js';
import { notifyWicketSubscribers } from '../services/push.js';
import { redisBus } from '../services/redis.js';
import type { WsHub } from '../services/wsHub.js';
import type { BallEvent } from '../types.js';

const SQUADS: Record<string, { batters: string[]; bowlers: string[] }> = {
  'Mumbai Mavericks': {
    batters: [
      'Rohit Sharma',
      'Ishan Kishan',
      'Suryakumar Yadav',
      'Tilak Varma',
      'Hardik Pandya',
      'Tim David',
      'Nehal Wadhera',
      'Piyush Chawla',
      'Jasprit Bumrah',
      'Akash Madhwal',
      'Gerald Coetzee',
    ],
    bowlers: ['Jasprit Bumrah', 'Hardik Pandya', 'Gerald Coetzee', 'Piyush Chawla', 'Akash Madhwal'],
  },
  'Bengaluru Royals': {
    batters: [
      'Virat Kohli',
      'Faf du Plessis',
      'Rajat Patidar',
      'Glenn Maxwell',
      'Dinesh Karthik',
      'Mahipal Lomror',
      'Cameron Green',
      'Mohammed Siraj',
      'Yash Dayal',
      'Karn Sharma',
      'Lockie Ferguson',
    ],
    bowlers: ['Mohammed Siraj', 'Yash Dayal', 'Lockie Ferguson', 'Glenn Maxwell', 'Karn Sharma'],
  },
};

const DISMISSALS = ['caught', 'bowled', 'lbw', 'caught behind', 'run out'];

type ForcedOutcome = 'wicket' | 'boundary' | null;

interface InningsRosterState {
  strikerIdx: number;
  nonStrikerIdx: number;
  nextBatterIdx: number;
  bowlerIdx: number;
  lastBowlerIdx: number;
  lastOver: number;
  loopCount: number;
  innings: number;
}

export class MatchSimulator {
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private ticking = false;
  private inningsBreakWaitTicks = 0;
  private completedWaitTicks = 0;
  private rosterByMatch: Map<string, InningsRosterState> = new Map();

  constructor(private db: Database, private wsHub: WsHub) {}

  start(): void {
    if (this.running) return;
    this.running = true;
    const interval = config.simulatorIntervalMs;
    console.log(`[sim] Always-live demo simulator enabled (interval ${interval}ms, instance ${config.instanceId})`);
    this.timer = setInterval(() => {
      void this.tick('demo');
    }, interval);
  }

  stop(): void {
    this.running = false;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    void redisBus.releaseLeaderLock('simulator:demo', config.instanceId);
  }

  isRunning(): boolean {
    return this.running;
  }

  private getOrCreateRoster(matchId: string, loopCount: number, innings: number): InningsRosterState {
    const existing = this.rosterByMatch.get(matchId);
    if (existing && existing.loopCount === loopCount && existing.innings === innings) {
      return existing;
    }
    const fresh: InningsRosterState = {
      strikerIdx: 0,
      nonStrikerIdx: 1,
      nextBatterIdx: 2,
      bowlerIdx: 0,
      lastBowlerIdx: -1,
      lastOver: 0,
      loopCount,
      innings,
    };
    this.rosterByMatch.set(matchId, fresh);
    return fresh;
  }

  private pickDelivery(forced: ForcedOutcome): {
    runsOffBat: number;
    extras: number;
    extraType: ExtraType;
    isWicket: boolean;
    dismissalType: string | null;
  } {
    if (forced === 'wicket') {
      return {
        runsOffBat: 0,
        extras: 0,
        extraType: null,
        isWicket: true,
        dismissalType: DISMISSALS[Math.floor(Math.random() * DISMISSALS.length)],
      };
    }
    if (forced === 'boundary') {
      const six = Math.random() < 0.45;
      return {
        runsOffBat: six ? 6 : 4,
        extras: 0,
        extraType: null,
        isWicket: false,
        dismissalType: null,
      };
    }

    // Realistic T20 probability distribution
    const r = Math.random();
    if (r < 0.28) return { runsOffBat: 0, extras: 0, extraType: null, isWicket: false, dismissalType: null }; // dot
    if (r < 0.60) return { runsOffBat: 1, extras: 0, extraType: null, isWicket: false, dismissalType: null }; // single
    if (r < 0.72) return { runsOffBat: 2, extras: 0, extraType: null, isWicket: false, dismissalType: null }; // two
    if (r < 0.74) return { runsOffBat: 3, extras: 0, extraType: null, isWicket: false, dismissalType: null }; // three
    if (r < 0.85) return { runsOffBat: 4, extras: 0, extraType: null, isWicket: false, dismissalType: null }; // four
    if (r < 0.91) return { runsOffBat: 6, extras: 0, extraType: null, isWicket: false, dismissalType: null }; // six
    if (r < 0.945) return { runsOffBat: 0, extras: 1, extraType: 'wide', isWicket: false, dismissalType: null }; // wide
    if (r < 0.96) return { runsOffBat: 1, extras: 1, extraType: 'noball', isWicket: false, dismissalType: null }; // noball
    if (r < 0.97) return { runsOffBat: 0, extras: 1, extraType: 'legbye', isWicket: false, dismissalType: null }; // legbye
    return {
      runsOffBat: 0,
      extras: 0,
      extraType: null,
      isWicket: true,
      dismissalType: DISMISSALS[Math.floor(Math.random() * 4)],
    };
  }

  private async tick(matchId: string): Promise<void> {
    if (this.ticking) return;
    this.ticking = true;
    try {
      const lockTtl = Math.max(4000, config.simulatorIntervalMs * 2 + 1000);
      const isLeader = await redisBus.acquireOrRenewLeaderLock(`simulator:${matchId}`, config.instanceId, lockTtl);
      if (!isLeader) return;

      const match = await getMatchRow(this.db, matchId);
      if (!match) return;

      if (match.status === 'innings_break') {
        this.inningsBreakWaitTicks += 1;
        const requiredWait = Math.max(2, Math.ceil(config.simulatorResetPauseMs / config.simulatorIntervalMs));
        if (this.inningsBreakWaitTicks >= requiredWait) {
          this.inningsBreakWaitTicks = 0;
          const updated = await startSecondInnings(this.db, matchId);
          if (updated) {
            await this.wsHub.broadcast(matchId, {
              type: 'match_status',
              matchId,
              status: 'live',
              currentInnings: 2,
              currentOver: 0,
              battingTeam: updated.batting_team,
              bowlingTeam: updated.bowling_team,
              target: updated.target === null ? null : Number(updated.target),
              createdAt: new Date().toISOString(),
            });
          }
        }
        return;
      }

      if (match.status === 'completed') {
        this.completedWaitTicks += 1;
        const requiredWait = Math.max(2, Math.ceil(config.simulatorResetPauseMs / config.simulatorIntervalMs));
        if (this.completedWaitTicks >= requiredWait) {
          this.completedWaitTicks = 0;
          const reset = await resetMatchForNextLoop(this.db, matchId);
          if (reset) {
            this.rosterByMatch.delete(matchId);
            await this.wsHub.broadcast(matchId, {
              type: 'match_reset',
              matchId,
              loopCount: Number(reset.loop_count),
              lastSeq: Number(reset.last_seq),
              teamA: reset.team_a,
              teamB: reset.team_b,
              status: 'live',
              resultText: null,
              createdAt: new Date().toISOString(),
            });
          }
        }
        return;
      }

      await this.stepOnce(matchId, null);
    } catch (err) {
      console.error('[sim] tick error:', err);
    } finally {
      this.ticking = false;
    }
  }

  /**
   * Immediately bowls one delivery (also invoked directly by Admin /simulate endpoint).
   * Guaranteed non-blocking on AI: DB write + WS broadcast finish BEFORE AI commentary starts.
   */
  async stepOnce(matchId: string, forced: ForcedOutcome = null): Promise<BallEvent> {
    let match = await getMatchRow(this.db, matchId);
    if (!match) {
      throw new Error(`Match ${matchId} not found`);
    }

    // If admin steps during innings break or completed state, transition cleanly first.
    if (match.status === 'innings_break') {
      this.inningsBreakWaitTicks = 0;
      const started = await startSecondInnings(this.db, matchId);
      if (started) {
        match = started;
        await this.wsHub.broadcast(matchId, {
          type: 'match_status',
          matchId,
          status: 'live',
          currentInnings: 2,
          currentOver: 0,
          battingTeam: started.batting_team,
          bowlingTeam: started.bowling_team,
          target: started.target === null ? null : Number(started.target),
          createdAt: new Date().toISOString(),
        });
      }
    } else if (match.status === 'completed') {
      this.completedWaitTicks = 0;
      const reset = await resetMatchForNextLoop(this.db, matchId);
      if (reset) {
        match = reset;
        this.rosterByMatch.delete(matchId);
        await this.wsHub.broadcast(matchId, {
          type: 'match_reset',
          matchId,
          loopCount: Number(reset.loop_count),
          lastSeq: Number(reset.last_seq),
          teamA: reset.team_a,
          teamB: reset.team_b,
          status: 'live',
          resultText: null,
          createdAt: new Date().toISOString(),
        });
      }
    }

    const battingSquad = SQUADS[match.batting_team] ?? SQUADS['Mumbai Mavericks'];
    const bowlingSquad = SQUADS[match.bowling_team] ?? SQUADS['Bengaluru Royals'];
    const roster = this.getOrCreateRoster(matchId, Number(match.loop_count), Number(match.current_innings));

    const batter = battingSquad.batters[roster.strikerIdx % battingSquad.batters.length];
    const bowler = bowlingSquad.bowlers[roster.bowlerIdx % bowlingSquad.bowlers.length];
    const delivery = this.pickDelivery(forced);

    // 1. Atomic DB write + monotonic seq + over scoring
    const result = await recordBallTransaction(this.db, matchId, {
      batter,
      bowler,
      ...delivery,
    });

    // Rotate striker / bowler deterministically
    if (delivery.isWicket) {
      roster.strikerIdx = roster.nextBatterIdx;
      roster.nextBatterIdx = Math.min(battingSquad.batters.length - 1, roster.nextBatterIdx + 1);
    } else if (delivery.runsOffBat % 2 === 1) {
      const tmp = roster.strikerIdx;
      roster.strikerIdx = roster.nonStrikerIdx;
      roster.nonStrikerIdx = tmp;
    }

    if (result.ball.isLegal && result.ball.legalBalls % 6 === 0 && !result.inningsEnded) {
      // End-of-over strike swap + bowler rotation
      const tmp = roster.strikerIdx;
      roster.strikerIdx = roster.nonStrikerIdx;
      roster.nonStrikerIdx = tmp;
      roster.lastBowlerIdx = roster.bowlerIdx;
      roster.bowlerIdx = (roster.bowlerIdx + 1) % bowlingSquad.bowlers.length;
      if (roster.bowlerIdx === roster.lastBowlerIdx) {
        roster.bowlerIdx = (roster.bowlerIdx + 1) % bowlingSquad.bowlers.length;
      }
    }

    // 2. IMMEDIATELY broadcast ball over WS (<50ms target, zero AI wait!)
    await this.wsHub.broadcast(matchId, result.ball);

    // 3. Broadcast prediction scoring & leaderboard updates if an over completed
    if (result.overScored) {
      await this.wsHub.broadcast(matchId, {
        type: 'prediction_scored',
        matchId,
        innings: result.overScored.innings,
        over: result.overScored.over,
        actualRuns: result.overScored.actualRuns,
        actualBucket: result.overScored.actualBucket,
        scoredCount: result.overScored.scoredCount,
        createdAt: new Date().toISOString(),
      });
      const leaderboard = await getLeaderboard(this.db, matchId);
      await this.wsHub.broadcast(matchId, {
        type: 'leaderboard',
        matchId,
        leaderboard,
        createdAt: new Date().toISOString(),
      });
    }

    // 4. Broadcast status change if innings ended
    if (result.inningsEnded) {
      await this.wsHub.broadcast(matchId, {
        type: 'match_status',
        matchId,
        status: result.matchStatus,
        currentInnings: result.innings,
        currentOver: result.ball.over + 1,
        battingTeam: result.battingTeam,
        bowlingTeam: result.bowlingTeam,
        target: result.target,
        resultText: result.resultText,
        createdAt: new Date().toISOString(),
      });
    }

    // 5. FIRE-AND-FORGET async jobs (AI commentary, G2 innings summary, Web Push wicket alerts)
    setImmediate(() => {
      void this.runAsyncPostBallJobs(result.ball, result.inningsEnded, result.inningsEndReason, result.innings);
    });

    return result.ball;
  }

  private async runAsyncPostBallJobs(
    ball: BallEvent,
    inningsEnded: boolean,
    inningsEndReason: string | null,
    innings: number,
  ): Promise<void> {
    // Async AI commentary (never blocks live feed)
    try {
      const { commentary, provider } = await generateBallCommentary(ball);
      await saveBallCommentary(this.db, ball.matchId, ball.seq, commentary);
      await this.wsHub.broadcast(ball.matchId, {
        type: 'commentary',
        matchId: ball.matchId,
        seq: ball.seq,
        commentary,
        provider,
        createdAt: new Date().toISOString(),
      });
    } catch (err) {
      console.error('[sim] async commentary job failed:', err);
    }

    // Async Web Push notification on wickets
    if (ball.isWicket) {
      void notifyWicketSubscribers(this.db, ball).catch((err) => {
        console.error('[sim] push notification job failed:', err);
      });
    }

    // Async G2 3-highlight innings summary when an innings ends
    if (inningsEnded) {
      try {
        const facts = await computeGroundedFacts(this.db, ball.matchId, innings);
        if (facts) {
          const summary = await generateInningsSummary(facts, inningsEndReason ?? 'completed');
          await saveInningsSummary(this.db, ball.matchId, innings, summary);
          await this.wsHub.broadcast(ball.matchId, {
            type: 'innings_summary',
            matchId: ball.matchId,
            innings,
            summary,
            createdAt: new Date().toISOString(),
          });
        }
      } catch (err) {
        console.error('[sim] async innings summary job failed:', err);
      }
    }
  }
}
