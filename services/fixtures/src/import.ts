// Loads a whole tournament from a seed file (teams and fixtures, knockout sources included).
import { SPORTS } from "@matchday/rules";
import { transaction } from "./db.js";
import { HttpError } from "./errors.js";
import type { MatchScheduled } from "./events.js";

type Side = { team: string } | { source: string; group: string | null; match: number | null };

export interface TournamentSeed {
  tournament: {
    name: string; sport: string; format: string; startDate: string; endDate: string; timezone?: string;
    points?: { win: number; draw: number; loss: number };
  };
  teams: { code: string; slot?: string; group: string | null; name: string }[];
  matches: { number: number; stage: string; group: string | null; label: string | null; kickoffAt: string; notes: string | null; home: Side; away: Side }[];
}

export async function importTournament(seed: TournamentSeed, organizer: string): Promise<{ tournamentId: number; scheduled: MatchScheduled[] }> {
  const t = seed?.tournament;
  if (!t?.name || !Array.isArray(seed.teams) || !Array.isArray(seed.matches)) throw new HttpError(400, "Seed needs tournament, teams and matches");
  if (!(t.sport in SPORTS)) throw new HttpError(400, `Unknown sport ${t.sport}`);
  const points = t.points ?? { win: 3, draw: 1, loss: 0 };

  return transaction(async (c) => {
    const { rows: [{ id: tid }] } = await c.query<{ id: number }>(
      "insert into tournaments (name, organizer_id, start_date, end_date, format, timezone, status) values ($1,$2,$3,$4,$5,$6,'published') returning id",
      [t.name, organizer, t.startDate, t.endDate, t.format, t.timezone ?? "Asia/Thimphu"],
    );
    await c.query("insert into sport_rules values ($1,$2,$3,$4,$5)", [tid, t.sport, points.win, points.draw, points.loss]);
    await c.query("insert into memberships (tournament_id, user_id, role, invited_by) values ($1,$2,'organizer',$2)", [tid, organizer]);

    const teamId = new Map<string, number>();
    for (const team of seed.teams) {
      const { rows } = await c.query<{ id: number }>(
        "insert into teams (tournament_id, sport, code, name, group_code, slot) values ($1,$2,$3,$4,$5,$6) returning id",
        [tid, t.sport, team.code, team.name, team.group, team.slot ?? null],
      );
      teamId.set(team.code, rows[0].id);
    }

    // Knockout sources point at earlier matches by number, so insert in number order.
    const matchId = new Map<number, number>();
    const scheduled: MatchScheduled[] = [];
    for (const m of [...seed.matches].sort((a, b) => a.number - b.number)) {
      const side = (s: Side) => {
        if ("team" in s) {
          const id = teamId.get(s.team);
          if (!id) throw new HttpError(400, `Match ${m.number}: unknown team ${s.team}`);
          return { team: id as number | null, source: null as string | null, group: null as string | null, match: null as number | null };
        }
        const source = s.match == null ? null : matchId.get(s.match);
        if (s.match != null && !source) throw new HttpError(400, `Match ${m.number}: source match ${s.match} must come first`);
        return { team: null, source: s.source, group: s.group, match: source ?? null };
      };
      const h = side(m.home);
      const a = side(m.away);
      const { rows } = await c.query<{ id: number }>(
        `insert into matches (tournament_id, number, sport, stage, group_code, slot_label, home_team_id, away_team_id,
           home_source, home_source_group, home_source_match, away_source, away_source_group, away_source_match, kickoff_at, notes)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) returning id`,
        [tid, m.number, t.sport, m.stage, m.group, m.label, h.team, a.team, h.source, h.group, h.match, a.source, a.group, a.match, m.kickoffAt, m.notes],
      );
      matchId.set(m.number, rows[0].id);
      const slot = (x: ReturnType<typeof side>) => (x.source ? { kind: x.source, group: x.group, matchId: x.match } : null);
      scheduled.push({
        tournamentId: tid, matchId: rows[0].id, number: m.number, sport: t.sport,
        stage: m.stage === "group" ? "league" : "knockout", group: m.group,
        homeTeamId: h.team, awayTeamId: a.team, kickoffAt: new Date(m.kickoffAt).toISOString(),
        homeSource: slot(h), awaySource: slot(a), points,
      });
    }
    return { tournamentId: tid, scheduled };
  });
}
