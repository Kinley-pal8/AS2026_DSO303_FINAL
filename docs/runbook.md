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

1. `aws ecs describe-services --cluster matchday --services scoring`: is it at 6 tasks already (the scaling maximum)?
2. Are tasks stopping or unhealthy? ECS console → `scoring` → Tasks and Events, and `aws logs tail /matchday/scoring --since 10m`.
3. Unhealthy usually means DynamoDB is unreachable: check the task role and the DynamoDB gateway endpoint.
4. Raise `maxCapacity` for the Scoring Service in `infra/lib/compute-stack.ts` if every task is healthy and busy.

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

CPU over 75% for 5 minutes. ECS scales both services on its own; this alarm says they are at their
limit. Check for a loop in the logs before raising the maximums.

## workflowfailed

A result verification execution failed after retries.

1. Step Functions → `matchday-result-verification` → failed execution → the red state.
2. `UpdateStandings` / `AdvanceBracket`: open the Lambda's logs. Fix, then start a new execution with
   the same input (the steps are idempotent).

## <function>errors / <function>throttles

A Lambda (PointsCalculator, BracketUpdater, Notifier) failed or was throttled. Its log group is
`/aws/lambda/...<name>`; EventBridge retries the Notifier 3 times.

## Common problems (no alarm)

| What you see | Why | What to do |
|---|---|---|
| 403 right after being invited, or after creating a tournament | API Gateway caches each permission decision for 5 minutes per sign-in token | Sign out and in again (the console does this by itself after creating a tournament) |
| "You aren't the organizer of tournament N" | The organizer steps point at a tournament this account did not create | Create your own in step 1, or type the number of one you organize |
| No result email | Nobody follows that team, or the follow was not confirmed | Match details → Get result emails → confirm the AWS email (check spam). `aws sns list-subscriptions-by-topic` on `matchday-alerts` shows each follower; the topic's `NumberOfNotificationsFilteredOut` metric counts results nobody followed |
| No dispute email | Nobody is subscribed to the `matchday-staff` topic | Subscribe a staff email to it |
| The site still looks old after a deploy | Browser cache | Ctrl+Shift+R; restart the browser for the tab icon |
| The plain address opens a tournament instead of the home page | Not any more: `/` without `?t=` always shows the home page; use "All tournaments" in a tournament's header | - |
| A new Fixtures image is not running | `:latest` did not change the task definition | `aws ecs update-service --cluster matchday --service fixtures --force-new-deployment` |
| A tournament import returns 403 "Forbidden" | The WAF's 8 KB body rule | Already set to count on the API web ACL; check `aws wafv2 get-sampled-requests` if it comes back |
