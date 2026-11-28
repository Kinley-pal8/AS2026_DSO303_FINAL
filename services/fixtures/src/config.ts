// All configuration comes from the environment. On ECS the database password is injected from
// AWS Secrets Manager by the task definition (never stored in code or images).
function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing environment variable ${name}`);
  return value;
}

export const config = {
  port: Number(process.env.PORT ?? 8080),
  db: {
    host: process.env.DB_HOST ?? "localhost",
    port: Number(process.env.DB_PORT ?? 5432),
    database: process.env.DB_NAME ?? "matchday",
    user: process.env.DB_USER ?? "matchday",
    password: process.env.DB_PASSWORD ?? "matchday",
    ssl: process.env.DB_SSL === "true",
  },
  /** EventBridge bus for MatchScheduled. Unset locally: events are logged instead of published. */
  eventBusName: process.env.EVENT_BUS_NAME ?? "",
  /** SNS topic for team alerts (FR8). Unset locally: follows are stored but not subscribed. */
  alertsTopicArn: process.env.ALERTS_TOPIC_ARN ?? "",
  /** Cognito user pool, to look up invited staff by email. */
  userPoolId: process.env.USER_POOL_ID ?? "",
  region: process.env.AWS_REGION ?? "us-east-1",
  required,
};
