// Points Calculator (Step Functions task, after an official approves a league result; FR6).
// Recomputes the standings of the match's sport from every confirmed league result, stores them in
// the Standings table, pushes them to screens through AppSync, and once a group is complete, asks the
// Scoring Service to place its winner and runner-up in the knockout bracket (FR7).
import { BatchWriteCommand } from "@aws-sdk/lib-dynamodb";
import { computeStandings } from "@matchday/rules";
import { log, metric, publishChange, standingsKey, tableNames } from "@matchday/platform";
import { ddb, sendAssignment, tournamentMatches, type StateRow } from "./shared/state.js";
import { groupPlacements } from "./shared/placements.js";

interface Input {
  tournamentId: string | number;
  matchId: string | number;
  sport: string;
  group: string | null;
  homeScore: number;
  awayScore: number;
}

/**
 * The GSI is eventually consistent, so the match just approved may still read as "ended": the
 * workflow's input is the authority for that one match.
 */
function withThisResult(matches: StateRow[], input: Input): StateRow[] {
  return matches.map((m) =>
    String(m.matchId) === String(input.matchId) ? { ...m, status: "confirmed", homeScore: input.homeScore, awayScore: input.awayScore } : m,
  );
}

export async function handler(input: Input) {
  process.env.SERVICE_NAME ??= "points-calculator";
  const tournamentId = String(input.tournamentId);
  const all = withThisResult(await tournamentMatches(tournamentId), input);
  const matches = all.filter((m) => m.sport === input.sport && m.stage === "league");
  if (!matches.length) throw new Error(`No league matches for ${input.sport} in tournament ${tournamentId}`);

  const teams = new Map<string, string | null>();
  for (const m of matches) {
    if (m.homeTeamId) teams.set(m.homeTeamId, m.group);
    if (m.awayTeamId) teams.set(m.awayTeamId, m.group);
  }
  const confirmed = matches.filter((m) => m.status === "confirmed" && m.homeTeamId && m.awayTeamId);
  const rows = computeStandings(
    [...teams].map(([teamId, group]) => ({ teamId, group })),
    confirmed.map((m) => ({ matchId: m.matchId, group: m.group, homeTeamId: m.homeTeamId!, awayTeamId: m.awayTeamId!, homeScore: m.homeScore, awayScore: m.awayScore })),
    matches[0].points,
  );

  const pk = standingsKey(tournamentId, input.sport);
  const updatedAt = new Date().toISOString();
  for (let i = 0; i < rows.length; i += 25) {
    await ddb.send(
      new BatchWriteCommand({
        RequestItems: { [tableNames().standings]: rows.slice(i, i + 25).map((r) => ({ PutRequest: { Item: { pk, sk: r.teamId, ...r, updatedAt } } })) },
      }),
    );
  }
  await publishChange({ tournamentId, table: "standings", op: "upsert", row: { sport: input.sport, rows, updatedAt } });

  const placements = groupPlacements(all, input.group, input.sport);
  for (const p of placements) await sendAssignment(p);

  log("info", "standings updated", { tournamentId, sport: input.sport, teams: rows.length, confirmed: confirmed.length, placements: placements.length });
  metric("StandingsUpdated", 1);
  return { standingsUpdated: rows.length, placements: placements.length };
}
