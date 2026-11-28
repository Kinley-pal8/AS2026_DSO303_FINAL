// The SQS FIFO consumer loop. Messages are deleted only after they are applied (or rejected by the
// rules); anything else is left for SQS to redeliver, and after 3 receives SQS moves it to the
// dead-letter queue, which raises a CloudWatch alarm (NFR3: nothing is silently dropped).
import { DeleteMessageCommand, ReceiveMessageCommand, SQSClient, type Message } from "@aws-sdk/client-sqs";
import { log, metric } from "@matchday/platform";
import { BadCommand, parseCommand } from "./commands.js";
import { Rejected, handle, type Deps } from "./handler.js";

export interface WorkerOptions {
  queueUrl: string;
  sqs?: SQSClient;
  deps: Deps;
  /** Stop after the current batch when this returns true (SIGTERM). */
  stopping: () => boolean;
}

export async function runWorker({ queueUrl, sqs = new SQSClient({}), deps, stopping }: WorkerOptions): Promise<void> {
  log("info", "worker started", { queueUrl });
  while (!stopping()) {
    let messages: Message[] = [];
    try {
      const res = await sqs.send(
        new ReceiveMessageCommand({
          QueueUrl: queueUrl, MaxNumberOfMessages: 10, WaitTimeSeconds: 20, VisibilityTimeout: 30,
          MessageSystemAttributeNames: ["ApproximateReceiveCount", "MessageGroupId"],
          MessageAttributeNames: ["All"],
        }),
      );
      messages = res.Messages ?? [];
    } catch (err) {
      log("error", "receive failed", { error: String(err) });
      await new Promise((r) => setTimeout(r, 2_000));
      continue;
    }

    // Messages of one group arrive in order; once one fails, skip the rest of that group in this
    // batch so a later command never overtakes an earlier one.
    const blockedGroups = new Set<string>();
    for (const message of messages) {
      const group = message.Attributes?.MessageGroupId ?? "";
      if (blockedGroups.has(group)) continue;
      const ok = await processMessage(message, deps);
      if (ok) {
        await sqs.send(new DeleteMessageCommand({ QueueUrl: queueUrl, ReceiptHandle: message.ReceiptHandle! }));
      } else {
        blockedGroups.add(group);
      }
    }
  }
  log("info", "worker stopped");
}

/** True when the message is finished with (applied, duplicate or rejected); false to retry it. */
export async function processMessage(message: Message, deps: Deps): Promise<boolean> {
  const started = Date.now();
  try {
    const attributes = Object.fromEntries(
      Object.entries(message.MessageAttributes ?? {}).map(([k, v]) => [k, v.StringValue ?? ""]),
    );
    const cmd = parseCommand(message.Body ?? "", attributes);
    const outcome = await handle(cmd, deps);
    log("info", "command", { kind: cmd.kind, matchId: cmd.matchId, outcome, ms: Date.now() - started });
    metric("CommandsProcessed", 1, "Count", { Outcome: outcome });
    return true;
  } catch (err) {
    if (err instanceof BadCommand || err instanceof Rejected) {
      // The rules refused it: retrying can't help. Logged for the organizer's audit view.
      log("warn", "command rejected", { reason: (err as Error).message, messageId: message.MessageId });
      metric("CommandsRejected", 1);
      return true;
    }
    log("error", "command failed, will retry", { error: String(err), messageId: message.MessageId, receives: message.Attributes?.ApproximateReceiveCount });
    metric("CommandsFailed", 1);
    return false;
  }
}
