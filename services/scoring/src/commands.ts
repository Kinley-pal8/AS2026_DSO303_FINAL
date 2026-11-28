// Everything the Scoring Service reads from score-events.fifo, one match per message group, so a
// match's commands are applied strictly in order while different matches run in parallel.
//
// Producers: API Gateway (direct SQS integration: event, lifecycle, verify; the body is built by a
// mapping template that adds the caller's user id from the authorizer) and an EventBridge rule
// (MatchScheduled, delivered as a full EventBridge envelope).
import type { EventType, LifecycleAction, PointsRules, Side, SportId } from "@matchday/rules";

/** Where a knockout side comes from until its team is known. */
export type SlotSource = { kind: "group_winner" | "group_runner_up" | "match_winner" | "match_loser"; group: string | null; matchId: string | null };

export type Command =
  | {
      kind: "scheduled";
      tournamentId: string; matchId: string; number: number; sport: SportId; stage: "league" | "knockout";
      group: string | null; homeTeamId: string | null; awayTeamId: string | null; kickoffAt: string;
      homeSource: SlotSource | null; awaySource: SlotSource | null; points: PointsRules;
    }
  | {
      kind: "event";
      tournamentId: string; matchId: string; eventId: string; type: EventType; side: Side;
      player: string | null; minute: number | null; recordedBy: string; recordedAt: string;
    }
  | {
      kind: "lifecycle";
      tournamentId: string; matchId: string; action: LifecycleAction; recordedBy: string; recordedAt: string;
      homePens?: number; awayPens?: number;
    }
  | { kind: "verify"; tournamentId: string; matchId: string; decision: "approve" | "dispute"; recordedBy: string; recordedAt: string; reason?: string }
  /** From Step Functions (sendMessage.waitForTaskToken): the workflow is waiting for an official. */
  | { kind: "await_verification"; tournamentId: string; matchId: string; token: string }
  /** From the Points Calculator / Bracket Updater: a knockout side's team is now known (FR7). */
  | { kind: "assign"; tournamentId: string; matchId: string; side: Side; teamId: string };

export class BadCommand extends Error {}

const str = (v: unknown, name: string): string => {
  if (typeof v === "number") return String(v);
  if (typeof v !== "string" || !v) throw new BadCommand(`${name} is required`);
  return v;
};
const source = (v: unknown): SlotSource | null => {
  if (!v || typeof v !== "object") return null;
  const s = v as Record<string, unknown>;
  return { kind: s.kind as SlotSource["kind"], group: (s.group as string) ?? null, matchId: s.matchId == null ? null : String(s.matchId) };
};
const optNum = (v: unknown): number | null => (v == null || v === "" ? null : Number(v));

/**
 * Parses one SQS message into a command. `attributes` are the SQS message attributes set by API
 * Gateway from trusted sources (path ids, the authorizer's user, request time); they override any
 * field of the same name in the client's body. Throws BadCommand for anything malformed.
 */
export function parseCommand(body: string, attributes: Record<string, string> = {}, receivedAt = new Date().toISOString()): Command {
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(body);
  } catch {
    throw new BadCommand("Body is not JSON");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new BadCommand("Body must be a JSON object");
  const trusted: Record<string, unknown> = { ...attributes };
  if (typeof trusted.recordedAt === "string" && /^\d+$/.test(trusted.recordedAt)) trusted.recordedAt = Number(trusted.recordedAt);
  if ("recordedBy" in trusted) trusted.recordedBy = decodeURIComponent(String(trusted.recordedBy));
  const raw: Record<string, unknown> = { ...parsed, ...trusted };
  // EventBridge → SQS delivers the whole event; the payload is in `detail`.
  if (raw["detail-type"] === "MatchScheduled") {
    const d = raw.detail as Record<string, unknown>;
    return {
      kind: "scheduled",
      tournamentId: str(d.tournamentId, "tournamentId"), matchId: str(d.matchId, "matchId"), number: Number(d.number),
      sport: str(d.sport, "sport") as SportId, stage: d.stage === "knockout" ? "knockout" : "league",
      group: (d.group as string) ?? null,
      homeTeamId: d.homeTeamId == null ? null : String(d.homeTeamId), awayTeamId: d.awayTeamId == null ? null : String(d.awayTeamId),
      kickoffAt: str(d.kickoffAt, "kickoffAt"),
      homeSource: source(d.homeSource), awaySource: source(d.awaySource),
      points: (d.points as PointsRules) ?? { win: 3, draw: 1, loss: 0 },
    };
  }
  if (raw.kind === "await_verification") {
    return { kind: "await_verification", tournamentId: str(raw.tournamentId, "tournamentId"), matchId: str(raw.matchId, "matchId"), token: str(raw.token, "token") };
  }
  if (raw.kind === "assign") {
    const side = raw.side;
    if (side !== "home" && side !== "away") throw new BadCommand("side must be home or away");
    return { kind: "assign", tournamentId: str(raw.tournamentId, "tournamentId"), matchId: str(raw.matchId, "matchId"), side, teamId: str(raw.teamId, "teamId") };
  }
  const base = {
    tournamentId: str(raw.tournamentId, "tournamentId"),
    matchId: str(raw.matchId, "matchId"),
    recordedBy: str(raw.recordedBy, "recordedBy"),
    // API Gateway stamps requestTimeEpoch; fall back to when the worker received it.
    recordedAt: typeof raw.recordedAt === "number" ? new Date(raw.recordedAt).toISOString() : typeof raw.recordedAt === "string" && raw.recordedAt ? raw.recordedAt : receivedAt,
  };
  switch (raw.kind) {
    case "event":
      return {
        ...base, kind: "event", eventId: str(raw.eventId, "eventId"), type: str(raw.type, "type") as EventType,
        side: str(raw.side, "side") as Side, player: (raw.player as string) || null, minute: optNum(raw.minute),
      };
    case "lifecycle":
      return {
        ...base, kind: "lifecycle", action: str(raw.action, "action") as LifecycleAction,
        homePens: optNum(raw.homePens) ?? undefined, awayPens: optNum(raw.awayPens) ?? undefined,
      };
    case "verify": {
      const decision = raw.decision;
      if (decision !== "approve" && decision !== "dispute") throw new BadCommand("decision must be approve or dispute");
      return { ...base, kind: "verify", decision, reason: typeof raw.reason === "string" ? raw.reason.slice(0, 300) : undefined };
    }
    default:
      throw new BadCommand(`Unknown kind ${String(raw.kind)}`);
  }
}
