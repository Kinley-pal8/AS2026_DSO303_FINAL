import { test } from "node:test";
import assert from "node:assert/strict";
import {
  advance,
  applyEvent,
  applyLifecycle,
  applyVerification,
  computeStandings,
  newMatchState,
  outcome,
  validateEvent,
  type LifecycleAction,
  type MatchState,
  type ScoreEvent,
} from "../src/index.js";

const NOW = "2026-12-01T10:00:00.000Z";
let n = 0;
const ev = (state: MatchState, type: ScoreEvent["type"], side: ScoreEvent["side"]): ScoreEvent => ({
  eventId: `e${++n}`, tournamentId: state.tournamentId, matchId: state.matchId, type, side, recordedBy: "u1", recordedAt: NOW,
});
const step = (state: MatchState, action: LifecycleAction, extra: object = {}) =>
  applyLifecycle(state, { action, tournamentId: state.tournamentId, matchId: state.matchId, recordedBy: "u1", recordedAt: NOW, ...extra });

function playedFootball(stage: MatchState["stage"] = "league") {
  let s = newMatchState("t1", "m1", "football", stage, NOW);
  s = step(s, "start");
  return s;
}

test("football: goals and own goals credit the right side", () => {
  let s = playedFootball();
  s = applyEvent(s, ev(s, "goal", "home"));
  s = applyEvent(s, ev(s, "own_goal", "home")); // home player's own goal counts for away
  s = applyEvent(s, ev(s, "yellow_card", "away")); // no score
  assert.equal(s.homeScore, 1);
  assert.equal(s.awayScore, 1);
  assert.equal(s.version, 4);
});

test("events are refused when the match is not in play or the type is wrong", () => {
  const scheduled = newMatchState("t1", "m1", "football", "league", NOW);
  assert.match(validateEvent(scheduled, ev(scheduled, "goal", "home"))!, /not in play/);
  const s = playedFootball();
  assert.match(validateEvent(s, ev(s, "three_pointer", "home"))!, /not a football event/);
  assert.throws(() => applyEvent(scheduled, ev(scheduled, "goal", "home")));
});

test("basketball: 1, 2 and 3 point events", () => {
  let s = step(newMatchState("t1", "b1", "basketball", "league", NOW), "start");
  s = applyEvent(s, ev(s, "three_pointer", "home"));
  s = applyEvent(s, ev(s, "field_goal", "away"));
  s = applyEvent(s, ev(s, "free_throw", "away"));
  assert.deepEqual([s.homeScore, s.awayScore], [3, 3]);
});

test("lifecycle: a football match needs two halves before it can end", () => {
  let s = playedFootball();
  assert.throws(() => step(s, "end"), /Only 1 of 2 halves/);
  s = step(s, "end_period");
  assert.equal(s.status, "break");
  s = step(s, "start_period");
  assert.equal(s.period, 2);
  assert.throws(() => step(s, "end_period"), /end the match instead/);
  s = step(s, "end");
  assert.equal(s.status, "ended");
});

test("level football knockout needs penalties before it ends", () => {
  let s = playedFootball("knockout");
  s = step(step(s, "end_period"), "start_period");
  assert.throws(() => step(s, "end"), /penalty score/);
  assert.throws(() => step(s, "set_penalties", { homePens: 4, awayPens: 4 }), /cannot end level/);
  s = step(s, "set_penalties", { homePens: 5, awayPens: 4 });
  s = step(s, "end");
  assert.deepEqual(outcome(s), { winner: "home", decidedBy: "penalties" });
});

test("level basketball goes to overtime instead of ending", () => {
  let s = step(newMatchState("t1", "b1", "basketball", "knockout", NOW), "start");
  for (let q = 1; q < 4; q++) s = step(step(s, "end_period"), "start_period");
  assert.throws(() => step(s, "end"), /overtime/);
  s = step(step(s, "end_period"), "start_period"); // overtime period 5
  s = applyEvent(s, ev(s, "field_goal", "away"));
  s = step(s, "end");
  assert.equal(s.period, 5);
  assert.equal(outcome(s).winner, "away");
});

test("only an ended match can be verified; a dispute can be ended again", () => {
  let s = step(step(playedFootball(), "end_period"), "start_period");
  assert.throws(() => applyVerification(s, "approve", NOW));
  s = step(s, "end");
  const disputed = applyVerification(s, "dispute", NOW);
  assert.equal(disputed.status, "disputed");
  const corrected = applyEvent(disputed, ev(disputed, "goal", "away"));
  assert.equal(corrected.awayScore, 1);
  const reEnded = step(corrected, "end");
  assert.equal(applyVerification(reEnded, "approve", NOW).status, "confirmed");
});

test("standings: points, difference, then scored", () => {
  const teams = ["A", "B", "C"].map((teamId) => ({ teamId, group: "G1" }));
  const rows = computeStandings(
    teams,
    [
      { matchId: "1", group: "G1", homeTeamId: "A", awayTeamId: "B", homeScore: 2, awayScore: 0 },
      { matchId: "2", group: "G1", homeTeamId: "B", awayTeamId: "C", homeScore: 1, awayScore: 1 },
      { matchId: "3", group: "G1", homeTeamId: "C", awayTeamId: "A", homeScore: 3, awayScore: 1 },
    ],
    { win: 3, draw: 1, loss: 0 },
  );
  assert.deepEqual(rows.map((r) => [r.teamId, r.points, r.difference]), [["C", 4, 2], ["A", 3, 0], ["B", 1, -2]]);
  assert.deepEqual(rows.map((r) => r.position), [1, 2, 3]);
});

test("bracket: winner and loser of a semi-final go to the final and third place match", () => {
  const placements = advance(
    { matchId: "SF1", homeTeamId: "A", awayTeamId: "B", winnerTo: { matchId: "F", side: "home" }, loserTo: { matchId: "3P", side: "home" } },
    "away",
  );
  assert.deepEqual(placements, [
    { matchId: "F", side: "home", teamId: "B" },
    { matchId: "3P", side: "home", teamId: "A" },
  ]);
});
