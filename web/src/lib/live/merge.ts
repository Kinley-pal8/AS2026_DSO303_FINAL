// Maps MatchDay Live's backend data (DynamoDB MatchState and score events, as AppSync delivers them)
// onto the tournament model the screens were built around (inherited from the CST app). Pure
// functions, so they are unit tested.
import type { Match, MatchEvent, Snapshot } from "../tournament";

/** MatchState as the Scoring Service publishes it (no task tokens or keys). */
export interface LiveMatchState {
  tournamentId: string;
  matchId: string;
  sport: string;
  stage: "league" | "knockout";
  status: "scheduled" | "in_play" | "break" | "ended" | "confirmed" | "disputed";
  period: number;
  periodStartedAt: string | null;
  homeScore: number;
  awayScore: number;
  homePens: number | null;
  awayPens: number | null;
  homeTeamId: string | null;
  awayTeamId: string | null;
  version: number;
  updatedAt: string;
}

export interface LiveScoreEvent {
  eventId: string;
  tournamentId: string;
  matchId: string;
  type: string;
  side: "home" | "away";
  player?: string | null;
  minute?: number | null;
  recordedAt: string;
}

export interface LiveChange {
  tournamentId: string;
  table: "match_state" | "match_event" | "standings" | "bracket";
  op: "upsert" | "delete";
  row: unknown;
}

/** The match fields a MatchState decides. */
export function matchPatch(state: LiveMatchState): Partial<Match> {
  const status: Match["status"] =
    state.status === "scheduled" ? "scheduled"
    : state.status === "break" ? "half_time"
    : state.status === "in_play" ? (state.period <= 1 ? "first_half" : "second_half")
    : "finished";
  const verification: Match["verification"] =
    state.status === "ended" ? "pending" : state.status === "disputed" ? "disputed" : state.status === "confirmed" ? "confirmed" : undefined;
  const patch: Partial<Match> = {
    status,
    verification,
    home_score: state.homeScore,
    away_score: state.awayScore,
    home_pens: state.homePens,
    away_pens: state.awayPens,
    period_started_at: state.periodStartedAt,
    updated_at: state.updatedAt,
  };
  // Knockout sides placed by the bracket workflow.
  if (state.homeTeamId) patch.home_team_id = Number(state.homeTeamId);
  if (state.awayTeamId) patch.away_team_id = Number(state.awayTeamId);
  return patch;
}

/** Football events the screens show (goals, own goals, cards). Basketball baskets only change the score. */
const SHOWN = new Set(["goal", "own_goal", "yellow_card", "red_card"]);

/** Event ids are strings in DynamoDB; the screens key events by number. Stable per event id. */
export function numericId(eventId: string): number {
  let h = 0;
  for (let i = 0; i < eventId.length; i++) h = (Math.imul(31, h) + eventId.charCodeAt(i)) | 0;
  return Math.abs(h) || 1;
}

export function toMatchEvent(ev: LiveScoreEvent, match: Pick<Match, "id" | "home_team_id" | "away_team_id">): MatchEvent | null {
  if (!SHOWN.has(ev.type)) return null;
  const teamId = ev.side === "home" ? match.home_team_id : match.away_team_id;
  if (teamId == null) return null;
  return {
    id: numericId(ev.eventId),
    match_id: match.id,
    type: ev.type as MatchEvent["type"],
    team_id: teamId,
    player_id: ev.player ?? null,
    minute: ev.minute ?? null,
    added_time: null,
    client_id: ev.eventId,
  };
}

/** Applies one live change to a snapshot (a new object; the old one is untouched). */
export function applyLiveChange(data: Snapshot, change: LiveChange): Snapshot {
  if (change.table === "match_state") {
    const state = change.row as LiveMatchState;
    const id = Number(state.matchId);
    const current = data.matches.find((m) => m.id === id);
    if (!current) return data;
    // Older versions arriving late (reconnect catch-up) never undo newer ones.
    const seen = (current as Match & { liveVersion?: number }).liveVersion ?? -1;
    if (state.version < seen) return data;
    const next = { ...current, ...matchPatch(state), liveVersion: state.version } as Match;
    return { ...data, matches: data.matches.map((m) => (m.id === id ? next : m)) };
  }
  if (change.table === "match_event") {
    const ev = change.row as LiveScoreEvent;
    const match = data.matches.find((m) => m.id === Number(ev.matchId));
    if (!match) return data;
    const row = toMatchEvent(ev, match);
    if (!row) return data;
    if (change.op === "delete") return { ...data, events: data.events.filter((e) => e.id !== row.id) };
    if (data.events.some((e) => e.id === row.id)) return data;
    return { ...data, events: [...data.events, row] };
  }
  // Standings are computed on screen from confirmed results; brackets arrive as match_state changes.
  return data;
}

/** Bracket labels per knockout stage, as the knockouts page lays them out. */
const STAGE_SLOTS: Record<string, string[]> = {
  round_of_16: ["R16-M1", "R16-M2", "R16-M3", "R16-M4", "R16-M5", "R16-M6", "R16-M7", "R16-M8"],
  quarter_final: ["QF1", "QF2", "QF3", "QF4"],
  semi_final: ["SF1", "SF2"],
  third_place: ["3RD"],
  final: ["FINAL"],
};

/**
 * Knockout matches an organizer adds in the console have no bracket label (imported tournaments
 * do). Give each the next free label of its stage, in kickoff order, so the knockouts page can
 * place it: the first semi-final becomes SF1, the next SF2. Existing labels are kept.
 */
export function withSlotLabels(data: Snapshot): Snapshot {
  const used = new Set(data.matches.map((m) => m.slot_label).filter((l): l is string => !!l));
  const unlabelled = data.matches
    .filter((m) => !m.slot_label && STAGE_SLOTS[m.stage])
    .sort((a, b) => a.kickoff_at.localeCompare(b.kickoff_at) || a.id - b.id);
  if (!unlabelled.length) return data;
  const label = new Map<number, string>();
  for (const m of unlabelled) {
    const free = STAGE_SLOTS[m.stage].find((s) => !used.has(s));
    if (!free) continue; // more matches than the bracket has places: left off the bracket
    used.add(free);
    label.set(m.id, free);
  }
  return { ...data, matches: data.matches.map((m) => (label.has(m.id) ? { ...m, slot_label: label.get(m.id)! } : m)) };
}
