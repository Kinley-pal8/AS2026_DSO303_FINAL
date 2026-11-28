# Runbook

Every alarm emails the team through the `matchday-ops` SNS topic and links here. Start at the
**Match-Day-Health** dashboard (CloudWatch → Dashboards).

## scorelatency

p95 from tap to AppSync push is over 2 s for 3 minutes.

1. Dashboard: is the queue backing up too? If yes, see `queuebacklog`.
2. If the queue is empty, AppSync is slow: CloudWatch → AppSync → `matchday-live` latency and errors.
3. X-Ray → Traces, filter `service("scoring")`: which segment is slow (DynamoDB, AppSync, EventBridge)?

## queuebacklog

More than 500 messages waiting.

1. `kubectl -n matchday get hpa scoring`: is it at 6 pods already?
2. `kubectl -n matchday get pods`: any `CrashLoopBackOff` or not `Ready`? `kubectl -n matchday logs deploy/scoring --tail=100`.
3. Not ready usually means DynamoDB is unreachable: check the pod's IAM role (IRSA) and the DynamoDB gateway endpoint.
4. Raise `maxReplicas` in `k8s/scoring/hpa.yaml` if every pod is healthy and busy.

## deadletters

A command failed 3 times and moved to `score-events-dlq.fifo`. Nothing is lost, but it is not applied.

1. SQS → `score-events-dlq.fifo` → Send and receive messages → Poll. Read the body and attributes.
2. Logs Insights on `/aws/containerinsights/matchday/application`: `filter log_processed.messageId = "<id>"`.
3. Fix the cause, then SQS → the DLQ → **Start DLQ redrive** back to `score-events.fifo`.

## api5xx

Over 1% of API requests fail.

1. API Gateway → `matchday-api` → Logs: which routes?
2. Fixtures routes: ECS → `fixtures` service → tasks healthy? Target groups healthy? RDS available?
3. Scoring routes: the API Gateway role can't send to SQS (KMS key or queue policy changed).

## fixturescpu / scoringcpu

CPU over 75% for 5 minutes. ECS and the HPA scale on their own; this alarm says they are at their
limit. Check for a loop in the logs before raising the maximums.

## workflowfailed

A result verification execution failed after retries.

1. Step Functions → `matchday-result-verification` → failed execution → the red state.
2. `UpdateStandings` / `AdvanceBracket`: open the Lambda's logs. Fix, then start a new execution with
   the same input (the steps are idempotent).

## <function>errors / <function>throttles

A Lambda (PointsCalculator, BracketUpdater, Notifier) failed or was throttled. Its log group is
`/aws/lambda/...<name>`; EventBridge retries the Notifier 3 times.
