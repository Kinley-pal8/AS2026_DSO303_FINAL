# MatchDay Live - Final Project Report

DSO303 Cloud Native Solution Design · 29 Nov 2026

**Team:** Yonten Kinley Tenzin · Sonam Tenzin · Kinley Palden · Tandin Om

## Executive summary

MatchDay Live is a cloud-native AWS platform for tournament live scores, verified results and automatic standings. It runs on AWS in us-east-1 as 9 CDK stacks, and all 11 functional requirements passed a smoke test on 29 Nov 2026.

Scorekeepers record goals from a phone. Every open screen updates within seconds through an AppSync subscription. A second official must approve a result before it changes the standings, and a Step Functions workflow enforces that. Confirmed results update the group tables, move winners into the knockout bracket and email the teams' followers.

The public screens come from the group's CST Silver Jubilee app. Everything behind them was rebuilt on AWS: ECS Fargate services, SQS FIFO, DynamoDB, RDS PostgreSQL, Lambda, EventBridge, Cognito, API Gateway with WAF, and CloudFront. The November bill was about USD 17 before credits (USD 16.84 for the whole account, which also ran a second class project), within the USD 20 budget and paid by credits. The 27 unit tests pass.

## Introduction

**Problem.** Small tournaments (college, school and community leagues) usually share scores on paper, WhatsApp or a single spreadsheet. Fans can't follow matches live, results get changed without a check, and someone has to work out the standings by hand.

**Background.** For the CST Silver Jubilee football tournament, the group had already built a web app on Supabase and Vercel. Its public screens worked well, but it had a single database, no result verification, and no way to run more than one tournament. That app and its Supabase project were left untouched. This project reuses only its screens.

**Goals.**

1. Record live score events from a phone and show them on every screen within 2 seconds.
2. Make a result count only after a second official approves it.
3. Calculate standings and advance knockout winners automatically.
4. Let any organizer run their own tournament with their own staff.
5. Stay under USD 20 for the 4-week build.

**Scope.** Football first. The rules package already supports basketball, so other sports can follow without changing the architecture (see Limitations and future work).

## Requirements

All 11 functional requirements work on AWS. Results are from the 29 Nov smoke test and the recorded demo.

| ID | Requirement | Priority | Result on AWS |
| --- | --- | --- | --- |
| FR1 | Organizer creates a tournament: dates, points rules, teams, groups, fixtures | Core | Pass. The CST import made 68 matches, and new cups are created from the console |
| FR2 | Scorekeeper starts a match and records live events | Core | Pass |
| FR3 | Viewers see scores update without refreshing | Core | Pass. Goals appear within seconds over AppSync |
| FR4 | A second official verifies the result before it counts | Core | Pass. The scorekeeper who ended a match can't verify it |
| FR5 | Disputed results don't update the standings | Core | Pass |
| FR6 | Confirmed results award points and update standings | Core | Pass. 3 points for a win, 0 for a loss |
| FR7 | Knockout winners advance automatically | Stretch | Pass. The last group result places the winner and runner-up in the Round of 16 |
| FR8 | Followers get alerts | Stretch | Pass. A result email with team names and score. Pre-match reminders are scheduled in EventBridge Scheduler but weren't demoed |
| FR9 | Viewers browse tournaments, fixtures, results, brackets and standings | Core | Pass. The home page lists every tournament |
| FR10 | Organizer views the full event history of a match | Stretch | Pass, through AppSync `matchEvents` |
| FR11 | Organizer invites staff, and their access is limited to that tournament | Core | Pass. Out-of-role requests get a 403 |

| Non-functional requirement | Target | How it is met | Status |
| --- | --- | --- | --- |
| NFR1 Latency | Under 2 s to viewers | No compute in the write path to the queue. The `ScoreLatency` alarm is set at 2 s (p95) | Seen within seconds in the demo. The p95 metric wasn't measured under load |
| NFR2 Scalability | 500 viewers, 50 events/s | SQS buffers bursts, Scoring scales from 2 to 6 tasks, and AppSync fans updates out | Designed for this. A load test wasn't run |
| NFR3 Reliability | No event lost | SQS FIFO with a DLQ, idempotent conditional writes, ECS replaces failed tasks | Met. DLQ at 0 |
| NFR4 Availability | 2 AZs | ECS tasks and the ALB span 2 AZs | Partly met. RDS is single-AZ to save cost |
| NFR5 Security | Only a tournament's staff can write to it, encrypted data | Cognito, a Lambda authorizer, WAF, TLS, encryption at rest | Met |
| NFR6 Cost | Under USD 20 | Compute destroyed between sessions | Met. About USD 17 in November (whole account), on credits |

## Architecture

A score goes from a scorekeeper's phone to every open screen without passing through a web server. API Gateway puts the command on a FIFO queue, and the Scoring Service is the only writer of live match state.

```mermaid
flowchart TB
  B["Fans and staff in the browser<br/>(Next.js app, phone or laptop)"]
  CF["CloudFront + S3<br/>static web app, WAF"]
  COG["Cognito<br/>staff sign-in"]
  APIGW["API Gateway<br/>WAF, Lambda authorizer"]
  AS["AppSync<br/>onChange subscription"]
  FX["Fixtures Service<br/>ECS Fargate, 2 tasks"]
  Q["SQS FIFO + DLQ<br/>one group per match"]
  SC["Scoring Service<br/>ECS, 2 to 6 tasks"]
  EB["EventBridge<br/>domain events"]
  RDS[("RDS PostgreSQL<br/>tournaments, teams")]
  DDB[("DynamoDB<br/>match state, events")]
  SF["Step Functions<br/>result verification"]
  L["Lambdas<br/>standings, bracket, notify"]
  SNS["SNS<br/>email to followers"]

  B --> CF
  B --> COG
  B --> APIGW
  AS -- live updates --> B
  APIGW -- fixtures, staff --> FX
  APIGW -- score commands --> Q
  Q --> SC
  SC -- publish change --> AS
  SC --> EB
  FX --> RDS
  SC -- if version matches --> DDB
  EB -- MatchEnded --> SF
  SF -- on approval --> L
  L --> SNS
  style SC stroke-width:3px
```

**Three paths.**

1. **Read path.** The static app loads from CloudFront. It reads fixtures and standings from the Fixtures Service (API Gateway, VPC link, internal ALB, RDS) and live state from AppSync (DynamoDB).
2. **Scoring path.** API Gateway checks the role with the authorizer and sends the command to `score-events.fifo`, returning 202. The Scoring Service applies it to DynamoDB only if `version` is unchanged, then publishes the change to AppSync. Every subscribed screen updates.
3. **Verification path.** When a match ends, the Scoring Service emits `MatchEnded` to EventBridge, which starts the Step Functions workflow. The workflow sends its task token back through the match's queue group and waits for an official. On approval, Lambdas update the standings or advance the bracket, and the Notifier emails followers through SNS. A dispute ends the workflow with no change to the standings.

**Network.** A VPC across 2 Availability Zones with public, private app and isolated data subnets. One shared NAT gateway, and free gateway endpoints for S3 and DynamoDB.

## AWS services and design decisions

Each service was chosen for one job. Managed and pay-per-request services come first, so idle time costs almost nothing.

| Layer | Service | Job in MatchDay Live |
| --- | --- | --- |
| Edge | CloudFront, S3, WAF, CloudFront Function | Serve the static Next.js app; map folder paths to `index.html` |
| Identity | Cognito (`matchday-staff`) | Staff sign-in. Fans need no account |
| API | API Gateway (`matchday-api`), Lambda authorizer, WAF | REST routes, role checks per tournament, rate limits |
| Compute | ECS Fargate (`matchday` cluster), ECR | Fixtures Service (2 tasks) and Scoring Service (2 to 6 tasks) |
| Messaging | SQS FIFO (`score-events.fifo` and its DLQ) | Ordered, buffered score commands, one group per match |
| Data | DynamoDB, RDS PostgreSQL, Secrets Manager | Live match state and events; tournaments, teams, fixtures, members; database credentials |
| Real time | AppSync (`matchday-live`) | `onChange(tournamentId)` subscription pushes changes to screens |
| Events | EventBridge, EventBridge Scheduler, Step Functions | Domain events, pre-match reminders, the result verification workflow |
| Functions | Lambda: authorizer, PointsCalculator, BracketUpdater, Notifier | Role checks, standings, bracket advancement, alerts |
| Alerts | SNS | Email to staff and team followers |
| Operations | CloudWatch (dashboard, alarms, logs, EMF metrics), VPC Flow Logs, Budgets | Health, failures, cost |
| Delivery | AWS CDK (TypeScript); GitHub Actions CI; CodePipeline and CodeBuild defined | Everything is infrastructure as code |

**Key decisions**

| Decision | Why | Alternative rejected |
| --- | --- | --- |
| API Gateway sends score commands straight to SQS | No compute in the write path, and nothing is lost if Scoring restarts (NFR3) | Lambda or a service in front of the queue: more cost and one more failure point |
| Trusted fields travel as SQS message attributes | Clients can't set the tournament, user or time, and no JSON is built from strings in VTL | Building the message body in a mapping template |
| One FIFO message group per match | Events in a match apply in order, and matches run in parallel | A standard queue: events could arrive out of order |
| Only the Scoring Service writes MatchState, with conditional writes on `version` | No lost updates when two tasks or a retried message race | Several writers: hard to keep consistent |
| RDS for fixtures, DynamoDB for live state | Relational data with constraints vs. fast writes at burst (database per service) | One database for everything |
| Scoring on ECS Fargate, not EKS (changed 28 Nov) | The same container and autoscaling for about half the hourly cost and fewer moving parts | EKS: a USD 0.10/h control plane plus nodes |
| ECS rolling deploys with circuit-breaker rollback | CodeDeploy blue/green isn't offered on the free-plan account | Blue/green through CodeDeploy |
| Static web app with AppSync | No web servers to run or scale | Server-side rendering on ECS |
| One NAT gateway, plus gateway endpoints for S3 and DynamoDB | Outbound access for tasks at the lowest cost | A NAT per AZ, or interface endpoints |

## Implementation

The code is one TypeScript monorepo with npm workspaces. The match logic is shared by the backend and the browser, so the local demo mode and AWS give the same results.

| Part | Path | What it does |
| --- | --- | --- |
| Rules | `packages/rules` | Sport config, match lifecycle, standings, bracket. Pure TypeScript with no AWS SDK and no I/O |
| Platform | `packages/platform` | DynamoDB keys, AppSync publishing, structured logs, EMF metrics |
| Fixtures Service | `services/fixtures` | Express and PostgreSQL on ECS: tournaments (create, edit, remove), teams, fixtures, members, snapshot, follow, import. SQL migrations in `db/` |
| Scoring Service | `services/scoring` | SQS worker on ECS. Applies events and lifecycle commands, stores verification tokens, places bracket teams |
| Lambdas | `lambdas/src` | Authorizer, PointsCalculator, BracketUpdater, Notifier |
| Infrastructure | `infra/lib` | 9 CDK stacks (Network, Data, Auth, Registry, Integration, Compute, Api, Frontend, Monitoring), plus a pipeline stack |
| Web app | `web/` | Next.js static export: home page, the CST public screens, staff console, organizer tools, follow form |
| Demo helper | `scripts/demo.sh` | Sign in, import, create a cup, invite, play and approve matches against the deployed stack |

**Web app.** The app holds no data. It reads `/config.json` to find the API, AppSync and Cognito. Each tournament has its own link (`/?t=<id>`), and `/` lists all of them. The staff console (`/console/`) shows a tournaments dashboard (share, edit, remove) and a scoring and verification screen for each tournament. Organizers create a tournament, add teams to groups A to H, add group and knockout matches, and invite scorekeepers and officials. `npm run web:dev` runs the same screens locally with no AWS, as a backup for the demo.

**Reuse of the CST app.** The public screens are the CST app's components, unchanged where possible. A mapping layer (`web/src/lib/live/merge.ts`) turns backend data into the screens' model. CST branding, team names and logos appear only on CST tournaments. Every other tournament uses the MatchDay Live logo.

## Security

Only a tournament's own staff can write to it. Each layer checks this again.

| Layer | Control |
| --- | --- |
| Identity | Cognito user pool `matchday-staff`. Fans read without an account |
| Authorization | A Lambda authorizer checks the caller's role (organizer, scorekeeper, official) for that tournament in the `Membership` table. Decisions are cached 5 minutes per token |
| Separation of duties | The scorekeeper who ended a match can't verify it. The Scoring Service rejects that |
| Trusted input | Tournament, match, user and time travel as SQS message attributes set by API Gateway, never taken from the client body. Request bodies are checked by an API Gateway model |
| Edge protection | Two WAF web ACLs (CloudFront and API Gateway): the AWS managed common rule set, a general rate limit, and a stricter write rate limit |
| Network | ECS tasks, the ALB and the authorizer sit in private app subnets. RDS sits in data subnets with no internet route, accepts 5432 only from the Fixtures and authorizer security groups, and has a network ACL. VPC Flow Logs record rejected traffic |
| Secrets | RDS credentials are generated in Secrets Manager. No keys or passwords are in the repository |
| Encryption | TLS everywhere (CloudFront, API Gateway, AppSync). DynamoDB, RDS, S3 and SQS are encrypted at rest |
| Least privilege | One IAM role per service and function, scoped to its own table, queue or topic. Only the Scoring Service can write MatchState |

The tests show it working: a scorekeeper trying an official's action, or acting in another tournament, gets a 403. Organizers can edit or remove only their own tournaments.

## Reliability, scalability and data consistency

No score event is lost or applied twice, even when a task restarts mid-match.

- **Durable buffer.** API Gateway puts each command on `score-events.fifo` and returns 202. If the Scoring Service is down, commands wait in the queue.
- **Order.** One FIFO message group per match keeps that match's events in order, while different matches run in parallel.
- **No duplicates.** Each event carries a client `eventId`, and every MatchState write is conditional on `version` (optimistic locking). A retried or duplicated message can't apply twice.
- **Poison messages.** After 3 failed attempts, a command moves to `score-events-dlq.fifo`, and the `DeadLetters` alarm fires.
- **Idempotent standings.** PointsCalculator rebuilds the table from every confirmed result, so a retry gives the same answer.
- **Workflow retries.** Every Lambda step in Step Functions retries 3 times with backoff, then alerts the team. If no official decides within 30 minutes, the organizer is alerted.
- **Scaling.** Scoring scales from 2 to 6 tasks and Fixtures from 2 to 4, both on CPU (target 60%). Lambda, SQS, DynamoDB on-demand and AppSync scale per request.
- **Self-healing deploys.** ECS replaces failed tasks. Rolling deploys use the deployment circuit breaker to roll back automatically when new tasks fail health checks.
- **Availability.** ECS tasks and the ALB span 2 Availability Zones. RDS is single-AZ to stay within budget. Multi-AZ is one setting in the Data stack.

## Monitoring and operations

The CloudWatch dashboard `Match-Day-Health` answers one question: is live scoring working? Alarms email the team through SNS when it isn't.

**Dashboard widgets:** score update latency p95 (with the 2 s NFR1 line), queue depth and oldest message, API requests and 5XX rate, Fixtures and Scoring CPU, and Step Functions runs (started, succeeded, failed).

| Alarm | Fires when | Points to |
| --- | --- | --- |
| `matchday-ScoreLatency` | p95 over 2 s for 3 minutes | NFR1 breach |
| `matchday-QueueBacklog` | Over 500 messages waiting | Scoring not keeping up |
| `matchday-DeadLetters` | Any message in the DLQ | A command failed 3 times (NFR3) |
| `matchday-Api5xx` | Over 1% of API requests fail | Fixtures or integration fault |
| `matchday-FixturesCpu`, `matchday-ScoringCpu` | CPU over 75% for 5 minutes | Capacity |
| `matchday-WorkflowFailed` | A verification run fails | Results stuck |
| Errors and throttles for each Lambda | Any error or throttle | A failing function |

**Logs and metrics.** Both services and all Lambdas write structured JSON logs with the tournament and match IDs. The Scoring Service publishes `ScoreUpdateLatency` and `CommandsProcessed` to the `MatchDayLive` namespace using the CloudWatch embedded metric format (EMF). API Gateway has access logs. VPC Flow Logs record rejected traffic.

**Gap found.** On 29 Nov the dashboard showed queue depth, DLQ (0), commands applied, API and CPU data, but the p95 latency widget had no data. The EMF latency metric from the ECS tasks still needs checking, so NFR1 is shown by the demo, not by the metric.

**Runbook.** `docs/runbook.md` covers a deploy, a stuck queue, the DLQ, a failed workflow, a stuck CloudFormation rollback, and the common problems found during the first deploy.

## CI/CD and infrastructure as code

Every AWS resource is defined in AWS CDK (TypeScript) and tagged `project=matchday`. The whole platform can be rebuilt from the repository with `cdk deploy`.

**Stacks.** The 9 stacks deploy in dependency order: Network, Data, Auth, Registry, Integration, Compute, Api, Frontend, Monitoring. The Compute and Api stacks hold the hourly costs (NAT, ALB, Fargate), so they're destroyed after each work session with `npm run destroy:compute -w infra` and redeployed in about 15 minutes. The data stacks stay.

**Pipeline.** A pipeline stack (`infra/lib/pipeline-stack.ts`) and `pipeline/buildspec.yml` define CodePipeline and CodeBuild. Each commit runs these steps:

1. Install dependencies, build, and run all unit tests.
2. Build the Fixtures and Scoring images and push them to ECR, tagged with the commit.
3. Wait for the ECR scan, and stop the build on any critical finding.
4. Write image definitions for the two ECS rolling deploy actions.

The pipeline is synthesized but wasn't run end to end on the free-plan account. Continuous integration runs on GitHub Actions instead (`.github/workflows/ci.yml`), on every push and pull request to `main`, with no AWS access. Three jobs: *Build and test* (build, 27 unit tests) and *Lint web app* run in parallel, then *CDK synth* synthesizes all nine stacks. The first runs on 29 Nov passed in about a minute. For the demo, deploys ran from a laptop with `cdk diff` reviewed before every `cdk deploy`.

**Checks before every change:** `npm test`, a typecheck of the touched workspaces, `cdk synth`, and `cdk diff`.

## Cost

November's bill was USD 16.84 before credits, within the USD 20 budget, and promotional credits paid all of it (about USD 188 of credits left on 30 Nov). The figures are from AWS Cost Explorer and the `matchday-limit` budget. They cover the whole account, which also ran a second class project from 29 Nov, so MatchDay's own share is lower.

| Service | Cost, 1 to 30 Nov (USD) | What drives it |
| --- | --- | --- |
| EC2 - Other | 4.88 | NAT gateway hours and data |
| RDS | 2.86 | db.t4g.micro PostgreSQL |
| Elastic Load Balancing | 2.70 | Load balancers (MatchDay's internal ALB, and the other project's) |
| ECS (Fargate) | 2.31 | Small tasks while running |
| VPC | 1.26 | Public IPv4 addresses |
| EC2 - Compute | 1.17 | Instance hours on the account |
| WAF | 0.77 | Web ACLs and rules |
| API Gateway | 0.53 | Requests and the VPC link |
| DynamoDB | 0.13 | On-demand reads and writes |
| Everything else | 0.23 | Secrets Manager, KMS, CodePipeline, S3, AppSync, EventBridge, CloudFront, CloudWatch, ECR |
| **Total** | **16.84** | |

**If MatchDay ran all month.** At approximate us-east-1 on-demand prices, leaving every stack on would cost about USD 120 a month: NAT gateway 33, Fargate (4 small tasks, half on Spot) 23, internal load balancer 22, WAF 16, RDS 14, IPv4 addresses, KMS, Secrets Manager and CloudWatch 10, and serverless services about 2. Running compute only for work sessions kept the 4-week build under USD 20, against about USD 110 if it had been left on.

**Cost controls**

- Compute and Api stacks destroyed after every work session. The NAT gateway, ALB and Fargate stop billing while they're gone.
- ECS Fargate instead of EKS, so no USD 0.10/h control plane and no idle nodes.
- One shared NAT gateway, with free gateway endpoints for S3 and DynamoDB instead of interface endpoints.
- Single-AZ `db.t3.micro` RDS, smallest Fargate tasks (0.25 vCPU, 0.5 GB), DynamoDB on demand.
- Serverless pay-per-request services for everything else, which stay near USD 0 at demo traffic.
- The `matchday-limit` budget (USD 20) emails at USD 5, 10, 15 and 20, and when the forecast passes USD 20. Every resource is tagged `project=matchday`.

In production, the same design scales with the number of live tournaments: up on match days, and down to the data stacks when nothing is being played.

## Testing and results

All 27 unit tests pass, and every functional requirement was checked end to end on AWS (see Requirements).

| Suite | Tests | Covers |
| --- | --- | --- |
| Rules | 9 | Lifecycle, scoring events, standings, bracket placement |
| Scoring Service | 8 | Optimistic locking, duplicate events, the verification token, assignments, the scorekeeper-can't-verify rule |
| Lambdas | 5 | Authorizer policy, PointsCalculator, BracketUpdater, Notifier message with team names |
| Web | 5 | Mapping backend data onto the screens, hiding unverified results |

**Other checks**

- Fixtures Service tournament edit and remove, tested against PostgreSQL in Docker (12 checks).
- `cdk synth` passes for all stacks.
- Every page checked in headless Firefox against AWS at laptop and phone sizes.
- `scripts/demo.sh` drives the whole flow against the deployed stack: import, create a cup, invite, a forbidden request, play, approve, dispute, and fill a group.
- The design was also loaded into the course's cloud architecture lab simulator, with 0 findings and all 80 of its checks passing (`docs/simulator/`).

**Demo.** The recorded demo uses two private Firefox windows on the live CloudFront site. A scorekeeper records goals in one window while the fan view updates in the other. An official approves the result, and the group table and knockout bracket change. The follower's email arrives with the team names and score.

## Changes from the proposal

The architecture stayed as proposed. Four changes cut cost or worked around the account, and several features were added.

| Change | Proposal | As built | Reason |
| --- | --- | --- | --- |
| Scoring Service platform | EKS | ECS Fargate (Kubernetes manifests kept in `k8s/`) | About half the hourly cost, fewer moving parts, same container and autoscaling |
| Deployment strategy | CodeDeploy blue/green | ECS rolling deploys with circuit-breaker rollback | CodeDeploy isn't offered on the free-plan account |
| AWS account | AWS Academy Learner Lab | Free-plan account on promotional credits, with least-privilege roles per service | Fewer service limits, and the stacks stay up between labs |
| Sports | Multi-sport | Football first; the rules package already supports basketball | Finish one sport well within 4 weeks |
| Added | - | Home page listing every tournament, organizer tools (create, edit, remove, groups, knockout stages, invites), share links, follow-by-email form, laptop layout, MatchDay Live branding | Make it a platform for any organizer, not just CST |

## Challenges and lessons learned

The first real deploy found five problems that tests and `cdk synth` couldn't. Each was fixed in code and recorded in the runbook.

| Problem on AWS | Cause | Fix |
| --- | --- | --- |
| Compute stack failed and got stuck in `ROLLBACK_FAILED` | CodeDeploy blue/green isn't available on the free plan | Switched to ECS rolling deploys; deleted the stack while retaining the stuck resources |
| API Gateway stage wouldn't deploy | No account-level CloudWatch Logs role for access logs | `cloudWatchRole: true` in the Api stack |
| `/console/` and other pages returned 403 | CloudFront doesn't serve `index.html` for folder paths from S3 | A CloudFront Function maps folder paths to `index.html` |
| Tournament import blocked | The WAF managed rule blocks request bodies over 8 KB | That one rule set to count, with the rest of the rule set still blocking |
| Screens showed no live data | The AppSync resolver returned items JSON-encoded twice | Return each item encoded once |

Testing with real users then found product bugs: a new organizer's console opened someone else's tournament, emails lacked team names, CST team logos appeared on other tournaments with the same short code, and removing a tournament broke the console. All were fixed before the code freeze.

**Lessons**

- Deploy early. Account limits and service defaults only show up on a real deploy.
- Keep logic in a pure, tested package. The rules never broke during the AWS work.
- A queue in front of the only writer made concurrency simple: ordering, retries and duplicates were solved once.
- Cost discipline is a habit. Destroying compute after each session kept a 4-week build under USD 20, against about USD 110 if left on.
- Cache with care. The 5-minute authorizer cache meant a newly invited user had to refresh their token.

## Limitations and future work

**Limitations today**

- Organizer-made tournaments don't advance teams automatically. Organizers add knockout matches once the teams are known. Imported tournaments already advance.
- No load test was run, so NFR2 (500 viewers, 50 events/s) is supported by the design but not measured.
- RDS is single-AZ, and the CodePipeline delivery to AWS is defined but wasn't run end to end (CI runs on GitHub Actions).
- Teams and matches can't be edited or deleted one at a time. Only whole tournaments can.

**Next steps**

1. Basketball and other sports' screens. The rules package already supports basketball.
2. Bracket slots such as "winner of group A" and "winner of SF1", so every tournament advances automatically.
3. A platform admin role (`/admin`) that manages every tournament.
4. Run the pipeline end to end, add X-Ray tracing to both services, and run a k6 load test.
5. An "undo last event" button for scorekeepers, and a custom domain.
6. Multi-AZ RDS and Fargate Spot for a production deployment.

## Conclusion

MatchDay Live meets its goal: live scores reach every screen within seconds, and only verified results change the standings. Every functional requirement works on AWS, and the build stayed within its USD 20 budget.

The design is cloud native where it matters. A queue protects the only writer of match state. Events drive standings, brackets and alerts. Managed services scale per request, and the whole platform is code. The changes from the proposal (ECS instead of EKS, rolling deploys) made it cheaper and simpler without changing the architecture. The same platform can host any number of tournaments and, next, other sports.

## References and appendix

**Project links**

- Live site: [d2p1j3on3153ta.cloudfront.net](https://d2p1j3on3153ta.cloudfront.net) (compute is up for demos only)
- Repository: [Kinley-pal8/AS2026_DSO303_FINAL](https://github.com/Kinley-pal8/AS2026_DSO303_FINAL)
- Origin of the public screens: [NamgyelHuk708/cst-tournament](https://github.com/NamgyelHuk708/cst-tournament)
- Repository docs: [README](../README.md), [architecture](architecture.md), [API](api.md), [runbook](runbook.md), [status](status.md), [simulator](simulator/)

**Evidence screenshots** (taken 29 Nov 2026 on the running stack, files in [screenshots/](screenshots/))

**All 9 MatchDay stacks in CloudFormation**

![All 9 MatchDay stacks in CloudFormation](screenshots/01-cloudformation.png)

**CloudFront distribution**

![CloudFront distribution](screenshots/02-cloudfront.png)

**Static site in S3**

![Static site in S3](screenshots/03-s3.png)

**API Gateway routes**

![API Gateway routes](screenshots/04-apigateway.png)

**WAF web ACLs**

![WAF web ACLs](screenshots/05-waf.png)

**Cognito staff user pool**

![Cognito staff user pool](screenshots/06-cognito.png)

**ECS cluster: Fixtures and Scoring services running**

![ECS cluster: Fixtures and Scoring services running](screenshots/07-ecs-cluster.png)

**Scoring auto scaling (2 to 6 tasks)**

![Scoring auto scaling (2 to 6 tasks)](screenshots/08-ecs-autoscaling.png)

**ECR repositories**

![ECR repositories](screenshots/09-ecr.png)

**SQS FIFO queue and DLQ**

![SQS FIFO queue and DLQ](screenshots/10-sqs.png)

**DynamoDB match state**

![DynamoDB match state](screenshots/11-dynamodb.png)

**RDS PostgreSQL**

![RDS PostgreSQL](screenshots/12-rds.png)

**RDS secret in Secrets Manager**

![RDS secret in Secrets Manager](screenshots/13-secrets.png)

**AppSync schema**

![AppSync schema](screenshots/14-appsync.png)

**EventBridge rules**

![EventBridge rules](screenshots/15-eventbridge.png)

**Step Functions result verification runs**

![Step Functions result verification runs](screenshots/16-stepfunctions.png)

**Lambda functions**

![Lambda functions](screenshots/17-lambda.png)

**SNS topics**

![SNS topics](screenshots/18-sns.png)

**VPC and subnets**

![VPC and subnets](screenshots/19-vpc.png)

**Match-Day-Health dashboard**

![Match-Day-Health dashboard](screenshots/20-dashboard.png)

**CloudWatch alarms**

![CloudWatch alarms](screenshots/21-alarms.png)

**Structured logs**

![Structured logs](screenshots/22-logs.png)

**MatchDayLive custom metrics**

![MatchDayLive custom metrics](screenshots/23-metrics.png)

**MatchDayLive custom metrics (second view)**

![MatchDayLive custom metrics (second view)](screenshots/23-metrics1.png)

**matchday-limit budget**

![matchday-limit budget](screenshots/24-budget.png)

**Remaining credits**

![Remaining credits](screenshots/25-credits.png)

**Resources tagged project=matchday**

![Resources tagged project=matchday](screenshots/26-tags.png)

**Live page on CloudFront**

![Live page on CloudFront](screenshots/27-live-backup.png)

**All unit tests passing**

![All unit tests passing](screenshots/28-tests.png)
