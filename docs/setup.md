# Setup guide

## 0. The AWS account

The project runs in an AWS **free-plan account** (paid from promotional credits), in us-east-1. The
CLI uses a profile named `matchday` (an IAM user with an access key; never the root user's keys):

```bash
aws configure --profile matchday      # region us-east-1, output json
export AWS_PROFILE=matchday
aws sts get-caller-identity           # must show the real 12-digit account
```

| Check | How | Result in our account / if it fails |
|---|---|---|
| Can create IAM roles | `aws iam create-role` with a test trust policy | Yes. Learner Lab blocks this; see "Learner Lab" below |
| CodeDeploy available | Free plan: not offered ("needs a subscription") | Both ECS services use rolling deploys with automatic rollback instead of CodeDeploy blue/green |
| Credits left | `aws freetier get-account-plan-state` | - |
| Budget alert | Billing → Budgets | `matchday-limit`: USD 20 a month, before credits, emails at 5, 10, 15 and 20 |

## 1. Tools

- Node.js 22, npm 10
- AWS CLI v2, configured (`aws sts get-caller-identity` works)
- Docker (to build the first images)

## 2. Install and test

```bash
npm install
npm run build
npm test
```

## 3. Configure

Edit `infra/cdk.json` → `context`:

| Key | Value |
|---|---|
| `alertEmail` | Where CloudWatch alarms go (confirm the SNS email) |
| `githubOwner`, `githubRepo`, `githubBranch` | The repository the pipeline builds |
| `codestarConnectionArn` | Console → Developer Tools → Connections → create a GitHub connection, then copy its ARN. Leave empty to skip the pipeline stack |
| `rdsMultiAz` | `false` while building, `true` for the production story |
| `interfaceEndpoints` | `false` saves about USD 0.06/hour; `true` keeps SQS and ECR traffic off the NAT |

## 4. Deploy

```bash
cd infra
npx cdk bootstrap
npx cdk deploy MatchDay-Network MatchDay-Data MatchDay-Auth MatchDay-Registry MatchDay-Integration
```

Push the first images (the pipeline does this afterwards):

```bash
ACCOUNT=$(aws sts get-caller-identity --query Account --output text)
REGISTRY=$ACCOUNT.dkr.ecr.us-east-1.amazonaws.com
aws ecr get-login-password | docker login --username AWS --password-stdin $REGISTRY
docker build -f services/fixtures/Dockerfile -t $REGISTRY/matchday/fixtures:latest .
docker build -f services/scoring/Dockerfile -t $REGISTRY/matchday/scoring:latest .
docker push $REGISTRY/matchday/fixtures:latest
docker push $REGISTRY/matchday/scoring:latest
```

Then the rest. Build the web app first so the Frontend stack uploads it:

```bash
npm run web:build
cd infra
npx cdk deploy MatchDay-Compute MatchDay-Api MatchDay-Frontend MatchDay-Monitoring
npx cdk deploy MatchDay-Pipeline      # once codestarConnectionArn is set
```

The Scoring Service is an ECS Fargate service in `MatchDay-Compute`, so it starts with the stack
(both images must be in ECR first). Check that both services are running:

```bash
aws ecs describe-services --cluster matchday --services fixtures scoring --query "services[].[serviceName,runningCount,desiredCount]" --output table
aws logs tail /matchday/scoring --since 10m
```

After deploying the Monitoring and Integration stacks, AWS emails `alertEmail` to confirm the SNS
subscriptions: click "Confirm subscription" or alarms will not arrive.

### Updating a service later (without the pipeline)

Build and push the image again as above (`:latest`), then roll the service; ECS replaces the tasks
one by one and rolls back by itself if the new ones fail their health check:

```bash
aws ecs update-service --cluster matchday --service fixtures --force-new-deployment
aws ecs describe-services --cluster matchday --services fixtures --query 'services[0].deployments[0].rolloutState'
```

Web app changes only need `npm run web:build` and `npx cdk deploy MatchDay-Frontend` (the URL stays
the same). Press Ctrl+Shift+R in the browser to load the new version.

### Fixes the first deploy needed (already in the code)

- CodeDeploy is not offered on the free plan: rolling ECS deploys instead.
- New accounts have no API Gateway CloudWatch Logs role: the Api stack creates it (`cloudWatchRole`).
- CloudFront serves `/console/` as `console/index.html` through a small CloudFront Function.
- The AWS WAF common rule set blocks bodies over 8 KB, which stopped tournament imports: that one
  rule only counts on the API's web ACL.
- AppSync list queries returned JSON encoded twice: the resolver returns the items as they are.

## 5. Accounts and tournaments

**Staff accounts.** Anyone can create an account at `/console` (Cognito emails a code). For the demo,
three accounts were created with the admin CLI, so no email is needed; their passwords live in
`~/matchday-demo-accounts.txt` (one `email password` line each: scorekeeper, official, organizer),
outside the repository:

```bash
POOL=<UserPoolId output of MatchDay-Auth>
aws cognito-idp admin-create-user --user-pool-id $POOL --username organizer@matchday.demo \
  --user-attributes Name=email,Value=organizer@matchday.demo Name=email_verified,Value=true --message-action SUPPRESS
aws cognito-idp admin-set-user-password --user-pool-id $POOL --username organizer@matchday.demo --password '<10+ characters>' --permanent
```

**A tournament from the website.** Sign in at `/console` → Run a tournament → create it (sport,
dates, points) → add teams with their group → add group matches, then knockout matches (semi-finals,
final) once the teams are known → invite a scorekeeper and an official by email. The tournament
switches to its own link, `/?t=<id>`; the dashboard has a "Copy share link" button for fans.
Organizers can edit (name, dates; points until the first match) or remove their tournaments.

**Result emails.** On any match's details panel, "Get result emails": pick a team, enter an email,
then confirm the email AWS sends. Every approved result for that team arrives by email.

**The CST tournament** (import with a token, or `scripts/demo.sh import`):

```bash
curl -X POST "$API_URL/tournaments/import" -H "Authorization: $ID_TOKEN" -H "content-type: application/json" --data @data/cst-2026.json
```

The import publishes one `MatchScheduled` per fixture; the Scoring Service creates each match's live
state and the Notifier schedules reminders.

Invite a scorekeeper and an official (they create their account first):

```bash
curl -X POST "$API_URL/tournaments/1/members" -H "Authorization: $ID_TOKEN" -H "content-type: application/json" -d '{"email":"scorer@example.com","role":"scorekeeper"}'
```

## 5b. Demo script

`scripts/demo.sh` drives the deployed stack for the presentation (it always uses the `matchday` AWS
profile). It reads two staff accounts from `~/matchday-demo-accounts.txt` (`email password` per line:
organizer/scorekeeper first, official second; never commit that file). Run it with no arguments for
the full list.

```bash
scripts/demo.sh import                 # FR1: fresh copy of the CST tournament, official invited
scripts/demo.sh create-cup "Demo Cup"  # FR1 + FR11: 4 teams, 6 matches, official invited
scripts/demo.sh forbidden <tid>        # FR11: the official gets 403 for scoring and inviting
scripts/demo.sh prepare-group <tid> H  # FR7 setup: every group H match but the last is confirmed
scripts/demo.sh play <tid> <mid> 2 0   # FR2: a whole match, then it waits for the official
scripts/demo.sh approve <tid> <mid>    # FR4 (dispute for FR5)
scripts/demo.sh follow <tid> <teamId> <email>   # FR8: confirm the email AWS sends first
```

Open the site with `?t=<tid>` (for example `/?t=5` or `/console/?t=5`) to show that tournament; the
choice holds while you click between tabs, but a reload without `?t=` shows tournament 1.
API Gateway caches permissions for 5 minutes per sign-in: after an invite, the invited person signs
in again (the script does this for its own accounts).

## 6. After every work session

```bash
npm run destroy:compute -w infra      # removes Api and Compute (ECS, ALB; the NAT gateway stays in Network)
```

To stop the NAT gateway as well, destroy `MatchDay-Network` last (and redeploy it next time).

## Learner Lab

AWS Academy Learner Lab accounts cannot create IAM roles. Every CDK construct here that creates a
role (Lambda, ECS task roles, Step Functions, CodeBuild) would need the provided `LabRole`
instead. If the tutor confirms the group must use Learner Lab, the next change is a `useLabRole`
context flag that passes `iam.Role.fromRoleArn(this, "LabRole", ...)` to each construct, and the
report describes the least-privilege roles as the production design (proposal risk table).
