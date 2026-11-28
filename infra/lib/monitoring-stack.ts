// "Match Day Health": one dashboard answering "is live scoring working?", and alarms that email the
// team (SNS) before viewers notice. Thresholds come from the proposal's metrics table.
import { Duration, Stack, StackProps } from "aws-cdk-lib";
import * as apigw from "aws-cdk-lib/aws-apigateway";
import * as cw from "aws-cdk-lib/aws-cloudwatch";
import * as actions from "aws-cdk-lib/aws-cloudwatch-actions";
import * as ecs from "aws-cdk-lib/aws-ecs";
import * as lambda from "aws-cdk-lib/aws-lambda";
import * as sfn from "aws-cdk-lib/aws-stepfunctions";
import * as sns from "aws-cdk-lib/aws-sns";
import * as sqs from "aws-cdk-lib/aws-sqs";
import { Construct } from "constructs";

export interface MonitoringStackProps extends StackProps {
  api: apigw.RestApi;
  queue: sqs.IQueue;
  dlq: sqs.IQueue;
  functions: lambda.IFunction[];
  stateMachine: sfn.IStateMachine;
  fixturesService: ecs.FargateService;
  eksClusterName: string;
  opsTopic: sns.ITopic;
}

const NS = "MatchDayLive";

export class MonitoringStack extends Stack {
  constructor(scope: Construct, id: string, props: MonitoringStackProps) {
    super(scope, id, props);
    const alarmAction = new actions.SnsAction(props.opsTopic);
    const alarm = (id: string, metric: cw.IMetric, threshold: number, periods: number, description: string, comparison = cw.ComparisonOperator.GREATER_THAN_THRESHOLD) => {
      const a = new cw.Alarm(this, id, {
        alarmName: `matchday-${id}`,
        metric, threshold, evaluationPeriods: periods, comparisonOperator: comparison,
        treatMissingData: cw.TreatMissingData.NOT_BREACHING,
        alarmDescription: `${description} Runbook: docs/runbook.md#${id.toLowerCase()}`,
      });
      a.addAlarmAction(alarmAction);
      return a;
    };

    const latencyP95 = new cw.Metric({ namespace: NS, metricName: "ScoreUpdateLatency", dimensionsMap: { Service: "scoring", Sport: "football" }, statistic: "p95", period: Duration.minutes(1) });
    const queueDepth = props.queue.metricApproximateNumberOfMessagesVisible({ period: Duration.minutes(1) });
    const queueAge = props.queue.metricApproximateAgeOfOldestMessage({ period: Duration.minutes(1) });
    const dlqDepth = props.dlq.metricApproximateNumberOfMessagesVisible({ period: Duration.minutes(1) });
    const api5xx = props.api.metricServerError({ period: Duration.minutes(5), statistic: "Sum" });
    const apiCount = props.api.metricCount({ period: Duration.minutes(5), statistic: "Sum" });
    const api5xxRate = new cw.MathExpression({ expression: "IF(count > 0, 100 * errors / count, 0)", usingMetrics: { errors: api5xx, count: apiCount }, period: Duration.minutes(5), label: "5XX %" });
    const ecsCpu = props.fixturesService.metricCpuUtilization({ period: Duration.minutes(1) });
    const podCpu = new cw.Metric({ namespace: "ContainerInsights", metricName: "pod_cpu_utilization", dimensionsMap: { ClusterName: props.eksClusterName, Namespace: "matchday", Service: "scoring" }, period: Duration.minutes(1) });
    const sfnFailed = props.stateMachine.metricFailed({ period: Duration.minutes(5) });
    const processed = new cw.Metric({ namespace: NS, metricName: "CommandsProcessed", dimensionsMap: { Service: "scoring", Outcome: "applied" }, statistic: "Sum", period: Duration.minutes(1) });

    alarm("ScoreLatency", latencyP95, 2000, 3, "Score updates take over 2 s to reach screens (NFR1).");
    alarm("QueueBacklog", queueDepth, 500, 2, "Scoring is not keeping up with the queue: check pods and HPA.");
    alarm("DeadLetters", dlqDepth, 0, 1, "A score command failed 3 times and was set aside (NFR3).");
    alarm("Api5xx", api5xxRate, 1, 2, "Over 1% of API requests fail.");
    alarm("FixturesCpu", ecsCpu, 75, 5, "Fixtures Service CPU above 75%.");
    alarm("ScoringCpu", podCpu, 75, 5, "Scoring pods CPU above 75%.");
    alarm("WorkflowFailed", sfnFailed, 0, 1, "A result verification workflow failed.");
    for (const fn of props.functions) {
      alarm(`${fn.node.id}Errors`, fn.metricErrors({ period: Duration.minutes(5) }), 0, 1, `Lambda ${fn.node.id} is failing.`);
      alarm(`${fn.node.id}Throttles`, fn.metricThrottles({ period: Duration.minutes(5) }), 0, 1, `Lambda ${fn.node.id} is throttled.`);
    }

    const dashboard = new cw.Dashboard(this, "MatchDayHealth", { dashboardName: "Match-Day-Health" });
    dashboard.addWidgets(
      new cw.TextWidget({ markdown: "# Match Day Health\nIs live scoring working? Latency under 2 s, queue near zero, dead-letter queue empty.", width: 24, height: 2 }),
      new cw.GraphWidget({ title: "Score update latency p95 (ms)", left: [latencyP95], leftAnnotations: [{ value: 2000, label: "NFR1 target", color: "#d62728" }], width: 8 }),
      new cw.GraphWidget({ title: "Score queue: depth and oldest message (s)", left: [queueDepth], right: [queueAge], width: 8 }),
      new cw.SingleValueWidget({ title: "Dead-letter messages", metrics: [dlqDepth], width: 4 }),
      new cw.SingleValueWidget({ title: "Commands applied / min", metrics: [processed], width: 4 }),
      new cw.GraphWidget({ title: "API requests and 5XX %", left: [apiCount], right: [api5xxRate], width: 8 }),
      new cw.GraphWidget({ title: "CPU: Fixtures tasks and Scoring pods (%)", left: [ecsCpu, podCpu], width: 8 }),
      new cw.GraphWidget({ title: "Result workflow", left: [props.stateMachine.metricStarted(), props.stateMachine.metricSucceeded(), sfnFailed], width: 8 }),
      new cw.LogQueryWidget({
        title: "Rejected score commands (latest)",
        logGroupNames: [`/aws/containerinsights/${props.eksClusterName}/application`],
        queryLines: ["fields @timestamp, log_processed.reason, log_processed.messageId", "filter log_processed.msg = 'command rejected'", "sort @timestamp desc", "limit 20"],
        width: 24,
      }),
    );
  }
}
