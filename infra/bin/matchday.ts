// The MatchDay Live CDK app. Stacks, in dependency order:
//   Network → Data, Auth, Registry → Integration → Compute → Api → Frontend, Monitoring → Pipeline
// Destroy Api and Compute between work sessions (`npm run destroy:compute`); the rest costs almost
// nothing while idle.
import { App, Tags } from "aws-cdk-lib";
import { ApiStack } from "../lib/api-stack";
import { AuthStack } from "../lib/auth-stack";
import { ComputeStack } from "../lib/compute-stack";
import { DataStack } from "../lib/data-stack";
import { FrontendStack } from "../lib/frontend-stack";
import { IntegrationStack } from "../lib/integration-stack";
import { MonitoringStack } from "../lib/monitoring-stack";
import { NetworkStack } from "../lib/network-stack";
import { PipelineStack } from "../lib/pipeline-stack";
import { RegistryStack } from "../lib/registry-stack";

const app = new App();
const ctx = (key: string) => app.node.tryGetContext(key);
const env = { account: process.env.CDK_DEFAULT_ACCOUNT, region: ctx("region") ?? "us-east-1" };

const network = new NetworkStack(app, "MatchDay-Network", { env, interfaceEndpoints: ctx("interfaceEndpoints") === true || ctx("interfaceEndpoints") === "true" });
const data = new DataStack(app, "MatchDay-Data", { env, vpc: network.vpc, multiAz: ctx("rdsMultiAz") === true || ctx("rdsMultiAz") === "true" });
const auth = new AuthStack(app, "MatchDay-Auth", { env });
const registry = new RegistryStack(app, "MatchDay-Registry", { env });
const integration = new IntegrationStack(app, "MatchDay-Integration", { env, data, alertEmail: ctx("alertEmail") ?? "" });

const compute = new ComputeStack(app, "MatchDay-Compute", {
  env,
  vpc: network.vpc,
  data,
  integration,
  userPool: auth.userPool,
  fixturesRepo: registry.fixtures,
  fixturesImageTag: ctx("fixturesImageTag") ?? "latest",
  eksNodeInstanceType: ctx("eksNodeInstanceType") ?? "t3.medium",
  eksSpotNodes: ctx("eksSpotNodes") !== false && ctx("eksSpotNodes") !== "false",
});

const api = new ApiStack(app, "MatchDay-Api", {
  env,
  vpc: network.vpc,
  data,
  integration,
  userPool: auth.userPool,
  userPoolClient: auth.client,
  alb: compute.alb,
});

new FrontendStack(app, "MatchDay-Frontend", {
  env,
  runtimeConfig: {
    apiUrl: api.api.url,
    graphqlUrl: integration.api.graphqlUrl,
    graphqlApiKey: integration.api.apiKey ?? "",
    userPoolId: auth.userPool.userPoolId,
    userPoolClientId: auth.client.userPoolClientId,
    region: env.region,
  },
});

new MonitoringStack(app, "MatchDay-Monitoring", {
  env,
  api: api.api,
  queue: integration.queue,
  dlq: integration.dlq,
  functions: integration.functions,
  stateMachine: integration.stateMachine,
  fixturesService: compute.fixturesService,
  eksClusterName: "matchday",
  opsTopic: integration.opsTopic,
});

// The pipeline needs a GitHub connection (Console → Developer Tools → Connections), so it is only
// created once its ARN is in cdk.json or passed with -c codestarConnectionArn=...
if (ctx("codestarConnectionArn")) {
  new PipelineStack(app, "MatchDay-Pipeline", {
    env,
    connectionArn: ctx("codestarConnectionArn"),
    owner: ctx("githubOwner"),
    repo: ctx("githubRepo") ?? "matchday-live",
    branch: ctx("githubBranch") ?? "main",
    fixturesRepo: registry.fixtures,
    scoringRepo: registry.scoring,
    deploymentGroup: compute.deploymentGroup,
    cluster: compute.cluster,
    scoringEnv: {
      SCORING_IMAGE_REPO: registry.scoring.repositoryUri,
      SCORING_ROLE_ARN: compute.scoringRole.roleArn,
      QUEUE_URL: integration.queue.queueUrl,
      APPSYNC_URL: integration.api.graphqlUrl,
      EVENT_BUS_NAME: integration.bus.eventBusName,
      MATCH_STATE_TABLE: data.matchState.tableName,
      MATCH_EVENTS_TABLE: data.matchEvents.tableName,
      AWS_REGION_NAME: env.region,
    },
  });
}

// Every resource is tagged, so Cost Explorer can break costs down per service (LO10).
Tags.of(app).add("project", "matchday");
