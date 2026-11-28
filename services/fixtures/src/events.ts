import { EventBridgeClient, PutEventsCommand } from "@aws-sdk/client-eventbridge";
import { config } from "./config.js";

const client = new EventBridgeClient({ region: config.region });

export const SOURCE = "matchday.fixtures";

/** Published for every new fixture. Consumers: Scoring Service (creates MatchState) and Notifier (reminder). */
export interface MatchScheduled {
  tournamentId: number;
  matchId: number;
  number: number;
  sport: string;
  stage: "league" | "knockout";
  group: string | null;
  homeTeamId: number | null;
  awayTeamId: number | null;
  kickoffAt: string;
  /** Knockout sides not yet known: where their team comes from (FR7). */
  homeSource: SlotSource | null;
  awaySource: SlotSource | null;
  /** League points for this sport in this tournament (FR6). */
  points: { win: number; draw: number; loss: number };
}

export interface SlotSource {
  kind: string;
  group: string | null;
  matchId: number | null;
}

export async function publish(detailType: "MatchScheduled", details: MatchScheduled[]): Promise<void> {
  if (!details.length) return;
  if (!config.eventBusName) {
    console.log(JSON.stringify({ msg: "event (local, not published)", detailType, count: details.length }));
    return;
  }
  // PutEvents takes at most 10 entries per call.
  for (let i = 0; i < details.length; i += 10) {
    const batch = details.slice(i, i + 10);
    const res = await client.send(
      new PutEventsCommand({
        Entries: batch.map((d) => ({ EventBusName: config.eventBusName, Source: SOURCE, DetailType: detailType, Detail: JSON.stringify(d) })),
      }),
    );
    if (res.FailedEntryCount) throw new Error(`EventBridge rejected ${res.FailedEntryCount} ${detailType} events`);
  }
}
