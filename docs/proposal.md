# MatchDay Live — DSO303 Final Project Proposal & Design

Oct 1, 2026 · revised Nov 28, 2026

| Proposal detail |  |
| --- | --- |
| Prepared by | \[Team member 1\], \[Team member 2\], \[Team member 3\], \[Team member 4\] |
| College | \[College name\] |
| Programme | BE in Software Engineering |
| Module | DSO303 Cloud Native Solution Design (12 credits) |
| Module tutor | Norbu Tshering Lepcha |
| Submitted | \[Submission date\] |

**Revision (28 Nov 2026).** The Scoring Service now runs on Amazon ECS Fargate instead of Amazon EKS. Same code and container image, same SQS queue in front of it, and the same 2–6 instance autoscaling, but with no cluster control plane or worker nodes to pay for and manage. This cuts the running cost by about half and removes the riskiest setup step before the demo. The Kubernetes manifests written for EKS (Deployment, HorizontalPodAutoscaler, PodDisruptionBudget) stay in the repository as the original design. The project was also deployed to an AWS free-plan account rather than Learner Lab, so each service has its own least-privilege IAM role. CodeDeploy is not available on the free plan, so both services use ECS rolling deployments with automatic rollback (the ECS deployment circuit breaker) instead of CodeDeploy blue/green. **Sport focus:** this version focuses on football, end to end from the scorekeeper's phone to the standings. Because each sport's rules are a configuration in the rules package, basketball and other sports such as volleyball or archery can be added in the future without changing the services; basketball's rules are already written and unit tested, and its screens are the next step.

**Added on 29 Nov 2026, beyond this proposal.** A public home page at the root address lists every tournament, each with its own link (`/?t=<id>`). Organizers create a tournament in the staff console (sport, dates, points per result), add teams in groups, add group and knockout matches (semi-finals, final), invite staff, and edit or remove their own tournaments. Fans follow a team by email from any match and receive result emails that name both teams. The web app gained a laptop layout, and every tournament except the CST one uses the MatchDay Live branding. All 11 functional requirements passed on AWS on 29 Nov; `docs/status.md` records the results. The rest of this proposal is the original design, with the changes above.

## Executive summary

MatchDay Live is a cloud-native AWS platform that lets any organizer run a sports tournament, starting with football and designed to add other sports such as basketball, with live scores, verified results and automatic standings, built by a group of 4 in 4 weeks for under USD 20.

**The problem.** Local tournaments, from college sports weeks to club cups, still track scores on whiteboards and in group chats. Fans away from the venue cannot follow matches, and results are often disputed.

**The solution.** Organizers create a tournament and invite their own scorekeepers and officials. Scorekeepers record events from a phone, and every viewer sees the score change within 2 seconds. A result counts only after an official approves it; the standings and knockout bracket then update automatically, and teams get alerts.

**How it is built.** A Fixtures Service runs on Amazon ECS Fargate, and a Scoring Service runs as a second autoscaling ECS Fargate service. Score events pass through an SQS queue, so none are lost during busy moments, and AppSync pushes them live to every screen. Step Functions runs the result approval workflow, and three Lambda functions update standings, advance brackets and send SNS alerts, while a fourth checks permissions on every API call. Data lives in RDS and DynamoDB.

**Delivery and operations.** The whole system is defined in AWS CDK and deployed through CodePipeline and CodeBuild, with ECS rolling deployments. CloudWatch, X-Ray and CloudTrail provide monitoring, and Cognito, IAM, KMS, Secrets Manager and WAF secure it.

**Scope and plan.** A working football MVP is due at the end of Week 2, basketball and the remaining integrations in Week 3, and security, monitoring and documentation in Week 4. Volleyball, ElastiCache, App Mesh and Fault Injection Service were left out to fit the time, with each cut explained in the report.

**Fit with DSO303.** The design covers all 10 learning outcomes, all 8 syllabus units and every item in the 35-mark final project rubric, mapped in the coverage matrix near the end of this document.

## Statement of need

Local sports tournaments need a simple, reliable way to publish live scores and agreed results, and no affordable tool built for them exists on campus or in local leagues.

**Current situation.** College sports weeks, school meets, dzongkhag leagues and club cups are run with whiteboards, paper score sheets and group chats. Points tables are tallied by hand at the end of each day.

**Who is affected.** Fans who are not at the venue cannot follow matches. Organizers spend hours collecting and re-checking results, and teams dispute standings because there is no single verified record.

**What is needed.** One shared platform where any organizer can set up a tournament in minutes, scorekeepers enter scores from a phone, officials confirm results, and everyone sees the same live standings.

**Why cloud-native.** Tournament traffic is bursty: heavy on match days and near zero in between. A cloud-native design on AWS scales up for a final and down to almost nothing afterwards, so many organizers can share one platform at very low cost.

## Project overview and objectives

MatchDay Live is a cloud-native platform on AWS that lets any organizer run a sports tournament: a college sports week, a school meet, a dzongkhag league or a club cup. Organizers set up the tournament, scorekeepers record live scores, and anyone can follow results and standings in real time. It is built to use every major concept in DSO303, from containers on ECS to Step Functions, CI/CD, observability and security.

**Who it is for.** Organizers of college, school, dzongkhag and club tournaments, their scorekeepers and officials, and the fans who follow them (see Statement of need).

**Objectives**

1. Let any organizer create a tournament in minutes, choosing its sports, teams and format, without help from developers.
2. Let scorekeepers record live match events (goals, baskets, fouls) from a phone, with results visible to everyone within 2 seconds.
3. Run each match through a verified lifecycle so that only confirmed results change the standings.
4. Support league and knockout formats, advancing knockout brackets automatically.
5. Notify teams and their followers before matches start and when results are final.
6. Keep each tournament's data separate, so organizers manage only their own tournaments.
7. Handle match-day traffic spikes without losing a single score update, and cost close to nothing when no tournament is running.

**Sports covered:** football in this version, end to end. The Scoring Service reads each sport's rules from a configuration, so other sports can be added in the future with a new configuration rather than new services. Basketball's rules (free throws, field goals, three-pointers, quarters, overtime) are already implemented and tested, and its screens are the next step; volleyball and archery follow the same path later. (Revised 28 Nov: the original plan built basketball in the 1-month version too.)

| Sport | Score events | Periods | Who wins the match |
| --- | --- | --- | --- |
| Football | Goal (1) | 2 halves | More goals; draw allowed in league, penalties in knockout |
| Basketball | Free throw (1), field goal (2), three-pointer (3) | 4 quarters | More points; overtime if tied |

**Users:** fans and the public (viewers, no login), team managers, scorekeepers, officials who verify results, and tournament organizers who run their own tournaments.

**First tournament for the demo:** the college's inter-department sports week, plus a second sample tournament (an 8-team knockout cup) to show the platform is not tied to one event.

## Requirements

The system has 11 functional requirements and 6 non-functional targets; together they drive every service choice below.

**Functional requirements**

| ID | Requirement | Main user | Priority |
| --- | --- | --- | --- |
| FR1 | Organizer creates a tournament: name, dates, sport, format (league or knockout), points rules, teams, venues and fixtures | Organizer | Core |
| FR2 | Scorekeeper starts a match and records live events (goal, basket, foul, substitution) under that sport's rules | Scorekeeper | Core |
| FR3 | Viewers see live scores update without refreshing | Fans, public | Core |
| FR4 | Scorekeeper ends a match; a second official verifies the result before it counts | Official | Core |
| FR5 | Disputed results go back for correction instead of updating the standings | Official, organizer | Core |
| FR6 | Confirmed results award points using that tournament's rules (e.g. 3 win, 1 draw, 0 loss) and update its standings | System | Core |
| FR7 | Knockout brackets advance the winner to the next round automatically | System | Stretch |
| FR8 | Teams and their followers receive alerts 15 minutes before a match and when a result is confirmed | Fans, team managers | Stretch |
| FR9 | Viewers browse tournaments, fixtures, past results, brackets and standings | Fans, public | Core |
| FR10 | Organizer views the full history of score events in a match | Organizer | Stretch |
| FR11 | Organizer invites their own scorekeepers and officials; their access is limited to that tournament | Organizer | Core |

The 8 core requirements must work by the end of Week 3 and carry the demo; the 3 stretch requirements are built only once the core is stable. Football scoring is core and basketball rules are stretch.

**Non-functional requirements**

| ID | Target |
| --- | --- |
| NFR1 Latency | Score update reaches viewers in under 2 seconds |
| NFR2 Scalability | Handles 2 tournaments running at once, 500 concurrent viewers and bursts of 50 score events per second |
| NFR3 Reliability | No score event is lost, even if a service restarts mid-match |
| NFR4 Availability | Services run across 2 Availability Zones |
| NFR5 Security | Only authenticated staff of that tournament can write to it; all data encrypted at rest and in transit |
| NFR6 Cost | Under USD 20 for the 4-week build, by destroying compute stacks between work sessions |

## AWS services selection

Each service below has a concrete job in MatchDay Live; none is included only to tick a box.

| Area | Service | Job in this project | Why this choice |
| --- | --- | --- | --- |
| Containers | Amazon ECS on Fargate | Runs the Fixtures Service | No servers to manage; fits a simple, steady CRUD service (PaaS model) |
| Containers | Amazon ECS Fargate (second service) | Runs the Scoring Service | Handles the bursty match-day load with service auto scaling (2–6 tasks); no cluster or nodes to manage. Replaces the planned EKS cluster (see Revision) |
| Containers | Amazon ECR | Stores Docker images for both services | Private registry integrated with ECS and CodeBuild |
| Serverless | AWS Lambda | Points calculator, bracket updater, notifier, API authorizer | Event-driven, short tasks; pays nothing when idle (FaaS model) |
| API | Amazon API Gateway (REST) | Public entry point for tournaments, fixtures, results | Throttling, authorizer, request validation |
| API | AWS AppSync (GraphQL) | Live score subscriptions to browsers | Built-in WebSocket subscriptions; no socket server to run |
| Discovery | AWS Cloud Map | Lets services find each other by name | Covers Unit IV service discovery with little setup |
| Workflow | AWS Step Functions | Match result verification | Visual state machine with retries, timeouts and a human approval step |
| Events | Amazon EventBridge | Routes match events to consumers | Decouples producers from consumers; scheduled rules for reminders |
| Messaging | Amazon SQS (FIFO + DLQ) | Buffers score events during bursts | Guarantees no event is lost (NFR3); keeps per-match order |
| Messaging | Amazon SNS | Team and follower alerts by email | Pub/sub topic per team |
| Database | Amazon RDS for PostgreSQL | Tournaments, teams, fixtures, memberships | Relational data with joins and constraints |
| Database | Amazon DynamoDB | Score events, match state, standings, brackets | Millisecond writes at burst; on-demand pricing |
| Storage | Amazon S3 + CloudFront | Hosts the web front end | Static hosting at edge locations |
| Identity | Amazon Cognito | Login for organizers, scorekeepers and officials | Managed sign-up and login; roles checked per tournament |
| CI/CD | CodeCommit/GitHub, CodeBuild, CodePipeline, ECS rolling deploys | Build, test and deploy both services | Required by Learning Outcome 5 |
| IaC | AWS CDK | Defines all infrastructure | Repeatable environments; CloudFormation underneath |
| Observability | CloudWatch, X-Ray, CloudTrail | Metrics, logs, traces, audit | Required by Learning Outcome 8 |
| Security | IAM, KMS, Secrets Manager, ACM, WAF | Access control and data protection | Required by Learning Outcome 9 |

**Source control:** AWS closed CodeCommit to new customers in 2024, so the project uses GitHub connected to CodePipeline through a CodeStar connection.

**Removed to fit 1 month:** ElastiCache (standings live in DynamoDB), App Mesh (end of support on 30 September 2026; Cloud Map covers discovery), AWS Fault Injection Service (a Scoring task is stopped with `aws ecs stop-task` instead), a separate Bracket Service (now a Lambda), and the Audit Writer (the `MatchEvents` table already keeps every event). Each cut is a deliberate trade-off to fit the 4-week build, and none removes a required learning outcome.

## Architecture design

The architecture is split into 3 zones: global and edge services, the regional application in us-east-1, and monitoring and delivery tools. Colours mark the service category, and the highlighted path carries every live score.

```mermaid
flowchart LR
  subgraph Edge["Global and edge"]
    WAF[AWS WAF] --> CF[CloudFront] --> S3[(S3 web app)]
    COG[Cognito]
  end
  subgraph Region["Regional application · us-east-1"]
    APIGW[API Gateway REST] -->|score events| SQS[[SQS FIFO + DLQ]]
    APIGW -->|VPC link v2| ALB[Internal ALB] --> FIX[Fixtures Service · ECS Fargate] --> RDS[(RDS PostgreSQL)]
    AUTH[Lambda authorizer] -.-> APIGW
    SQS --> SCO[Scoring Service · ECS Fargate 2–6 tasks]
    SCO --> DDB[(DynamoDB)]
    SCO -->|publishScore| APPSYNC[AppSync GraphQL]
    SCO -->|MatchEnded| EB[EventBridge]
    FIX -->|MatchScheduled| EB
    EB --> SFN[Step Functions]
    SFN --> PTS[Points Calculator λ] -->|updateStandings| APPSYNC
    SFN --> BRK[Bracket Updater λ] --> DDB
    EB --> NOT[Notifier λ] --> SNS[SNS alerts]
    APPSYNC --> DDB
  end
  subgraph Ops["Monitoring and delivery"]
    CW[CloudWatch] --- XR[X-Ray] --- CT[CloudTrail]
    PIPE[CodePipeline · CodeBuild · ECS deploy] --> ECR[ECR]
  end
  Users((Scorekeepers / fans)) --> WAF
  Users --> APIGW
  APPSYNC -->|live subscriptions| Users
  linkStyle 2,7,8,9,24,25 stroke:#d62728,stroke-width:3px
```

*Score path highlighted in red.*

The diagram shows three flows:

- **Live score path:** a scorekeeper's event goes through API Gateway into an SQS FIFO queue, so a burst never drops an update. The Scoring Service on ECS Fargate writes it to DynamoDB and pushes it through AppSync to every viewer.
- **After a match ends:** the Scoring Service publishes to EventBridge, which starts the Step Functions approval workflow. Once approved, Lambda functions update the standings through an AppSync mutation (so standings screens refresh live), update brackets in DynamoDB and send SNS alerts.
- **App and fixtures requests:** CloudFront serves the web app from S3. API Gateway reaches the private Fixtures Service through a VPC link v2 to an internal Application Load Balancer, which AWS supports for REST APIs without a Network Load Balancer, and AppSync reads standings directly from DynamoDB.

WAF protects both CloudFront and API Gateway. Every service sends logs, metrics and traces to CloudWatch and X-Ray, and CloudTrail records all AWS API calls. RDS runs in a single AZ during development to save cost and is switched to Multi-AZ for production. Free gateway endpoints for DynamoDB and S3 keep that traffic off the NAT gateway.

## Microservices and data design

The system splits into 2 container services, 3 event-handling Lambda functions and 1 Lambda authorizer, decomposed by business capability; each owns its own data (database-per-service).

| Service | Runs on | Owns | Responsibilities | Talks to |
| --- | --- | --- | --- | --- |
| Fixtures Service | ECS Fargate (2 tasks, 2 AZs) | RDS PostgreSQL | Tournaments, sport rules, teams, venues, schedule, staff memberships | API Gateway through VPC link v2 and internal ALB; publishes `MatchScheduled` to EventBridge |
| Scoring Service | ECS Fargate (2–6 tasks) | DynamoDB `MatchEvents`, `MatchState` | Reads score events from SQS, validates them, updates live match state | Queue worker with no inbound traffic; calls AppSync mutation `publishScore`; publishes `MatchEnded` to EventBridge |
| Points Calculator | Lambda | DynamoDB `Standings` (written through AppSync) | Awards points by the tournament's rules once a result is approved | Invoked by Step Functions; calls AppSync mutation `updateStandings`, whose resolver writes DynamoDB and triggers `onStandingsChanged` |
| Bracket Updater | Lambda | DynamoDB `Brackets` | Places the winner of a knockout match in the next round | Invoked by Step Functions |
| Notifier | Lambda | none | Sends match reminders and result alerts | EventBridge rules, SNS |
| API Authorizer | Lambda | none (reads `Membership`, result cached 5 minutes) | Checks the caller's role in that tournament on every write request | API Gateway |

Score history (FR10) and standings are read by AppSync resolvers directly from DynamoDB, so the Scoring Service needs no load balancer or inbound traffic.

**Why this split.** Fixtures change slowly and suit a relational model, so they run on simple Fargate tasks. Scoring is where the load is, so it gets its own service that scales on CPU, separate from Fixtures. Points, brackets and notifications are short reactions to a confirmed result, which is exactly what Lambda is for.

**Key data models**

- `Tournament` (RDS): tournament\_id, name, organizer\_id, start\_date, end\_date, format, status.
- `SportRules` (RDS): tournament\_id, sport, allowed score values, periods, overtime allowed, points\_win, points\_draw, points\_loss.
- `Membership` (RDS): tournament\_id, user\_id, role (organizer, scorekeeper, official).
- `Match` (RDS): match\_id, tournament\_id, sport, team\_a, team\_b, venue, start\_time, round, status.
- `MatchEvents` (DynamoDB): partition key `tournament_id#match_id`, sort key `timestamp#event_id`; attributes type, value, team, player, recorded\_by. Events are never overwritten, so this table is also the score history.
- `MatchState` (DynamoDB): partition key `tournament_id#match_id`; sport, current period, score per team, status, version (optimistic locking).
- `Standings` (DynamoDB): partition key `tournament_id#sport`, sort key `team_id`; played, won, drawn, lost, points.

**Multi-tenancy.** Every record carries `tournament_id`, and every write is checked against the `Membership` table, so a scorekeeper for one tournament cannot touch another. Tournaments share the same services and scale together, which keeps cost low.

**API surface (API Gateway REST)**

- `GET /tournaments`, `POST /tournaments` (organizer), `POST /tournaments/{id}/members` (invite staff)
- `GET /tournaments/{id}/fixtures`, `POST /tournaments/{id}/fixtures` (organizer)
- `POST /matches/{id}/start`, `POST /matches/{id}/events`, `POST /matches/{id}/end` (scorekeeper)
- `POST /matches/{id}/verify` with `approve` or `dispute` (official)
- `GET /tournaments/{id}/standings`, `GET /tournaments/{id}/brackets/{sport}`
- `POST /teams/{id}/follow` (fan subscribes to alerts)

**GraphQL (AppSync)**: subscription `onScoreUpdated(matchId)` and `onStandingsChanged`(tournamentId) for live screens.

## Workflows and event flows

One Step Functions state machine holds the key business rule: a result counts only after an official approves it.

```mermaid
stateDiagram-v2
  [*] --> MatchEnded
  MatchEnded --> AwaitOfficial: notify officials (task token)
  AwaitOfficial --> AlertOrganizer: no response in 30 min
  AlertOrganizer --> AwaitOfficial
  AwaitOfficial --> Decision
  Decision --> UpdateStandings: approve (league)
  Decision --> AdvanceBracket: approve (knockout)
  Decision --> BackToScorekeeper: dispute
  BackToScorekeeper --> MatchEnded: corrected and ended again
  UpdateStandings --> ResultConfirmed
  AdvanceBracket --> ResultConfirmed
  ResultConfirmed --> [*]: SNS result alert
```

The workflow pauses with a task token until an official approves or disputes the result. A dispute sends it back to the scorekeeper, and no response within 30 minutes alerts the tournament organizer. Every Lambda and service call in it has a retry policy (3 attempts, exponential backoff) and a catch that routes failures to an admin alert, which covers the circuit breaker and retry patterns in Unit IV.

**Event flows (EventBridge bus `matchday`)**

| Event | Published by | Consumed by | Effect |
| --- | --- | --- | --- |
| `MatchScheduled` | Fixtures Service | EventBridge Scheduler | Creates a reminder 15 minutes before start |
| `MatchStartingSoon` | Scheduler | Notifier Lambda → SNS | Teams and their followers get an alert (FR8) |
| `MatchEnded` | Scoring Service | Step Functions | Starts the verification workflow |
| `ResultConfirmed` | Step Functions | Notifier Lambda → SNS | Result alert sent (FR8) |

Live score updates do not pass through EventBridge. AppSync subscriptions fire only for changes made through AppSync, so the Scoring Service calls an AppSync mutation directly for every score, and the Points Calculator updates standings the same way.

**Queues.** `score-events.fifo` uses `match_id` as the message group, so events for one match stay in order while different matches process in parallel. After 3 failed attempts a message moves to a dead-letter queue and raises an alarm; nothing is silently dropped. EventBridge delivers to each consumer independently, which acts as a bulkhead: a slow Notifier cannot hold up scoring.

## CI/CD and Infrastructure as Code

Every push to `main` builds, tests and deploys the changed service automatically; nothing is deployed by hand after Week 3.

**Pipeline stages (one CodePipeline for both services)**

1. **Source:** GitHub through a CodeStar connection.
2. **Build (CodeBuild):** run unit tests, build both Docker images, scan them with ECR image scanning, push to ECR tagged with the commit ID.
3. **Deploy:**
   - Fixtures Service → ECS rolling update behind the ALB; new tasks must pass the `/health` check or ECS rolls back automatically (planned as CodeDeploy blue/green, which the free-plan account does not offer).
   - Scoring Service → ECS rolling update, with automatic rollback (deployment circuit breaker) if new tasks fail.
4. **Manual approval** (team lead) before production, shown in the demo.

Lambda functions and Step Functions are deployed with `cdk deploy` rather than their own pipelines, to save setup time.

**Repository layout**

```
matchday-live/
  infra/            # AWS CDK app (all stacks)
  services/
    fixtures/       # Dockerfile, tests
    scoring/        # Dockerfile, tests (Kubernetes manifests from the EKS design in k8s/)
  functions/
    points-calculator/
    bracket-updater/
    notifier/
  stepfunctions/    # state machine definition (ASL JSON)
  frontend/         # web app for S3 + CloudFront
  buildspec.yml
```

**Infrastructure as Code with AWS CDK.** All resources are defined in CDK stacks: `NetworkStack` (VPC, subnets, security groups), `DataStack` (RDS, DynamoDB), `ComputeStack` (ECS cluster with both services, internal ALB), `IntegrationStack` (EventBridge, SQS, SNS, Step Functions, AppSync), `PipelineStack` and `MonitoringStack`. CDK synthesises CloudFormation templates, so the report can show both. `cdk destroy` removes everything after demos to control cost. Terraform (syllabus 5.3.3) is mentioned in the report as an alternative but not used, to keep one IaC tool.

## Monitoring, logging and observability

A single CloudWatch dashboard, "Match Day Health", shows whether live scoring is working, and alarms alert the team before viewers notice.

**Metrics (CloudWatch)**

| Metric | Source | Alarm threshold |
| --- | --- | --- |
| Score update latency (event received → AppSync push) | Custom metric from Scoring Service | p95 above 2 s for 3 minutes |
| SQS queue depth (`score-events.fifo`) | SQS | Above 500 messages |
| Messages in dead-letter queue | SQS | Any message (above 0) |
| API Gateway 5XX errors | API Gateway | Above 1% of requests |
| Fixtures and Scoring task CPU | ECS service metrics | Above 75% for 5 minutes |
| Lambda errors and throttles | Lambda | Above 0 for 5 minutes |
| Step Functions failed executions | Step Functions | Above 0 |

**Logging.** All services write structured JSON logs to CloudWatch Logs (the awslogs driver on ECS, built-in for Lambda). Saved CloudWatch Logs Insights queries answer questions such as "all events for match 42" or "slowest API calls today". Logs older than 14 days move to S3; Amazon OpenSearch Service is described as an option for larger deployments but not deployed, to save cost.

**Tracing (X-Ray).** The X-Ray SDK (or AWS Distro for OpenTelemetry) instruments API Gateway, every service and Lambda, so one score event can be followed from the scorekeeper's phone to the viewer's screen.

**Health checks.** Fixtures tasks expose `/health` for the load balancer; Scoring tasks have a container health check on `/ready`, which only passes once DynamoDB is reachable, and ECS replaces any task that fails it.

**Alerting.** Every alarm sends an email through an SNS topic to the team. ECS service auto scaling adds Scoring tasks automatically, so the queue-depth alarm is the signal that it is not keeping up.

**Audit (CloudTrail).** CloudTrail records every AWS API call, such as who changed a security group or deleted a table. It complements the score history kept in the MatchEvents table.

## Security design

Security follows least privilege at every layer: only a tournament's own verified officials can change its results, and no service can touch data it does not own.

**Identity and access (IAM + Cognito)**

- One Cognito user pool for the platform. Viewers read public data without logging in.
- Roles are per tournament: the `Membership` table says who is organizer, scorekeeper or official for each tournament. A Lambda authorizer on API Gateway checks it on every write, so a scorekeeper cannot verify their own match or touch another organizer's tournament.
- Each ECS service and Lambda has its own IAM task or execution role. Example: the Scoring Service role can write only to the `MatchEvents` and `MatchState` tables.
- No IAM users with long-term keys for services. Team members use individual IAM users or IAM Identity Center with MFA; if the class uses AWS Organizations, an SCP can block expensive instance types.

**Network security (VPC)**

- One VPC across 2 Availability Zones: public subnets (NAT gateway only), private app subnets (internal ALB, ECS tasks) and private data subnets (RDS).
- Security groups: the RDS group allows port 5432 only from the Fixtures Service group; Scoring tasks accept no inbound traffic at all.
- Network ACLs add a subnet-level deny for unexpected ports; VPC Flow Logs go to CloudWatch Logs.
- VPC endpoints for DynamoDB, S3, SQS and ECR keep traffic off the internet and reduce NAT cost.
- AWS WAF on CloudFront and API Gateway with managed rules and a rate limit (e.g. 100 requests per 5 minutes per IP on write endpoints). AWS Shield Standard is included automatically.

**Data protection**

- Encryption at rest with AWS KMS for RDS, DynamoDB, S3, SQS and EBS.
- Encryption in transit: TLS everywhere, with certificates from AWS Certificate Manager on CloudFront and the load balancer.
- The RDS password lives in AWS Secrets Manager with automatic rotation; services read it at start-up, never from code or environment files.
- The S3 front-end bucket blocks public access and is served only through CloudFront Origin Access Control.

## Cost estimate and optimization

The trimmed stack costs roughly USD 0.14 per hour while running (USD 0.29 with EKS, before the revision), so about 60 hours of build and demo time over 4 weeks keeps the project under USD 20. The figures are approximate on-demand prices for us-east-1; the final report will include a matching AWS Pricing Calculator estimate.

| Component | Approx. cost per hour (USD) | Notes |
| --- | --- | --- |
| NAT gateway (1) | 0.045 | One shared gateway, not one per AZ |
| Application Load Balancer | 0.023 | Internal, for the Fixtures Service |
| ECS Fargate (4 small tasks: 2 Fixtures, 2 Scoring) | 0.02–0.05 | 0.25 vCPU / 0.5 GB each; mostly Fargate Spot |
| AWS WAF (2 web ACLs) | 0.02 | API Gateway and CloudFront |
| RDS (db.t3.micro or t4g.micro) | 0.02 or Free Tier |  |
| Lambda, API Gateway, AppSync, SQS, SNS, EventBridge, DynamoDB on-demand, Step Functions | Close to 0 | Pay per request; demo traffic stays inside free allowances |
| **Total while running** | **about 0.14** | EKS would have added about 0.15 (control plane and 2 nodes) |

**Optimization strategies (Learning Outcome 10)**

- `cdk destroy` the compute stacks after each session; keep only S3, DynamoDB and the pipeline, which cost almost nothing idle.
- Use Fargate Spot for both ECS services in non-production, with one on-demand task each as a base.
- Run the Scoring Service on Fargate instead of EKS: no control plane or idle nodes to pay for.
- Use free gateway endpoints for S3 and DynamoDB to reduce NAT gateway data charges.
- Set an AWS Budgets alert (`matchday-limit`, USD 20 a month, measured before credits) that emails the team at USD 5, 10, 15 and 20 and when the forecast passes USD 20, and tag every resource with `project=matchday` so Cost Explorer can break costs down per service.
- Production story for the report: in a real deployment, capacity follows the number of live tournaments: it scales up on busy match days and to near zero when no tournament is running, which is the core cost argument for cloud-native design. Many organizers sharing one platform also costs far less than each running their own servers.

**Account constraints.** The build was planned for an AWS Academy Learner Lab account; it was deployed to an AWS free-plan account paid from promotional credits, with a USD 20 budget alert. Its limits are covered in the risks table under Feasibility.

## Budget and resources

The project needs about 170 hours of team time, free tools, and under USD 20 of AWS usage.

**People**

| Resource | Amount | Notes |
| --- | --- | --- |
| Team members | 4 | Roles in the work plan section |
| Time per member | 10–12 hours a week for 4 weeks | About 40–48 hours each, 160–190 hours in total |
| Module tutor | Weekly check-in | Feedback on scope and account limits |

**Tools and services**

| Item | Used for | Cost |
| --- | --- | --- |
| AWS account (free plan, paid from promotional credits; Learner Lab was the original plan) | All cloud resources | Under USD 20 (see cost estimate) |
| GitHub | Source control, project board, CodePipeline source | Free |
| AWS CLI, AWS CDK, Docker | Building and deploying | Free |
| VS Code | Development | Free |
| draw.io with AWS Architecture Icons | Architecture diagrams | Free |
| k6 or Artillery | Load testing the score path | Free |

No paid software or hardware is required; team members use their own laptops and phones for development and the demo.

## Feasibility on AWS

The trimmed project is feasible for a group of 4 in 4 weeks because every component is a managed AWS service, each one is practised in a lab first, and nothing beyond the marking scheme is built.

- **Technical:** each service maps to a practical already in the module (VPC/EC2 in Practical 1, ECS Fargate in 2, EKS in 3, Lambda in 4, CodePipeline in 5, CloudWatch/X-Ray in 6, auto-scaling in 7, IAM/security groups in 8). The project reuses that work instead of starting from zero.
- **Scope control:** a minimum viable version (fixtures, live football scoring, standings) works end to end by the end of Week 2. Basketball rules are added in Week 3 on top of a working system, so a late problem cuts features, not the demo.
- **Effort:** about 10–12 hours per person per week, more than the module's 4 independent-study hours, so the team schedules extra sessions in Weeks 1 and 2.
- **Cost:** under USD 20 in total if the stack is destroyed between sessions.
- **Data:** 2 sample tournaments (a college sports week with 8 departments, and an 8-team knockout cup), about 30 matches, loaded by a seed script.

**Risks and fallbacks**

| Risk | Likelihood | Fallback |
| --- | --- | --- |
| EKS not allowed or too costly for the account | Medium | **Happened:** the Scoring Service moved to ECS Fargate; the Kubernetes manifests stay in the repository as the EKS design |
| Learner Lab blocks creating IAM roles | High | Use the provided `LabRole` for ECS tasks and Lambda; document per-service least-privilege roles as the production design. (Avoided: a free-plan account was used instead) |
| VPC link v2 not yet supported in the CDK version used | Low | Create it with the AWS CLI or console and record the steps |
| CodeCommit not available | High | GitHub with a CodeStar connection |
| Costs overrun | Low | Budgets alert at USD 5; destroy stacks after every session |
| A team member falls behind | Medium | Each area has a named owner and a backup reviewer |

## Work plan and team roles

The build fits in 4 weeks, with a working MVP fixed at the end of Week 2; presentations follow in the module's Weeks 14 and 15.

| Week | Focus | Milestone |
| --- | --- | --- |
| 1 | Foundation: VPC, CDK stacks, ECS cluster, RDS, DynamoDB, Cognito | Base infrastructure deployed |
| 2 | Football MVP: fixtures, live football scoring, standings, end to end | **Working MVP (hard checkpoint)** |
| - - - | *Everything below adds to a working system* | |
| 3 | Basketball rules, Step Functions approval, brackets, SNS alerts, pipeline | All core and stretch integrations |
| 4 | Security hardening, monitoring and alarms, load test, documentation | Demo-ready system and report |

Everything after the dashed line adds to a system that already works, so a late problem cuts features, not the demo.

**Team roles (group of 4)**

| Member | Owns | Backup reviewer for |
| --- | --- | --- |
| Member 1: Platform lead | VPC, CDK stacks, ECS cluster, IAM, KMS, WAF, cost report | Member 4 |
| Member 2: Fixtures and front end | Fixtures Service on ECS, RDS, API Gateway, Cognito, Lambda authorizer, web app on S3 + CloudFront | Member 3 |
| Member 3: Live scoring | Scoring Service on ECS Fargate with football and basketball rules, SQS, DynamoDB, AppSync | Member 2 |
| Member 4: Workflows and DevOps | Step Functions, EventBridge, event-handling Lambdas, SNS, CodePipeline, CloudWatch, X-Ray | Member 1 |

Everyone writes the documentation for their own services; Member 1 assembles the final report.

## Monitoring and evaluation

Progress is tracked weekly against the work plan, and the finished system is judged against measurable targets taken from the requirements.

**Tracking progress**

- A GitHub Projects board holds one card per requirement and task, with an owner and a due week.
- The team meets twice a week for a short stand-up and once a week reviews the board against the timeline.
- The end of Week 2 is a hard checkpoint: live football scoring must work end to end, or stretch work is dropped.
- A short weekly update is shared with the module tutor.

**Success measures**

| Measure | Target | How it is checked |
| --- | --- | --- |
| Score latency | Under 2 seconds from phone to every screen | CloudWatch custom metric, p95 |
| Reliability | No lost score events | Load test of 500 events with a Scoring task stopped; dead-letter queue stays empty |
| Scalability | 500 concurrent viewers, 50 events per second | k6 load test with ECS service auto scaling observed |
| Functional coverage | All 8 core requirements working | Demo checklist against FR1–FR11 |
| Delivery | Every commit deployed by the pipeline | CodePipeline run history |
| Cost | Under USD 20 for the build | AWS Budgets and Cost Explorer by `project=matchday` tag |

## Requirements coverage matrix

MatchDay Live covers all 10 DSO303 learning outcomes and all 8 syllabus units; the tables below show exactly where, so examiners can check each one.

**Learning outcomes**

| LO | Outcome (short) | Where it is met |
| --- | --- | --- |
| 1 | Cloud-native principles, IaaS/PaaS/FaaS trade-offs | EC2 nodes (IaaS, the EKS option) vs Fargate (PaaS) vs Lambda (FaaS) compared in the report, including why Scoring moved to Fargate |
| 2 | Containers on ECS and EKS | Both services on ECS Fargate, Scoring with auto scaling 2–6 tasks; EKS manifests (Deployment, HPA, PDB) written but not deployed |
| 3 | Serverless with Lambda | Points Calculator, Bracket Updater, Notifier, Lambda authorizer |
| 4 | Microservices with API Gateway, AppSync, App Mesh | REST via API Gateway, live GraphQL via AppSync, discovery via Cloud Map (App Mesh retired; explained in report) |
| 5 | CI/CD with Code\* tools | CodePipeline with CodeBuild and ECS rolling deploys with automatic rollback |
| 6 | Integrate S3, RDS, DynamoDB, SQS, SNS | All five used, plus EventBridge |
| 7 | Resilience and scalability patterns | SQS buffering + DLQ, Step Functions retries/timeouts, ECS auto scaling, multi-AZ, task-failure test |
| 8 | Monitoring with CloudWatch, X-Ray, CloudTrail | Match Day Health dashboard, alarms, traces, CloudTrail |
| 9 | Security: IAM, network, data protection | Cognito, per-service IAM roles, private subnets, WAF, KMS, Secrets Manager, ACM |
| 10 | Cost analysis and optimization | Pricing Calculator estimate, Budgets, tags, destroy-between-sessions |

**Syllabus units**

| Unit | Topic | Used in |
| --- | --- | --- |
| I | Cloud-native architecture, Regions/AZs, CloudFront | Multi-AZ VPC; front end on S3 + CloudFront |
| II | Docker and ECS | Images in ECR; ECS task definitions, Fargate, ALB, service auto-scaling, rolling deploys with circuit-breaker rollback |
| III | Kubernetes on EKS | Manifests written (Deployment, HPA, PodDisruptionBudget); deployment moved to ECS Fargate for cost and reliability (see Revision) |
| IV | Microservices | Decomposition by capability, API Gateway, AppSync, Cloud Map, Step Functions retries, SQS/SNS bulkheads |
| V | CI/CD and IaC | CodePipeline, CodeBuild, ECS deploy actions, ECR; AWS CDK (CloudFormation) |
| VI | Services integration | S3, RDS, DynamoDB, SQS, SNS, EventBridge |
| VII | Observability | CloudWatch metrics, Logs Insights, dashboards, alarms, X-Ray, health and readiness probes |
| VIII | Security | IAM roles/policies, security groups, NACLs, Flow Logs, WAF, Shield, KMS, ACM, Secrets Manager |

**Final project marking checklist (35 marks)**

| Rubric item | Marks | Evidence to submit |
| --- | --- | --- |
| Objectives and service selection | 1 | Overview and services sections |
| Feasibility on AWS | 1 | Feasibility section with risks |
| Expected architecture and outcomes | 2 | Architecture diagram and outcomes section |
| Implementation work plan | 1 | Work plan section |
| Architecture design | 2 | Final diagram matching what is deployed |
| Code quality and AWS SDK usage | 2 | Clean repo, tests, SDK calls (boto3 or AWS SDK for JavaScript v3) |
| Functional requirements | 10 | Demo of FR1–FR11 working |
| AWS service integration | 4 | Event flow working end to end across services |
| Deployment and configuration | 2 | Pipeline run and CDK stacks |
| Clarity and coherence | 2 | Report reads top-down |
| Technical documentation | 4 | Setup guide, API reference, runbook |
| Architecture diagrams | 2 | System, event flow and network diagrams |
| Presentation | 2 | Live demo script |

## Expected outcomes and demo plan

By the end of Week 4 the group delivers a working, deployed system, a pipeline that redeploys it on every commit, and a 14-minute live demo that proves each requirement.

**Deliverables**

- Live web app on CloudFront: tournament list, public scoreboard, fixtures, brackets and standings; organizer, scorekeeper and official screens.
- Source repository with all services, CDK stacks, pipelines and tests.
- Technical report: architecture, service justification, setup guide, API reference, cost analysis, and a runbook (what to do when an alarm fires).
- Diagrams: system architecture, event flow, Step Functions state machine, VPC network layout.

**Demo script (about 14 minutes)**

1. **Hook (1 min):** show a QR code; the examiners and class open the live scoreboard on their phones.
2. **Architecture (2 min):** walk the architecture diagram once, top to bottom.
3. **Any tournament (1 min):** an organizer creates a third, brand-new 4-team cup on the spot and invites a scorekeeper, live (FR1, FR11).
4. **Live scoring (3 min):** a teammate records football goals from a phone; scores change on the projector and every phone within 2 seconds (FR2, FR3).
5. **Verification (2 min):** end the match, show the Step Functions execution waiting; the official approves and the standings update (FR4, FR6). Dispute one result to show it is blocked (FR5).
6. **Bracket (1 min):** confirm a semi-final; the winner appears in the final (FR7).
7. **Resilience (2 min):** run a load script sending 500 events while a teammate stops a Scoring task (`aws ecs stop-task`); ECS starts a replacement. Show SQS depth rise and fall and no lost events (NFR2, NFR3).
8. **Observability and pipeline (2 min):** open the Match Day Health dashboard, one X-Ray trace, and a recent CodePipeline run.

**Contingency.** A recorded walkthrough of steps 3–7 is kept as a fallback in case the network fails during the presentation.

## Conclusion

MatchDay Live turns hand-run local tournaments into live, verified, shareable events, and it does so with a design that exercises every major part of DSO303: containers on ECS Fargate, serverless functions, event-driven integration, CI/CD, observability, security and cost control. The scope is sized for 4 weeks, with a working core by the end of Week 2 and clear fallbacks for each known risk.

We request approval of this proposal so the team can begin the foundation work in Week 1.
