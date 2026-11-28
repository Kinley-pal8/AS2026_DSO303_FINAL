# Setup guide

## 0. Before Week 1: check the AWS account

Ask the tutor which account the group deploys to, and check these limits first. They decide the plan.

| Check | How | If it fails |
|---|---|---|
| EKS allowed | Console → EKS → Create cluster (cancel before creating) | Run the Scoring Service on ECS too, show Kubernetes with Minikube (proposal risk 1) |
| Can create IAM roles | `aws iam create-role` with a test trust policy | AWS Academy Learner Lab blocks this. CDK creates a role for almost every resource, so the CDK app needs a LabRole mode (see "Learner Lab" below) |
| CodeCommit / CodeStar connections | Console → Developer Tools → Connections | Build and deploy from CodeBuild started by hand |
| Budget alert | Billing → Budgets: USD 5, 10, 20 alerts | – |

## 1. Tools

- Node.js 22, npm 10
- AWS CLI v2, configured (`aws sts get-caller-identity` works)
- Docker (to build the first images)
- kubectl 1.33 (to inspect the cluster)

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

Deploy the Scoring Service the first time by hand (the pipeline does it afterwards):

```bash
aws eks update-kubeconfig --name matchday
export SCORING_IMAGE=$REGISTRY/matchday/scoring:latest AWS_REGION_NAME=us-east-1
export QUEUE_URL=$(aws cloudformation describe-stacks --stack-name MatchDay-Integration --query "Stacks[0].Outputs[?OutputKey=='QueueUrl'].OutputValue" --output text)
export APPSYNC_URL=$(aws cloudformation describe-stacks --stack-name MatchDay-Integration --query "Stacks[0].Outputs[?OutputKey=='GraphqlUrl'].OutputValue" --output text)
export EVENT_BUS_NAME=matchday MATCH_STATE_TABLE=MatchState MATCH_EVENTS_TABLE=MatchEvents
for f in k8s/scoring/*.yaml; do envsubst < "$f" | kubectl apply -f -; done
kubectl -n matchday rollout status deployment/scoring
```

## 5. Load the demo tournaments

1. Open the site (`SiteUrl` output) → `/console` → create an account and confirm it.
2. Import the CST tournament with your token (the console's sign-in stores it in sessionStorage; or
   use `aws cognito-idp initiate-auth`):

```bash
curl -X POST "$API_URL/tournaments/import" -H "Authorization: $ID_TOKEN" -H "content-type: application/json" --data @data/cst-2026.json
```

The import publishes one `MatchScheduled` per fixture; the Scoring Service creates each match's live
state and the Notifier schedules reminders.

3. Invite a scorekeeper and an official (they sign up first):

```bash
curl -X POST "$API_URL/tournaments/1/members" -H "Authorization: $ID_TOKEN" -H "content-type: application/json" -d '{"email":"scorer@example.com","role":"scorekeeper"}'
```

## 6. After every work session

```bash
npm run destroy:compute -w infra      # removes Api and Compute (EKS, ECS, ALB, NAT stays in Network)
```

To stop the NAT gateway as well, destroy `MatchDay-Network` last (and redeploy it next time).

## Learner Lab

AWS Academy Learner Lab accounts cannot create IAM roles. Every CDK construct here that creates a
role (Lambda, ECS task roles, EKS, Step Functions, CodeBuild) would need the provided `LabRole`
instead. If the tutor confirms the group must use Learner Lab, the next change is a `useLabRole`
context flag that passes `iam.Role.fromRoleArn(this, "LabRole", ...)` to each construct, and the
report describes the least-privilege roles as the production design (proposal risk table).
