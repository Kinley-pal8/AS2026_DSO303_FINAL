import { test } from "node:test";
import assert from "node:assert/strict";
import type { Change } from "@matchday/platform";
import { parseCommand, type Command } from "../src/commands.js";
import { Rejected, handle, type Deps } from "../src/handler.js";
import { memoryStore } from "../src/store.js";

const T = "2026-12-01T10:00:00.000Z";

function setup() {
  const store = memoryStore();
  const published: Change[] = [];
  const emitted: { type: string; detail: Record<string, unknown> }[] = [];
  const decisions: { token: string; output: Record<string, unknown> }[] = [];
  const deps: Deps = {
    store,
    publish: async (c) => void published.push(c),
    emit: async (type, detail) => void emitted.push({ type, detail }),
    sendDecision: async (token, output) => void decisions.push({ token, output }),
    now: () => T,
  };
  return { store, deps, published, emitted, decisions };
}

const base = { tournamentId: "1", matchId: "7", recordedAt: T };
const scheduled: Command = {
  kind: "scheduled", tournamentId: "1", matchId: "7", number: 7, sport: "football", stage: "league",
  group: "A", homeTeamId: "11", awayTeamId: "12", kickoffAt: T,
  homeSource: null, awaySource: null, points: { win: 3, draw: 1, loss: 0 },
};
const life = (action: "start" | "end_period" | "start_period" | "end", by = "scorer"): Command => ({ ...base, kind: "lifecycle", action, recordedBy: by });
const goal = (eventId: string, side: "home" | "away"): Command => ({
  ...base, kind: "event", eventId, type: "goal", side, player: null, minute: 10, recordedBy: "scorer",
});

async function playToEnd(deps: Deps) {
  await handle(scheduled, deps);
  await handle(life("start"), deps);
  await handle(goal("g1", "home"), deps);
  await handle(life("end_period"), deps);
  await handle(life("start_period"), deps);
  await handle(life("end"), deps);
}

test("a full match: scheduled, goals, ended → MatchEnded emitted with the score", async () => {
  const { deps, store, emitted, published } = setup();
  await playToEnd(deps);
  const state = store.states.get("1#7")!;
  assert.equal(state.status, "ended");
  assert.equal(state.homeScore, 1);
  assert.equal(emitted.length, 1);
  assert.equal(emitted[0].type, "MatchEnded");
  assert.equal(emitted[0].detail.homeScore, 1);
  assert.ok(published.some((p) => p.table === "match_event"));
  // The task token never reaches screens.
  assert.ok(published.every((p) => !JSON.stringify(p.row).includes("verificationToken")));
});

test("a duplicate event id is applied once", async () => {
  const { deps, store } = setup();
  await handle(scheduled, deps);
  await handle(life("start"), deps);
  assert.equal(await handle(goal("g1", "home"), deps), "applied");
  assert.equal(await handle(goal("g1", "home"), deps), "duplicate");
  assert.equal(store.states.get("1#7")!.homeScore, 1);
});

test("events before kick-off are rejected, not retried", async () => {
  const { deps } = setup();
  await handle(scheduled, deps);
  await assert.rejects(handle(goal("g1", "home"), deps), Rejected);
});

test("the scorekeeper who ended a match cannot verify it; another official can", async () => {
  const { deps, store, decisions } = setup();
  await playToEnd(deps);
  await handle({ kind: "await_verification", tournamentId: "1", matchId: "7", token: "token-1" }, deps);
  await assert.rejects(handle({ ...base, kind: "verify", decision: "approve", recordedBy: "scorer" }, deps), /cannot verify/);
  await handle({ ...base, kind: "verify", decision: "approve", recordedBy: "official" }, deps);
  assert.equal(store.states.get("1#7")!.status, "confirmed");
  assert.deepEqual(decisions.map((d) => [d.token, d.output.decision]), [["token-1", "approve"]]);
  // A retried verify resends the decision but changes nothing.
  assert.equal(await handle({ ...base, kind: "verify", decision: "approve", recordedBy: "official" }, deps), "duplicate");
});

test("a disputed result goes back to the scorekeeper, who can end it again", async () => {
  const { deps, store, emitted } = setup();
  await playToEnd(deps);
  await handle({ kind: "await_verification", tournamentId: "1", matchId: "7", token: "token-1" }, deps);
  await handle({ ...base, kind: "verify", decision: "dispute", recordedBy: "official" }, deps);
  assert.equal(store.states.get("1#7")!.status, "disputed");
  await handle(life("end"), deps);
  assert.equal(store.states.get("1#7")!.status, "ended");
  assert.equal(emitted.length, 2);
});

test("parseCommand reads EventBridge envelopes and API Gateway bodies", () => {
  const fromBus = parseCommand(JSON.stringify({ "detail-type": "MatchScheduled", detail: { tournamentId: 1, matchId: 7, number: 7, sport: "football", stage: "league", group: "A", homeTeamId: 11, awayTeamId: 12, kickoffAt: T } }));
  assert.equal(fromBus.kind, "scheduled");
  assert.equal(fromBus.matchId, "7");
  const fromApi = parseCommand(JSON.stringify({ kind: "event", tournamentId: "1", matchId: "7", eventId: "e1", type: "goal", side: "away", recordedBy: "u", recordedAt: 1764583200000 }));
  assert.equal(fromApi.kind, "event");
  assert.equal(fromApi.recordedAt, new Date(1764583200000).toISOString());
  assert.throws(() => parseCommand("{"), /not JSON/);
});

test("parseCommand: trusted SQS attributes override anything the client put in the body", () => {
  const body = JSON.stringify({ eventId: "abcdefgh", type: "goal", side: "home", tournamentId: "99", recordedBy: "attacker" });
  const cmd = parseCommand(body, { kind: "event", tournamentId: "4", matchId: "9", recordedBy: "user%2Dsub", recordedAt: "1764583200000" });
  assert.equal(cmd.tournamentId, "4");
  assert.equal(cmd.kind === "event" && cmd.recordedBy, "user-sub");
  assert.equal(cmd.kind === "event" && cmd.recordedAt, new Date(1764583200000).toISOString());
});

test("assign places a team into a knockout match that hasn't started", async () => {
  const { deps, store } = setup();
  await handle({ ...scheduled, matchId: "60", stage: "knockout", homeTeamId: null, awayTeamId: null }, deps);
  await handle({ kind: "assign", tournamentId: "1", matchId: "60", side: "home", teamId: "11" }, deps);
  assert.equal(store.states.get("1#60")!.homeTeamId, "11");
  assert.equal(await handle({ kind: "assign", tournamentId: "1", matchId: "60", side: "home", teamId: "11" }, deps), "duplicate");
});
