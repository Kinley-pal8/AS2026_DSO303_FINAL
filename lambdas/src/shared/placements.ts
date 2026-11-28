// Which knockout sides a confirmed result fills (pure, tested without AWS).
import { computeStandings, outcome } from "@matchday/rules";
import type { Assignment, StateRow } from "./state.js";

/** Group winner and runner-up into their knockout slots, once every match in the group is confirmed. */
export function groupPlacements(matches: StateRow[], group: string | null, sport: string): Assignment[] {
  if (!group) return [];
  const league = matches.filter((m) => m.stage === "league" && m.sport === sport && m.group === group);
  if (!league.length || league.some((m) => m.status !== "confirmed")) return [];
  const teams = new Set(league.flatMap((m) => [m.homeTeamId, m.awayTeamId]).filter((t): t is string => !!t));
  const table = computeStandings(
    [...teams].map((teamId) => ({ teamId, group })),
    league.map((m) => ({ matchId: m.matchId, group, homeTeamId: m.homeTeamId!, awayTeamId: m.awayTeamId!, homeScore: m.homeScore, awayScore: m.awayScore })),
    league[0].points,
  );
  const byPosition = { group_winner: table[0]?.teamId, group_runner_up: table[1]?.teamId } as Record<string, string | undefined>;
  return slotsFed(matches, (s) => s.group === group && (s.kind === "group_winner" || s.kind === "group_runner_up"), (s) => byPosition[s.kind]);
}

/** Winner (and loser) of a confirmed knockout tie into the ties it feeds. */
export function tiePlacements(matches: StateRow[], tie: Pick<StateRow, "matchId" | "homeTeamId" | "awayTeamId" | "homeScore" | "awayScore" | "homePens" | "awayPens">): Assignment[] {
  const { winner } = outcome(tie);
  if (!winner) return [];
  const winnerId = winner === "home" ? tie.homeTeamId : tie.awayTeamId;
  const loserId = winner === "home" ? tie.awayTeamId : tie.homeTeamId;
  return slotsFed(
    matches,
    (s) => s.matchId === String(tie.matchId) && (s.kind === "match_winner" || s.kind === "match_loser"),
    (s) => (s.kind === "match_winner" ? winnerId : loserId) ?? undefined,
  );
}

function slotsFed(matches: StateRow[], feeds: (s: NonNullable<StateRow["homeSource"]>) => boolean, team: (s: NonNullable<StateRow["homeSource"]>) => string | undefined): Assignment[] {
  const out: Assignment[] = [];
  for (const m of matches) {
    for (const side of ["home", "away"] as const) {
      const source = side === "home" ? m.homeSource : m.awaySource;
      if (!source || !feeds(source)) continue;
      const teamId = team(source);
      if (teamId) out.push({ tournamentId: String(m.tournamentId), matchId: String(m.matchId), side, teamId });
    }
  }
  return out;
}
