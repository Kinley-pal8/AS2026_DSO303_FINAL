# Status

What exists in this repository, checked against the proposal's requirements and plan.

## Built and tested locally

| Area | State |
|---|---|
| Sport rules, lifecycle, standings, bracket (`packages/rules`) | Done, 9 tests |
| Scoring Service: SQS worker, optimistic locking, duplicates, verification token, assignments | Done, 8 tests (in-memory store) |
| Lambdas: authorizer policy, Points Calculator, Bracket Updater, Notifier | Done, 5 tests |
| Fixtures Service: tournaments (create, edit, remove), members, teams, fixtures, snapshot, follow, import | Done; edit and remove checked against PostgreSQL in Docker (12 checks) |
| CDK: 9 stacks (10 with the pipeline) | `cdk synth` passes |
| Web: home page, CST public screens on the new data layer, staff console with dashboard and organizer tools, follow form | Done, 5 tests; checked in headless Firefox against AWS at laptop and phone sizes |

## Running on AWS (first deploy, 28-29 Nov)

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
invited member should sign in again before acting (after creating a tournament the console does this
by itself).

Not yet checked on AWS: the dashboard's latency metric (ECS log metrics).

## Changes from the proposal

- Scoring Service on ECS Fargate instead of EKS (cost, simplicity); manifests kept in `k8s/`.
- ECS rolling deploys with rollback instead of CodeDeploy blue/green (not on the free plan).
- Deployed to a free-plan account instead of Learner Lab, with least-privilege roles per service.
- Football first; basketball and other sports next.
- Added beyond the proposal: home page, organizer tools (create, edit, remove, groups and knockout
  stages, invites), share links, follow form, laptop layout, MatchDay Live branding.

## Next steps (not built)

- Automatic advancement for organizer-made tournaments ("winner of group A", "winner of SF1"); today
  organizers add knockout matches once the teams are known. Imported tournaments already advance.
- Basketball and other sports' screens (the rules package supports basketball).
- A platform admin role (`/admin`) that can manage every tournament.
- Edit or delete single teams and matches.
- CI/CD pipeline run end to end (code in `infra/lib/pipeline-stack.ts`, `pipeline/`).
- X-Ray SDK in both services, "undo last event", k6 load test, custom domain.
