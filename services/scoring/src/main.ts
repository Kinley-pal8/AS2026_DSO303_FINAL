// Scoring Service entry point (one container per pod on EKS; the HPA runs 2–6 of them).
import { createServer } from "node:http";
import { DescribeTableCommand, DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { EventBridgeClient, PutEventsCommand } from "@aws-sdk/client-eventbridge";
import { SFNClient, SendTaskSuccessCommand, TaskDoesNotExist, TaskTimedOut } from "@aws-sdk/client-sfn";
import { BUS, log, publishChange, tableNames } from "@matchday/platform";
import { dynamoStore } from "./store.js";
import { runWorker } from "./worker.js";

process.env.SERVICE_NAME ??= "scoring";
const queueUrl = process.env.QUEUE_URL;
if (!queueUrl) throw new Error("QUEUE_URL is required");

const eventBridge = new EventBridgeClient({});
const sfn = new SFNClient({});
let stopping = false;
let ready = false;

// Liveness: the process is up. Readiness: DynamoDB is reachable and AppSync is configured, so a pod
// only starts taking messages once it can finish them (proposal: Health checks).
const probes = createServer(async (req, res) => {
  if (req.url === "/healthz") return void res.writeHead(200).end("ok");
  if (req.url === "/ready") return void res.writeHead(ready && !stopping ? 200 : 503).end(ready ? "ready" : "not ready");
  res.writeHead(404).end();
});
probes.listen(Number(process.env.PROBE_PORT ?? 8080));

async function checkReady() {
  const dynamo = new DynamoDBClient({});
  await dynamo.send(new DescribeTableCommand({ TableName: tableNames().matchState }));
  if (!process.env.APPSYNC_URL) log("warn", "APPSYNC_URL not set: changes will not reach screens");
  ready = true;
}

process.on("SIGTERM", () => {
  // Kubernetes sends SIGTERM on scale-in and rolling updates: finish the batch in hand, then exit.
  log("info", "SIGTERM: finishing current batch");
  stopping = true;
});

await checkReady();
await runWorker({
  queueUrl,
  stopping: () => stopping,
  deps: {
    store: dynamoStore(),
    publish: (change) => publishChange(change),
    emit: async (detailType, detail) => {
      const res = await eventBridge.send(
        new PutEventsCommand({ Entries: [{ EventBusName: BUS.name(), Source: BUS.sources.scoring, DetailType: detailType, Detail: JSON.stringify(detail) }] }),
      );
      if (res.FailedEntryCount) throw new Error(`EventBridge rejected ${detailType}`);
    },
    sendDecision: async (token, output) => {
      try {
        await sfn.send(new SendTaskSuccessCommand({ taskToken: token, output: JSON.stringify(output) }));
      } catch (err) {
        // The workflow already moved on (an earlier attempt got through, or it timed out): nothing to send.
        if (err instanceof TaskTimedOut || err instanceof TaskDoesNotExist) return;
        throw err;
      }
    },
  },
});
probes.close();
process.exit(0);
