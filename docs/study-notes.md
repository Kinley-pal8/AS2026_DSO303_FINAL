# MatchDay Live: study notes

Notes for the team to understand the project well enough to explain any part of it to the panel.
Read top to bottom once, then use the "Numbers to remember" and "Test yourself" sections before the presentation.

## 1. The project in one minute

MatchDay Live is a platform for running sports tournaments with live scores.

- A **scorekeeper** records goals from a phone.
- Every **fan's screen** updates within seconds, with no refresh.
- A second person, the **official**, must approve the result before it counts.
- Only then do the **standings**, the **knockout bracket** and **email alerts** update, all automatically.
- Any **organizer** can create their own tournament and invite their own staff.

The public screens came from our CST Silver Jubilee app. Everything behind them was rebuilt on AWS as a cloud-native system: containers, a queue, two databases, events, a workflow and serverless functions, all defined as code.

## 2. The big picture

```
                 Fans and staff (browser: Next.js static app)
                    |            |             |            ^
                    v            v             v            | live updates
             CloudFront+S3    Cognito     API Gateway     AppSync
             (the web app)   (sign-in)   (+ authorizer)  (subscription)
                                            |      |         ^
                          fixtures, staff   |      |  score  |
                                            v      v commands|
                                    Fixtures      SQS FIFO   |
                                    Service          |       |
                                    (ECS)            v       |
                                      |         Scoring Service (ECS) --+
                                      v              |                  |
                                     RDS             v                  v
                                  (PostgreSQL)    DynamoDB         EventBridge
                                                                        |
                                                                        v
                                                               Step Functions
                                                                        |
                                                            Lambdas -> SNS (email)
```

Three paths to remember:

| Path | Flow | Used for |
|---|---|---|
| Read | Browser -> API Gateway -> Fixtures Service -> RDS, and AppSync -> DynamoDB | Loading tournaments, fixtures, live state |
| Scoring | Browser -> API Gateway -> SQS -> Scoring Service -> DynamoDB -> AppSync -> every screen | A goal, a half time, the end of a match |
| Verification | Scoring Service -> EventBridge -> Step Functions -> Lambdas -> SNS | Approving a result, standings, bracket, emails |

## 3. Follow one goal from start to finish

1. The scorekeeper taps **Goal** in the staff console (`/console/`).
2. The browser sends `POST /tournaments/{tid}/matches/{mid}/events` to **API Gateway**, with the Cognito token.
3. The **Lambda authorizer** checks the token and the user's role in that tournament (from the `Membership` table in RDS). The decision is cached for 5 minutes.
4. API Gateway puts the command on the **SQS FIFO queue** `score-events.fifo` and returns **202 Accepted** at once. The message group is the match, so this match's commands stay in order.
5. The **Scoring Service** (a container on ECS Fargate) reads the message. It uses the **rules package** to check the event is allowed (for example, the match must be in play).
6. It writes the event and the new match state to **DynamoDB** in one transaction, but **only if the `version` hasn't changed** since it read it.
7. It publishes the change to **AppSync**.
8. Every browser subscribed with `onChange(tournamentId)` receives it over a WebSocket, and the score changes on screen.

No web server sits in this path. If the Scoring Service is down, commands wait safely in the queue.

## 4. Follow a result to the standings

1. The scorekeeper taps **End match**. The Scoring Service marks the match `ended` and emits a `MatchEnded` event to **EventBridge**.
2. An EventBridge rule starts the **Step Functions** workflow `matchday-result-verification`.
3. The workflow emails the staff (SNS), then **waits** for an official. It sends its **task token** into the match's own SQS group, so the Scoring Service stores it. If nobody decides in 30 minutes, the organizer is alerted.
4. The **official** taps Approve or Dispute. That command also goes through the queue to the Scoring Service, the only writer of match state. The scorekeeper who ended the match is not allowed to verify it.
5. The Scoring Service marks the match `confirmed` (or `disputed`) and calls `SendTaskSuccess` with the token. The workflow continues.
6. On **approve**:
   - a group match runs the **PointsCalculator** Lambda, which rebuilds the group table from every confirmed result;
   - a knockout match runs the **BracketUpdater** Lambda, which asks the Scoring Service (with an `assign` command) to place the winner in the next round.
7. The workflow publishes `ResultConfirmed`. The **Notifier** Lambda emails everyone following either team through SNS, with team names and the score.
8. On **dispute**, the workflow ends with `ResultDisputed`. Standings don't change, and the scorekeeper can correct the match.

The web app hides `pending` and `disputed` results from the tables, so only confirmed results ever count.

## 5. Where the data lives

We use **two databases**, one per service ("database per service").

| Database | Holds | Why this one |
|---|---|---|
| **RDS PostgreSQL** (Fixtures Service) | Tournaments, teams, venues, fixtures, members and their roles, followers | Relational data with joins and constraints, changed rarely |
| **DynamoDB** (Scoring Service and Lambdas) | `MatchState`, `MatchEvents`, `Standings`, `Brackets` | Fast writes at burst during matches, pay per request |

DynamoDB tables use a `pk` key. `MatchState` and `MatchEvents` have a `byTournament` index so AppSync can load a whole tournament at once.

## 6. Every AWS service and why we used it

| Service | What it does here | Why |
|---|---|---|
| CloudFront + S3 | Serves the static web app worldwide; a CloudFront Function maps `/console/` to `index.html` | No web servers to run |
| WAF (2 web ACLs) | Protects CloudFront and API Gateway: AWS common rules, rate limits | Blocks abuse and floods |
| Cognito | Staff sign-in (`matchday-staff` user pool) | Managed accounts and tokens; fans need no account |
| API Gateway | The REST API (`matchday-api`) | One front door; sends score commands straight to SQS |
| Lambda authorizer | Checks the caller's role per tournament | Only a tournament's own staff can write to it |
| ECS Fargate | Runs the Fixtures Service (2 tasks) and Scoring Service (2 to 6 tasks) | Containers without managing servers; autoscaling on CPU |
| ECR | Stores the two container images | Private image registry with scanning |
| ALB + VPC link | Connects API Gateway to the Fixtures Service privately | The service stays in private subnets |
| SQS FIFO + DLQ | Queues score commands, one group per match | Order per match, nothing lost, retries; bad messages go to the DLQ after 3 tries |
| DynamoDB | Live match data | Fast, scales per request |
| RDS PostgreSQL | Fixtures and memberships | Relational data |
| Secrets Manager | RDS password | No passwords in code |
| AppSync | GraphQL API with the `onChange` subscription | Pushes live changes to browsers over WebSockets |
| EventBridge | Event bus `matchday` and rules | Services react to events without calling each other |
| EventBridge Scheduler | Pre-match reminders (15 minutes before kick-off) | Timed events |
| Step Functions | The result verification workflow | Waits for a human, retries steps, visible graph |
| Lambda (4) | Authorizer, PointsCalculator, BracketUpdater, Notifier | Short jobs that run only when needed |
| SNS | Email to staff, to followers (filtered by team) and alarms to us | Managed pub/sub email |
| CloudWatch | Dashboard, alarms, logs, custom metrics | Know when something breaks |
| VPC | 2 Availability Zones; public, app and data subnets; one NAT gateway | Network isolation |
| AWS CDK | All of the above as TypeScript code, 9 stacks | Repeatable, reviewable infrastructure |

## 7. Key ideas you must be able to explain

**One writer behind a queue.** Only the Scoring Service writes `MatchState`. Everything else (the official's decision, Step Functions, the BracketUpdater) sends it a command on the queue. One writer means no two things fight over the same record.

**FIFO message groups.** The queue's group is the match. Within a match, commands apply in order. Different matches run in parallel.

**Optimistic locking.** Each `MatchState` has a `version`. A write only succeeds if the version is still the one we read. If two tasks or a retried message race, one write fails and is retried on fresh data. A duplicate event (same `eventId`) is applied once.

**Trusted fields.** The tournament, match, user and time are set by API Gateway as SQS message attributes, never taken from the client's body. A user can't pretend to be someone else or score in another tournament.

**Task token.** Step Functions can pause and wait. It hands out a token; whoever has it can say "continue". We send the token through the match's queue group so the Scoring Service stays the only writer.

**Idempotent standings.** PointsCalculator recalculates the whole table from all confirmed results. Running it twice gives the same answer, so retries are safe.

**Authorizer cache.** API Gateway remembers each permission decision for 5 minutes. A newly invited person must sign in again before acting. After creating a tournament, the console refreshes the token by itself.

**Static web app.** The site is plain files on S3. It reads `/config.json` to find the API, AppSync and Cognito. Each tournament has its own link, `/?t=<id>`. Local mode (`npm run web:dev`) runs the same screens with no AWS, as a backup.

## 8. Match lifecycle

```
scheduled -> in_play -> break -> in_play -> ended -> confirmed
                                              \-> disputed -> (corrected) -> ended
```

Defined in `packages/rules/src/match.ts`. Only an `ended` match can be verified. Knockout draws go to extra time and penalties.

## 9. Security in layers

1. **WAF** at the edge: managed rules and rate limits.
2. **Cognito**: staff must sign in.
3. **Authorizer**: role checked per tournament (organizer, scorekeeper, official).
4. **Trusted fields**: the client can't set who or where.
5. **Separation of duties**: the scorekeeper who ended a match can't verify it.
6. **Network**: services in private subnets; RDS in data subnets with no internet route, port 5432 only from the Fixtures Service and the authorizer.
7. **Secrets Manager** for the database password; encryption at rest and TLS in transit.
8. **Least privilege**: one IAM role per service and function.

## 10. How it is deployed

- **9 CDK stacks**, deployed in this order: Network, Data, Auth, Registry, Integration, Compute, Api, Frontend, Monitoring. A 10th, Pipeline, is defined but not deployed.
- Every resource is tagged `project=matchday`.
- Before every deploy: `cdk synth`, then `cdk diff`, then `cdk deploy`.
- ECS uses **rolling deploys with automatic rollback** (the deployment circuit breaker). CodeDeploy blue/green isn't offered on our free-plan account.
- **Cost habit:** the Compute and Api stacks hold the hourly costs. Destroying them also removes Frontend and Monitoring, because those depend on them. That would change the CloudFront address, so we keep everything up until after the presentation.
- Region **us-east-1**, AWS CLI profile `matchday`.

## 11. CI/CD

- **CI (running):** GitHub Actions, `.github/workflows/ci.yml`. On every push to `main`: *Build and test* and *Lint web app* run in parallel, then *CDK synth*. No AWS access. About a minute.
- **CD (defined, not run):** `infra/lib/pipeline-stack.ts` and `pipeline/buildspec.yml`. CodePipeline: GitHub, then CodeBuild (tests, build both images, ECR scan, image definitions), then manual approval, then ECS deploy. We deployed from a laptop instead.

## 12. Monitoring

- Dashboard **Match-Day-Health**: score latency p95, queue depth and oldest message, dead letters, commands applied, API requests and 5XX, CPU, workflow runs.
- Alarms (email through SNS): latency over 2 s, queue backlog over 500, any dead letter, API 5XX over 1%, CPU over 75%, failed workflow, Lambda errors and throttles.
- Logs: structured JSON with tournament and match IDs. Custom metrics in the `MatchDayLive` namespace (EMF).
- Runbook: `docs/runbook.md`.

## 13. Cost

- **About USD 17** (USD 16.84) billed in November before credits, against a **USD 20** budget, all paid by credits. Credits left: about **USD 188**. This is the whole account, which also ran a second class project from 29 Nov.
- **About USD 120 a month** if MatchDay were left running all the time; running compute only for work sessions kept the build under USD 20.
- Biggest costs: NAT gateway, RDS, the load balancer, Fargate. They only bill while the stacks exist.
- Savings: ECS instead of EKS (no control plane), one NAT not two, free gateway endpoints for S3 and DynamoDB, smallest task sizes, pay-per-request for everything else, budget alerts at USD 5, 10, 15, 20.

## 14. Code map: where to look

| Path | What is there |
|---|---|
| `packages/rules/src` | `match.ts` (lifecycle), `sports.ts` (football and basketball config), `standings.ts`, `bracket.ts`. Pure TypeScript, no AWS |
| `packages/platform` | DynamoDB keys, AppSync publishing, logs, metrics shared by services |
| `services/fixtures/src` | `app.ts` (all REST routes), `db.ts`, `import.ts`, `snapshot.ts`; SQL in `db/001_init.sql` |
| `services/scoring/src` | `handler.ts` (the logic: `scheduled`, `event`, `lifecycle`, `await_verification`, `assign`), `worker.ts` (the SQS loop), `store.ts` (DynamoDB writes) |
| `lambdas/src` | `authorizer.ts`, `points-calculator.ts`, `bracket-updater.ts`, `notifier.ts` |
| `infra/lib` | One file per stack; `integration-stack.ts` holds the queue, AppSync, EventBridge, Step Functions and Lambdas |
| `web/src/lib/live` | How the web app talks to AWS (`source.ts`, `appsync.ts`, `merge.ts`) |
| `web/src/app/console` | Staff console: dashboard, organizer tools, scoring |
| `scripts/demo.sh` | Demo helper against the deployed stack |
| `docs/` | Report, architecture, API, runbook, setup, status, panel Q&A, simulator |

## 15. Commands you may need

```bash
npm install
npm run build                # build packages and services
npm test                     # 27 unit tests
npm run web:dev              # local mode at http://localhost:3000, no AWS
cd infra && npx cdk synth    # check the infrastructure code
cd infra && npx cdk diff     # see what a deploy would change
```

AWS commands always use `AWS_PROFILE=matchday`.

## 16. What changed from the proposal, and why

| Proposal | As built | Why |
|---|---|---|
| EKS for the Scoring Service | ECS Fargate (Kubernetes files kept in `k8s/`) | About half the cost, fewer parts to manage |
| CodeDeploy blue/green | ECS rolling deploys with rollback | CodeDeploy not offered on the free plan |
| AWS Learner Lab | Free-plan account on credits | Fewer limits, stacks stay up |
| Several sports | Football first | Finish one sport well in 4 weeks |

Added beyond the proposal: home page listing every tournament, organizer tools (create, edit, remove, groups, knockout stages, invites), share links, follow-by-email, laptop layout.

## 17. Known gaps (say them honestly)

- No load test yet, so the 500-viewer, 50-events-per-second target is designed for but not measured.
- The p95 latency widget showed no data; the metric from ECS needs checking.
- The CodePipeline was not run end to end (CI on GitHub Actions does run).
- RDS is single-AZ to save cost; Multi-AZ is one setting.
- Organizer-made tournaments don't advance knockout teams automatically yet; imported ones do.

## 18. Numbers to remember

| Number | Meaning |
|---|---|
| 11/11 | Functional requirements passing on AWS |
| 9 | CDK stacks (10 with the pipeline) |
| 27 | Unit tests (rules 9, scoring 8, Lambdas 5, web 5) |
| 2 to 6 | Scoring Service tasks (autoscaling at 60% CPU) |
| 2 | Fixtures Service tasks (up to 4) |
| 3 | Tries before a message goes to the DLQ |
| 5 min | Authorizer cache |
| 30 min | Wait for an official before the organizer is alerted |
| 2 s | Latency target (NFR1) |
| 202 | What API Gateway returns for a score command |
| USD 17 / 20 | November bill vs. budget (whole account) |
| USD 120 | Monthly cost if always on |
| 2 | Availability Zones |

## 19. Test yourself

1. **Why does API Gateway send scores straight to SQS?** No compute in the write path, and nothing is lost if the Scoring Service restarts.
2. **What stops two updates from overwriting each other?** Conditional writes on `version` (optimistic locking), and one writer.
3. **Why FIFO, and why one group per match?** Order inside a match, parallel across matches.
4. **How does the workflow wait for a person?** A task token; the Scoring Service calls `SendTaskSuccess` when the official decides.
5. **Can a scorekeeper approve their own result?** No, the Scoring Service rejects it.
6. **Why two databases?** Relational fixtures in RDS, fast live data in DynamoDB.
7. **How do screens update without refresh?** AppSync subscription over WebSocket.
8. **What happens to a message that keeps failing?** After 3 tries it goes to the DLQ and an alarm emails us.
9. **Why ECS and not EKS?** Same container and autoscaling, about half the cost, less to manage.
10. **How do you deploy?** CDK: synth, diff, deploy. ECS rolls out new tasks and rolls back if they fail.
11. **How is cost kept low?** Destroy compute between sessions, Fargate, one NAT, pay per request, budget alerts.
12. **What would you do next?** Basketball screens, automatic bracket slots, an admin role, load test, run the pipeline, Multi-AZ RDS.
