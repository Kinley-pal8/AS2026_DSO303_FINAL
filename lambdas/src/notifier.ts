// Notifier (EventBridge rules on the "matchday" bus; FR8).
//  MatchScheduled    → creates a one-time EventBridge Scheduler schedule 15 minutes before kick-off,
//                      which puts MatchStartingSoon on the bus.
//  MatchStartingSoon → reminder to the teams' followers (SNS, filtered by teamId).
//  ResultConfirmed   → result alert to the teams' followers.
//  ResultDisputed    → alert to tournament staff.
import { ConflictException, CreateScheduleCommand, SchedulerClient } from "@aws-sdk/client-scheduler";
import { PublishCommand, SNSClient } from "@aws-sdk/client-sns";
import { GetParameterCommand, SSMClient } from "@aws-sdk/client-ssm";
import type { EventBridgeEvent } from "aws-lambda";
import { BUS, log, metric } from "@matchday/platform";

const sns = new SNSClient({});
const scheduler = new SchedulerClient({});
const ssm = new SSMClient({});

export interface TeamNames { home: string; away: string }

/**
 * Team names for the email, from the public Fixtures API. The API stack stores its URL in SSM
 * (it is deployed after this stack). Returns null when the API is down or not deployed, and the
 * email then uses match numbers, so an alert is never lost over a name.
 */
async function teamNames(d: MatchDetail): Promise<TeamNames | null> {
  try {
    const name = process.env.API_URL_PARAMETER;
    if (!name || d.homeTeamId == null || d.awayTeamId == null) return null;
    const api = (await ssm.send(new GetParameterCommand({ Name: name }))).Parameter?.Value;
    if (!api) return null;
    const res = await fetch(`${api.replace(/\/?$/, "/")}tournaments/${d.tournamentId}/snapshot`, { signal: AbortSignal.timeout(3000) });
    if (!res.ok) return null;
    const teams = ((await res.json()) as { snapshot?: { teams?: { id: number | string; name: string }[] } }).snapshot?.teams ?? [];
    const find = (id: string | number) => teams.find((t) => String(t.id) === String(id))?.name;
    const home = find(d.homeTeamId);
    const away = find(d.awayTeamId);
    return home && away ? { home, away } : null;
  } catch (err) {
    log("warn", "team names unavailable", { error: (err as Error).message });
    return null;
  }
}
export const REMINDER_MINUTES = 15;

interface MatchDetail {
  tournamentId: number | string;
  matchId: number | string;
  number?: number;
  kickoffAt?: string;
  homeTeamId?: string | number | null;
  awayTeamId?: string | number | null;
  homeScore?: number;
  awayScore?: number;
  homePens?: number | null;
  awayPens?: number | null;
  reason?: string | null;
}

/** "at(2026-10-19T11:45:00)" in UTC, or null when that moment has passed. */
export function reminderExpression(kickoffAt: string, now = Date.now()): string | null {
  const at = Date.parse(kickoffAt) - REMINDER_MINUTES * 60_000;
  if (!Number.isFinite(at) || at <= now) return null;
  return `at(${new Date(at).toISOString().slice(0, 19)})`;
}

/** "Hill Eagles 2-0 River Otters", or "match 12: 2-0" without names. */
export function scoreLine(d: MatchDetail, names?: TeamNames | null): string {
  const pens = d.homePens != null && d.awayPens != null ? ` (${d.homePens}-${d.awayPens} on penalties)` : "";
  return names
    ? `${names.home} ${d.homeScore}-${d.awayScore} ${names.away}${pens}`
    : `match ${d.number ?? d.matchId}: ${d.homeScore}-${d.awayScore}${pens}`;
}

export function resultText(d: MatchDetail, names?: TeamNames | null): string {
  return `Final result, ${scoreLine(d, names)}. Confirmed by the match official.`;
}

async function toFollowers(d: MatchDetail, subject: string, message: string) {
  const teams = [d.homeTeamId, d.awayTeamId].filter((t) => t != null).map(String);
  if (!teams.length) return;
  await sns.send(
    new PublishCommand({
      TopicArn: process.env.ALERTS_TOPIC_ARN,
      Subject: subject.slice(0, 99),
      Message: message,
      // Followers subscribe with a filter policy on teamId, so each gets only their team's alerts.
      MessageAttributes: { teamId: { DataType: "String.Array", StringValue: JSON.stringify(teams) } },
    }),
  );
}

export async function handler(event: EventBridgeEvent<string, MatchDetail>) {
  process.env.SERVICE_NAME ??= "notifier";
  const d = event.detail;
  switch (event["detail-type"]) {
    case BUS.types.matchScheduled: {
      const expression = d.kickoffAt ? reminderExpression(d.kickoffAt) : null;
      if (!expression) return { skipped: "kick-off too soon or past" };
      try {
        await scheduler.send(
          new CreateScheduleCommand({
            Name: `reminder-${d.tournamentId}-${d.matchId}`,
            GroupName: process.env.SCHEDULE_GROUP,
            ScheduleExpression: expression,
            FlexibleTimeWindow: { Mode: "OFF" },
            ActionAfterCompletion: "DELETE",
            Target: {
              Arn: process.env.EVENT_BUS_ARN!,
              RoleArn: process.env.SCHEDULER_ROLE_ARN!,
              EventBridgeParameters: { Source: BUS.sources.workflow, DetailType: BUS.types.matchStartingSoon },
              Input: JSON.stringify(d),
            },
          }),
        );
      } catch (err) {
        if (!(err instanceof ConflictException)) throw err; // already scheduled (redelivered event)
      }
      return { scheduled: expression };
    }
    case BUS.types.matchStartingSoon: {
      const names = await teamNames(d);
      const match = names ? `${names.home} v ${names.away}` : `Match ${d.number ?? d.matchId}`;
      await toFollowers(d, `${match}: kick-off in ${REMINDER_MINUTES} minutes`, `${match} starts in ${REMINDER_MINUTES} minutes. Follow it live on MatchDay Live.`);
      metric("RemindersSent", 1);
      return { sent: "reminder" };
    }
    case BUS.types.resultConfirmed: {
      const names = await teamNames(d);
      await toFollowers(d, names ? `Result: ${scoreLine(d, names)}` : "Result confirmed", resultText(d, names));
      metric("ResultAlertsSent", 1);
      return { sent: "result" };
    }
    case BUS.types.resultDisputed:
      await sns.send(
        new PublishCommand({
          TopicArn: process.env.STAFF_TOPIC_ARN,
          Subject: `Result disputed: match ${d.number ?? d.matchId}`,
          Message: `The official disputed the result of match ${d.number ?? d.matchId}${d.reason ? `: ${d.reason}` : ""}. The scorekeeper should correct it and end the match again.`,
          MessageAttributes: { tournamentId: { DataType: "String", StringValue: String(d.tournamentId) } },
        }),
      );
      return { sent: "dispute" };
    default:
      log("warn", "ignored event", { detailType: event["detail-type"] });
      return { ignored: event["detail-type"] };
  }
}
