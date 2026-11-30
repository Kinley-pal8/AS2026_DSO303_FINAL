# MatchDay Live

[![CI](https://github.com/Kinley-pal8/AS2026_DSO303_FINAL/actions/workflows/ci.yml/badge.svg)](https://github.com/Kinley-pal8/AS2026_DSO303_FINAL/actions/workflows/ci.yml)

Cloud-native tournament platform on AWS: live scores on every screen, results verified by an
official, and standings and brackets that update themselves. DSO303 Cloud Native Solution Design
final project.

**Live site:** https://d2p1j3on3153ta.cloudfront.net (while the AWS stacks are deployed)

The fan screens (live score, matches, group tables, knockout bracket, match details) come from the
group's earlier **CST Silver Jubilee Departmental Football Tournament** app
([NamgyelHuk708/cst-tournament](https://github.com/NamgyelHuk708/cst-tournament)). This project
keeps those screens and rebuilds everything behind them on AWS, then turns them into a platform any
organizer can use.

## What it does

| Who | What they can do | Where |
|---|---|---|
| Anyone | See every tournament (on now, upcoming, finished) | Home page, `/` |
| Fans | Follow one tournament live: scores, matches, group tables, knockouts; get result emails for a team | `/?t=<id>` (each tournament has its own link) |
| Organizers | Create a tournament (sport, dates, points), add teams in groups, add group and knockout matches, invite staff, edit or remove their tournaments | `/console` → Run a tournament |
| Scorekeepers | Record goals and cards from a phone, end halves and the match | `/console` |
| Officials | Approve or dispute each result; only approved results count | `/console` |

Football is supported today. The rules package already has basketball; its screens are the next
step. CST tournaments keep the Silver Jubilee look (logo, artwork, sponsors); every other tournament
uses the MatchDay Live look.

## How it fits together

```
Scorekeeper ──POST──► API Gateway (+ Lambda authorizer, WAF)
                        ├──► SQS FIFO (one group per match) ──► Scoring Service (ECS Fargate, 2-6 tasks)
                        │                                          ├─► DynamoDB MatchState / MatchEvents
                        │                                          ├─► AppSync publishChange ──► every open screen (WebSocket)
                        │                                          └─► EventBridge MatchEnded
                        │                                                └─► Step Functions: wait for the official
                        │                                                      ├─ approve → Points Calculator / Bracket Updater (Lambda)
                        │                                                      │            → Notifier (Lambda) → SNS result emails
                        │                                                      └─ dispute → back to the scorekeeper
                        └──► VPC link v2 → internal ALB → Fixtures Service (ECS Fargate) → RDS PostgreSQL
Fans ──► CloudFront + WAF ──► S3 (static web app) · AppSync (live) · API Gateway (fixtures)
```

Diagrams and design decisions: [docs/architecture.md](docs/architecture.md).

## Repository layout

| Folder | What | Runs on |
|---|---|---|
| `packages/rules` | Sport rules as config, match lifecycle, standings, bracket. Pure TypeScript, unit tested | - |
| `packages/platform` | DynamoDB keys, AppSync publishing (SigV4), JSON logs, EMF metrics | - |
| `services/fixtures` | Tournaments, teams, matches, staff memberships, follows (REST, Express) | ECS Fargate + RDS |
| `services/scoring` | SQS worker: validates and applies score commands; the only writer of match state | ECS Fargate |
| `lambdas` | API authorizer, Points Calculator, Bracket Updater, Notifier | Lambda |
| `infra` | AWS CDK app: 9 stacks (10 with the pipeline), every resource as code | CloudFormation |
| `web` | Next.js static export: home page, tournament screens, staff console | S3 + CloudFront |
| `k8s/scoring` | Kubernetes manifests from the original EKS design (not deployed, see [k8s/README.md](k8s/README.md)) | - |
| `pipeline` | CodeBuild build spec: tests, images, ECS image definitions | CodePipeline |
| `.github/workflows` | CI on every push: build, tests, web lint, `cdk synth` (no AWS access) | GitHub Actions |
| `scripts/demo.sh` | Demo helper for the presentation (import, play, approve, follow, 403 check) | your terminal |
| `data/cst-2026.json` | The CST tournament (33 teams, 68 matches) as seed data | - |
| `docs` | Setup, API, runbook, architecture, status, final report | - |

## Run it locally (no AWS needed)

```bash
npm install
npm run web:dev          # http://localhost:3000, staff console at /console
```

Without AWS settings the web app runs in **local mode**: the CST tournament, with staff actions
applied in the browser by the same `@matchday/rules` code the Scoring Service uses. Open `/console`
in one tab and `/` in another to watch a score change live. This is also the demo backup.

## Test

```bash
npm run build            # shared packages and services
npm test                 # rules, scoring, lambdas, web: 27 tests
cd infra && npx cdk synth
```

## Deploy to AWS

Step by step in [docs/setup.md](docs/setup.md). Short version, with the `matchday` AWS profile:

```bash
export AWS_PROFILE=matchday
(cd infra && npx cdk bootstrap)
(cd infra && npx cdk deploy MatchDay-Network MatchDay-Data MatchDay-Auth MatchDay-Registry MatchDay-Integration)
# build and push both images to ECR (docs/setup.md, step 4), then:
npm run web:build
(cd infra && npx cdk deploy MatchDay-Compute MatchDay-Api MatchDay-Frontend MatchDay-Monitoring)
```

**Cost:** about USD 120 a month (USD 0.15 to 0.16 an hour) if everything stays deployed; the November bill was about USD 17 for the whole account, on credits. Destroy Compute and Api after every work
session (`npm run destroy:compute -w infra`); the rest costs little while idle. A USD 20 budget alert
emails the team.

## Documentation

- [docs/setup.md](docs/setup.md): deploy guide, demo accounts, demo script, Learner Lab notes
- [docs/api.md](docs/api.md): REST and GraphQL reference
- [docs/architecture.md](docs/architecture.md): diagrams and design decisions
- [docs/runbook.md](docs/runbook.md): what to do when an alarm fires or something looks wrong
- [docs/status.md](docs/status.md): what runs on AWS, test results, what is next
- [docs/report.md](docs/report.md): the final project report
- [docs/panel-qa.md](docs/panel-qa.md): likely panel questions and how to answer them
- [docs/study-notes.md](docs/study-notes.md): study notes: how the project is built and what to understand
- [docs/speaker-script.md](docs/speaker-script.md): the 15-minute presentation script, slide by slide
- [docs/simulator/](docs/simulator/README.md): the architecture in the course's Cloud Architecture Lab simulator (JSON + screenshots)
