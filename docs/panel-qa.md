# MatchDay Live - panel Q&A

Prepared 29 Nov 2026 for the presentation on 1 Dec 2026.

## How to answer

Answer in three beats: the decision, the reason, the proof. For example: "We used SQS between the API and the Scoring Service, so a burst or a restart never loses a score; the dead-letter queue stayed empty in every test." Then stop.

- Keep each answer under 30 seconds; offer detail ("I can show the CDK stack") instead of giving it all.
- Say "we", and name the AWS service, not a vague word like "the cloud".
- If something is not built, say so plainly and give the next step. Never claim more than was tested.
- If you don't know, say what you would check (logs, the dashboard, the stack) and pass to the owner.

| Topic | First to answer | Backup |
| --- | --- | --- |
| Architecture, network, IAM, cost, CDK | Member 1 (platform lead) | Member 4 |
| Fixtures, RDS, API Gateway, Cognito, web app, organizer tools | Member 2 | Member 3 |
| Scoring, rules, SQS, DynamoDB, AppSync, live updates | Member 3 | Member 2 |
| Step Functions, EventBridge, Lambdas, SNS, CloudWatch, pipeline | Member 4 | Member 1 |

## Architecture and design

| Question | How to answer |
| --- | --- |
| Walk us through what happens when a goal is scored. | The phone posts to API Gateway, which checks the role and puts the command on an SQS FIFO queue. The Scoring Service on ECS reads it, applies the football rules, writes DynamoDB, and publishes to AppSync, which pushes it to every open screen within seconds. |
| What makes this cloud-native rather than a normal web app? | Managed services instead of servers: containers on Fargate, serverless Lambda, a queue, events and a workflow engine. It scales with match-day traffic and costs little when idle, and everything is defined as code. |
| Why microservices instead of one app? | Fixtures and scoring have different shapes: setup is relational and slow-changing; scoring is bursty and must never lose a write. Splitting them lets each scale and fail on its own, joined by events. |
| Why is there no web server for the site? | The web app is a static export on S3 behind CloudFront; it reads data from the API and AppSync. Nothing to patch or scale. |
| Why both API Gateway and AppSync? | API Gateway for commands and setup (REST, with an authorizer and WAF); AppSync for pushing live changes to browsers over WebSockets. |
| How does one deployment serve many tournaments? | Every record carries a tournament id; each tournament has its own link (`?t=<id>`); roles are per tournament. |

## Containers, ECS and Kubernetes

| Question | How to answer |
| --- | --- |
| Where is Kubernetes? Your proposal said EKS. | We designed it for EKS and the manifests are in `k8s/`: a Deployment, an HPA (2-6 pods) and a PodDisruptionBudget. We moved Scoring to ECS Fargate on 28 Nov because EKS would roughly double the running cost (about USD 0.15 an hour more) and adds a cluster to manage. Same container image, same 2-6 autoscaling; it can move back. |
| What is the difference between ECS and EKS? | Both run containers. EKS is managed Kubernetes: portable, a bigger ecosystem, but a paid control plane and nodes to run. ECS is AWS's own orchestrator: simpler, with no control plane charge, and Fargate removes servers entirely. |
| What is Fargate? | Serverless compute for containers: we give CPU and memory per task, AWS runs it. No EC2 instances to patch. |
| How does the Scoring Service scale? | ECS service auto scaling keeps 2 to 6 tasks at 60% CPU. SQS absorbs a burst while new tasks start. |
| How do you deploy a new version without downtime? | ECS rolling deploy: new tasks start and must pass the health check before old ones stop; if they fail, the circuit breaker rolls back. |
| Why didn't you use CodeDeploy blue/green? | The free-plan account does not offer CodeDeploy. Rolling deploys with automatic rollback give the same safety for our size. |
| How do the containers get AWS permissions? | Each ECS task has its own IAM task role, for example only the Scoring Service can write `MatchState`. No keys in the image. |

## Serverless, events and workflow

| Question | How to answer |
| --- | --- |
| Do you use Lambda? For what? | Four functions: the API authorizer (roles per tournament), Points Calculator (standings), Bracket Updater (knockouts) and Notifier (emails and reminders). Short reactions to events; long-running work stays in containers. |
| Why Lambda for those and containers for the rest? | Lambda suits short, event-driven jobs that run seldom; the Scoring worker polls a queue all match long, which suits a container. |
| Why SQS between the API and the Scoring Service? | No compute in the write path: API Gateway puts the command straight on the queue, so a burst or a restart never loses a score. Failed commands go to a dead-letter queue after 3 tries. |
| Why a FIFO queue? | One message group per match keeps that match's commands in order, while different matches run in parallel. |
| What does Step Functions do? | When a match ends, it waits (with a task token) for the official's decision, up to a timeout, then calls the Lambdas to update standings or the bracket, or records the dispute. Retries are built in. |
| What is EventBridge used for? | The event bus between services: `MatchScheduled`, `MatchEnded`, `ResultConfirmed`, `ResultDisputed`. Services don't call each other directly. |
| How do result emails work? | A fan follows a team on a match page; SNS sends a confirmation email. When a result is confirmed, the Notifier publishes to SNS, which delivers only to that team's followers (a filter policy), with both team names. |

## Data

| Question | How to answer |
| --- | --- |
| Why two databases? | Database per service. Setup data (tournaments, teams, matches, staff) is relational with constraints, so PostgreSQL on RDS. Live scoring needs fast, safe concurrent writes at match-day bursts, so DynamoDB. |
| What is in DynamoDB? | Four tables: `MatchState` (live score and status), `MatchEvents` (every goal and card, the history for FR10), `Standings` and `Brackets`. |
| What if two scorekeepers tap at the same moment? | Every `MatchState` write is conditional on its version number (optimistic locking); the losing write retries on fresh state. Repeated events are ignored by their id, so a retried request never counts twice. |
| Who is allowed to write match state? | Only the Scoring Service. Lambdas that need a change (placing a team in the bracket) send it a command on the queue instead. One writer means no conflicting updates. |
| How are standings calculated? | The Points Calculator recomputes a group's table from all confirmed results each time, using that tournament's points, so a retry gives the same answer. |
| Where is the database password? | In Secrets Manager; ECS injects it when the task starts. Never in code or the image. |
| Is the data encrypted? | Yes: RDS, DynamoDB, SQS and SNS use a KMS key, and all traffic is HTTPS. |

## Reliability, scalability and performance

| Question | How to answer |
| --- | --- |
| What happens if the Scoring Service crashes mid-match? | Commands wait in SQS; ECS starts a replacement task (it must pass its `/ready` check first), which carries on from the queue. Nothing is lost; a message that keeps failing goes to the dead-letter queue and raises an alarm. |
| What if a whole Availability Zone fails? | The VPC, the ECS tasks and the load balancer span two AZs; SQS, DynamoDB, Lambda and AppSync are regional. RDS is single-AZ to save cost; Multi-AZ is one setting for production. |
| How fast does a score reach fans? | Within seconds in our tests; the target is under 2 seconds at p95, tracked by a custom metric with an alarm. |
| How many viewers can it handle? | Viewers load a static site from CloudFront and get live updates from AppSync, both managed and built to scale far beyond a college tournament. The 500-viewer, 50-events-a-second target is designed for but not load-tested yet (k6 is a next step). |
| What stops a scorekeeper ending a match early or wrongly? | The rules package checks every command: no events before kick-off, a match ends only after its last half, a level knockout needs penalties. Invalid commands are refused and logged. |
| Can a result be changed after approval? | A disputed result goes back to the scorekeeper for correction; only approved results count. Editing a confirmed result ("undo") is a next step. |

## Security

| Question | How to answer |
| --- | --- |
| How do you stop someone scoring a tournament that isn't theirs? | Staff sign in with Cognito. A Lambda authorizer turns the user's memberships into a policy of allowed routes for each tournament; anything else gets 403 before it reaches a service. The services check the role again. We showed an official being refused. |
| Could a user fake the tournament or user id in a request? | No. For scoring, API Gateway takes those from the path and the verified token and sends them as SQS message attributes, overriding the body; the body itself is validated by a model. |
| Why do fans not need an account? | Reading public scores needs no identity; AppSync's public queries use an API key that only allows reads. Only staff actions need sign-in. |
| How is the network protected? | One VPC: public subnets hold only the NAT gateway; services run in private app subnets; RDS sits in isolated data subnets with no internet route, a network ACL and security groups that allow PostgreSQL only from the Fixtures Service and the authorizer. |
| What does WAF do here? | It sits in front of CloudFront and API Gateway with AWS managed rules and rate limits. We set the 8 KB body rule to count only, because tournament imports are 25 KB. |
| Any secrets in your repository? | None: database credentials in Secrets Manager, keys only in the developer's AWS profile, and `.gitignore` blocks key files. |
| Least privilege? | Every service and Lambda has its own IAM role with only what it needs; deployment uses a dedicated IAM user, not root. |

## Monitoring, CI/CD and infrastructure as code

| Question | How to answer |
| --- | --- |
| How would you know if scoring broke during a match? | The Match-Day-Health dashboard shows latency, queue depth, dead letters, API errors and CPU. Thirteen alarms email the team, for example when any command lands in the dead-letter queue or the queue backs up. The runbook says what to do for each. |
| What do you log? | Structured JSON from every service into CloudWatch Logs, custom metrics in the embedded metric format, API Gateway access logs and VPC flow logs. |
| Do you use X-Ray? | Yes for API Gateway, the Lambdas and Step Functions. Adding the X-Ray SDK inside the two ECS services is a next step. |
| How is the infrastructure created? | AWS CDK in TypeScript: nine stacks (network, data, auth, registry, integration, compute, API, frontend, monitoring) that synthesise to CloudFormation. We always run `cdk diff` before `cdk deploy`. |
| Do you have CI/CD? | The pipeline is written as code: CodePipeline from GitHub, CodeBuild for tests, images and an ECR scan, a manual approval, then ECS rolling deploys. It was not run end to end in time; we deployed with the same steps by hand. |
| How do you test? | 27 unit tests for the rules, scoring, Lambdas and web data layer; service checks against PostgreSQL; an end-to-end smoke test on AWS covering all 11 requirements. |

## Cost

| Question | How to answer |
| --- | --- |
| How much does it cost to run? | About USD 120 a month if left on all the time (USD 0.15 to 0.16 an hour), and about USD 17 billed in November for the whole account, all on credits: mainly the NAT gateway, the load balancer, four small Fargate tasks, two WAF web ACLs and a micro RDS. The per-request services cost almost nothing at our traffic. |
| How did you keep it under budget? | Compute and API stacks destroyed after each session, Fargate Spot, one NAT gateway, free gateway endpoints for S3 and DynamoDB, tags on every resource, and a USD 20 budget alert. |
| What did the whole project cost? | Paid from free-plan credits; the budget tracks real spend before credits. (Check the Billing console on the day and quote the number.) |
| What is the most expensive part, and how would you cut it? | The NAT gateway, about USD 0.05 an hour even when idle. In production we would weigh VPC endpoints or public subnets for some tasks; for a demo, destroying the network between sessions removes it. |
| How would cost change with 10 tournaments at once? | Mostly the per-request services and more Scoring tasks during matches; the fixed costs (NAT, ALB, RDS) are shared. That is the cloud-native argument: pay for match days, not for idle weeks. |

## Changes, limitations and lessons

| Question | How to answer |
| --- | --- |
| What changed from your proposal, and why? | Four things: ECS instead of EKS (cost, simplicity), rolling deploys instead of CodeDeploy (not on the free plan), a free-plan account instead of Learner Lab, and football first. We also added a home page, organizer tools, groups and knockout stages, share links and follow-by-email. |
| What doesn't work yet? | Organizer-made tournaments need knockout matches added by hand once the teams are known (imported ones advance automatically); basketball has rules but no screens; the pipeline hasn't run end to end; no load test yet. |
| Your proposal promised basketball. Where is it? | The rules are implemented and unit tested (free throws, field goals, three-pointers, quarters, overtime). The screens are football-shaped, so we shipped football end to end first; basketball screens are next. |
| What was the hardest problem? | The first AWS deploy: five issues you only see on a real account, for example the WAF blocking 25 KB imports and AppSync encoding lists twice. Each became a small, tested fix. |
| What did you learn? | Deploy early, test as a brand-new user, keep the write path short, and always have a fallback for the demo. |
| What would you do with another month? | Automatic advancement for every tournament, basketball and more sports, a platform admin role, the pipeline running end to end, and a load test. |

## Tricky and what-if questions

| Question | How to answer |
| --- | --- |
| Did you build this yourselves or did AI write it? | Answer honestly and with ownership: say how you used tools (for example Claude Code to help write code, debug the deploy and draft docs), and that you designed it, reviewed every change, deployed it and can explain each part. Then offer to walk through any component. |
| Is the demo live or recorded? | Recorded on AWS to protect against network problems; the stack is live now if you want to try the link (QR code). |
| Show us it is really on AWS. | Open the AWS console: CloudFormation stacks, ECS services, a DynamoDB item, a Step Functions execution, the dashboard. |
| What if the official never approves? | The workflow waits up to its timeout, alerts the organizer, and the result stays pending and out of the standings. |
| What if the internet drops at the venue? | The scorekeeper's taps fail visibly and can be retried; once accepted, a command is safe in the queue. Offline scoring is a future idea. |
| Why not just use Firebase or a single server? | The module is about AWS cloud-native design; and a single server would need its own scaling, patching and failure handling that managed services give us. |
| Could another college use it tomorrow? | Yes: create an account, create a tournament, invite staff, share the link. Each tournament keeps its own data and look. |
| Isn't DynamoDB plus RDS overkill for a college tournament? | For one small event, yes, a single database would do. The design targets many tournaments on match days, where bursts of concurrent writes favour DynamoDB; we kept the trade-off explicit. |
| Why is the NAT gateway there if it costs the most? | ECS tasks in private subnets need outbound access to AWS APIs; interface endpoints cost more. It is the price of keeping services off the public internet. |
