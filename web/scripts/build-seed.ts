// Builds the snapshot the web app uses in local mode (no AWS): the CST Silver Jubilee schedule with
// its real results, in the same shape the Fixtures Service's /snapshot returns.
// Usage: tsx scripts/build-seed.ts <seed.json> <out.json>
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

type Side = { team: string } | { source: string; group: string | null; match: number | null };
interface Seed {
  tournament: { name: string; sport: string };
  teams: { code: string; slot?: string; group: string | null; name: string }[];
  matches: { number: number; stage: string; group: string | null; label: string | null; kickoffAt: string; notes: string | null; home: Side; away: Side }[];
  results: { match: number; home: number; away: number }[];
}

const [input, output] = process.argv.slice(2);
const seed = JSON.parse(readFileSync(input, "utf8")) as Seed;
const teamId = new Map(seed.teams.map((t, i) => [t.code, i + 1]));
const results = new Map(seed.results.map((r) => [r.match, r]));
const now = new Date().toISOString();

const teams = seed.teams.map((t, i) => ({ id: i + 1, slot: t.slot ?? t.code, group_code: t.group, short_code: t.code, name: t.name, tiebreak_rank: null }));
const matches = seed.matches.map((m) => {
  const side = (s: Side) =>
    "team" in s
      ? { team: teamId.get(s.team)!, source: null, group: null, match: null }
      : { team: null, source: s.source, group: s.group, match: s.match };
  const h = side(m.home);
  const a = side(m.away);
  const r = results.get(m.number);
  return {
    id: m.number, number: m.number, sport: seed.tournament.sport, stage: m.stage, group_code: m.group, slot_label: m.label,
    home_team_id: h.team, away_team_id: a.team,
    home_source: h.source, home_source_group: h.group, home_source_match: h.match,
    away_source: a.source, away_source_group: a.group, away_source_match: a.match,
    kickoff_at: new Date(m.kickoffAt).toISOString(), notes: m.notes,
    status: r ? "finished" : "scheduled", home_score: r?.home ?? 0, away_score: r?.away ?? 0,
    home_pens: null, away_pens: null, period_started_at: null, is_demo: false, updated_at: now,
    verification: r ? "confirmed" : undefined,
  };
});

const out = {
  tournament: { id: 1, name: seed.tournament.name, sports: [{ sport: seed.tournament.sport }] },
  snapshot: {
    teams, matches, events: [], players: [], substitutions: [], officials: [], staff: [], displayNames: [], resultHolds: [],
    kickoffChanges: [], notices: [], stoppages: [], kits: [], extraTimes: [], shootouts: [], kicks: [], etBreaks: [], motms: [],
  },
};
mkdirSync(dirname(output), { recursive: true });
writeFileSync(output, JSON.stringify(out));
console.log(`seed snapshot: ${teams.length} teams, ${matches.length} matches, ${seed.results.length} results → ${output}`);
