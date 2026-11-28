// The fixtures half of what the public screens show, in the shape the web app's tournament model
// uses (inherited from the CST Silver Jubilee app). Scores, status and events start empty here; the
// web app overlays live state from AppSync (DynamoDB MatchState and MatchEvents).
import { query } from "./db.js";

export async function buildSnapshot(tid: number) {
  const [tournament] = await query("select id, name, start_date, end_date, format, timezone, status from tournaments where id = $1", [tid]);
  if (!tournament) return null;
  const [teams, matches, players, sports] = await Promise.all([
    query(
      `select id, coalesce(slot, code) as slot, group_code, code as short_code, name, null::int as tiebreak_rank
         from teams where tournament_id = $1 order by slot nulls last, code`,
      [tid],
    ),
    query(
      `select id, number, sport, stage, group_code, slot_label, home_team_id, away_team_id,
              home_source, home_source_group, home_source_match, away_source, away_source_group, away_source_match,
              kickoff_at, notes
         from matches where tournament_id = $1 order by kickoff_at, number`,
      [tid],
    ),
    query(
      "select p.id, p.team_id, p.name, p.shirt_number from players p join teams t on t.id = p.team_id where t.tournament_id = $1",
      [tid],
    ),
    query("select sport, points_win, points_draw, points_loss from sport_rules where tournament_id = $1", [tid]),
  ]);

  return {
    tournament: { ...tournament, sports },
    snapshot: {
      teams,
      matches: matches.map((m) => ({
        ...m,
        kickoff_at: new Date(m.kickoff_at as string).toISOString(),
        // Live fields, overlaid by the web app from MatchState.
        status: "scheduled", home_score: 0, away_score: 0, home_pens: null, away_pens: null,
        period_started_at: null, is_demo: false, updated_at: new Date().toISOString(),
      })),
      events: [], players, substitutions: [], officials: [], staff: [], displayNames: [], resultHolds: [],
      kickoffChanges: [], notices: [], stoppages: [], kits: [], extraTimes: [], shootouts: [], kicks: [], etBreaks: [], motms: [],
    },
  };
}
