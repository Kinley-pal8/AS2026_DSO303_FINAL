// Compute: the Fixtures Service on ECS Fargate (blue/green with CodeDeploy) behind an internal ALB,
// and the Scoring Service, a second Fargate service in the same cluster that reads the score queue.
// (It was planned on EKS; ECS keeps the demo cheaper and simpler. k8s/scoring keeps the manifests.)
// Destroy this stack between work sessions.
import { CfnOutput, Duration, RemovalPolicy, Stack, StackProps } from "aws-cdk-lib";
import * as codedeploy from "aws-cdk-lib/aws-codedeploy";
import * as cognito from "aws-cdk-lib/aws-cognito";
import * as ec2 from "aws-cdk-lib/aws-ec2";
import * as ecr from "aws-cdk-lib/aws-ecr";
import * as ecs from "aws-cdk-lib/aws-ecs";
import * as elbv2 from "aws-cdk-lib/aws-elasticloadbalancingv2";
import * as iam from "aws-cdk-lib/aws-iam";
import * as logs from "aws-cdk-lib/aws-logs";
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
  scoringRepo: ecr.IRepository;
  scoringImageTag: string;
  /** AppSync endpoint the Scoring Service publishes changes to. */
  graphqlUrl: string;
}

export class ComputeStack extends Stack {
  readonly alb: elbv2.ApplicationLoadBalancer;
  readonly prodListener: elbv2.ApplicationListener;
  readonly fixturesService: ecs.FargateService;
  readonly deploymentGroup: codedeploy.EcsDeploymentGroup;
  readonly scoringService: ecs.FargateService;
  readonly scoringLogGroup: logs.LogGroup;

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

    // ---- Scoring Service on ECS Fargate ----------------------------------------------------
    // An SQS worker: no load balancer and no inbound traffic. The task role holds exactly the
    // permissions it needs (the same ones the EKS service account had).
    const scoringTask = new ecs.FargateTaskDefinition(this, "ScoringTask", { family: "matchday-scoring", cpu: 256, memoryLimitMiB: 512, runtimePlatform: { cpuArchitecture: ecs.CpuArchitecture.X86_64, operatingSystemFamily: ecs.OperatingSystemFamily.LINUX } });
    this.scoringLogGroup = new logs.LogGroup(this, "ScoringLogs", { logGroupName: "/matchday/scoring", retention: logs.RetentionDays.TWO_WEEKS, removalPolicy: RemovalPolicy.DESTROY });
    scoringTask.addContainer("scoring", {
      image: ecs.ContainerImage.fromEcrRepository(props.scoringRepo, props.scoringImageTag),
      environment: {
        SERVICE_NAME: "scoring",
        AWS_REGION: this.region,
        QUEUE_URL: integration.queue.queueUrl,
        APPSYNC_URL: props.graphqlUrl,
        EVENT_BUS_NAME: integration.bus.eventBusName,
        MATCH_STATE_TABLE: data.matchState.tableName,
        MATCH_EVENTS_TABLE: data.matchEvents.tableName,
      },
      logging: ecs.LogDrivers.awsLogs({ streamPrefix: "scoring", logGroup: this.scoringLogGroup }),
      // Ready only once DynamoDB is reachable (same probe the Kubernetes readiness check used).
      healthCheck: { command: ["CMD-SHELL", "wget -qO- http://localhost:8080/ready || exit 1"], interval: Duration.seconds(15), retries: 3, startPeriod: Duration.seconds(20) },
      // Long poll (20 s) + finishing the batch in hand after SIGTERM.
      stopTimeout: Duration.seconds(40),
      readonlyRootFilesystem: true,
    });
    integration.queue.grantConsumeMessages(scoringTask.taskRole);
    data.matchState.grantReadWriteData(scoringTask.taskRole);
    data.matchEvents.grantReadWriteData(scoringTask.taskRole);
    integration.bus.grantPutEventsTo(scoringTask.taskRole);
    integration.grantPublish(scoringTask.taskRole);
    integration.stateMachine.grantTaskResponse(scoringTask.taskRole);

    const scoringSg = new ec2.SecurityGroup(this, "ScoringSg", { vpc, description: "Scoring Service tasks: outbound only" });
    this.scoringService = new ecs.FargateService(this, "Scoring", {
      cluster: ecsCluster,
      serviceName: "scoring",
      taskDefinition: scoringTask,
      desiredCount: 2, // one task per AZ; FIFO message groups keep each match in order across tasks
      vpcSubnets: appSubnets,
      securityGroups: [scoringSg],
      capacityProviderStrategies: [
        { capacityProvider: "FARGATE_SPOT", weight: 2 },
        { capacityProvider: "FARGATE", weight: 1, base: 1 },
      ],
      minHealthyPercent: 50,
      maxHealthyPercent: 200,
      circuitBreaker: { rollback: true },
    });
    // 2–6 tasks on CPU, as the proposal's HPA (2–6 pods at 60%).
    this.scoringService.autoScaleTaskCount({ minCapacity: 2, maxCapacity: 6 }).scaleOnCpuUtilization("Cpu", { targetUtilizationPercent: 60 });

    new CfnOutput(this, "EcsClusterName", { value: ecsCluster.clusterName });
    new CfnOutput(this, "ScoringServiceName", { value: this.scoringService.serviceName });
    new CfnOutput(this, "InternalAlbDns", { value: this.alb.loadBalancerDnsName });
  }
}
