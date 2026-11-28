// Bracket Updater (Step Functions task, after an official approves a knockout result; FR7).
// Records the winner in the Brackets table and asks the Scoring Service to place the winner (and,
// from a semi-final, the loser) in the ties this one feeds.
import { BatchWriteCommand } from "@aws-sdk/lib-dynamodb";
import { bracketSortKey, log, publishChange, tableNames } from "@matchday/platform";
import { outcome } from "@matchday/rules";
import { ddb, sendAssignment, tournamentMatches } from "./shared/state.js";
import { tiePlacements } from "./shared/placements.js";

interface Input {
  tournamentId: string | number;
  matchId: string | number;
  homeTeamId: string | null;
  awayTeamId: string | null;
  homeScore: number;
  awayScore: number;
  homePens: number | null;
  awayPens: number | null;
}

export async function handler(input: Input) {
  process.env.SERVICE_NAME ??= "bracket-updater";
  const tournamentId = String(input.tournamentId);
  const result = outcome(input);
  if (!result.winner) throw new Error(`Knockout match ${input.matchId} has no winner`);

  const placements = tiePlacements(await tournamentMatches(tournamentId), { ...input, matchId: String(input.matchId) });
  const updatedAt = new Date().toISOString();
  if (placements.length) {
    await ddb.send(
      new BatchWriteCommand({
        RequestItems: {
          [tableNames().brackets]: placements.map((p) => ({
            PutRequest: { Item: { pk: tournamentId, sk: bracketSortKey(p.matchId, p.side), ...p, fromMatchId: String(input.matchId), updatedAt } },
          })),
        },
      }),
    );
  }
  for (const p of placements) await sendAssignment(p);
  await publishChange({ tournamentId, table: "bracket", op: "upsert", row: { fromMatchId: String(input.matchId), winner: result.winner, placements } });

  log("info", "bracket advanced", { tournamentId, matchId: input.matchId, winner: result.winner, decidedBy: result.decidedBy, placements: placements.length });
  return { winner: result.winner, placements: placements.length };
}
