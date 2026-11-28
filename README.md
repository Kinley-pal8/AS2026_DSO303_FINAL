# MatchDay Live

Cloud-native tournament scoring on AWS: live scores, verified results and automatic standings for
football and basketball tournaments. DSO303 Cloud Native Solution Design final project.

The fan-facing screens (live score, matches, group tables, knockout bracket, match sheet) come from
the group's earlier **CST Silver Jubilee Departmental Football Tournament** app
([NamgyelHuk708/cst-tournament](https://github.com/NamgyelHuk708/cst-tournament), Next.js on Vercel +
Supabase). This project keeps those screens and rebuilds everything behind them on AWS.

## How it fits together

```
Scorekeeper phone ──POST──► API Gateway ──► SQS FIFO (one group per match) ──► Scoring Service (ECS Fargate, 2–6 tasks)
                                │                                                   │  DynamoDB MatchState / MatchEvents
                                │                                                   ├─► AppSync publishChange ──► every screen (WebSocket)
                                │                                                   └─► EventBridge MatchEnded
                                │                                                          └─► Step Functions: ask official → wait (task token)
                                │                                                                 ├─ approve → Points Calculator / Bracket Updater (Lambda)
                                │                                                                 └─ dispute → back to the scorekeeper
                                ├──► VPC link v2 → internal ALB → Fixtures Service (ECS Fargate) → RDS PostgreSQL
                                └──► DynamoDB (standings, brackets)
Fans ──► CloudFront + WAF ──► S3 (static web app) · AppSync (live) · API Gateway (fixtures)
```

More: [docs/architecture.md](docs/architecture.md).

| Folder | What | Runs on |
|---|---|---|
| `packages/rules` | Sport rules as config, match lifecycle, standings, bracket. Pure TypeScript, shared by everything | – |
| `packages/platform` | DynamoDB keys, AppSync publishing (SigV4), JSON logs and EMF metrics | – |
| `services/fixtures` | Tournaments, teams, fixtures, staff memberships, follows | ECS Fargate + RDS |
| `services/scoring` | SQS worker: validates and applies score commands | ECS Fargate |
| `lambdas` | Points Calculator, Bracket Updater, Notifier, API authorizer | Lambda |
| `infra` | AWS CDK app: 10 stacks, every resource as code | CloudFormation |
| `k8s/scoring` | Deployment, HPA, PodDisruptionBudget (EKS design, not deployed) | – |
| `pipeline` | CodeBuild build spec (tests, images, ECS image definitions) | CodePipeline |
| `web` | Next.js static export: public screens + staff console | S3 + CloudFront |
| `data/cst-2026.json` | The CST tournament (33 teams, 68 matches, 20 real results) as seed data | – |

## Run it locally (no AWS needed)

```bash
npm install
npm run web:dev          # http://localhost:3000, and the staff console at /console
```

Without `/config.json` the web app runs in **local mode**: the CST seed data, with staff actions
applied in the browser by the same `@matchday/rules` code the Scoring Service uses. Open `/console`
in one tab and `/` in another to watch a score change live.

The Fixtures Service against a local PostgreSQL:

```bash
createdb matchday
cd services/fixtures
npm run seed            # migrations + the CST tournament
npm run dev             # http://localhost:8080/tournaments/1/snapshot
```

## Test

```bash
npm run build           # shared packages and services
npm test                # rules, scoring, lambdas, web (26 tests)
npm run synth           # all CDK stacks (needs AWS credentials, or see docs/setup.md)
```

## Deploy to AWS

See [docs/setup.md](docs/setup.md). Short version:

```bash
cd infra
npx cdk bootstrap
npx cdk deploy MatchDay-Network MatchDay-Data MatchDay-Auth MatchDay-Registry MatchDay-Integration
# push the first images (docs/setup.md, step 4), then:
npx cdk deploy MatchDay-Compute MatchDay-Api MatchDay-Frontend MatchDay-Monitoring
```

**Cost:** about USD 0.29/hour while Compute and Api are up. Destroy them after every work session:
`npm run destroy:compute -w infra`. Data, images and the pipeline cost almost nothing idle.

## Documentation

- [docs/setup.md](docs/setup.md): deploy guide, first run, Learner Lab notes
- [docs/api.md](docs/api.md): REST and GraphQL reference
- [docs/runbook.md](docs/runbook.md): what to do when an alarm fires
- [docs/architecture.md](docs/architecture.md): diagrams and design decisions
- [docs/status.md](docs/status.md): what works, what is left, by week
- [docs/proposal.md](docs/proposal.md): the approved project proposal and design
- [docs/claude-code-guide.md](docs/claude-code-guide.md): step-by-step prompts for finishing the project with Claude Code
