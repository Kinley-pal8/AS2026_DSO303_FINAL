// API Gateway Lambda authorizer (TOKEN). Verifies the Cognito token, reads the caller's roles from the
// Membership table (RDS) and returns one policy covering every route they may call. API Gateway caches
// the policy for 5 minutes per token, so most write requests never invoke this function.
import { CognitoJwtVerifier } from "aws-jwt-verify";
import { GetSecretValueCommand, SecretsManagerClient } from "@aws-sdk/client-secrets-manager";
import type { APIGatewayAuthorizerResult, APIGatewayTokenAuthorizerEvent } from "aws-lambda";
import pg from "pg";
import { log } from "@matchday/platform";

export type Role = "organizer" | "scorekeeper" | "official";
export interface Membership {
  tournament_id: number | string;
  role: Role;
}

/** Route patterns each role may call, relative to the API stage ARN. `{t}` is the tournament id. */
const ROUTES: Record<Role, string[]> = {
  organizer: ["*/tournaments/{t}", "*/tournaments/{t}/*"],
  scorekeeper: [
    "POST/tournaments/{t}/matches/*/events",
    "POST/tournaments/{t}/matches/*/start",
    "POST/tournaments/{t}/matches/*/period",
    "POST/tournaments/{t}/matches/*/penalties",
    "POST/tournaments/{t}/matches/*/end",
  ],
  official: ["POST/tournaments/{t}/matches/*/verify"],
};
/** Any signed-in user. */
const ANY_USER = ["POST/tournaments", "POST/tournaments/import"];

/** The policy statement resources for a user's memberships. Pure, so it is unit tested. */
export function allowedResources(methodArn: string, memberships: Membership[]): string[] {
  // arn:aws:execute-api:region:account:apiId/stage/METHOD/path → keep up to the stage.
  const [apiArn, stage] = methodArn.split("/");
  const base = `${apiArn}/${stage}/`;
  const out = new Set(ANY_USER.map((r) => base + r));
  for (const m of memberships) {
    for (const route of ROUTES[m.role] ?? []) out.add(base + route.replace("{t}", String(m.tournament_id)));
  }
  return [...out].sort();
}

const verifier = CognitoJwtVerifier.create({
  userPoolId: process.env.USER_POOL_ID ?? "us-east-1_placeholder",
  tokenUse: null, // id or access token
  clientId: process.env.USER_POOL_CLIENT_ID ?? null,
});

let pool: pg.Pool | null = null;
async function db(): Promise<pg.Pool> {
  if (pool) return pool;
  // The RDS credentials live in Secrets Manager (rotated); read once per cold start.
  const secret = await new SecretsManagerClient({}).send(new GetSecretValueCommand({ SecretId: process.env.DB_SECRET_ARN }));
  const c = JSON.parse(secret.SecretString ?? "{}");
  pool = new pg.Pool({ host: c.host, port: c.port, user: c.username, password: c.password, database: c.dbname ?? "matchday", ssl: { rejectUnauthorized: false }, max: 2 });
  return pool;
}

export async function handler(event: APIGatewayTokenAuthorizerEvent): Promise<APIGatewayAuthorizerResult> {
  process.env.SERVICE_NAME ??= "authorizer";
  const token = event.authorizationToken?.replace(/^Bearer\s+/i, "");
  let payload: { sub: string; email?: unknown };
  try {
    payload = (await verifier.verify(token ?? "")) as typeof payload;
  } catch {
    // API Gateway turns this exact message into a 401.
    throw new Error("Unauthorized");
  }
  const { rows } = await (await db()).query<Membership>("select tournament_id, role from memberships where user_id = $1", [payload.sub]);
  const resources = allowedResources(event.methodArn, rows);
  log("info", "authorized", { user: payload.sub, memberships: rows.length });
  return {
    principalId: payload.sub,
    policyDocument: { Version: "2012-10-17", Statement: [{ Action: "execute-api:Invoke", Effect: "Allow", Resource: resources }] },
    // Passed to the integrations: x-user-id for the Fixtures Service, recordedBy in SQS messages.
    context: { userId: payload.sub, email: typeof payload.email === "string" ? payload.email : "" },
  };
}
