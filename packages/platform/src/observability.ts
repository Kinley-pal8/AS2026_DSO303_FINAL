// Structured JSON logs (CloudWatch Logs Insights can query any field) and custom metrics in
// CloudWatch Embedded Metric Format: a log line that CloudWatch turns into a metric, no API call.

export const NAMESPACE = "MatchDayLive";

export function log(level: "info" | "warn" | "error", msg: string, fields: Record<string, unknown> = {}) {
  const line = JSON.stringify({ level, msg, time: new Date().toISOString(), service: process.env.SERVICE_NAME, ...fields });
  if (level === "error") console.error(line);
  else console.log(line);
}

export function metric(
  name: string,
  value: number,
  unit: "Milliseconds" | "Count" | "None" = "Count",
  dimensions: Record<string, string> = {},
) {
  const dims = { Service: process.env.SERVICE_NAME ?? "unknown", ...dimensions };
  console.log(
    JSON.stringify({
      _aws: {
        Timestamp: Date.now(),
        CloudWatchMetrics: [{ Namespace: NAMESPACE, Dimensions: [Object.keys(dims)], Metrics: [{ Name: name, Unit: unit }] }],
      },
      ...dims,
      [name]: value,
    }),
  );
}
