import { test } from "node:test";
import assert from "node:assert/strict";
import { allowedResources } from "../src/authorizer.js";
import { reminderExpression, resultText } from "../src/notifier.js";
import { groupPlacements, tiePlacements } from "../src/shared/placements.js";
import type { StateRow } from "../src/shared/state.js";

const ARN = "arn:aws:execute-api:us-east-1:123456789012:abc123/prod/POST/tournaments/4/matches/9/events";
const BASE = "arn:aws:execute-api:us-east-1:123456789012:abc123/prod/";

test("authorizer: a scorekeeper may record events only in their own tournament", () => {
  const res = allowedResources(ARN, [{ tournament_id: 4, role: "scorekeeper" }]);
  assert.ok(res.includes(`${BASE}POST/tournaments/4/matches/*/events`));
  assert.ok(!res.some((r) => r.includes("/tournaments/5/")));
  assert.ok(!res.some((r) => r.endsWith("/verify")), "a scorekeeper cannot verify");
});

test("authorizer: officials verify; organizers get their whole tournament; anyone can create one", () => {
  const res = allowedResources(ARN, [{ tournament_id: 4, role: "official" }, { tournament_id: 7, role: "organizer" }]);
  assert.ok(res.includes(`${BASE}POST/tournaments/4/matches/*/verify`));
  assert.ok(res.includes(`${BASE}*/tournaments/7/*`));
  assert.ok(res.includes(`${BASE}POST/tournaments`));
});

test("notifier: reminder 15 minutes before kick-off, none for a past match", () => {
  const now = Date.parse("2026-10-19T10:00:00Z");
  assert.equal(reminderExpression("2026-10-19T18:00:00+06:00", Date.parse("2026-10-19T09:00:00Z")), "at(2026-10-19T11:45:00)");
  assert.equal(reminderExpression("2026-10-19T10:05:00Z", now), null);
  assert.match(resultText({ tournamentId: 1, matchId: 2, number: 60, homeScore: 1, awayScore: 1, homePens: 5, awayPens: 4 }), /1-1 \(5-4 on penalties\)/);
  assert.equal(
    resultText({ tournamentId: 1, matchId: 2, homeScore: 2, awayScore: 0 }, { home: "Hill Eagles", away: "River Otters" }),
    "Final result, Hill Eagles 2-0 River Otters. Confirmed by the match official.",
  );
});

const row = (o: Partial<StateRow>): StateRow => ({
  tournamentId: "1", matchId: "0", number: 0, sport: "football", stage: "league", status: "confirmed", group: "A",
  homeTeamId: null, awayTeamId: null, homeScore: 0, awayScore: 0, homePens: null, awayPens: null,
  homeSource: null, awaySource: null, points: { win: 3, draw: 1, loss: 0 }, ...o,
});

test("group winner and runner-up go to their knockout slots once the group is complete", () => {
  const matches = [
    row({ matchId: "1", homeTeamId: "a", awayTeamId: "b", homeScore: 2, awayScore: 0 }),
    row({ matchId: "2", homeTeamId: "b", awayTeamId: "c", homeScore: 3, awayScore: 0 }),
    row({ matchId: "3", homeTeamId: "c", awayTeamId: "a", homeScore: 0, awayScore: 1 }),
    row({ matchId: "50", stage: "knockout", status: "scheduled", group: null, homeSource: { kind: "group_winner", group: "A", matchId: null }, awaySource: { kind: "group_runner_up", group: "B", matchId: null } }),
    row({ matchId: "51", stage: "knockout", status: "scheduled", group: null, homeSource: { kind: "group_winner", group: "B", matchId: null }, awaySource: { kind: "group_runner_up", group: "A", matchId: null } }),
  ];
  assert.deepEqual(groupPlacements(matches, "A", "football"), [
    { tournamentId: "1", matchId: "50", side: "home", teamId: "a" },
    { tournamentId: "1", matchId: "51", side: "away", teamId: "b" },
  ]);
  // Not complete yet: nothing placed.
  matches[2] = { ...matches[2], status: "ended" };
  assert.deepEqual(groupPlacements(matches, "A", "football"), []);
});

test("a knockout winner on penalties goes to the next tie, the loser to the third place match", () => {
  const matches = [
    row({ matchId: "70", stage: "knockout", status: "scheduled", homeSource: { kind: "match_winner", group: null, matchId: "65" } }),
    row({ matchId: "69", stage: "knockout", status: "scheduled", homeSource: { kind: "match_loser", group: null, matchId: "65" } }),
  ];
  const tie = { matchId: "65", homeTeamId: "x", awayTeamId: "y", homeScore: 2, awayScore: 2, homePens: 3, awayPens: 4 };
  assert.deepEqual(tiePlacements(matches, tie), [
    { tournamentId: "1", matchId: "70", side: "home", teamId: "y" },
    { tournamentId: "1", matchId: "69", side: "home", teamId: "x" },
  ]);
});
