// The match lifecycle and live score, as pure functions. The Scoring Service applies these to the
// MatchState item in DynamoDB; the same functions run in tests, so the rules are checked without AWS.
import { sportRules, type EventType, type SportId } from "./sports.js";

export type Side = "home" | "away";

/**
 * scheduled → in_play ⇄ break → ended (waiting for an official) → confirmed, or → disputed → ended again.
 * Only `confirmed` results change standings (FR4, FR5).
 */
export type MatchStatus = "scheduled" | "in_play" | "break" | "ended" | "confirmed" | "disputed";

export interface MatchState {
  tournamentId: string;
  matchId: string;
  sport: SportId;
  stage: "league" | "knockout";
  status: MatchStatus;
  /** 1-based period; 0 before kick-off. Periods past the regular count are overtime. */
  period: number;
  periodStartedAt: string | null;
  homeScore: number;
  awayScore: number;
  /** Penalty shoot-out score (football knockout only). */
  homePens: number | null;
  awayPens: number | null;
  /** Optimistic locking: every write must carry the version it read (DynamoDB condition). */
  version: number;
  updatedAt: string;
}

export interface ScoreEvent {
  eventId: string;
  tournamentId: string;
  matchId: string;
  type: EventType;
  /** The side of the player involved. An own goal is recorded against the scorer's side. */
  side: Side;
  player?: string | null;
  minute?: number | null;
  recordedBy: string;
  recordedAt: string;
}

export type LifecycleAction = "start" | "end_period" | "start_period" | "end" | "set_penalties";

export interface LifecycleCommand {
  action: LifecycleAction;
  tournamentId: string;
  matchId: string;
  recordedBy: string;
  recordedAt: string;
  homePens?: number;
  awayPens?: number;
}

export function newMatchState(tournamentId: string, matchId: string, sport: SportId, stage: MatchState["stage"], now: string): MatchState {
  return {
    tournamentId, matchId, sport, stage,
    status: "scheduled", period: 0, periodStartedAt: null,
    homeScore: 0, awayScore: 0, homePens: null, awayPens: null,
    version: 0, updatedAt: now,
  };
}

/** Why an event can't be recorded now, or null when it can. */
export function validateEvent(state: MatchState, event: ScoreEvent): string | null {
  const rules = sportRules(state.sport);
  if (event.matchId !== state.matchId || event.tournamentId !== state.tournamentId) return "Event is for a different match";
  if (!rules.allowedEvents.includes(event.type)) return `${event.type} is not a ${rules.sport} event`;
  if (event.side !== "home" && event.side !== "away") return "Side must be home or away";
  // A disputed result goes back to the scorekeeper, who may add the missing events before ending again.
  if (state.status !== "in_play" && state.status !== "disputed") return `Match is ${state.status}, not in play`;
  if (event.minute != null && (!Number.isInteger(event.minute) || event.minute < 0 || event.minute > 200)) return "Minute is out of range";
  return null;
}

/** The new state after a valid event. Throws on an invalid one. */
export function applyEvent(state: MatchState, event: ScoreEvent): MatchState {
  const problem = validateEvent(state, event);
  if (problem) throw new Error(problem);
  const rules = sportRules(state.sport);
  const points = rules.scoreValues[event.type] ?? 0;
  if (points === 0) return { ...state, version: state.version + 1, updatedAt: event.recordedAt };
  const credited: Side = rules.creditsOpponent.includes(event.type) ? opposite(event.side) : event.side;
  return {
    ...state,
    homeScore: state.homeScore + (credited === "home" ? points : 0),
    awayScore: state.awayScore + (credited === "away" ? points : 0),
    version: state.version + 1,
    updatedAt: event.recordedAt,
  };
}

/** Why a lifecycle step can't happen now, or null when it can. */
export function validateLifecycle(state: MatchState, cmd: LifecycleCommand): string | null {
  const rules = sportRules(state.sport);
  switch (cmd.action) {
    case "start":
      return state.status === "scheduled" ? null : `Cannot start a match that is ${state.status}`;
    case "end_period":
      if (state.status !== "in_play") return "Only a period in play can end";
      if (state.period < rules.periods) return null;
      // After regular time, another period is only overtime: level, in a sport that plays it.
      return needsOvertime(state) ? null : `Last ${rules.periodName}: end the match instead`;
    case "start_period":
      return state.status === "break" ? null : "The next period starts only from a break";
    case "end": {
      if (state.status !== "in_play" && state.status !== "disputed") return `Cannot end a match that is ${state.status}`;
      if (state.status === "in_play" && state.period < rules.periods) return `Only ${state.period} of ${rules.periods} ${rules.periodPlural} played`;
      const level = state.homeScore === state.awayScore;
      if (level && state.stage === "knockout" && rules.knockoutTieBreak === "penalties" && state.homePens == null) {
        return "A level knockout match needs a penalty score first";
      }
      if (needsOvertime(state)) return "Scores are level: play overtime";
      return null;
    }
    case "set_penalties": {
      if (state.stage !== "knockout" || rules.knockoutTieBreak !== "penalties") return "Penalties only decide a level football knockout";
      if (state.homeScore !== state.awayScore) return "Penalties only when the score is level";
      const { homePens, awayPens } = cmd;
      if (homePens == null || awayPens == null || homePens < 0 || awayPens < 0) return "Both penalty scores are needed";
      return homePens === awayPens ? "A shoot-out cannot end level" : null;
    }
  }
}

export function applyLifecycle(state: MatchState, cmd: LifecycleCommand): MatchState {
  const problem = validateLifecycle(state, cmd);
  if (problem) throw new Error(problem);
  const base = { ...state, version: state.version + 1, updatedAt: cmd.recordedAt };
  switch (cmd.action) {
    case "start":
      return { ...base, status: "in_play", period: 1, periodStartedAt: cmd.recordedAt };
    case "end_period":
      return { ...base, status: "break", periodStartedAt: null };
    case "start_period":
      return { ...base, status: "in_play", period: state.period + 1, periodStartedAt: cmd.recordedAt };
    case "end":
      return { ...base, status: "ended", periodStartedAt: null };
    case "set_penalties":
      return { ...base, homePens: cmd.homePens!, awayPens: cmd.awayPens! };
  }
}

/** An official's decision on an ended match (Step Functions task token callback). */
export function applyVerification(state: MatchState, decision: "approve" | "dispute", now: string): MatchState {
  if (state.status !== "ended") throw new Error(`Only an ended match can be verified (it is ${state.status})`);
  return { ...state, status: decision === "approve" ? "confirmed" : "disputed", version: state.version + 1, updatedAt: now };
}

export type Outcome = { winner: Side | null; decidedBy: "score" | "penalties" | "draw" };

export function outcome(state: Pick<MatchState, "homeScore" | "awayScore" | "homePens" | "awayPens">): Outcome {
  if (state.homeScore !== state.awayScore) return { winner: state.homeScore > state.awayScore ? "home" : "away", decidedBy: "score" };
  if (state.homePens != null && state.awayPens != null && state.homePens !== state.awayPens) {
    return { winner: state.homePens > state.awayPens ? "home" : "away", decidedBy: "penalties" };
  }
  return { winner: null, decidedBy: "draw" };
}

/** Level after regular time in a sport that settles it with overtime (basketball). */
export function needsOvertime(state: Pick<MatchState, "sport" | "stage" | "homeScore" | "awayScore">): boolean {
  const rules = sportRules(state.sport);
  if (state.homeScore !== state.awayScore || rules.knockoutTieBreak !== "overtime") return false;
  return state.stage === "knockout" || !rules.drawAllowedInLeague;
}

export function opposite(side: Side): Side {
  return side === "home" ? "away" : "home";
}
