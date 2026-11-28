// DynamoDB table layout, shared by the Scoring Service, the Lambdas and AppSync resolvers.
//
// MatchState   pk = "<tournamentId>#<matchId>"                       GSI byTournament: tournamentId
// MatchEvents  pk = "<tournamentId>#<matchId>", sk = "<at>#<eventId>"  GSI byTournament: tournamentId, sk
// Standings    pk = "<tournamentId>#<sport>",   sk = "<teamId>"
// Brackets     pk = "<tournamentId>",           sk = "<matchId>#<side>"

export const matchKey = (tournamentId: string | number, matchId: string | number) => `${tournamentId}#${matchId}`;
export const eventSortKey = (recordedAt: string, eventId: string) => `${recordedAt}#${eventId}`;
export const standingsKey = (tournamentId: string | number, sport: string) => `${tournamentId}#${sport}`;
export const bracketSortKey = (matchId: string | number, side: "home" | "away") => `${matchId}#${side}`;

/** Table names come from the environment (set by CDK), with local defaults. */
export function tableNames() {
  return {
    matchState: process.env.MATCH_STATE_TABLE ?? "MatchState",
    matchEvents: process.env.MATCH_EVENTS_TABLE ?? "MatchEvents",
    standings: process.env.STANDINGS_TABLE ?? "Standings",
    brackets: process.env.BRACKETS_TABLE ?? "Brackets",
  };
}

/** Event bus and detail types (EventBridge bus "matchday"). */
export const BUS = {
  name: () => process.env.EVENT_BUS_NAME ?? "matchday",
  sources: { fixtures: "matchday.fixtures", scoring: "matchday.scoring", workflow: "matchday.workflow" },
  types: {
    matchScheduled: "MatchScheduled",
    matchStartingSoon: "MatchStartingSoon",
    matchEnded: "MatchEnded",
    resultConfirmed: "ResultConfirmed",
    resultDisputed: "ResultDisputed",
  },
} as const;
