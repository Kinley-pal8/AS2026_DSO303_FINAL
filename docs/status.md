# Status

What exists in this repository, checked against the proposal's requirements and plan.

## Built and tested locally

| Area | State |
|---|---|
| Sport rules, lifecycle, standings, bracket (`packages/rules`) | Done, 9 tests |
| Scoring Service: SQS worker, optimistic locking, duplicates, verification token, assignments | Done, 8 tests (in-memory store) |
| Lambdas: authorizer policy, Points Calculator, Bracket Updater, Notifier | Done, 5 tests |
| Fixtures Service: tournaments, members, teams, fixtures, snapshot, follow, import | Done; run against PostgreSQL 16 with the CST seed |
| CDK: 10 stacks | `cdk synth` passes |
| Web: CST public screens on the new data layer, static export, staff console | Done; local mode checked in headless Chrome (score → live screen, end → approve) |

## Running on AWS (first deploy, 28–29 Nov)

All 9 stacks deploy to the group's free-plan account (us-east-1). Smoke test on 29 Nov passed:

| Check | Result |
|---|---|
| Site on CloudFront, every page opens directly | Pass |
| REST API → VPC link v2 → internal ALB → Fixtures (ECS) → RDS | Pass |
| FR1 import the CST tournament | Pass: 68 matches; Scoring created 68 MatchState items from `MatchScheduled` |
| FR11 invite an official; refused outside its role and tournament | Pass (403) |
| FR2 start, goal, halves, end: API Gateway → SQS → Scoring (ECS) → DynamoDB | Pass |
| FR3 open page updates without reloading (AppSync subscription) | Pass: goal shown within seconds |
| FR4 official approves; Step Functions waits, then succeeds | Pass |
| The scorekeeper who ended a match cannot verify it | Pass (rejected by Scoring) |
| FR6 standings after approval | Pass: winner 3 points, loser 0 |
| FR10 event history (`matchEvents`) | Pass |
| FR5 dispute: standings do not change | Pass |
| FR7 last group result places the winner and runner-up in the Round of 16 | Pass |
| FR8 result email to a team's follower, with team names | Pass |
| Organizer page: create a tournament, teams, matches, invite staff | Pass |
| Organizers edit (name, dates, points before matches) and remove their tournaments; others get 403 | Pass |
| Home page at `/` lists every tournament; laptop layout; MatchDay Live branding outside CST | Pass |
| Organizer: groups for teams, stages for matches (semi-finals, final); knockouts page shows them | Pass |

Fixes the first deploy needed: CodeDeploy is not offered on the free plan (Fixtures now uses ECS
rolling deploys with rollback); API Gateway needed its account CloudWatch Logs role; CloudFront
needed a function to serve `page/index.html`; the API WAF 8 KB body rule blocked imports (now
counted); AppSync list queries returned JSON encoded twice.

Known behaviour: API Gateway caches each authorizer decision for 5 minutes per token, so a newly
invited member (or an organizer who just created a tournament) should sign in again before acting.


Not yet checked on AWS: the dashboard's latency metric (ECS log metrics).

## Left to do, by week

**Week 2 (MVP):** X-Ray SDK in both services (the daemon sidecar and
Lambda tracing are in place); "undo last event" for scorekeepers. (Organizer screens done on 29 Nov:
`/console` → "Run a tournament" creates a football tournament, adds teams and matches, invites
staff; `scripts/demo.sh` covers the same from a terminal.)

**Week 3:** basketball screens (rules and scoring already support it; the CST screens are
football-shaped: halves, cards); k6 load test script. (Follow-a-team form on the match details panel done on 29 Nov.)

**Week 4:** task-stop resilience demo, dashboard tuning, report diagrams, Pricing Calculator
estimate, `useLabRole` if the account needs it.
