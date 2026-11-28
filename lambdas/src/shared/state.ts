// Read-only access to the Scoring Service's MatchState table, and the command queue the Lambdas use
// to ask the Scoring Service to change a match (it stays the only writer of MatchState).
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, QueryCommand } from "@aws-sdk/lib-dynamodb";
import { SendMessageCommand, SQSClient } from "@aws-sdk/client-sqs";
import { tableNames } from "@matchday/platform";
import type { MatchStatus, PointsRules, SportId } from "@matchday/rules";

export type SlotSource = { kind: "group_winner" | "group_runner_up" | "match_winner" | "match_loser"; group: string | null; matchId: string | null };

export interface StateRow {
  tournamentId: string;
  matchId: string;
  number: number;
  sport: SportId;
  stage: "league" | "knockout";
  status: MatchStatus;
  group: string | null;
  homeTeamId: string | null;
  awayTeamId: string | null;
  homeScore: number;
  awayScore: number;
  homePens: number | null;
  awayPens: number | null;
  homeSource: SlotSource | null;
  awaySource: SlotSource | null;
  points: PointsRules;
}

export const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}), { marshallOptions: { removeUndefinedValues: true } });
const sqs = new SQSClient({});

/** Every match of a tournament (GSI byTournament). */
export async function tournamentMatches(tournamentId: string): Promise<StateRow[]> {
  const out: StateRow[] = [];
  let start: Record<string, unknown> | undefined;
  do {
    const res = await ddb.send(
      new QueryCommand({
        TableName: tableNames().matchState,
        IndexName: "byTournament",
        KeyConditionExpression: "tournamentId = :t",
        ExpressionAttributeValues: { ":t": String(tournamentId) },
        ExclusiveStartKey: start,
      }),
    );
    out.push(...((res.Items ?? []) as StateRow[]));
    start = res.LastEvaluatedKey;
  } while (start);
  return out;
}

export interface Assignment {
  tournamentId: string;
  matchId: string;
  side: "home" | "away";
  teamId: string;
}

/** Asks the Scoring Service to put a team into a knockout match (same FIFO group as the match). */
export async function sendAssignment(a: Assignment): Promise<void> {
  const queueUrl = process.env.QUEUE_URL;
  if (!queueUrl) throw new Error("QUEUE_URL is required");
  await sqs.send(
    new SendMessageCommand({
      QueueUrl: queueUrl,
      MessageGroupId: a.matchId,
      MessageDeduplicationId: `assign-${a.matchId}-${a.side}-${a.teamId}`,
      MessageBody: JSON.stringify({ kind: "assign", ...a }),
    }),
  );
}
