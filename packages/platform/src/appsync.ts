// Publishes a change to AppSync so every subscribed screen updates (AppSync subscriptions fire only
// for mutations made through AppSync). Signed with SigV4 using the caller's IAM role (EKS Pod
// Identity / IRSA on the Scoring Service, the execution role on Lambda).
import { Sha256 } from "@aws-crypto/sha256-js";
import { defaultProvider } from "@aws-sdk/credential-provider-node";
import { HttpRequest } from "@smithy/protocol-http";
import { SignatureV4 } from "@smithy/signature-v4";

/** What changed: the web app applies these to its local copy of the tournament. */
export type ChangeTable = "match_state" | "match_event" | "standings" | "bracket";

export interface Change {
  tournamentId: string;
  table: ChangeTable;
  op: "upsert" | "delete";
  row: unknown;
}

const MUTATION = /* GraphQL */ `
  mutation PublishChange($tournamentId: ID!, $table: String!, $op: String!, $row: AWSJSON!) {
    publishChange(tournamentId: $tournamentId, table: $table, op: $op, row: $row) { tournamentId table op row }
  }
`;

let signer: SignatureV4 | null = null;

export async function publishChange(change: Change, endpoint = process.env.APPSYNC_URL): Promise<void> {
  if (!endpoint) {
    // Local runs without AppSync: log so the flow can still be followed.
    console.log(JSON.stringify({ msg: "appsync publish (local, skipped)", table: change.table, tournamentId: change.tournamentId }));
    return;
  }
  const url = new URL(endpoint);
  const region = process.env.AWS_REGION ?? "us-east-1";
  signer ??= new SignatureV4({ credentials: defaultProvider(), region, service: "appsync", sha256: Sha256 });
  const body = JSON.stringify({ query: MUTATION, variables: { ...change, row: JSON.stringify(change.row) } });
  const request = new HttpRequest({
    method: "POST",
    protocol: url.protocol,
    hostname: url.hostname,
    path: url.pathname,
    headers: { host: url.hostname, "content-type": "application/json" },
    body,
  });
  const signed = await signer.sign(request);
  const res = await fetch(endpoint, { method: "POST", headers: signed.headers as Record<string, string>, body });
  const json = (await res.json().catch(() => ({}))) as { errors?: { message: string }[] };
  if (!res.ok || json.errors?.length) {
    throw new Error(`AppSync publishChange failed (${res.status}): ${json.errors?.map((e) => e.message).join("; ") ?? "no body"}`);
  }
}
