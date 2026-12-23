import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  isPredictionLocked,
  isValidPredictionBucket,
  runsToBucket,
  scorePrediction,
  type PredictionBucket,
} from './predictions.js';

describe('predictions domain math', () => {
  it('validates allowed buckets strictly', () => {
    assert.equal(isValidPredictionBucket('0-5'), true);
    assert.equal(isValidPredictionBucket('6-10'), true);
    assert.equal(isValidPredictionBucket('11+'), true);
    assert.equal(isValidPredictionBucket('0-6'), false);
    assert.equal(isValidPredictionBucket(''), false);
    assert.equal(isValidPredictionBucket(null), false);
  });

  it('maps runs to buckets at exact boundaries', () => {
    assert.equal(runsToBucket(0), '0-5');
    assert.equal(runsToBucket(5), '0-5');
    assert.equal(runsToBucket(6), '6-10');
    assert.equal(runsToBucket(10), '6-10');
    assert.equal(runsToBucket(11), '11+');
    assert.equal(runsToBucket(36), '11+');
  });

  it('computes the full 3x3 bucket scoring matrix (10 / 3 / 0)', () => {
    const cases: Array<[PredictionBucket, number, number, string]> = [
      ['0-5', 3, 10, 'exact'],
      ['0-5', 8, 3, 'adjacent'],
      ['0-5', 14, 0, 'miss'],
      ['6-10', 2, 3, 'adjacent'],
      ['6-10', 7, 10, 'exact'],
      ['6-10', 12, 3, 'adjacent'],
      ['11+', 4, 0, 'miss'],
      ['11+', 9, 3, 'adjacent'],
      ['11+', 18, 10, 'exact'],
    ];

    for (const [predicted, actualRuns, expectedPoints, expectedOutcome] of cases) {
      const result = scorePrediction(predicted, actualRuns);
      assert.equal(result.points, expectedPoints, `${predicted} vs ${actualRuns}`);
      assert.equal(result.outcome, expectedOutcome, `${predicted} vs ${actualRuns}`);
    }
  });

  it('enforces locking boundaries accurately', () => {
    // Open future over in current innings
    assert.equal(
      isPredictionLocked({
        matchStatus: 'live',
        currentInnings: 1,
        currentOver: 1,
        targetInnings: 1,
        targetOver: 2,
        ballsInTargetOver: 0,
        maxOvers: 5,
      }).locked,
      false,
    );

    // Current over with 0 balls saved is still open
    assert.equal(
      isPredictionLocked({
        matchStatus: 'live',
        currentInnings: 1,
        currentOver: 2,
        targetInnings: 1,
        targetOver: 2,
        ballsInTargetOver: 0,
        maxOvers: 5,
      }).locked,
      false,
    );

    // Current over with >=1 ball saved is locked
    assert.equal(
      isPredictionLocked({
        matchStatus: 'live',
        currentInnings: 1,
        currentOver: 2,
        targetInnings: 1,
        targetOver: 2,
        ballsInTargetOver: 1,
        maxOvers: 5,
      }).locked,
      true,
    );

    // Past over is locked
    assert.equal(
      isPredictionLocked({
        matchStatus: 'live',
        currentInnings: 1,
        currentOver: 3,
        targetInnings: 1,
        targetOver: 2,
        ballsInTargetOver: 6,
        maxOvers: 5,
      }).locked,
      true,
    );

    // Past innings is locked
    assert.equal(
      isPredictionLocked({
        matchStatus: 'live',
        currentInnings: 2,
        currentOver: 0,
        targetInnings: 1,
        targetOver: 4,
        ballsInTargetOver: 0,
        maxOvers: 5,
      }).locked,
      true,
    );

    // Out-of-bounds over is locked
    assert.equal(
      isPredictionLocked({
        matchStatus: 'live',
        currentInnings: 1,
        currentOver: 0,
        targetInnings: 1,
        targetOver: 5,
        ballsInTargetOver: 0,
        maxOvers: 5,
      }).locked,
      true,
    );

    // Non-live match is locked
    assert.equal(
      isPredictionLocked({
        matchStatus: 'innings_break',
        currentInnings: 1,
        currentOver: 4,
        targetInnings: 2,
        targetOver: 0,
        ballsInTargetOver: 0,
        maxOvers: 5,
      }).locked,
      true,
    );
  });
});
