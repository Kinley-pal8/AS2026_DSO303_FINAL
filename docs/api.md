# API reference

Base URL: the `ApiUrl` output of `MatchDay-Api` (`https://<id>.execute-api.us-east-1.amazonaws.com/prod/`).
Write routes need `Authorization: <Cognito id token>`. The Lambda authorizer checks the caller's role
in that tournament (Membership table) and API Gateway caches the decision for 5 minutes.

## Fixtures Service (API Gateway → VPC link v2 → internal ALB → ECS)

| Method | Path | Who | Body / notes |
|---|---|---|---|
| GET | `/time` | anyone | `{ now }` server clock in ms |
| GET | `/tournaments` | anyone | Published tournaments |
| POST | `/tournaments` | signed in | `{ name, startDate, endDate, format, sports: [{ sport, points? }] }`; caller becomes organizer (FR1) |
| POST | `/tournaments/import` | signed in | A seed file like `data/cst-2026.json` |
| GET | `/tournaments/{tid}` | anyone | Tournament and points rules |
| PATCH | `/tournaments/{tid}` | organizer | `{ name?, startDate?, endDate?, points?: { win, draw, loss } }`; points only while the tournament has no matches (409 after) |
| DELETE | `/tournaments/{tid}` | organizer | Removes the tournament with its teams, matches, staff and followers; cancels followers' email subscriptions first |
| GET | `/tournaments/{tid}/snapshot` | anyone | Teams, fixtures, players in the web app's shape |
| POST | `/tournaments/{tid}/members` | organizer | `{ email \| userId, role: scorekeeper \| official \| organizer }` (FR11) |
| POST | `/tournaments/{tid}/teams` | organizer | `{ sport, code, name, group? }` |
| GET | `/tournaments/{tid}/fixtures` | anyone | |
| POST | `/tournaments/{tid}/fixtures` | organizer | `{ sport, stage, group?, homeTeamId, awayTeamId, kickoffAt }`; publishes `MatchScheduled` |
| POST | `/tournaments/{tid}/teams/{teamId}/follow` | anyone | `{ email }`; SNS email subscription filtered to that team (FR8) |

## Scoring (API Gateway → SQS FIFO, no compute in the path)

All return `202 { accepted: true, requestId }` once the command is queued. The body is validated by
an API Gateway model; the ids, the caller and the time travel as SQS message attributes the client
cannot set. Message group = match id, so a match's commands apply in order.

| Method | Path | Who | Body |
|---|---|---|---|
| POST | `/tournaments/{tid}/matches/{mid}/start` | scorekeeper | – |
| POST | `/tournaments/{tid}/matches/{mid}/events` | scorekeeper | `{ eventId (8–64 chars, client-generated, dedupes retries), type, side: home \| away, minute?, player? }` |
| POST | `/tournaments/{tid}/matches/{mid}/period` | scorekeeper | `{ action: end_period \| start_period }` |
| POST | `/tournaments/{tid}/matches/{mid}/penalties` | scorekeeper | `{ homePens, awayPens }` |
| POST | `/tournaments/{tid}/matches/{mid}/end` | scorekeeper | – ; starts the verification workflow |
| POST | `/tournaments/{tid}/matches/{mid}/verify` | official | `{ decision: approve \| dispute }` (FR4, FR5) |

Event types: football `goal`, `own_goal`, `yellow_card`, `red_card`, `foul`, `substitution`;
basketball `free_throw` (1), `field_goal` (2), `three_pointer` (3), `foul`, `substitution`.

Rules the Scoring Service enforces (`packages/rules`): events only while in play (or while a result
is disputed); a match ends only after its last period; a level football knockout needs penalties; a
level basketball game goes to overtime; the scorekeeper who ended a match cannot verify it.

## Read-only (API Gateway → DynamoDB Query)

| Method | Path | Returns |
|---|---|---|
| GET | `/tournaments/{tid}/standings/{sport}` | Standings rows (DynamoDB JSON) |
| GET | `/tournaments/{tid}/brackets` | Knockout placements |

## GraphQL (AppSync)

URL: `GraphqlUrl` output. Public reads use the API key (in `/config.json`); services publish with IAM.
Schema: `infra/graphql/schema.graphql`.

```graphql
query { liveState(tournamentId: "1") { items nextToken } }      # every match's live state
query { matchEvents(tournamentId: "1") { items nextToken } }    # score history (FR10)
query { standings(tournamentId: "1", sport: "football") { items } }
subscription { onChange(tournamentId: "1") { table op row } }   # live: match_state, match_event, standings, bracket
```

## Events (EventBridge bus `matchday`)

| Detail type | Source | Consumers |
|---|---|---|
| `MatchScheduled` | `matchday.fixtures` | SQS → Scoring Service (creates MatchState); Notifier (reminder schedule) |
| `MatchStartingSoon` | `matchday.workflow` (Scheduler) | Notifier → SNS followers |
| `MatchEnded` | `matchday.scoring` | Step Functions `matchday-result-verification` |
| `ResultConfirmed` | `matchday.workflow` | Notifier → SNS followers |
| `ResultDisputed` | `matchday.workflow` | Notifier → SNS staff |
