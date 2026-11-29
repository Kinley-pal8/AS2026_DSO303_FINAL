// Event-driven integration: the EventBridge bus, the score queue, SNS topics, the AppSync API, the
// event-handling Lambdas and the Step Functions result-verification workflow.
import * as path from "node:path";
import { CfnOutput, Duration, Expiration, RemovalPolicy, Stack, StackProps } from "aws-cdk-lib";
import * as appsync from "aws-cdk-lib/aws-appsync";
import * as events from "aws-cdk-lib/aws-events";
import * as targets from "aws-cdk-lib/aws-events-targets";
import * as iam from "aws-cdk-lib/aws-iam";
import * as kms from "aws-cdk-lib/aws-kms";
import * as lambda from "aws-cdk-lib/aws-lambda";
import * as nodejs from "aws-cdk-lib/aws-lambda-nodejs";
import * as logs from "aws-cdk-lib/aws-logs";
import * as scheduler from "aws-cdk-lib/aws-scheduler";
import * as sns from "aws-cdk-lib/aws-sns";
import * as subs from "aws-cdk-lib/aws-sns-subscriptions";
import * as sqs from "aws-cdk-lib/aws-sqs";
import * as sfn from "aws-cdk-lib/aws-stepfunctions";
import * as tasks from "aws-cdk-lib/aws-stepfunctions-tasks";
import { Construct } from "constructs";
import type { DataStack } from "./data-stack";

export const REPO_ROOT = path.join(__dirname, "..", "..");

export interface IntegrationStackProps extends StackProps {
  data: DataStack;
  alertEmail: string;
}

/** A Lambda from lambdas/src, bundled with esbuild, traced with X-Ray, logs kept 14 days. */
/** SSM parameter holding the REST API URL (written by the Api stack, read by the Notifier). */
export const API_URL_PARAMETER = "/matchday/api-url";

export function nodeFunction(scope: Construct, id: string, entry: string, props: Partial<nodejs.NodejsFunctionProps> = {}) {
  return new nodejs.NodejsFunction(scope, id, {
    entry: path.join(REPO_ROOT, "lambdas", "src", entry),
    projectRoot: REPO_ROOT,
    depsLockFilePath: path.join(REPO_ROOT, "package-lock.json"),
    runtime: lambda.Runtime.NODEJS_22_X,
    architecture: lambda.Architecture.ARM_64,
    memorySize: 256,
    timeout: Duration.seconds(15),
    tracing: lambda.Tracing.ACTIVE,
    logGroup: new logs.LogGroup(scope, `${id}Logs`, { retention: logs.RetentionDays.TWO_WEEKS, removalPolicy: RemovalPolicy.DESTROY }),
    bundling: { externalModules: ["pg-native"], minify: true, sourceMap: true, target: "node22" },
    ...props,
    environment: { SERVICE_NAME: id, NODE_OPTIONS: "--enable-source-maps", ...props.environment },
  });
}

export class IntegrationStack extends Stack {
  readonly bus: events.EventBus;
  readonly queue: sqs.Queue;
  readonly dlq: sqs.Queue;
  readonly alertsTopic: sns.Topic;
  readonly staffTopic: sns.Topic;
  readonly opsTopic: sns.Topic;
  readonly api: appsync.GraphqlApi;
  readonly stateMachine: sfn.StateMachine;
  readonly functions: lambda.Function[];

  constructor(scope: Construct, id: string, props: IntegrationStackProps) {
    super(scope, id, props);
    const { data } = props;

    // ---- Messaging -------------------------------------------------------------------------
    this.bus = new events.EventBus(this, "Bus", { eventBusName: "matchday" });
    this.bus.archive("Archive", { eventPattern: { source: events.Match.prefix("matchday.") }, retention: Duration.days(7) });

    this.dlq = new sqs.Queue(this, "ScoreEventsDlq", {
      queueName: "score-events-dlq.fifo",
      fifo: true,
      encryption: sqs.QueueEncryption.KMS,
      encryptionMasterKey: data.key,
      retentionPeriod: Duration.days(14),
    });
    // One message group per match: a match's events stay in order, matches run in parallel.
    this.queue = new sqs.Queue(this, "ScoreEvents", {
      queueName: "score-events.fifo",
      fifo: true,
      contentBasedDeduplication: true,
      visibilityTimeout: Duration.seconds(30),
      encryption: sqs.QueueEncryption.KMS,
      encryptionMasterKey: data.key,
      deadLetterQueue: { queue: this.dlq, maxReceiveCount: 3 },
    });

    const topic = (name: string, displayName: string) =>
      new sns.Topic(this, name, { topicName: `matchday-${name.toLowerCase()}`, displayName, masterKey: data.key });
    this.alertsTopic = topic("Alerts", "MatchDay Live"); // fans following teams (filter policy on teamId)
    this.staffTopic = topic("Staff", "MatchDay Live staff"); // officials and organizers
    this.opsTopic = topic("Ops", "MatchDay Live alarms"); // CloudWatch alarms → the team
    data.key.grantEncryptDecrypt(new iam.ServicePrincipal("cloudwatch.amazonaws.com"));
    if (props.alertEmail) this.opsTopic.addSubscription(new subs.EmailSubscription(props.alertEmail));

    // ---- AppSync: live subscriptions and DynamoDB reads ------------------------------------
    this.api = new appsync.GraphqlApi(this, "Live", {
      name: "matchday-live",
      definition: appsync.Definition.fromFile(path.join(__dirname, "..", "graphql", "schema.graphql")),
      authorizationConfig: {
        defaultAuthorization: { authorizationType: appsync.AuthorizationType.API_KEY, apiKeyConfig: { expires: Expiration.after(Duration.days(365)) } },
        additionalAuthorizationModes: [{ authorizationType: appsync.AuthorizationType.IAM }],
      },
      xrayEnabled: true,
      logConfig: { fieldLogLevel: appsync.FieldLogLevel.ERROR, retention: logs.RetentionDays.TWO_WEEKS },
    });

    const relay = this.api.addNoneDataSource("Relay");
    relay.createResolver("PublishChange", {
      typeName: "Mutation",
      fieldName: "publishChange",
      runtime: appsync.FunctionRuntime.JS_1_0_0,
      code: appsync.Code.fromInline(`
        export function request(ctx) { return { payload: ctx.args }; }
        export function response(ctx) { return ctx.result; }
      `),
    });

    const pageResolver = (
      ds: appsync.DynamoDbDataSource, fieldName: string, keyExpression: string, keyValues: string, extra = "",
    ) =>
      ds.createResolver(`Query${fieldName}`, {
        typeName: "Query",
        fieldName,
        runtime: appsync.FunctionRuntime.JS_1_0_0,
        code: appsync.Code.fromInline(`
          import { util } from "@aws-appsync/utils";
          export function request(ctx) {
            return {
              operation: "Query",
              ${extra}
              query: { expression: "${keyExpression}", expressionValues: util.dynamodb.toMapValues(${keyValues}) },
              limit: 1000,
              nextToken: ctx.args.nextToken,
            };
          }
          export function response(ctx) {
            if (ctx.error) util.error(ctx.error.message, ctx.error.type);
            // AWSJSON: AppSync serialises the array once; stringifying here would encode it twice.
            return { items: ctx.result.items, nextToken: ctx.result.nextToken };
          }
        `),
      });

    const stateDs = this.api.addDynamoDbDataSource("MatchStateDs", data.matchState);
    // Never return the workflow's task token or internal keys to screens.
    pageResolver(stateDs, "liveState", "tournamentId = :t", `{ ":t": ctx.args.tournamentId }`, `
      index: "byTournament",
      projection: {
        expression: "tournamentId, matchId, #n, sport, stage, #s, period, periodStartedAt, homeScore, awayScore, homePens, awayPens, version, updatedAt, #g, homeTeamId, awayTeamId, kickoffAt, endedBy, verifiedBy",
        expressionNames: { "#n": "number", "#s": "status", "#g": "group" },
      },`);
    pageResolver(this.api.addDynamoDbDataSource("MatchEventsDs", data.matchEvents), "matchEvents", "tournamentId = :t", `{ ":t": ctx.args.tournamentId }`, `index: "byTournament",`);
    pageResolver(this.api.addDynamoDbDataSource("StandingsDs", data.standings), "standings", "pk = :pk", `{ ":pk": ctx.args.tournamentId + "#" + ctx.args.sport }`);
    pageResolver(this.api.addDynamoDbDataSource("BracketsDs", data.brackets), "brackets", "pk = :pk", `{ ":pk": ctx.args.tournamentId }`);

    // ---- Event-handling Lambdas -----------------------------------------------------------
    const tableEnv = {
      MATCH_STATE_TABLE: data.matchState.tableName,
      MATCH_EVENTS_TABLE: data.matchEvents.tableName,
      STANDINGS_TABLE: data.standings.tableName,
      BRACKETS_TABLE: data.brackets.tableName,
      APPSYNC_URL: this.api.graphqlUrl,
      QUEUE_URL: this.queue.queueUrl,
      EVENT_BUS_NAME: this.bus.eventBusName,
    };

    const pointsCalculator = nodeFunction(this, "PointsCalculator", "points-calculator.ts", { environment: tableEnv });
    data.matchState.grantReadData(pointsCalculator);
    data.standings.grantWriteData(pointsCalculator);

    const bracketUpdater = nodeFunction(this, "BracketUpdater", "bracket-updater.ts", { environment: tableEnv });
    data.matchState.grantReadData(bracketUpdater);
    data.brackets.grantWriteData(bracketUpdater);

    for (const fn of [pointsCalculator, bracketUpdater]) {
      this.api.grantMutation(fn, "publishChange");
      this.queue.grantSendMessages(fn);
    }

    // EventBridge Scheduler puts MatchStartingSoon on the bus 15 minutes before each kick-off.
    const scheduleGroup = new scheduler.CfnScheduleGroup(this, "Reminders", { name: "matchday-reminders" });
    const schedulerRole = new iam.Role(this, "SchedulerRole", { assumedBy: new iam.ServicePrincipal("scheduler.amazonaws.com") });
    this.bus.grantPutEventsTo(schedulerRole);

    const notifier = nodeFunction(this, "Notifier", "notifier.ts", {
      environment: {
        ALERTS_TOPIC_ARN: this.alertsTopic.topicArn,
        STAFF_TOPIC_ARN: this.staffTopic.topicArn,
        EVENT_BUS_ARN: this.bus.eventBusArn,
        SCHEDULER_ROLE_ARN: schedulerRole.roleArn,
        SCHEDULE_GROUP: scheduleGroup.name!,
        API_URL_PARAMETER,
      },
    });
    notifier.addToRolePolicy(new iam.PolicyStatement({ actions: ["ssm:GetParameter"], resources: [`arn:${this.partition}:ssm:${this.region}:${this.account}:parameter${API_URL_PARAMETER}`] }));
    this.alertsTopic.grantPublish(notifier);
    this.staffTopic.grantPublish(notifier);
    notifier.addToRolePolicy(new iam.PolicyStatement({ actions: ["scheduler:CreateSchedule"], resources: [`arn:${this.partition}:scheduler:${this.region}:${this.account}:schedule/${scheduleGroup.name}/*`] }));
    schedulerRole.grantPassRole(notifier.grantPrincipal);
    this.functions = [pointsCalculator, bracketUpdater, notifier];

    // ---- Step Functions: result verification (FR4-FR7) -------------------------------------
    const detail = (field: string) => sfn.JsonPath.stringAt(`$.detail.${field}`);
    const opsAlert = (id: string, message: string) =>
      new tasks.SnsPublish(this, id, { topic: this.opsTopic, subject: "MatchDay workflow failure", message: sfn.TaskInput.fromText(message), resultPath: sfn.JsonPath.DISCARD });
    const failed = opsAlert("AlertTeamOnFailure", "A result workflow step failed after 3 attempts. Check the Step Functions execution.").next(new sfn.Fail(this, "WorkflowFailed"));

    const withRetries = <T extends sfn.TaskStateBase>(task: T): T => {
      task.addRetry({ errors: ["States.ALL"], maxAttempts: 3, interval: Duration.seconds(2), backoffRate: 2 });
      task.addCatch(failed, { resultPath: "$.error" });
      return task;
    };

    const notifyOfficials = withRetries(
      new tasks.SnsPublish(this, "AskOfficialToVerify", {
        topic: this.staffTopic,
        subject: "Result waiting for verification",
        message: sfn.TaskInput.fromText(
          sfn.JsonPath.format("Match {} has ended {}-{}. An official must approve or dispute it.", sfn.JsonPath.stringAt("$.detail.number"), sfn.JsonPath.stringAt("$.detail.homeScore"), sfn.JsonPath.stringAt("$.detail.awayScore")),
        ),
        messageAttributes: { tournamentId: { value: sfn.JsonPath.format("{}", detail("tournamentId")) } },
        resultPath: sfn.JsonPath.DISCARD,
      }),
    );

    // Pauses until the Scoring Service calls SendTaskSuccess with the official's decision.
    const awaitDecision = new tasks.SqsSendMessage(this, "WaitForOfficial", {
      queue: this.queue,
      integrationPattern: sfn.IntegrationPattern.WAIT_FOR_TASK_TOKEN,
      messageGroupId: detail("matchId"),
      messageDeduplicationId: sfn.JsonPath.format("{}-{}", sfn.JsonPath.executionName, sfn.JsonPath.stringAt("$$.State.EnteredTime")),
      messageBody: sfn.TaskInput.fromObject({
        kind: "await_verification",
        tournamentId: detail("tournamentId"),
        matchId: detail("matchId"),
        token: sfn.JsonPath.taskToken,
      }),
      taskTimeout: sfn.Timeout.duration(Duration.minutes(30)),
      resultPath: "$.decision",
    });
    const alertOrganizer = new tasks.SnsPublish(this, "AlertOrganizer", {
      topic: this.staffTopic,
      subject: "No official has verified a result",
      message: sfn.TaskInput.fromText(sfn.JsonPath.format("Match {} ended 30 minutes ago and is still waiting for an official.", sfn.JsonPath.stringAt("$.detail.number"))),
      messageAttributes: { tournamentId: { value: sfn.JsonPath.format("{}", detail("tournamentId")) } },
      resultPath: sfn.JsonPath.DISCARD,
    });
    awaitDecision.addCatch(alertOrganizer.next(awaitDecision), { errors: [sfn.Errors.TIMEOUT], resultPath: sfn.JsonPath.DISCARD });
    awaitDecision.addCatch(failed, { errors: [sfn.Errors.ALL], resultPath: "$.error" });

    const resultDetail = {
      tournamentId: detail("tournamentId"),
      matchId: detail("matchId"),
      number: sfn.JsonPath.numberAt("$.detail.number"),
      homeTeamId: detail("homeTeamId"),
      awayTeamId: detail("awayTeamId"),
      homeScore: sfn.JsonPath.numberAt("$.decision.homeScore"),
      awayScore: sfn.JsonPath.numberAt("$.decision.awayScore"),
      homePens: sfn.JsonPath.stringAt("$.decision.homePens"),
      awayPens: sfn.JsonPath.stringAt("$.decision.awayPens"),
    };
    const putEvent = (id: string, detailType: string) =>
      withRetries(
        new tasks.EventBridgePutEvents(this, id, {
          entries: [{ eventBus: this.bus, source: "matchday.workflow", detailType, detail: sfn.TaskInput.fromObject(resultDetail) }],
          resultPath: sfn.JsonPath.DISCARD,
        }),
      );

    const calculatePoints = withRetries(
      new tasks.LambdaInvoke(this, "UpdateStandings", {
        lambdaFunction: pointsCalculator,
        payload: sfn.TaskInput.fromObject({
          tournamentId: detail("tournamentId"), matchId: detail("matchId"), sport: detail("sport"), group: detail("group"),
          homeScore: sfn.JsonPath.numberAt("$.decision.homeScore"), awayScore: sfn.JsonPath.numberAt("$.decision.awayScore"),
        }),
        resultSelector: { "result.$": "$.Payload" },
        resultPath: "$.standings",
        retryOnServiceExceptions: false,
      }),
    );
    const advanceBracket = withRetries(
      new tasks.LambdaInvoke(this, "AdvanceBracket", {
        lambdaFunction: bracketUpdater,
        payload: sfn.TaskInput.fromObject(resultDetail),
        resultSelector: { "result.$": "$.Payload" },
        resultPath: "$.bracket",
        retryOnServiceExceptions: false,
      }),
    );
    const confirmed = putEvent("PublishResultConfirmed", "ResultConfirmed").next(new sfn.Succeed(this, "ResultConfirmed"));
    const disputed = putEvent("PublishResultDisputed", "ResultDisputed").next(new sfn.Succeed(this, "SentBackToScorekeeper"));

    const definition = notifyOfficials.next(awaitDecision).next(
      new sfn.Choice(this, "Approved?")
        .when(
          sfn.Condition.stringEquals("$.decision.decision", "approve"),
          new sfn.Choice(this, "League or knockout?")
            .when(sfn.Condition.stringEquals("$.detail.stage", "knockout"), advanceBracket.next(confirmed))
            .otherwise(calculatePoints.next(confirmed)),
        )
        .otherwise(disputed),
    );

    this.stateMachine = new sfn.StateMachine(this, "ResultVerification", {
      stateMachineName: "matchday-result-verification",
      definitionBody: sfn.DefinitionBody.fromChainable(definition),
      tracingEnabled: true,
      timeout: Duration.days(2),
      logs: { destination: new logs.LogGroup(this, "WorkflowLogs", { retention: logs.RetentionDays.TWO_WEEKS, removalPolicy: RemovalPolicy.DESTROY }), level: sfn.LogLevel.ERROR },
    });

    // Topics and the queue are encrypted with the data key: the workflow needs to use it.
    data.key.grant(this.stateMachine, "kms:GenerateDataKey*", "kms:Decrypt");

    // ---- EventBridge rules -----------------------------------------------------------------
    new events.Rule(this, "ScheduledToScoring", {
      eventBus: this.bus,
      description: "New fixtures create their live MatchState (Scoring Service)",
      eventPattern: { source: ["matchday.fixtures"], detailType: ["MatchScheduled"] },
      targets: [new targets.SqsQueue(this.queue, { messageGroupId: "fixtures" })],
    });
    new events.Rule(this, "ScheduledToNotifier", {
      eventBus: this.bus,
      description: "Reminder 15 minutes before kick-off",
      eventPattern: { source: ["matchday.fixtures"], detailType: ["MatchScheduled"] },
      targets: [new targets.LambdaFunction(notifier, { retryAttempts: 3 })],
    });
    new events.Rule(this, "EndedToWorkflow", {
      eventBus: this.bus,
      description: "A match that ends starts the verification workflow",
      eventPattern: { source: ["matchday.scoring"], detailType: ["MatchEnded"] },
      targets: [new targets.SfnStateMachine(this.stateMachine)],
    });
    new events.Rule(this, "AlertsToNotifier", {
      eventBus: this.bus,
      description: "Reminders and result alerts to followers; disputes to staff",
      eventPattern: { source: ["matchday.workflow"], detailType: ["MatchStartingSoon", "ResultConfirmed", "ResultDisputed"] },
      targets: [new targets.LambdaFunction(notifier, { retryAttempts: 3 })],
    });

    new CfnOutput(this, "GraphqlUrl", { value: this.api.graphqlUrl });
    new CfnOutput(this, "QueueUrl", { value: this.queue.queueUrl });
  }

  /** Publishing changes to screens (the Scoring Service's role). */
  grantPublish(grantee: iam.IGrantable) {
    this.api.grantMutation(grantee, "publishChange");
  }
}

// Re-exported for stacks that need the key type without importing data-stack directly.
export type DataKey = kms.IKey;
