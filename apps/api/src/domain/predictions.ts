export type PredictionBucket = '0-5' | '6-10' | '11+';

export const PREDICTION_BUCKETS: readonly PredictionBucket[] = ['0-5', '6-10', '11+'] as const;

export function isValidPredictionBucket(value: unknown): value is PredictionBucket {
  return typeof value === 'string' && (PREDICTION_BUCKETS as readonly string[]).includes(value);
}

/**
 * Maps total runs scored in an over to its prediction bucket.
 */
export function runsToBucket(runs: number): PredictionBucket {
  if (runs <= 5) return '0-5';
  if (runs <= 10) return '6-10';
  return '11+';
}

export function bucketIndex(bucket: PredictionBucket): number {
  switch (bucket) {
    case '0-5':
      return 0;
    case '6-10':
      return 1;
    case '11+':
      return 2;
  }
}

/**
 * Scores a prediction against actual runs in the over:
 *  - Exact bucket match (distance 0): 10 points
 *  - Adjacent bucket match (distance 1): 3 points
 *  - Otherwise (distance 2): 0 points
 */
export function scorePrediction(predicted: PredictionBucket, actualRuns: number): {
  actualBucket: PredictionBucket;
  points: number;
  outcome: 'exact' | 'adjacent' | 'miss';
} {
  const actualBucket = runsToBucket(actualRuns);
  const diff = Math.abs(bucketIndex(predicted) - bucketIndex(actualBucket));
  if (diff === 0) {
    return { actualBucket, points: 10, outcome: 'exact' };
  }
  if (diff === 1) {
    return { actualBucket, points: 3, outcome: 'adjacent' };
  }
  return { actualBucket, points: 0, outcome: 'miss' };
}

/**
 * Checks whether a prediction target (innings, over) is already locked.
 * A prediction is locked if:
 *  - Match status is not 'live'
 *  - Target innings is in the past (innings < currentInnings)
 *  - Target over is in the past (innings === currentInnings && over < currentOver)
 *  - At least one ball has already been saved for that (innings, over)
 */
export function isPredictionLocked(params: {
  matchStatus: string;
  currentInnings: number;
  currentOver: number;
  targetInnings: number;
  targetOver: number;
  ballsInTargetOver: number;
  maxOvers: number;
}): { locked: boolean; reason?: string } {
  const { matchStatus, currentInnings, currentOver, targetInnings, targetOver, ballsInTargetOver, maxOvers } = params;

  if (targetInnings < 1 || targetInnings > 2) {
    return { locked: true, reason: 'Invalid innings' };
  }
  if (targetOver < 0 || targetOver >= maxOvers) {
    return { locked: true, reason: `Over must be between 0 and ${maxOvers - 1}` };
  }
  if (matchStatus !== 'live') {
    return { locked: true, reason: `Match is currently ${matchStatus}` };
  }
  if (targetInnings < currentInnings) {
    return { locked: true, reason: `Innings ${targetInnings} has already completed` };
  }
  if (targetInnings === currentInnings && targetOver < currentOver) {
    return { locked: true, reason: `Over ${targetOver + 1} has already completed` };
  }
  if (ballsInTargetOver > 0) {
    return { locked: true, reason: `Over ${targetOver + 1} has already started` };
  }
  return { locked: false };
}
