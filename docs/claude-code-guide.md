# Guide: finishing MatchDay Live with Claude Code

This guide takes the project from "code written" to "deployed and demo-ready" over 4 weeks.
Each step has a prompt you can paste into Claude Code, and a check you do yourself before moving on.

Claude Code reads `CLAUDE.md` in the repo root automatically. It already knows the commands, the
architecture rules and what it must never do (touch the CST live site, deploy without asking,
commit secrets). You don't need to repeat those in your prompts.

---

## Fast track: final presentation on 30 Nov

The 4-week plan below doesn't fit before the presentation. Follow this instead; use the weekly
sections only for the prompts it points to. Goal: a demo that works on AWS by the evening of 29 Nov,
with local mode as the backup.

### Tonight (28 Nov), until about midnight

**1. Check the AWS account (15 min).** It decides the rest of the plan.

```
Using only read-only AWS CLI commands, check: can this account create IAM roles, is EKS
available in us-east-1, and is this an AWS Academy Learner Lab account? Answer in a short table.
```

- Normal account: go to step 2.
- Learner Lab (no IAM roles): paste the "useLabRole" prompt from section 1.1 below. This is the
  biggest risk, so do it tonight.
- EKS blocked: paste the "EKS isn't allowed" prompt from section 1.1.

**2. Local demo (30 min).** `npm install`, then `npm run web:dev` (or `npm run build -w packages/rules && npm run dev:lan -w web`
to use phones on the same Wi-Fi). Open `/console` on one phone and `/` on another. Score a goal, end
the match, approve it. Rehearse once: this is the safety net.

**3. Push to GitHub (10 min).** Use the "Push to GitHub" prompt in Week 0.

**4. Deploy the base stacks (1 hour).** Section 1.2. They take about 30 minutes and show account
problems early. Fix anything that fails before you sleep.

### 29 Nov

**8 AM to noon**
- Build and push the Docker images (section 1.3). Docker Desktop must be running.
- Deploy Compute, Api, Frontend and Monitoring (section 1.4). The Scoring Service now runs on ECS Fargate and starts with Compute.

**Noon to 5 PM**
- Smoke test (section 1.5). Fix failures one prompt at a time ("When a deploy fails" prompt).
- **5 PM cutoff: stop changing code.** Whatever works on AWS by then is what you present.

**Evening**
- Record the full demo on AWS: score on a phone → live update → end → official approves → standings
  change. This is the backup if the network fails.
- Screenshots: Step Functions execution, CloudWatch dashboard, DynamoDB items, ECS services
  (`aws ecs describe-services --cluster matchday --services fixtures scoring`), the CDK stacks in CloudFormation.
- Slides and rehearsal with all 4 members; each presents the part they own.
- **Destroy compute before sleeping:** `npm run destroy:compute -w infra`.

### 30 Nov (presentation day)

- Redeploy compute in the morning (about 25 minutes) (the Scoring Service starts with it).
- Run the smoke test once. If anything fails, present from the recording and screenshots.
- Destroy compute after the presentation.

### Where the 35 marks come from (and what to show)

Proposal (5): already submitted. The rest is what the 30 Nov presentation and documents are marked on.

| Marks | Item | What earns it | Status |
| --- | --- | --- | --- |
| 10 | Functional requirements | Live demo of FR1–FR11 (table below) | Code done; needs the AWS deploy |
| 4 | AWS service integration | One score travelling API Gateway → SQS → ECS Scoring Service → DynamoDB → AppSync → phones, then EventBridge → Step Functions → Lambda → SNS | Needs the AWS deploy |
| 2 | Architecture design | Diagram matching what is deployed (`docs/architecture.md`, `docs/proposal.md`) | Done |
| 2 | Code quality and AWS SDK | Tests (`npm test`), clean repo, AWS SDK for JavaScript v3 in services and Lambdas | Done |
| 2 | Deployment and configuration | CDK stacks in CloudFormation, CDK code; pipeline code even if not run | Needs the AWS deploy |
| 4 | Technical documentation | `README.md`, `docs/setup.md`, `docs/api.md`, `docs/runbook.md` | Done; submit them |
| 2 | Architecture diagrams | System, event flow, state machine, network layout (`docs/architecture.md`) | Done (Mermaid); export as images for the report |
| 2 | Clarity and coherence | Report reads top-down: proposal → what was built → results | Write tomorrow evening |
| 2 | Presentation | Rehearsed demo, each member presents their part | Tomorrow evening |

**Functional requirements: how to demo each one** (the 10-mark item, so rehearse this list)

| FR | Demo | How |
| --- | --- | --- |
| FR1 create tournament | Import a tournament live | `POST /tournaments` or `/tournaments/import` (curl from a prepared script) |
| FR2 scorekeeper records events | Score from a phone | `/console` |
| FR3 live without refreshing | Fans' phones update within 2 s | `/` on the examiners' phones (QR code) |
| FR4 official verifies | Approve on a second account | `/console` as official; show the Step Functions execution waiting, then succeeding |
| FR5 disputes blocked | Dispute a result; standings don't change | `/console` → Dispute; `/groups` unchanged |
| FR6 points and standings | Approved result appears in the table | `/groups` |
| FR7 bracket advances | Confirm the last group match or a knockout tie; team appears in the next round | `/knockouts` (needs a prepared nearly-finished group) |
| FR8 alerts | Result email arrives | Follow a team beforehand (`POST .../follow`, confirm the email) |
| FR9 browse | Matches, groups, knockouts tabs | Public site |
| FR10 event history | Every event of the match | AppSync console: `matchEvents` query |
| FR11 invite staff, limited to that tournament | Invite a scorekeeper; show they get 403 on another tournament | `POST /tournaments/{tid}/members`, then a refused curl |

Ask Claude Code on 29 Nov morning, once the deploy works:

```
Write scripts/demo.sh for the presentation: it creates a demo tournament, invites a scorekeeper and
an official, follows a team with an email, and has a command that shows a 403 when the scorekeeper
writes to another tournament. Also prepare a group where every match but one is confirmed, so
confirming the last one moves the winners into the knockouts (FR7). Read docs/api.md for the routes.
```

### Skip, and present as next steps

The CI/CD pipeline (show `pipeline/` and `infra/lib/pipeline-stack.ts` instead), the load test,
basketball screens, organizer screens and the pod-deletion demo. Say plainly they are designed and
coded but not demonstrated.

### Who does what

| When | Member 1 | Member 2 | Members 3 and 4 |
| --- | --- | --- | --- |
| Tonight | Account check, deploy with Claude Code | Local demo on phones, rehearse | Slides from `docs/proposal.md` |
| 29 Nov | Fix the deploy with Claude Code | Test on phones, record the demo | Finish slides, report diagrams, screenshots |

### What to show if the deploy doesn't fully work

- The live demo in local mode (same rules code as the Scoring Service).
- The architecture: `docs/proposal.md` diagrams, the CDK code and `cdk synth` output for all stacks.
- Whatever did deploy, in the AWS console.
- The tests: `npm test` (26 passing).

Tell the examiners plainly what runs on AWS and what is shown locally.

---

## Before you start

**1. Install and open the project**

```bash
npm install -g @anthropic-ai/claude-code
unzip matchday-live.zip -d matchday-live
cd matchday-live
git init && git add -A && git commit -m "Initial import"   # skip if you cloned from GitHub
claude
```

**2. Configure AWS on your laptop** (not inside Claude Code):

```bash
aws configure          # or the Learner Lab credentials
aws sts get-caller-identity
```

**3. Habits that save you**

- Start big tasks in **plan mode** (Shift+Tab until it says plan mode). Read the plan before letting it write code.
- After each task, read the diff (`git diff`) and run `npm test` yourself before committing.
- One task per conversation. Use `/clear` between tasks so old context doesn't confuse it.
- If it wants to run `cdk deploy` or `cdk destroy`, it will ask. Read `cdk diff` first.
- Never paste AWS secret keys or passwords into the chat.
- **Destroy compute after every AWS session** (`npm run destroy:compute -w infra`). EKS costs money every hour it exists.

---

## Week 0: first look (30 minutes)

**Prompt:**

```
Read README.md, CLAUDE.md, docs/architecture.md and docs/status.md. Then run npm install,
npm run build and npm test, and start the web app with npm run web:dev. Tell me in a short list
what works, what fails, and anything in docs/status.md you think is wrong.
```

**Check:** tests pass (26), the site opens at http://localhost:3000, and `/console` can score a
match that appears live on `/` in another tab.

**Push to GitHub** (one member does this):

```
Create a GitHub remote for this repo at <owner>/matchday-live using the gh CLI, push main,
and add the other three members as collaborators: <github usernames>.
```

---

## Week 1: account checks and first deploy

### 1.1 Check the AWS account

Do this with the tutor first (docs/setup.md step 0). Then:

```
Using only read-only AWS CLI commands, check what this account allows: can we create IAM roles,
is EKS available in us-east-1, do CodeStar/CodeConnections exist, and what is the current month's
cost so far? Don't create anything. Summarise in a table.
```

**If IAM roles are blocked (Learner Lab):**

```
This account can't create IAM roles; we must use the existing role arn:aws:iam::<account>:role/LabRole.
Plan a "useLabRole" CDK context flag: when set, every construct that would create a role gets
LabRole instead (Lambdas, ECS task and execution roles, EKS cluster and nodes, Step Functions,
API Gateway integrations, CodeBuild, Scheduler). Show me the plan first. After I approve, implement
it, make sure cdk synth passes with and without the flag, and update docs/setup.md.
```

**If EKS is blocked:**

```
EKS isn't allowed in our account. Plan moving the Scoring Service to a second ECS Fargate service
(same image, no load balancer, scaling on SQS queue depth), keeping the k8s manifests for a local
Minikube demo. Show the plan first.
```

### 1.2 Configure and deploy the base stacks

Edit `infra/cdk.json` yourself: `alertEmail`, `githubOwner`, `githubRepo`. Then:

```
I want to deploy the base stacks: MatchDay-Network, MatchDay-Data, MatchDay-Auth, MatchDay-Registry,
MatchDay-Integration. Run cdk bootstrap if needed, show me cdk diff for these stacks and the
estimated hourly cost, then wait for my go-ahead before deploying.
```

**When a deploy fails** (it will, at least once):

```
The deploy of <stack> failed. Read the CloudFormation events for that stack (aws cloudformation
describe-stack-events), find the first failure, explain the cause in two sentences, fix it in the
CDK code, run cdk synth and npm test, and show me the diff. Don't redeploy until I say so.
```

### 1.3 Build and push the images

Docker must be running on your laptop.

```
Build both Docker images (services/fixtures and services/scoring) from the repo root and fix any
build errors. Then log in to ECR and push them as :latest to the repositories from MatchDay-Registry,
following docs/setup.md step 4.
```

### 1.4 Deploy compute and the API

```
Build the web app (npm run web:build), then show me cdk diff for MatchDay-Compute, MatchDay-Api,
MatchDay-Frontend and MatchDay-Monitoring. After I approve, deploy them. EKS takes about 15 minutes.
Then deploy the Scoring Service to EKS by hand as in docs/setup.md and confirm the pods are Ready.
```

**Check:** open the `SiteUrl` output. The page loads (empty until a tournament is imported).

### 1.5 Smoke test the whole path

```
Do an end-to-end smoke test on AWS and report each step as pass or fail:
1. GET /time and GET /tournaments on the API.
2. Create a Cognito user for me (email <your email>), confirm it with the admin CLI, get an id token.
3. Import data/cst-2026.json with that token.
4. Check MatchState in DynamoDB has 68 items (the Scoring Service created them from MatchScheduled).
5. Make me scorekeeper and a second test user official.
6. Start match 52, record a goal, check the score in DynamoDB and through the AppSync liveState query.
7. End the match, check the Step Functions execution is waiting, verify as the official, check the
   standings table.
For any failure, find the cause in the logs and propose a fix, but don't change infrastructure
without asking.
```

Fix what fails, one prompt per failure. Then **destroy compute**:

```
Run npm run destroy:compute -w infra and confirm only MatchDay-Api and MatchDay-Compute are removed.
```

---

## Week 2: working football MVP (hard checkpoint)

By the end of this week, live football scoring must work end to end on AWS. If it doesn't, drop the
stretch work.

### 2.1 Pipeline

Create the GitHub connection in the console (Developer Tools → Connections), put its ARN in
`infra/cdk.json` as `codestarConnectionArn`, then:

```
Deploy MatchDay-Pipeline (show cdk diff first). Push a small commit and follow the pipeline run.
If a stage fails, read the CodeBuild or CodeDeploy logs and fix the cause. I want to see one full
green run including the manual approval and the blue/green deploy.
```

### 2.2 Organizer screens

```
Add organizer screens to the staff console (web/src/app/console), styled like the existing screens:
1. Create a tournament (name, dates, format, sport, points rules) → POST /tournaments.
2. Add teams and fixtures → POST /tournaments/{tid}/teams and /fixtures.
3. Invite staff by email with a role → POST /tournaments/{tid}/members.
Use the existing data layer (web/src/lib/live/source.ts) and Cognito session. In local mode, show a
note that these need AWS. Add tests for any new pure logic and keep lint clean.
```

### 2.3 Undo last event

```
Scorekeepers need to undo a mistaken event. Design an "undo" command: the rules package marks an
event as cancelled and reverses its score effect, the Scoring Service applies it with the same
version check, AppSync publishes it as a match_event delete, and the console gets an "Undo last"
button. Plan first, then implement with tests in packages/rules and services/scoring, then update
docs/api.md.
```

### 2.4 Tracing

```
Add AWS X-Ray tracing to the Fixtures Service and the Scoring Service (AWS SDK v3 clients and the
Express routes), using the daemon sidecar on ECS and the CloudWatch Observability add-on on EKS that
are already in the CDK code. I want one score event traceable from API Gateway to the AppSync call.
```

**Check (Week 2 checkpoint):** on AWS, a teammate scores a match from a phone and the score changes
on another phone within 2 seconds.

---

## Week 3: basketball, alerts, load testing

### 3.1 Basketball screens

```
The rules and Scoring Service already support basketball (4 quarters, 1/2/3-point events, overtime).
The screens assume football (halves, cards). Plan how the live card, match sheet and staff console
should show a basketball match (quarters, the period clock, +1/+2/+3 buttons), reusing components
where possible. Show me the plan, then implement it for a basketball tournament created with the
organizer screens.
```

### 3.2 Follow a team

```
Add a "Get alerts for this team" form on the match sheet and team views: email → POST
/tournaments/{tid}/teams/{teamId}/follow. Explain to the user that SNS sends a confirmation email.
```

Then check you get the 15-minute reminder and the result email for a test match.

### 3.3 Second demo tournament

```
Create data/club-cup-2026.json: an 8-team basketball knockout cup (quarter-finals, semi-finals,
third place, final) in the same format as data/cst-2026.json, with the knockout sources wired.
Import it on AWS and play the quarter-finals through to check that winners move into the semi-finals.
```

### 3.4 Load test

```
Write a k6 load test in loadtest/ that: opens 500 AppSync subscriptions for one tournament, and
sends 50 score events per second for 60 seconds through the API. Measure the time from POST to the
subscription message (p50 and p95). Add a README with how to run it. Don't run it against AWS until
I say so.
```

---

## Week 4: resilience, monitoring, report, demo

### 4.1 Resilience demo

```
Prepare the resilience demo from the proposal: while the k6 script sends 500 events, delete one
Scoring pod with kubectl. Write a script that runs the load test, deletes a pod after 20 seconds,
and afterwards checks that the dead-letter queue is empty and the number of events in DynamoDB
matches what was sent. Run it with me watching the dashboard.
```

### 4.2 Dashboard and alarms

```
Open the Match-Day-Health dashboard data with the CloudWatch CLI after the load test. Check that every
widget shows data and every alarm has a sensible state. Fix any metric names or dimensions that
don't match what the services actually emit.
```

### 4.3 Report material

```
For the final report, produce in docs/report/:
1. Four diagrams as draw.io files using AWS Architecture Icons: system architecture, event flow,
   Step Functions state machine, VPC network layout. They must match what is deployed.
2. A cost section: actual spend from Cost Explorer (tag project=matchday) and an AWS Pricing
   Calculator-style estimate for a production month.
3. A table mapping each of the 10 learning outcomes and 8 syllabus units to the exact files and
   AWS resources that cover them.
Keep the wording plain and specific.
```

### 4.4 Demo script check

```
Walk through the 14-minute demo script in our proposal (QR code, architecture, new tournament,
live scoring, verification, bracket, resilience, observability and pipeline) against the deployed
system. For each step, list what I click or run and what the examiners should see. Flag anything
that doesn't work yet.
```

Record the fallback video (steps 3–7) once everything works.

---

## When something goes wrong

| Situation | Prompt |
|---|---|
| Tests fail after a change | `npm test fails. Find the cause, fix it, and tell me whether the test or the code was wrong.` |
| Score doesn't update on screens | `Scores aren't reaching screens. Check, in order: the SQS queue depth, the scoring pod logs, the AppSync publishChange errors, and the browser's WebSocket. Report what you find at each step.` |
| Costs look high | `Show this month's AWS costs by service for tag project=matchday and list anything still running that should have been destroyed.` |
| Claude Code goes off track | Press Esc, then `/clear`, and restate the task in one or two sentences. |

## Splitting the work

Each member can run Claude Code on their own area (roles from the proposal), on their own branch:

| Member | Area | Folders |
|---|---|---|
| 1. Platform lead | Network, CDK, EKS, IAM, cost | `infra/`, `k8s/` |
| 2. Fixtures and front end | Fixtures Service, Cognito, web | `services/fixtures/`, `web/` |
| 3. Live scoring | Scoring Service, rules, AppSync | `services/scoring/`, `packages/` |
| 4. Workflows and DevOps | Step Functions, Lambdas, pipeline, monitoring | `lambdas/`, `pipeline/`, `infra/lib/monitoring-stack.ts` |

Merge through pull requests; ask Claude Code to `review this branch against CLAUDE.md` before merging.
