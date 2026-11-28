// Applies one command to a match: validate with the sport's rules, write DynamoDB (conditional on
// the version read), push the change to every screen through AppSync, and hand off to the result
// workflow when a match ends.
import {
  applyEvent,
  applyLifecycle,
  needsOvertime,
  newMatchState,
  type MatchState,
  type ScoreEvent,
} from "@matchday/rules";
import { matchKey, metric, type Change } from "@matchday/platform";
import type { Command } from "./commands.js";
import { DuplicateEvent, VersionConflict, eventItem, type StateItem, type Store } from "./store.js";

export interface Deps {
  store: Store;
  publish: (change: Change) => Promise<void>;
  /** EventBridge: MatchEnded starts the verification workflow. */
  emit: (detailType: "MatchEnded", detail: Record<string, unknown>) => Promise<void>;
  /** Step Functions callback for an official's decision. */
  sendDecision: (token: string, output: Record<string, unknown>) => Promise<void>;
  now?: () => string;
}

/** A command the rules refuse (wrong state, wrong sport...). Logged and dropped, never retried. */
export class Rejected extends Error {}

const MAX_ATTEMPTS = 5;

export async function handle(cmd: Command, deps: Deps): Promise<"applied" | "duplicate" | "noop"> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await handleOnce(cmd, deps);
    } catch (err) {
      if (err instanceof VersionConflict && attempt < MAX_ATTEMPTS) continue;
      throw err;
    }
  }
}

async function handleOnce(cmd: Command, deps: Deps): Promise<"applied" | "duplicate" | "noop"> {
  const now = deps.now?.() ?? new Date().toISOString();

  if (cmd.kind === "scheduled") {
    const item: StateItem = {
      ...newMatchState(cmd.tournamentId, cmd.matchId, cmd.sport, cmd.stage, now),
      pk: matchKey(cmd.tournamentId, cmd.matchId),
      number: cmd.number, group: cmd.group, homeTeamId: cmd.homeTeamId, awayTeamId: cmd.awayTeamId, kickoffAt: cmd.kickoffAt,
      homeSource: cmd.homeSource, awaySource: cmd.awaySource, points: cmd.points,
    };
    const created = await deps.store.createState(item);
    if (created) await deps.publish({ tournamentId: cmd.tournamentId, table: "match_state", op: "upsert", row: publicState(item) });
    return created ? "applied" : "duplicate";
  }

  const state = await deps.store.getState(cmd.tournamentId, cmd.matchId);
  if (!state) throw new Rejected(`Match ${cmd.matchId} is not in tournament ${cmd.tournamentId}`);

  if (cmd.kind === "await_verification") {
    await deps.store.setVerificationToken(cmd.tournamentId, cmd.matchId, cmd.token);
    return "applied";
  }

  if (cmd.kind === "assign") {
    const field = cmd.side === "home" ? "homeTeamId" : "awayTeamId";
    if (state[field] === cmd.teamId) return "duplicate";
    if (state.status !== "scheduled") throw new Rejected(`Match ${cmd.matchId} has already started`);
    const item: StateItem = { ...state, [field]: cmd.teamId, version: state.version + 1, updatedAt: now };
    await deps.store.saveState(item, state.version);
    await deps.publish({ tournamentId: cmd.tournamentId, table: "match_state", op: "upsert", row: publicState(item) });
    return "applied";
  }

  if (cmd.kind === "event") {
    const event: ScoreEvent = {
      eventId: cmd.eventId, tournamentId: cmd.tournamentId, matchId: cmd.matchId, type: cmd.type, side: cmd.side,
      player: cmd.player, minute: cmd.minute, recordedBy: cmd.recordedBy, recordedAt: cmd.recordedAt,
    };
    let next: MatchState;
    try {
      next = applyEvent(state, event);
    } catch (err) {
      throw new Rejected((err as Error).message);
    }
    const item = { ...state, ...next };
    try {
      await deps.store.saveEventAndState(eventItem(event), item, state.version);
    } catch (err) {
      if (err instanceof DuplicateEvent) return "duplicate";
      throw err;
    }
    await deps.publish({ tournamentId: cmd.tournamentId, table: "match_event", op: "upsert", row: event });
    await deps.publish({ tournamentId: cmd.tournamentId, table: "match_state", op: "upsert", row: publicState(item) });
    // NFR1: from the scorekeeper's tap (API Gateway time) to the AppSync push.
    metric("ScoreUpdateLatency", Date.parse(now) - Date.parse(cmd.recordedAt), "Milliseconds", { Sport: state.sport });
    return "applied";
  }

  if (cmd.kind === "lifecycle") {
    // A dispute sends the match back to the scorekeeper, who corrects it and ends it again.
    let next: MatchState;
    try {
      next = applyLifecycle(state, { ...cmd });
    } catch (err) {
      throw new Rejected((err as Error).message);
    }
    const item: StateItem = { ...state, ...next };
    if (cmd.action === "end") {
      item.endedBy = cmd.recordedBy;
      item.verifiedBy = null;
    }
    await deps.store.saveState(item, state.version);
    await deps.publish({ tournamentId: cmd.tournamentId, table: "match_state", op: "upsert", row: publicState(item) });
    if (cmd.action === "end") {
      await deps.emit("MatchEnded", {
        tournamentId: item.tournamentId, matchId: item.matchId, number: item.number, sport: item.sport, stage: item.stage,
        group: item.group, homeTeamId: item.homeTeamId, awayTeamId: item.awayTeamId, points: item.points,
        homeScore: item.homeScore, awayScore: item.awayScore, homePens: item.homePens, awayPens: item.awayPens,
        endedBy: cmd.recordedBy, endedAt: cmd.recordedAt,
      });
    }
    return "applied";
  }

  // verify: an official approves or disputes an ended match (FR4, FR5).
  if (state.status === "confirmed" || state.status === "disputed") {
    // Already decided (a retried message): make sure the workflow heard about it, then stop.
    if (state.verificationToken) await deps.sendDecision(state.verificationToken, decisionOutput(state, state.status === "confirmed" ? "approve" : "dispute"));
    return "duplicate";
  }
  if (state.status !== "ended") throw new Rejected(`Only an ended match can be verified (it is ${state.status})`);
  if (state.endedBy && state.endedBy === cmd.recordedBy) throw new Rejected("The scorekeeper who ended the match cannot verify it");
  if (!state.verificationToken) throw new Error("Verification workflow has not asked for a decision yet"); // retried until it has
  const item: StateItem = {
    ...state,
    status: cmd.decision === "approve" ? "confirmed" : "disputed",
    verifiedBy: cmd.recordedBy,
    version: state.version + 1,
    updatedAt: now,
  };
  // State first, so the Points Calculator (run next by the workflow) already sees "confirmed".
  await deps.store.saveState(item, state.version);
  await deps.sendDecision(state.verificationToken, { ...decisionOutput(item, cmd.decision), reason: cmd.reason ?? null });
  await deps.publish({ tournamentId: cmd.tournamentId, table: "match_state", op: "upsert", row: publicState(item) });
  return "applied";
}

function decisionOutput(state: StateItem, decision: "approve" | "dispute") {
  return { decision, verifiedBy: state.verifiedBy ?? null, homeScore: state.homeScore, awayScore: state.awayScore, homePens: state.homePens, awayPens: state.awayPens };
}

/** What screens may see: no task tokens or internal keys. */
export function publicState(item: StateItem) {
  const { verificationToken: _token, pk: _pk, ...rest } = item;
  return { ...rest, overtimeNeeded: item.status === "in_play" ? needsOvertime(item) : false };
}
