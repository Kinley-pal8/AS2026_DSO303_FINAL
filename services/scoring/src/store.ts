// DynamoDB access for live match state. Every write is conditional on the version read, so two pods
// (or a retried message) can never apply the same change twice or overwrite each other.
import { ConditionalCheckFailedException, DynamoDBClient, TransactionCanceledException } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, GetCommand, PutCommand, TransactWriteCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { eventSortKey, matchKey, tableNames } from "@matchday/platform";
import type { MatchState, PointsRules, ScoreEvent } from "@matchday/rules";
import type { SlotSource } from "./commands.js";

/** MatchState plus the fixture facts the Lambdas need, and the workflow's bookkeeping. */
export interface StateItem extends MatchState {
  pk: string;
  number: number;
  group: string | null;
  homeTeamId: string | null;
  awayTeamId: string | null;
  kickoffAt: string;
  homeSource: SlotSource | null;
  awaySource: SlotSource | null;
  points: PointsRules;
  endedBy?: string | null;
  verifiedBy?: string | null;
  /** Step Functions task token, written by the RequestVerification step while it waits. */
  verificationToken?: string | null;
}

export interface EventItem extends ScoreEvent {
  pk: string;
  sk: string;
}

/** Thrown when another writer changed the match first: re-read and try again. */
export class VersionConflict extends Error {}
/** Thrown when this event id was already stored: the message is a duplicate. */
export class DuplicateEvent extends Error {}

export interface Store {
  getState(tournamentId: string, matchId: string): Promise<StateItem | null>;
  createState(item: StateItem): Promise<boolean>;
  /** Writes the new state if the stored version is still `expectedVersion`. */
  saveState(item: StateItem, expectedVersion: number): Promise<void>;
  /** Stores the event and the new state together (one transaction). */
  saveEventAndState(event: EventItem, item: StateItem, expectedVersion: number): Promise<void>;
  /** Keeps the workflow's task token on the match, without touching the version. */
  setVerificationToken(tournamentId: string, matchId: string, token: string): Promise<void>;
}

const STATE_FIELDS = [
  "status", "period", "periodStartedAt", "homeScore", "awayScore", "homePens", "awayPens",
  "version", "updatedAt", "homeTeamId", "awayTeamId", "endedBy", "verifiedBy",
] as const;

/** An update that sets only the state fields, so attributes other writers own (the task token) survive. */
function stateUpdate(table: string, item: StateItem, expectedVersion: number) {
  const names: Record<string, string> = { "#v": "version" };
  const values: Record<string, unknown> = { ":expected": expectedVersion };
  const sets = STATE_FIELDS.map((f, i) => {
    names[`#f${i}`] = f;
    values[`:f${i}`] = item[f] ?? null;
    return `#f${i} = :f${i}`;
  });
  return {
    TableName: table,
    Key: { pk: item.pk },
    UpdateExpression: `SET ${sets.join(", ")}`,
    ConditionExpression: "#v = :expected",
    ExpressionAttributeNames: names,
    ExpressionAttributeValues: values,
  };
}

export function dynamoStore(client = DynamoDBDocumentClient.from(new DynamoDBClient({}), { marshallOptions: { removeUndefinedValues: true } })): Store {
  const tables = tableNames();
  return {
    async getState(tournamentId, matchId) {
      const res = await client.send(new GetCommand({ TableName: tables.matchState, Key: { pk: matchKey(tournamentId, matchId) }, ConsistentRead: true }));
      return (res.Item as StateItem) ?? null;
    },
    async createState(item) {
      try {
        await client.send(new PutCommand({ TableName: tables.matchState, Item: item, ConditionExpression: "attribute_not_exists(pk)" }));
        return true;
      } catch (err) {
        if (err instanceof ConditionalCheckFailedException) return false;
        throw err;
      }
    },
    async saveState(item, expectedVersion) {
      try {
        await client.send(new UpdateCommand(stateUpdate(tables.matchState, item, expectedVersion)));
      } catch (err) {
        if (err instanceof ConditionalCheckFailedException) throw new VersionConflict();
        throw err;
      }
    },
    async setVerificationToken(tournamentId, matchId, token) {
      await client.send(
        new UpdateCommand({
          TableName: tables.matchState, Key: { pk: matchKey(tournamentId, matchId) },
          UpdateExpression: "SET verificationToken = :t", ConditionExpression: "attribute_exists(pk)",
          ExpressionAttributeValues: { ":t": token },
        }),
      );
    },
    async saveEventAndState(event, item, expectedVersion) {
      try {
        await client.send(
          new TransactWriteCommand({
            TransactItems: [
              { Put: { TableName: tables.matchEvents, Item: event, ConditionExpression: "attribute_not_exists(pk)" } },
              { Update: stateUpdate(tables.matchState, item, expectedVersion) },
            ],
          }),
        );
      } catch (err) {
        if (err instanceof TransactionCanceledException) {
          const [eventReason, stateReason] = (err.CancellationReasons ?? []).map((r) => r.Code);
          if (eventReason === "ConditionalCheckFailed") throw new DuplicateEvent();
          if (stateReason === "ConditionalCheckFailed") throw new VersionConflict();
        }
        throw err;
      }
    },
  };
}

export function eventItem(e: ScoreEvent): EventItem {
  return { ...e, pk: matchKey(e.tournamentId, e.matchId), sk: eventSortKey(e.recordedAt, e.eventId) };
}

/** In-memory store with the same conditional behaviour, for tests and local runs. */
export function memoryStore(): Store & { states: Map<string, StateItem>; events: Map<string, EventItem> } {
  const states = new Map<string, StateItem>();
  const events = new Map<string, EventItem>();
  const check = (item: StateItem, expected: number) => {
    const current = states.get(item.pk);
    if (!current || current.version !== expected) throw new VersionConflict();
    return current;
  };
  return {
    states,
    events,
    async getState(t, m) {
      const s = states.get(matchKey(t, m));
      return s ? structuredClone(s) : null;
    },
    async createState(item) {
      if (states.has(item.pk)) return false;
      states.set(item.pk, structuredClone(item));
      return true;
    },
    async saveState(item, expected) {
      const current = check(item, expected);
      states.set(item.pk, { ...structuredClone(item), verificationToken: current.verificationToken });
    },
    async setVerificationToken(t, m, token) {
      const current = states.get(matchKey(t, m));
      if (!current) throw new Error("No such match");
      current.verificationToken = token;
    },
    async saveEventAndState(event, item, expected) {
      if ([...events.values()].some((e) => e.eventId === event.eventId && e.pk === event.pk)) throw new DuplicateEvent();
      const current = check(item, expected);
      events.set(`${event.pk}|${event.sk}`, structuredClone(event));
      states.set(item.pk, { ...structuredClone(item), verificationToken: current.verificationToken });
    },
  };
}
