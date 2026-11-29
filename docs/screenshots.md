# Screenshot guide

The demo video already shows the web app, so these screenshots cover what the video can't: the AWS resources, monitoring and cost. Take them **before compute is destroyed tonight**, because ECS, the Fixtures Service and API Gateway disappear with it.

- Region: **us-east-1**. Check the region picker on every console page.
- Save the files to `docs/screenshots/` using the names below.

## Before you start

- Use a laptop-size window (about 1440 × 900). Zoom the browser to 90% if a table doesn't fit.
- **Hide private details.** Crop or blur the account ID (top right of the AWS console), email addresses in Cognito, and the API key in AppSync settings. Never capture access keys.
- Use light mode for every screenshot so the slides look consistent.
- Play one match live just before you start. That puts fresh data in the metrics, logs and Step Functions runs.

## Must-haves

If time is short, take these six first: **1, 7, 10, 16, 20 and 24**. They show the stacks, ECS, the queue, the verification workflow, the dashboard and the budget.

## 1. AWS console (architecture)

| # | File | Where | Must be visible |
|---|---|---|---|
| 1 | `01-cloudformation.png` | CloudFormation → Stacks | All 9 `Matchday*` stacks in `CREATE_COMPLETE` / `UPDATE_COMPLETE` |
| 2 | `02-cloudfront.png` | CloudFront → Distributions | The distribution, its domain name and its web ACL |
| 3 | `03-s3.png` | S3 → site bucket | The static site files (`index.html`, `_next/`) |
| 4 | `04-apigateway.png` | API Gateway → `matchday-api` → Resources | The route tree (tournaments, matches, events, verify) |
| 5 | `05-waf.png` | WAF → Web ACLs (Global for CloudFront, us-east-1 for the API) | Both web ACLs and their rules, including the rate limits |
| 6 | `06-cognito.png` | Cognito → `matchday-staff` → Users | Users list (**blur emails**) |
| 7 | `07-ecs-cluster.png` | ECS → `matchday` cluster → Services | `fixtures` (2 tasks) and `scoring` (2+ tasks), both running |
| 8 | `08-ecs-autoscaling.png` | ECS → `scoring` → Service auto scaling | CPU target-tracking policy (60%, 2 to 6 tasks) |
| 9 | `09-ecr.png` | ECR → Repositories | `matchday/fixtures` and `matchday/scoring` with image tags |
| 10 | `10-sqs.png` | SQS → Queues | `score-events.fifo` and `score-events-dlq.fifo` (DLQ at 0) |
| 11 | `11-dynamodb.png` | DynamoDB → Tables → Explore items | MatchState items with `version` and the score |
| 12 | `12-rds.png` | RDS → Databases | PostgreSQL instance, Available, single AZ, private subnet |
| 13 | `13-secrets.png` | Secrets Manager | The RDS secret (**don't click Retrieve secret value**) |
| 14 | `14-appsync.png` | AppSync → `matchday-live` → Schema | Schema with the `onChange` subscription |
| 15 | `15-eventbridge.png` | EventBridge → Rules | The rules that send match events on to Lambda and Step Functions |
| 16 | `16-stepfunctions.png` | Step Functions → `matchday-result-verification` → a run | Graph view of a successful run |
| 17 | `17-lambda.png` | Lambda → Functions | authorizer, points-calculator, bracket-updater, notifier |
| 18 | `18-sns.png` | SNS → Topics | The `matchday-*` topics and the email subscription |
| 19 | `19-vpc.png` | VPC → Your VPCs / Subnets | Public, app and data subnets, and the one shared NAT gateway |

## 2. Monitoring and cost (operations)

| # | File | Where | Must be visible |
|---|---|---|---|
| 20 | `20-dashboard.png` | CloudWatch → Dashboards → `Match-Day-Health` | Widgets with data from the match you just played |
| 21 | `21-alarms.png` | CloudWatch → Alarms | `matchday-*` alarms, all OK |
| 22 | `22-logs.png` | CloudWatch → Logs → the scoring log group | Structured JSON log lines for a scoring command |
| 23 | `23-metrics.png` | CloudWatch → Metrics → `MatchDayLive` | `ScoreUpdateLatency` (p95) and `CommandsProcessed` |
| 24 | `24-budget.png` | Billing → Budgets | `matchday-limit` budget, $20 limit, actual spend |
| 25 | `25-credits.png` | Billing → Credits | Remaining credits (**crop account details**) |
| 26 | `26-tags.png` | Resource Groups → Tag Editor, tag `project=matchday` | Resources carrying the project tag |

## 3. Extras

| # | File | Where | Must be visible |
|---|---|---|---|
| 27 | `27-live-backup.png` | https://d2p1j3on3153ta.cloudfront.net/?t=12 | Live page with a match in play. A backup slide in case the video won't play |
| 28 | `28-tests.png` | Terminal: `npm test` | All 27 tests passing |

The simulator images are already in `docs/simulator/` (`matchday-live-design.png`, `matchday-live-simulation.png`).

## When you are done

1. Check every image for account IDs, emails and keys.
2. Tell me. I'll ask before destroying compute (`npm run destroy:compute -w infra`).
