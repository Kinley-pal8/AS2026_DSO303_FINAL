// Compute: the Fixtures Service on ECS Fargate (blue/green with CodeDeploy) behind an internal ALB,
// and the EKS cluster that runs the Scoring Service. Destroy this stack between work sessions.
import { CfnOutput, Duration, RemovalPolicy, Stack, StackProps } from "aws-cdk-lib";
import * as codedeploy from "aws-cdk-lib/aws-codedeploy";
import * as cognito from "aws-cdk-lib/aws-cognito";
import * as ec2 from "aws-cdk-lib/aws-ec2";
import * as ecr from "aws-cdk-lib/aws-ecr";
import * as ecs from "aws-cdk-lib/aws-ecs";
import * as eks from "aws-cdk-lib/aws-eks";
import * as elbv2 from "aws-cdk-lib/aws-elasticloadbalancingv2";
import * as iam from "aws-cdk-lib/aws-iam";
import * as logs from "aws-cdk-lib/aws-logs";
import { KubectlV33Layer } from "@aws-cdk/lambda-layer-kubectl-v33";
import { Construct } from "constructs";
import type { DataStack } from "./data-stack";
import type { IntegrationStack } from "./integration-stack";

export interface ComputeStackProps extends StackProps {
  vpc: ec2.IVpc;
  data: DataStack;
  integration: IntegrationStack;
  userPool: cognito.IUserPool;
  fixturesRepo: ecr.IRepository;
  fixturesImageTag: string;
  eksNodeInstanceType: string;
  eksSpotNodes: boolean;
}

export const SCORING_NAMESPACE = "matchday";
export const SCORING_SERVICE_ACCOUNT = "scoring";

export class ComputeStack extends Stack {
  readonly alb: elbv2.ApplicationLoadBalancer;
  readonly prodListener: elbv2.ApplicationListener;
  readonly fixturesService: ecs.FargateService;
  readonly deploymentGroup: codedeploy.EcsDeploymentGroup;
  readonly cluster: eks.Cluster;
  readonly scoringRole: iam.IRole;

  constructor(scope: Construct, id: string, props: ComputeStackProps) {
    super(scope, id, props);
    const { vpc, data, integration } = props;
    const appSubnets = { subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS };

    // ---- Fixtures Service on ECS Fargate ---------------------------------------------------
    const ecsCluster = new ecs.Cluster(this, "Ecs", { vpc, clusterName: "matchday", containerInsightsV2: ecs.ContainerInsights.ENABLED, enableFargateCapacityProviders: true });

    const albSg = new ec2.SecurityGroup(this, "AlbSg", { vpc, description: "Internal ALB: HTTP from the API Gateway VPC link only (inside the VPC)" });
    albSg.addIngressRule(ec2.Peer.ipv4(vpc.vpcCidrBlock), ec2.Port.tcp(80), "API Gateway VPC link v2");
    albSg.addIngressRule(ec2.Peer.ipv4(vpc.vpcCidrBlock), ec2.Port.tcp(8080), "CodeDeploy test traffic");
    this.alb = new elbv2.ApplicationLoadBalancer(this, "InternalAlb", { vpc, internetFacing: false, vpcSubnets: appSubnets, securityGroup: albSg });

    const taskDef = new ecs.FargateTaskDefinition(this, "FixturesTask", { family: "matchday-fixtures", cpu: 256, memoryLimitMiB: 512, runtimePlatform: { cpuArchitecture: ecs.CpuArchitecture.X86_64, operatingSystemFamily: ecs.OperatingSystemFamily.LINUX } });
    const secret = data.db.secret!;
    taskDef.addContainer("fixtures", {
      image: ecs.ContainerImage.fromEcrRepository(props.fixturesRepo, props.fixturesImageTag),
      portMappings: [{ containerPort: 8080 }],
      environment: {
        SERVICE_NAME: "fixtures",
        DB_HOST: data.db.dbInstanceEndpointAddress,
        DB_PORT: data.db.dbInstanceEndpointPort,
        DB_NAME: "matchday",
        DB_SSL: "true",
        EVENT_BUS_NAME: integration.bus.eventBusName,
        ALERTS_TOPIC_ARN: integration.alertsTopic.topicArn,
        USER_POOL_ID: props.userPool.userPoolId,
      },
      // Injected from Secrets Manager when the task starts; never in the image or the repo.
      secrets: {
        DB_USER: ecs.Secret.fromSecretsManager(secret, "username"),
        DB_PASSWORD: ecs.Secret.fromSecretsManager(secret, "password"),
      },
      logging: ecs.LogDrivers.awsLogs({ streamPrefix: "fixtures", logGroup: new logs.LogGroup(this, "FixturesLogs", { retention: logs.RetentionDays.TWO_WEEKS, removalPolicy: RemovalPolicy.DESTROY }) }),
      healthCheck: { command: ["CMD-SHELL", "wget -qO- http://localhost:8080/health || exit 1"], interval: Duration.seconds(15), retries: 3, startPeriod: Duration.seconds(20) },
    });
    // AWS X-Ray daemon sidecar: the service's traces go to X-Ray.
    taskDef.addContainer("xray", {
      image: ecs.ContainerImage.fromRegistry("public.ecr.aws/xray/aws-xray-daemon:latest"),
      cpu: 32,
      memoryReservationMiB: 64,
      essential: false,
      portMappings: [{ containerPort: 2000, protocol: ecs.Protocol.UDP }],
    });
    taskDef.taskRole.addManagedPolicy(iam.ManagedPolicy.fromAwsManagedPolicyName("AWSXRayDaemonWriteAccess"));
    integration.bus.grantPutEventsTo(taskDef.taskRole);
    taskDef.taskRole.addToPrincipalPolicy(new iam.PolicyStatement({ actions: ["sns:Subscribe"], resources: [integration.alertsTopic.topicArn] }));
    taskDef.taskRole.addToPrincipalPolicy(new iam.PolicyStatement({ actions: ["cognito-idp:ListUsers"], resources: [props.userPool.userPoolArn] }));

    const serviceSg = new ec2.SecurityGroup(this, "FixturesSg", { vpc, description: "Fixtures Service tasks" });
    serviceSg.addIngressRule(albSg, ec2.Port.tcp(8080), "From the internal ALB");
    data.allowDbFrom(this, serviceSg, "Fixtures Service");

    this.fixturesService = new ecs.FargateService(this, "Fixtures", {
      cluster: ecsCluster,
      serviceName: "fixtures",
      taskDefinition: taskDef,
      desiredCount: 2, // one task per AZ
      vpcSubnets: appSubnets,
      securityGroups: [serviceSg],
      deploymentController: { type: ecs.DeploymentControllerType.CODE_DEPLOY },
      capacityProviderStrategies: [
        { capacityProvider: "FARGATE_SPOT", weight: 2 },
        { capacityProvider: "FARGATE", weight: 1, base: 1 },
      ],
      circuitBreaker: undefined,
      healthCheckGracePeriod: Duration.seconds(30),
    });
    const scaling = this.fixturesService.autoScaleTaskCount({ minCapacity: 2, maxCapacity: 4 });
    scaling.scaleOnCpuUtilization("Cpu", { targetUtilizationPercent: 60 });

    // Blue/green: CodeDeploy shifts the prod listener from blue to green after the test listener passes.
    const targetGroup = (name: string) =>
      new elbv2.ApplicationTargetGroup(this, name, {
        vpc, port: 8080, protocol: elbv2.ApplicationProtocol.HTTP, targetType: elbv2.TargetType.IP,
        healthCheck: { path: "/health", healthyThresholdCount: 2, interval: Duration.seconds(10), timeout: Duration.seconds(5) },
        deregistrationDelay: Duration.seconds(10),
      });
    const blue = targetGroup("Blue");
    const green = targetGroup("Green");
    this.prodListener = this.alb.addListener("Prod", { port: 80, open: false, defaultTargetGroups: [blue] });
    const testListener = this.alb.addListener("Test", { port: 8080, protocol: elbv2.ApplicationProtocol.HTTP, open: false, defaultTargetGroups: [green] });
    this.fixturesService.attachToApplicationTargetGroup(blue);

    this.deploymentGroup = new codedeploy.EcsDeploymentGroup(this, "FixturesDeploy", {
      service: this.fixturesService,
      blueGreenDeploymentConfig: { blueTargetGroup: blue, greenTargetGroup: green, listener: this.prodListener, testListener },
      deploymentConfig: codedeploy.EcsDeploymentConfig.ALL_AT_ONCE,
      autoRollback: { failedDeployment: true, stoppedDeployment: true },
    });

    // ---- EKS cluster for the Scoring Service -----------------------------------------------
    this.cluster = new eks.Cluster(this, "Eks", {
      clusterName: "matchday",
      version: eks.KubernetesVersion.V1_33,
      kubectlLayer: new KubectlV33Layer(this, "Kubectl"),
      vpc,
      vpcSubnets: [appSubnets],
      defaultCapacity: 0,
      endpointAccess: eks.EndpointAccess.PUBLIC_AND_PRIVATE,
      authenticationMode: eks.AuthenticationMode.API_AND_CONFIG_MAP,
      clusterLogging: [eks.ClusterLoggingTypes.API, eks.ClusterLoggingTypes.AUDIT],
    });
    const nodes = this.cluster.addNodegroupCapacity("Nodes", {
      instanceTypes: [new ec2.InstanceType(props.eksNodeInstanceType)],
      capacityType: props.eksSpotNodes ? eks.CapacityType.SPOT : eks.CapacityType.ON_DEMAND,
      minSize: 2,
      desiredSize: 2,
      maxSize: 4,
      subnets: appSubnets,
    });
    // Container Insights and Fluent Bit (CloudWatch Observability add-on), and metrics-server for the HPA.
    nodes.role.addManagedPolicy(iam.ManagedPolicy.fromAwsManagedPolicyName("CloudWatchAgentServerPolicy"));
    nodes.role.addManagedPolicy(iam.ManagedPolicy.fromAwsManagedPolicyName("AWSXRayDaemonWriteAccess"));
    new eks.CfnAddon(this, "Observability", { clusterName: this.cluster.clusterName, addonName: "amazon-cloudwatch-observability" }).node.addDependency(nodes);
    new eks.CfnAddon(this, "MetricsServer", { clusterName: this.cluster.clusterName, addonName: "metrics-server" }).node.addDependency(nodes);

    const ns = this.cluster.addManifest("Namespace", { apiVersion: "v1", kind: "Namespace", metadata: { name: SCORING_NAMESPACE } });
    // IAM Roles for Service Accounts: the Scoring pods get exactly these permissions, nothing else.
    const sa = this.cluster.addServiceAccount("ScoringSa", { name: SCORING_SERVICE_ACCOUNT, namespace: SCORING_NAMESPACE });
    sa.node.addDependency(ns);
    this.scoringRole = sa.role;
    integration.queue.grantConsumeMessages(sa);
    data.matchState.grantReadWriteData(sa);
    data.matchEvents.grantReadWriteData(sa);
    integration.bus.grantPutEventsTo(sa);
    integration.grantPublish(sa);
    integration.stateMachine.grantTaskResponse(sa);
    sa.role.addManagedPolicy(iam.ManagedPolicy.fromAwsManagedPolicyName("AWSXRayDaemonWriteAccess"));

    new CfnOutput(this, "EksClusterName", { value: this.cluster.clusterName });
    new CfnOutput(this, "ScoringRoleArn", { value: sa.role.roleArn });
    new CfnOutput(this, "InternalAlbDns", { value: this.alb.loadBalancerDnsName });
  }
}
