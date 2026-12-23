import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  applyDelivery,
  computeRequiredRunRate,
  computeRunRate,
  formatBallOutcome,
  formatOvers,
  isLegalDelivery,
} from './cricket.js';

describe('cricket domain math', () => {
  it('formats legal balls in base-6 overs notation', () => {
    assert.equal(formatOvers(0), '0.0');
    assert.equal(formatOvers(1), '0.1');
    assert.equal(formatOvers(5), '0.5');
    assert.equal(formatOvers(6), '1.0');
    assert.equal(formatOvers(14), '2.2'); // NOT 2.33
    assert.equal(formatOvers(15), '2.3');
    assert.equal(formatOvers(30), '5.0');
  });

  it('computes run rate using exact decimal overs', () => {
    assert.equal(computeRunRate(0, 0), 0);
    assert.equal(computeRunRate(30, 15), 12); // 30 / 2.5 = 12.00
    assert.equal(computeRunRate(25, 14), 10.71); // 25 / (14/6) = 10.714...
    assert.equal(computeRunRate(6, 6), 6);
  });

  it('computes required run rate accurately', () => {
    assert.equal(computeRequiredRunRate(null, 20, 6, 5), null);
    assert.equal(computeRequiredRunRate(50, 50, 20, 5), 0);
    assert.equal(computeRequiredRunRate(50, 26, 12, 5), 8); // 24 needed in 18 balls (3 overs) = 8.00
    assert.equal(computeRequiredRunRate(50, 40, 30, 5), null);
  });

  it('marks wides and no-balls as illegal deliveries', () => {
    assert.equal(isLegalDelivery(null), true);
    assert.equal(isLegalDelivery('bye'), true);
    assert.equal(isLegalDelivery('legbye'), true);
    assert.equal(isLegalDelivery('wide'), false);
    assert.equal(isLegalDelivery('noball'), false);
  });

  it('does not advance legalBalls or over on wide/noball', () => {
    const start = { runs: 10, wickets: 1, legalBalls: 5 };
    const afterWide = applyDelivery(
      start,
      { runsOffBat: 0, extras: 1, extraType: 'wide', isWicket: false, dismissalType: null },
      5,
      null,
    );
    assert.equal(afterWide.isLegal, false);
    assert.equal(afterWide.scoreRuns, 11);
    assert.equal(afterWide.legalBallsTotal, 5);
    assert.equal(afterWide.oversDisplay, '0.5');
    assert.equal(afterWide.over, 0);
    assert.equal(afterWide.overCompleted, false);
    assert.equal(afterWide.outcome, 'wd');

    const afterNoBallSix = applyDelivery(
      { runs: afterWide.scoreRuns, wickets: 1, legalBalls: afterWide.legalBallsTotal },
      { runsOffBat: 6, extras: 1, extraType: 'noball', isWicket: false, dismissalType: null },
      5,
      null,
    );
    assert.equal(afterNoBallSix.isLegal, false);
    assert.equal(afterNoBallSix.scoreRuns, 18);
    assert.equal(afterNoBallSix.legalBallsTotal, 5);
    assert.equal(afterNoBallSix.overCompleted, false);
    assert.equal(afterNoBallSix.outcome, 'nb+6');

    const sixthLegal = applyDelivery(
      { runs: afterNoBallSix.scoreRuns, wickets: 1, legalBalls: afterNoBallSix.legalBallsTotal },
      { runsOffBat: 4, extras: 0, extraType: null, isWicket: false, dismissalType: null },
      5,
      null,
    );
    assert.equal(sixthLegal.isLegal, true);
    assert.equal(sixthLegal.legalBallsTotal, 6);
    assert.equal(sixthLegal.oversDisplay, '1.0');
    assert.equal(sixthLegal.over, 0);
    assert.equal(sixthLegal.ballInOver, 6);
    assert.equal(sixthLegal.overCompleted, true);
    assert.equal(sixthLegal.scoreRuns, 22);
    assert.equal(sixthLegal.runRate, 22);
  });

  it('ends innings on 10 wickets, max overs, or target chased', () => {
    const allOut = applyDelivery(
      { runs: 45, wickets: 9, legalBalls: 10 },
      { runsOffBat: 0, extras: 0, extraType: null, isWicket: true, dismissalType: 'bowled' },
      5,
      null,
    );
    assert.equal(allOut.inningsEnded, true);
    assert.equal(allOut.inningsEndReason, 'all_out');
    assert.equal(allOut.scoreWickets, 10);
    assert.equal(allOut.outcome, 'W');

    const maxOvers = applyDelivery(
      { runs: 55, wickets: 4, legalBalls: 29 },
      { runsOffBat: 1, extras: 0, extraType: null, isWicket: false, dismissalType: null },
      5,
      null,
    );
    assert.equal(maxOvers.inningsEnded, true);
    assert.equal(maxOvers.inningsEndReason, 'max_overs');
    assert.equal(maxOvers.overCompleted, true);

    const chased = applyDelivery(
      { runs: 55, wickets: 3, legalBalls: 20 },
      { runsOffBat: 4, extras: 0, extraType: null, isWicket: false, dismissalType: null },
      5,
      58,
    );
    assert.equal(chased.inningsEnded, true);
    assert.equal(chased.inningsEndReason, 'target_chased');
  });

  it('formats ball outcome badges cleanly', () => {
    assert.equal(formatBallOutcome({ runsOffBat: 0, extras: 0, extraType: null, isWicket: false }), '0');
    assert.equal(formatBallOutcome({ runsOffBat: 4, extras: 0, extraType: null, isWicket: false }), '4');
    assert.equal(formatBallOutcome({ runsOffBat: 0, extras: 2, extraType: 'wide', isWicket: false }), 'wd+1');
    assert.equal(formatBallOutcome({ runsOffBat: 0, extras: 1, extraType: 'bye', isWicket: false }), 'b1');
    assert.equal(formatBallOutcome({ runsOffBat: 0, extras: 2, extraType: 'legbye', isWicket: false }), 'lb2');
    assert.equal(formatBallOutcome({ runsOffBat: 0, extras: 0, extraType: null, isWicket: true }), 'W');
  });
});
