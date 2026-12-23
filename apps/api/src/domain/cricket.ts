export type ExtraType = 'wide' | 'noball' | 'bye' | 'legbye' | null;

export interface RawDelivery {
  runsOffBat: number;
  extras: number;
  extraType: ExtraType;
  isWicket: boolean;
  dismissalType: string | null;
}

export interface ComputedDelivery {
  runsOffBat: number;
  extras: number;
  extraType: ExtraType;
  totalRuns: number;
  isLegal: boolean;
  isWicket: boolean;
  dismissalType: string | null;
  outcome: string;
}

export interface InningsState {
  runs: number;
  wickets: number;
  legalBalls: number;
}

export interface NextBallState {
  totalRuns: number;
  isLegal: boolean;
  scoreRuns: number;
  scoreWickets: number;
  legalBallsTotal: number;
  over: number;
  ballInOver: number;
  oversDisplay: string;
  runRate: number;
  overCompleted: boolean;
  inningsEnded: boolean;
  inningsEndReason: 'all_out' | 'max_overs' | 'target_chased' | null;
  outcome: string;
}

/**
 * Formats legal ball count in base-6 cricket notation: e.g. 14 legal balls -> "2.2".
 */
export function formatOvers(legalBalls: number): string {
  const safe = Math.max(0, Math.floor(legalBalls));
  const completedOvers = Math.floor(safe / 6);
  const ballsInCurrent = safe % 6;
  return `${completedOvers}.${ballsInCurrent}`;
}

/**
 * Computes exact run rate using decimal overs (legalBalls / 6), rounded to 2 decimal places.
 * Example: 30 runs in 15 legal balls (2.3 notation = 2.5 decimal overs) => 12.00.
 */
export function computeRunRate(totalRuns: number, legalBalls: number): number {
  if (legalBalls <= 0) return 0;
  const decimalOvers = legalBalls / 6;
  return Number((totalRuns / decimalOvers).toFixed(2));
}

/**
 * Computes required run rate for a chase. Returns null if no target or innings complete.
 */
export function computeRequiredRunRate(
  target: number | null,
  currentRuns: number,
  legalBalls: number,
  maxOvers: number,
): number | null {
  if (target === null) return null;
  const runsNeeded = target - currentRuns;
  if (runsNeeded <= 0) return 0;
  const ballsRemaining = Math.max(0, maxOvers * 6 - legalBalls);
  if (ballsRemaining === 0) return null;
  return Number((runsNeeded / (ballsRemaining / 6)).toFixed(2));
}

/**
 * Determines whether a delivery is legal. Wides and no-balls do NOT count as legal balls.
 */
export function isLegalDelivery(extraType: ExtraType): boolean {
  return extraType !== 'wide' && extraType !== 'noball';
}

/**
 * Produces compact ball outcome badge text for scoreboard pills.
 */
export function formatBallOutcome(delivery: {
  runsOffBat: number;
  extras: number;
  extraType: ExtraType;
  isWicket: boolean;
}): string {
  if (delivery.isWicket) return 'W';
  if (delivery.extraType === 'wide') {
    return delivery.extras > 1 ? `wd+${delivery.extras - 1}` : 'wd';
  }
  if (delivery.extraType === 'noball') {
    const extraInfo = delivery.runsOffBat > 0 ? `+${delivery.runsOffBat}` : '';
    return `nb${extraInfo}`;
  }
  if (delivery.extraType === 'bye') {
    return `b${delivery.extras}`;
  }
  if (delivery.extraType === 'legbye') {
    return `lb${delivery.extras}`;
  }
  return String(delivery.runsOffBat);
}

/**
 * Pure deterministic cricket state transition for a single delivery.
 */
export function applyDelivery(
  state: InningsState,
  delivery: RawDelivery,
  maxOvers: number,
  target: number | null,
): NextBallState {
  const isLegal = isLegalDelivery(delivery.extraType);
  const totalRuns = delivery.runsOffBat + delivery.extras;
  const scoreRuns = state.runs + totalRuns;
  const scoreWickets = Math.min(10, state.wickets + (delivery.isWicket ? 1 : 0));

  // The over index of the delivery itself (0-indexed) matches the prediction over.
  const over = Math.floor(state.legalBalls / 6);
  const legalBallsTotal = state.legalBalls + (isLegal ? 1 : 0);
  const ballInOver = isLegal ? ((legalBallsTotal - 1) % 6) + 1 : (state.legalBalls % 6) + 1;
  const oversDisplay = formatOvers(legalBallsTotal);
  const runRate = computeRunRate(scoreRuns, legalBallsTotal);

  const overCompleted = isLegal && legalBallsTotal > 0 && legalBallsTotal % 6 === 0;
  let inningsEnded = false;
  let inningsEndReason: 'all_out' | 'max_overs' | 'target_chased' | null = null;

  if (target !== null && scoreRuns >= target) {
    inningsEnded = true;
    inningsEndReason = 'target_chased';
  } else if (scoreWickets >= 10) {
    inningsEnded = true;
    inningsEndReason = 'all_out';
  } else if (legalBallsTotal >= maxOvers * 6) {
    inningsEnded = true;
    inningsEndReason = 'max_overs';
  }

  return {
    totalRuns,
    isLegal,
    scoreRuns,
    scoreWickets,
    legalBallsTotal,
    over,
    ballInOver,
    oversDisplay,
    runRate,
    overCompleted,
    inningsEnded,
    inningsEndReason,
    outcome: formatBallOutcome(delivery),
  };
}
