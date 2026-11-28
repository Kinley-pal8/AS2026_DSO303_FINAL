import { test } from "node:test";
import assert from "node:assert/strict";
import { applyLiveChange, matchPatch, withSlotLabels, type LiveMatchState } from "../src/lib/live/merge";
import { computeStandings, type Match, type Snapshot } from "../src/lib/tournament";

const state = (o: Partial<LiveMatchState>): LiveMatchState => ({
  tournamentId: "1", matchId: "7", sport: "football", stage: "league", status: "in_play", period: 1,
  periodStartedAt: "2026-12-01T10:00:00Z", homeScore: 0, awayScore: 0, homePens: null, awayPens: null,
  homeTeamId: null, awayTeamId: null, version: 1, updatedAt: "2026-12-01T10:00:00Z", ...o,
});

const match = (o: Partial<Match>): Match =>
  ({
    id: 7, stage: "group", group_code: "A", home_team_id: 1, away_team_id: 2, status: "scheduled", home_score: 0, away_score: 0,
    home_pens: null, away_pens: null, kickoff_at: "2026-12-01T10:00:00Z", period_started_at: null, slot_label: null, notes: null,
    home_source: null, home_source_group: null, home_source_match: null, away_source: null, away_source_group: null, away_source_match: null,
    is_demo: false, updated_at: "", ...o,
  }) as Match;

const snapshot = (matches: Match[]): Snapshot => ({
  teams: [
    { id: 1, slot: "A1", group_code: "A", short_code: "AAA", name: "A", tiebreak_rank: null },
    { id: 2, slot: "A2", group_code: "A", short_code: "BBB", name: "B", tiebreak_rank: null },
  ],
  matches, events: [], players: [], substitutions: [], officials: [], staff: [], displayNames: [], resultHolds: [],
  kickoffChanges: [], notices: [], stoppages: [], kits: [], extraTimes: [], shootouts: [], kicks: [],
});

test("match state maps onto the screens' statuses", () => {
  assert.equal(matchPatch(state({ period: 1 })).status, "first_half");
  assert.equal(matchPatch(state({ status: "break" })).status, "half_time");
  assert.equal(matchPatch(state({ period: 2 })).status, "second_half");
  assert.deepEqual([matchPatch(state({ status: "ended" })).status, matchPatch(state({ status: "ended" })).verification], ["finished", "pending"]);
});

test("an ended result stays out of the standings until an official confirms it", () => {
  let data = snapshot([match({})]);
  data = applyLiveChange(data, { tournamentId: "1", table: "match_state", op: "upsert", row: state({ status: "ended", homeScore: 2, version: 5 }) });
  assert.equal(computeStandings(data.teams, data.matches).A.rows[0].played, 0);
  data = applyLiveChange(data, { tournamentId: "1", table: "match_state", op: "upsert", row: state({ status: "confirmed", homeScore: 2, version: 6 }) });
  const rows = computeStandings(data.teams, data.matches).A.rows;
  assert.deepEqual([rows[0].team.id, rows[0].points], [1, 3]);
});

test("a late, older state never undoes a newer one", () => {
  let data = snapshot([match({})]);
  data = applyLiveChange(data, { tournamentId: "1", table: "match_state", op: "upsert", row: state({ homeScore: 2, version: 4 }) });
  data = applyLiveChange(data, { tournamentId: "1", table: "match_state", op: "upsert", row: state({ homeScore: 1, version: 3 }) });
  assert.equal(data.matches[0].home_score, 2);
});

test("goal events attach to the right team; duplicates are ignored", () => {
  let data = snapshot([match({})]);
  const ev = { eventId: "e-1", tournamentId: "1", matchId: "7", type: "goal", side: "away" as const, minute: 12, recordedAt: "" };
  data = applyLiveChange(data, { tournamentId: "1", table: "match_event", op: "upsert", row: ev });
  data = applyLiveChange(data, { tournamentId: "1", table: "match_event", op: "upsert", row: ev });
  assert.equal(data.events.length, 1);
  assert.equal(data.events[0].team_id, 2);
});

test("organizer-made knockout matches get bracket labels in kickoff order; existing labels stay", () => {
  const data = withSlotLabels(
    snapshot([
      match({ id: 10, stage: "group" }),
      match({ id: 12, stage: "semi_final", kickoff_at: "2026-12-05T12:00:00Z" }),
      match({ id: 11, stage: "semi_final", kickoff_at: "2026-12-05T10:00:00Z" }),
      match({ id: 13, stage: "final", kickoff_at: "2026-12-06T10:00:00Z" }),
      match({ id: 14, stage: "semi_final", kickoff_at: "2026-12-05T14:00:00Z" }), // a third semi: no place left
      match({ id: 20, stage: "quarter_final", slot_label: "QF2" }),
      match({ id: 21, stage: "quarter_final", kickoff_at: "2026-12-04T10:00:00Z" }),
    ]),
  );
  const label = (id: number) => data.matches.find((m) => m.id === id)?.slot_label;
  assert.equal(label(10), null);
  assert.equal(label(11), "SF1");
  assert.equal(label(12), "SF2");
  assert.equal(label(13), "FINAL");
  assert.equal(label(14), null);
  assert.equal(label(20), "QF2");
  assert.equal(label(21), "QF1");
});
