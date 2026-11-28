// A small AppSync client: GraphQL queries over HTTPS and the real-time subscription protocol over a
// WebSocket, both with the public API key. No SDK, so the page stays light on phones.
import type { LiveChange } from "./merge";

export interface AppSyncConfig {
  graphqlUrl: string;
  apiKey: string;
}

export async function graphql<T>(c: AppSyncConfig, query: string, variables: Record<string, unknown>): Promise<T> {
  const res = await fetch(c.graphqlUrl, {
    method: "POST",
    headers: { "content-type": "application/json", "x-api-key": c.apiKey },
    body: JSON.stringify({ query, variables }),
  });
  const json = (await res.json()) as { data?: T; errors?: { message: string }[] };
  if (!res.ok || json.errors?.length) throw new Error(json.errors?.map((e) => e.message).join("; ") ?? `AppSync ${res.status}`);
  return json.data as T;
}

/** All pages of a Page-returning query (items arrive as a JSON string). */
export async function allPages<T>(c: AppSyncConfig, field: string, query: string, variables: Record<string, unknown>): Promise<T[]> {
  const out: T[] = [];
  let nextToken: string | null = null;
  do {
    const data: Record<string, { items: string; nextToken: string | null }> = await graphql(c, query, { ...variables, nextToken });
    out.push(...(JSON.parse(data[field].items) as T[]));
    nextToken = data[field].nextToken;
  } while (nextToken);
  return out;
}

const SUBSCRIPTION = /* GraphQL */ `
  subscription OnChange($tournamentId: ID!) {
    onChange(tournamentId: $tournamentId) { tournamentId table op row }
  }
`;

export type SubscriptionStatus = "connecting" | "live" | "closed";

/**
 * Subscribes to every change in a tournament. Calls onStatus("live") once AppSync acknowledges the
 * subscription and onStatus("closed") when the connection drops (the caller reconnects and catches up).
 * Returns a function that closes the connection.
 */
export function subscribeToTournament(
  c: AppSyncConfig,
  tournamentId: string,
  onChange: (change: LiveChange) => void,
  onStatus: (status: SubscriptionStatus) => void,
): () => void {
  const url = new URL(c.graphqlUrl);
  const host = url.host;
  const realtimeHost = host.replace("appsync-api", "appsync-realtime-api");
  const auth = { host, "x-api-key": c.apiKey };
  const header = btoa(JSON.stringify(auth));
  const ws = new WebSocket(`wss://${realtimeHost}/graphql?header=${encodeURIComponent(header)}&payload=e30=`, ["graphql-ws"]);
  const id = `t-${tournamentId}-${Date.now()}`;
  let keepAliveTimer: ReturnType<typeof setTimeout> | null = null;
  let timeoutMs = 300_000;
  let closed = false;

  const resetKeepAlive = () => {
    if (keepAliveTimer) clearTimeout(keepAliveTimer);
    // No "ka" from AppSync within the timeout: the connection is dead even if the socket isn't closed.
    keepAliveTimer = setTimeout(() => ws.close(), timeoutMs);
  };

  onStatus("connecting");
  ws.onopen = () => ws.send(JSON.stringify({ type: "connection_init" }));
  ws.onmessage = (msg) => {
    const m = JSON.parse(String(msg.data)) as { type: string; id?: string; payload?: Record<string, unknown> };
    switch (m.type) {
      case "connection_ack":
        timeoutMs = Number(m.payload?.connectionTimeoutMs ?? timeoutMs);
        resetKeepAlive();
        ws.send(
          JSON.stringify({
            id,
            type: "start",
            payload: { data: JSON.stringify({ query: SUBSCRIPTION, variables: { tournamentId } }), extensions: { authorization: auth } },
          }),
        );
        break;
      case "ka":
        resetKeepAlive();
        break;
      case "start_ack":
        onStatus("live");
        break;
      case "data": {
        const change = (m.payload as { data?: { onChange?: LiveChange & { row: string } } })?.data?.onChange;
        if (change) onChange({ ...change, row: typeof change.row === "string" ? JSON.parse(change.row) : change.row });
        break;
      }
      case "error":
      case "connection_error":
        ws.close();
        break;
    }
  };
  ws.onclose = () => {
    if (keepAliveTimer) clearTimeout(keepAliveTimer);
    if (!closed) onStatus("closed");
  };
  return () => {
    closed = true;
    if (keepAliveTimer) clearTimeout(keepAliveTimer);
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ id, type: "stop" }));
    ws.close();
  };
}
