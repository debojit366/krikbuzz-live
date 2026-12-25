import assert from "node:assert/strict";
import test from "node:test";
import { applyDelivery, formatScore, newInnings, nextPredictableOver, predictionPoints } from "../server/scoring.js";

test("illegal deliveries add extras without advancing the over", () => {
  const wide = applyDelivery(newInnings(), { kind: "wide", extras: 2 });
  assert.equal(wide.legal, false);
  assert.equal(wide.score.striker, 1);
  const noBall = applyDelivery(wide.score, { kind: "no-ball", batRuns: 4 });
  assert.equal(noBall.runs, 5);
  assert.deepEqual(formatScore(noBall.score), { runs: 7, wickets: 0, legalBalls: 0, overs: "0.0", runRate: 0, complete: false });
  assert.equal(formatScore(applyDelivery(noBall.score, { kind: "legal", batRuns: 1 }).score).runRate, 48);
});

test("odd runs and the end of an over each rotate strike", () => {
  const score = { ...newInnings(), legalBalls: 5 };
  const single = applyDelivery(score, { kind: "legal", batRuns: 1 });
  assert.equal(single.overComplete, true);
  assert.equal(single.score.striker, 0);
  assert.equal(formatScore(single.score).overs, "1.0");
  assert.equal(applyDelivery(score, { kind: "legal", batRuns: 0 }).score.striker, 1);
  assert.equal(applyDelivery(newInnings(), { kind: "legal", batRuns: 3 }).score.striker, 1);
});

test("wickets replace the striker and either limit ends an innings", () => {
  const wicket = applyDelivery(newInnings(), { kind: "wicket" });
  assert.equal(wicket.score.striker, 2);
  assert.equal(applyDelivery({ ...newInnings(), wickets: 9, nextBatter: 11 }, { kind: "wicket" }).score.complete, true);
  assert.equal(applyDelivery({ ...newInnings(), legalBalls: 59 }, { kind: "legal", batRuns: 0 }).score.complete, true);
});

test("predictions lock on the first delivery and target the next eligible over", () => {
  const open = newInnings();
  assert.deepEqual(nextPredictableOver(open, null), { innings: 1, over: 1 });
  const first = applyDelivery(open, { kind: "wide", extras: 1 });
  assert.deepEqual(nextPredictableOver(first.score, first.over), { innings: 1, over: 2 });
  assert.deepEqual(nextPredictableOver({ ...open, legalBalls: 6 }, 1), { innings: 1, over: 2 });
  assert.equal(nextPredictableOver({ ...open, legalBalls: 55 }, 10), null);
  assert.deepEqual(nextPredictableOver({ ...open, complete: true }, 10), { innings: 2, over: 1 });
});

test("predictions score exact and adjacent buckets", () => {
  assert.equal(predictionPoints("0-5", 5), 10);
  assert.equal(predictionPoints("6-10", 11), 3);
  assert.equal(predictionPoints("11+", 5), 0);
});
