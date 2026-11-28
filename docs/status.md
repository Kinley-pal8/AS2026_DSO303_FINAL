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

## Not yet run on AWS

Nothing has been deployed yet. Expect to fix things on the first deploy, especially:

- REST API → ALB through VPC link v2 (set through CloudFormation overrides; CDK has no L2 for it yet).
- The VTL templates that send scoring commands to SQS.
- Docker images (Dockerfiles written, not built here).
- The Scoring Service as an ECS Fargate service (moved from EKS on 28 Nov: cheaper and fewer moving
  parts for the demo; the EKS manifests stay in `k8s/scoring`).

## Left to do, by week

**Week 1:** account checks (docs/setup.md step 0); first deploy; fix what the deploy finds.

**Week 2 (MVP):** end-to-end football on AWS; X-Ray SDK in both services (the daemon sidecar and
Lambda tracing are in place); organizer screens for creating a tournament and inviting staff
(today: API + curl); "undo last event" for scorekeepers.

**Week 3:** basketball screens (rules and scoring already support it; the CST screens are
football-shaped: halves, cards); follow-a-team form on the match sheet; k6 load test script.

**Week 4:** task-stop resilience demo, dashboard tuning, report diagrams, Pricing Calculator
estimate, `useLabRole` if the account needs it.
