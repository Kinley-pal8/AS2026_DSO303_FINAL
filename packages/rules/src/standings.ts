// League standings from confirmed results (FR6). Used by the Points Calculator Lambda.
import { DEFAULT_POINTS, type PointsRules } from "./sports.js";

export interface ConfirmedResult {
  matchId: string;
  group: string | null;
  homeTeamId: string;
  awayTeamId: string;
  homeScore: number;
  awayScore: number;
}

export interface StandingRow {
  teamId: string;
  group: string | null;
  played: number;
  won: number;
  drawn: number;
  lost: number;
  scoredFor: number;
  scoredAgainst: number;
  difference: number;
  points: number;
  position: number;
}

/**
 * Standings per group, ordered by points, then score difference, then scored. Teams with no result
 * yet appear with zeros. Ties beyond that keep a stable order by team id (organizers can override).
 */
export function computeStandings(
  teams: { teamId: string; group: string | null }[],
  results: ConfirmedResult[],
  points: PointsRules = DEFAULT_POINTS,
): StandingRow[] {
  const rows = new Map<string, StandingRow>(
    teams.map((t) => [t.teamId, { teamId: t.teamId, group: t.group, played: 0, won: 0, drawn: 0, lost: 0, scoredFor: 0, scoredAgainst: 0, difference: 0, points: 0, position: 0 }]),
  );
  for (const r of results) {
    const home = rows.get(r.homeTeamId);
    const away = rows.get(r.awayTeamId);
    if (!home || !away) continue;
    record(home, r.homeScore, r.awayScore, points);
    record(away, r.awayScore, r.homeScore, points);
  }
  const byGroup = new Map<string, StandingRow[]>();
  for (const row of rows.values()) {
    const key = row.group ?? "";
    byGroup.set(key, [...(byGroup.get(key) ?? []), row]);
  }
  const out: StandingRow[] = [];
  for (const key of [...byGroup.keys()].sort()) {
    const table = byGroup.get(key)!.sort(
      (a, b) => b.points - a.points || b.difference - a.difference || b.scoredFor - a.scoredFor || a.teamId.localeCompare(b.teamId),
    );
    table.forEach((row, i) => (row.position = i + 1));
    out.push(...table);
  }
  return out;
}

function record(row: StandingRow, scored: number, conceded: number, points: PointsRules) {
  row.played++;
  row.scoredFor += scored;
  row.scoredAgainst += conceded;
  row.difference = row.scoredFor - row.scoredAgainst;
  if (scored > conceded) {
    row.won++;
    row.points += points.win;
  } else if (scored === conceded) {
    row.drawn++;
    row.points += points.draw;
  } else {
    row.lost++;
    row.points += points.loss;
  }
}
