# MatchDay Live — notes for Claude Code

DSO303 Cloud Native Solution Design final project (group of 4, 4 weeks, budget under USD 20).
A cloud-native AWS platform for tournament live scores, verified results and automatic standings.
The public screens come from the group's CST Silver Jubilee app (NamgyelHuk708/cst-tournament);
everything behind them is rebuilt on AWS. Read README.md, docs/architecture.md and docs/status.md first.

## Current priority (until 30 Nov)

The final presentation is on 30 Nov. Follow the "Fast track" section of docs/claude-code-guide.md:
get the existing design deployed and demoable on AWS, fix only what blocks that, and add no new
features. Code freeze at 5 PM on 29 Nov. Local mode (`npm run web:dev`) must keep working as the backup.

Deployed: all 9 stacks in the free-plan account, us-east-1, AWS CLI profile `matchday` (the shell's
default profile points at a local emulator, so always use `AWS_PROFILE=matchday`). Site:
https://d2p1j3on3153ta.cloudfront.net. What runs and what passed: docs/status.md. The marking scheme and the FR demo
list are in the guide ("Where the 35 marks come from"): functional requirements are 10 of the 35 marks.

## Commands

```bash
npm install
npm run build                 # packages/rules, packages/platform, services
npm test                      # rules, scoring, lambdas, web (27 tests) — must stay green
npm run web:dev               # local mode at http://localhost:3000 (no AWS), staff console at /console
cd infra && npx cdk synth     # must succeed after any infra change
cd infra && npx cdk diff      # before every deploy
npm run destroy:compute -w infra   # after every AWS work session (cost)
```

Typecheck a workspace: `cd <workspace> && npx tsc --noEmit -p .`. Lint the web app: `cd web && npx eslint src`.

## Rules

- **Never touch the CST app's live Supabase project or its Vercel deployment.** This repo does not use them.
- **Ask before any `cdk deploy`, `cdk destroy` or AWS command that creates, changes or deletes resources**, and show `cdk diff` first. Read-only AWS commands (describe, list, logs) are fine.
- **Cost:** never add NAT gateways, interface endpoints, larger instances or Multi-AZ without asking. Compute and Api stacks are destroyed between sessions.
- **No secrets in the repo.** No AWS keys, passwords or tokens in code, `.env` files or commits. RDS credentials come from Secrets Manager.
- Verify every change: run the tests, typecheck the workspaces you touched, `cdk synth` for infra. Say what you ran.
- Keep commits small, one topic each, with a clear message.

## Architecture rules (keep these true)

- `packages/rules` is pure TypeScript: no AWS SDK, no I/O. All sport and match logic lives there and is unit tested.
- The Scoring Service is the **only writer** of the MatchState table. Others (Lambdas, Step Functions) send it commands on `score-events.fifo` (`assign`, `await_verification`).
- Scoring commands from API Gateway: the client body is validated by a model; trusted fields (tournamentId, matchId, recordedBy, recordedAt, kind, action) travel as **SQS message attributes** and override the body. Never build JSON from strings in VTL.
- Every MatchState write is conditional on `version` (optimistic locking).
- One FIFO message group per match.
- Only `confirmed` results change standings; the web app hides `pending`/`disputed` results from the tables (`isUnverified`).
- Screens show live changes from the AppSync `onChange(tournamentId)` subscription; `web/src/lib/live/merge.ts` maps backend data onto the CST screen model. Keep the CST components unchanged where possible.
- New AWS resources go in the matching CDK stack, tagged `project=matchday` (done app-wide in `bin/matchday.ts`).

## Layout

| Path | What |
|---|---|
| `packages/rules` | Sports config, lifecycle, standings, bracket |
| `packages/platform` | DynamoDB keys, AppSync publishing, logs, EMF metrics |
| `services/fixtures` | Express + PostgreSQL (ECS Fargate). Migrations in `db/` |
| `services/scoring` | SQS worker (ECS Fargate). `handler.ts` is the logic, `worker.ts` the loop |
| `lambdas/src` | authorizer, points-calculator, bracket-updater, notifier |
| `infra/lib` | CDK stacks; `infra/graphql/schema.graphql` |
| `k8s/scoring` | EKS manifests from the original design; not deployed |
| `pipeline` | buildspec.yml (tests, images, ECS image definitions) |
| `web/src/lib/live` | Data layer: config, AppSync client, AWS/local sources, auth |
| `web/src/app/console` | Staff console: dashboard (share, edit, remove), organizer tools, scoring |
| `web/src/components/home` | Home page at `/` (all tournaments) |
| `scripts/demo.sh` | Demo helper against the deployed stack |
| `data/cst-2026.json` | Seed tournament |
| `docs/` | setup, api, runbook, architecture, status |

## Writing style for docs and UI

Plain English, sentence case labels, short sentences. Update docs/status.md when something moves from "left to do" to "done", and docs/api.md when a route changes.
