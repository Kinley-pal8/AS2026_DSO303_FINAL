# MatchDay Live: speaker script

15 minutes, 15 slides, 4 speakers. About 11 minutes of talking plus a 4-minute demo video.
Speak at a normal pace (about 130 words a minute). The words below are a guide: say them in your own way, but keep the timing.

## Who says what

Swap the order if your team prefers; just keep each block with one person.

| Speaker | Slides | Topic | Time |
|---|---|---|---|
| Speaker 1 (suggested: Yonten Kinley Tenzin) | 1 to 5 | Problem, architecture, services, one goal's path | 4:00 |
| Speaker 2 (suggested: Sonam Tenzin) | 6 to 7 | Design decisions, requirements, demo | 5:00 |
| Speaker 3 (suggested: Kinley Palden) | 8 to 11 | Deployment, reliability and security, monitoring, code | 3:15 |
| Speaker 4 (suggested: Tandin Om) | 12 to 15 | Cost, what changed, thank you | 2:45 |

Before you start: the deck open in Present mode, the demo video ready in another tab, the live site and the AWS console open as backup.

---

## Speaker 1

### Slide 1. Title (0:20)

> Good morning. We are Yonten, Sonam, Kinley and Tandin, and this is MatchDay Live: a cloud-native platform for live scores, verified results and automatic standings, built on AWS for DSO303.

### Slide 2. The problem (0:50)

> Small tournaments, like the ones at our college, still run on paper and group chats. Fans who aren't at the ground can't follow a match live. One person types the score and nobody checks it. And someone works out the table by hand after every match.
>
> We started from our own CST Silver Jubilee app. It had good screens, but one database, no verification and only one tournament. So we kept the screens and rebuilt everything behind them on AWS.
>
> The result, in four numbers: all 11 functional requirements pass on AWS, the whole platform is 9 CDK stacks of code, 27 unit tests pass, and November's bill was about 17 dollars, within our 20-dollar budget and paid by credits.

### Slide 3. Architecture (1:00)

> This is the architecture. The key idea is in the title: one writer behind a queue, and events do the rest.
>
> Fans load a static app from CloudFront and S3. Staff sign in with Cognito. Every write goes through API Gateway.
>
> A score command goes onto an SQS FIFO queue. The Scoring Service, running on ECS Fargate, is the only service allowed to write live match state. It writes to DynamoDB and pushes the change through AppSync to every screen.
>
> When a match ends, an event goes to EventBridge, which starts a Step Functions workflow. Lambdas then update the standings and the bracket, and SNS sends emails.
>
> On the right, we loaded the same design into the course's Cloud Architecture Lab. It traced a score request end to end with no findings.

### Slide 4. AWS services (0:50)

> We used over 20 AWS services, and each one has a single job.
>
> At the edge, CloudFront, S3 and WAF. For identity and the API, Cognito, API Gateway and a Lambda authorizer that checks your role in each tournament. Two container services run on ECS Fargate, partly on cheaper Fargate Spot. SQS, EventBridge and SNS move messages and events. DynamoDB and RDS hold the data, and AppSync pushes live changes. Step Functions runs the verification workflow, and CloudWatch watches everything.
>
> Most of these are managed or pay-per-request, so there are no servers to patch and idle time costs almost nothing.

### Slide 5. One goal's path (1:00)

> Let's follow one goal. The scorekeeper taps Goal on a phone. API Gateway checks their role and immediately returns 202. The command goes onto the FIFO queue, in its match's own group, so goals in one match always stay in order.
>
> The Scoring Service applies it, but only if the match's version number hasn't changed. That's optimistic locking, so two updates can never overwrite each other. DynamoDB stores it, and AppSync pushes it to every screen within seconds.
>
> The bottom row is what happens after the official approves: EventBridge, Step Functions, the Lambdas for standings and bracket, and an email to the team's followers.
>
> I'll hand over to Sonam for the design decisions and the demo.

---

## Speaker 2

### Slide 6. Key design decisions (0:45)

> Five decisions shaped the build. First, API Gateway sends score commands straight to SQS, with no server in between, so nothing is lost if a service restarts. Second, one queue group per match: order within a match, parallel across matches. Third, one writer, with every write checked against a version. Fourth, a database per service: PostgreSQL for fixtures, DynamoDB for fast live data. And finally, ECS Fargate instead of EKS, for the same containers and autoscaling at about half the cost.

### Slide 7. Requirements and demo (0:15 + demo up to 4:00)

> All 11 functional requirements work on the deployed system. Rather than read the table, let us show you.

**Play the demo video.** If you narrate over it, point out:

1. The scorekeeper scores, and the fan's screen updates without refreshing (FR2, FR3).
2. The official approves; the group table and the knockout bracket update (FR4, FR6, FR7).
3. A disputed result changes nothing, and the follower's email arrives with team names (FR5, FR8).
4. A scorekeeper who tries something outside their role is refused (FR11).

> That's every requirement, live on AWS. Kinley will now show how it's deployed and kept running.

---

## Speaker 3

### Slide 8. Deployment (0:50)

> Everything you've seen is code. Nine AWS CDK stacks in TypeScript create every resource, and every resource is tagged with the project name. On the left are the stacks in CloudFormation. On the right is the ECS cluster with both services running.
>
> Before every deploy we run synth and diff. ECS uses rolling deploys with automatic rollback, because blue/green CodeDeploy isn't available on our free-plan account. And we destroyed the compute stacks between work sessions to save cost.

### Slide 9. Reliability and security (0:50)

> Two promises: no score is lost, and no score comes from the wrong person.
>
> For reliability: the queue buffers every command, writes only succeed if the version matches, a message that fails three times goes to a dead-letter queue with an alarm, and ECS replaces failed tasks across two Availability Zones. The screenshot shows our queue and its dead-letter queue, both empty.
>
> For security: staff sign in with Cognito, the authorizer checks the role in each tournament, and API Gateway sets the trusted fields like who and when, never the client. WAF protects both entry points, and the database sits in an isolated subnet with its password in Secrets Manager.

### Slide 10. Monitoring (0:45)

> One CloudWatch dashboard answers one question: is live scoring working? It shows queue depth, dead letters, commands applied and CPU for both services. Alarms email us on high latency, queue backlog, any dead letter, API errors, high CPU, a failed workflow or Lambda errors. All logs are structured JSON, tagged with the tournament and match.

### Slide 11. Code, tests and CI (0:50)

> The code is one TypeScript monorepo. All the match rules sit in a pure package with no AWS code, which makes them easy to test. There are 27 unit tests across the rules, the Scoring Service, the Lambdas and the web app.
>
> GitHub Actions runs on every push: build and test, lint, then CDK synth, all green. A full CodePipeline for delivery to ECS is written in code too. The documentation covers setup, the API, a runbook, the architecture and the final report.
>
> Tandin will finish with cost.

---

## Speaker 4

### Slide 12. Cost: what we spent (1:00)

> November's bill was about 17 dollars, within our 20-dollar budget, and credits paid all of it. That's the whole AWS account, which also ran a second class project, so MatchDay's share is lower.
>
> The biggest bars are the always-on parts: the NAT gateway, the database, the load balancer and Fargate. Together they're about three quarters of the bill. Everything serverless, like Lambda, SQS, AppSync and Step Functions, costs only a few cents at our traffic.

### Slide 13. Cost: how we kept it low (1:00)

> On the left is what the platform would cost if we never switched it off: about 120 dollars a month, mostly the NAT gateway, Fargate and the load balancer.
>
> But we only ran compute when we needed it, so the whole four-week build stayed under 20 dollars, instead of about 110 if we'd left it on. Other savings: ECS instead of EKS, which would add about 73 dollars a month for the control plane alone; Fargate Spot for extra tasks; one shared NAT gateway with free endpoints for S3 and DynamoDB; and budget alerts at 5, 10, 15 and 20 dollars.
>
> In production, capacity would follow the number of live tournaments: up on match days, down when nothing is being played.

### Slide 14. What changed, and what comes next (0:35)

> Compared with our proposal, the architecture stayed the same. We changed four things: ECS instead of EKS, rolling deploys instead of CodeDeploy, a free-plan account instead of Learner Lab, and football first.
>
> Next, we'd build basketball screens, since the rules are already done, plus automatic bracket slots and an admin role. And to be upfront about the gaps: we haven't run a load test yet, one latency metric needs fixing, and the database is single-AZ to save cost.

### Slide 15. Thank you (0:10)

> Thank you. We're happy to take your questions.

---

## If you run over time

- Shorten slide 6 to one sentence: "the full table is here; happy to go through it in questions".
- On slide 14, say only the four changes and skip next steps.
- Never cut the demo or the cost slides.

## Likely questions (one-line answers)

| Question | Answer |
|---|---|
| Why not Kubernetes? | Same containers and autoscaling on ECS for about half the cost; the EKS manifests are kept in `k8s/`. |
| What if the Scoring Service crashes mid-match? | Commands wait in the SQS queue; ECS starts a new task and it carries on. Nothing is lost. |
| How do you stop two updates clashing? | One writer, and every write is conditional on a version number (optimistic locking). |
| Can a scorekeeper approve their own result? | No, the Scoring Service rejects it. |
| How do screens update live? | AppSync subscriptions over WebSockets. |
| Why two databases? | PostgreSQL for related fixture data, DynamoDB for fast live writes: one database per service. |
| How much would production cost? | About USD 120 a month if always on; less with scaling down between match days. |
| What didn't you finish? | Load test, a latency metric, the CodePipeline run, Multi-AZ RDS, basketball screens. |

More answers: `docs/panel-qa.md`. How everything works: `docs/study-notes.md`.
