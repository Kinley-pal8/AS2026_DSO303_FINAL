// Where the screens get their data. Two interchangeable sources with one interface:
//  - aws:   fixtures from API Gateway (Fixtures Service), live state from AppSync (DynamoDB), live
//           changes over an AppSync subscription; staff commands go to API Gateway → SQS.
//  - local: the bundled CST seed, with staff commands applied in the browser by the same rules
//           package the Scoring Service uses, shared between tabs. For development and offline demos.
import {
  applyEvent,
  applyLifecycle,
  applyVerification,
  newMatchState,
  type EventType,
  type MatchState,
  type ScoreEvent,
} from "@matchday/rules";
import type { Snapshot } from "../tournament";
import { allPages, subscribeToTournament, type AppSyncConfig } from "./appsync";
import { isAwsMode, runtimeConfig, tournamentId, type RuntimeConfig } from "./config";
import { setCstTeamData } from "@/data/team-names";
import { applyLiveChange, withSlotLabels, type LiveChange, type LiveMatchState, type LiveScoreEvent } from "./merge";

export type LiveStatus = "connecting" | "live" | "reconnecting";

export type StaffCommand =
  | { kind: "event"; matchId: number; type: EventType; side: "home" | "away"; minute?: number }
  | { kind: "start" | "end"; matchId: number }
  | { kind: "period"; matchId: number; action: "end_period" | "start_period" }
  | { kind: "penalties"; matchId: number; homePens: number; awayPens: number }
  | { kind: "verify"; matchId: number; decision: "approve" | "dispute" };

export interface TournamentInfo {
  id: string;
  name: string;
}

export interface LiveSource {
  mode: "aws" | "local";
  tournament: TournamentInfo;
  load(): Promise<Snapshot>;
  subscribe(onChange: (c: LiveChange) => void, onStatus: (s: LiveStatus) => void): () => void;
  serverNow(): Promise<number>;
  /** Staff only. `token` is the Cognito id token (aws mode). Resolves once the API accepted it. */
  send(cmd: StaffCommand, token?: string): Promise<void>;
}

let current: Promise<LiveSource> | null = null;

export function liveSource(): Promise<LiveSource> {
  current ??= runtimeConfig().then((c) => (isAwsMode(c) ? awsSource(c) : localSource()));
  return current;
}

// ---- AWS -------------------------------------------------------------------------------------

const LIVE_STATE = /* GraphQL */ `query Live($tournamentId: ID!, $nextToken: String) { liveState(tournamentId: $tournamentId, nextToken: $nextToken) { items nextToken } }`;
const EVENTS = /* GraphQL */ `query Events($tournamentId: ID!, $nextToken: String) { matchEvents(tournamentId: $tournamentId, nextToken: $nextToken) { items nextToken } }`;

async function awsSource(c: RuntimeConfig & { apiUrl: string; graphqlUrl: string; graphqlApiKey: string }): Promise<LiveSource> {
  let tid = tournamentId(c);
  const api = c.apiUrl.replace(/\/?$/, "/");
  const appsync: AppSyncConfig = { graphqlUrl: c.graphqlUrl, apiKey: c.graphqlApiKey };
  const getInfo = (id: string) => fetch(`${api}tournaments/${id}`).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  let info = await getInfo(tid);
  if (!info) {
    // The tournament was removed (or the default one never existed): fall back to the newest
    // tournament that does exist, so the console and the pages still load.
    const list = await fetch(`${api}tournaments`).then((r) => (r.ok ? r.json() : null)).catch(() => null);
    const newest = ((list?.tournaments ?? []) as { id: number }[]).reduce<number | null>((max, t) => (max === null || t.id > max ? t.id : max), null);
    if (newest !== null) {
      tid = String(newest);
      info = await getInfo(tid);
    }
  }

  // CST team names and logos only for the CST tournament (they are keyed by short code).
  setCstTeamData(/^CST Silver Jubilee/i.test(info?.tournament?.name ?? ""));
  return {
    mode: "aws",
    tournament: { id: tid, name: info?.tournament?.name ?? "MatchDay Live" },
    async load() {
      const res = await fetch(`${api}tournaments/${tid}/snapshot`);
      if (!res.ok) throw new Error(`snapshot ${res.status}`);
      const { snapshot } = (await res.json()) as { snapshot: Snapshot };
      const [states, events] = await Promise.all([
        allPages<LiveMatchState>(appsync, "liveState", LIVE_STATE, { tournamentId: tid }),
        allPages<LiveScoreEvent>(appsync, "matchEvents", EVENTS, { tournamentId: tid }),
      ]);
      // Organizer-made knockout matches get bracket labels so the knockouts page can place them.
      let data = withSlotLabels(snapshot);
      for (const row of states) data = applyLiveChange(data, { tournamentId: tid, table: "match_state", op: "upsert", row });
      for (const row of events) data = applyLiveChange(data, { tournamentId: tid, table: "match_event", op: "upsert", row });
      return data;
    },
    subscribe(onChange, onStatus) {
      return subscribeToTournament(appsync, tid, onChange, (s) => onStatus(s === "live" ? "live" : s === "connecting" ? "connecting" : "reconnecting"));
    },
    async serverNow() {
      const sent = Date.now();
      const { now } = (await fetch(`${api}time`, { cache: "no-store" }).then((r) => r.json())) as { now: number };
      return now + (Date.now() - sent) / 2;
    },
    async send(cmd, token) {
      if (!token) throw new Error("Sign in first");
      const base = `${api}tournaments/${tid}/matches/${cmd.matchId}`;
      const [route, body] =
        cmd.kind === "event" ? ["events", { eventId: crypto.randomUUID(), type: cmd.type, side: cmd.side, ...(cmd.minute != null ? { minute: cmd.minute } : {}) }]
        : cmd.kind === "period" ? ["period", { action: cmd.action }]
        : cmd.kind === "penalties" ? ["penalties", { homePens: cmd.homePens, awayPens: cmd.awayPens }]
        : cmd.kind === "verify" ? ["verify", { decision: cmd.decision }]
        : [cmd.kind, {}];
      const res = await fetch(`${base}/${route}`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: token },
        body: JSON.stringify(body),
      });
      if (res.status === 401 || res.status === 403) throw new Error("You don't have that role in this tournament");
      if (!res.ok) throw new Error(`The server refused it (${res.status})`);
    },
  };
}

// ---- Local -----------------------------------------------------------------------------------

const STORE_KEY = "matchday-local-v1";
type LocalStore = { states: Record<string, MatchState>; events: ScoreEvent[] };

function readStore(): LocalStore {
  try {
    return JSON.parse(localStorage.getItem(STORE_KEY) ?? "") as LocalStore;
  } catch {
    return { states: {}, events: [] };
  }
}

async function localSource(): Promise<LocalSource> {
  return new LocalSource();
}

class LocalSource implements LiveSource {
  mode = "local" as const;
  tournament = { id: "1", name: "CST Silver Jubilee Football (local data)" };
  private listeners = new Set<(c: LiveChange) => void>();
  private channel = typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel("matchday-local");
  private seed: Snapshot | null = null;

  constructor() {
    // Other tabs (a scorekeeper tab and a fan tab side by side) see each change at once.
    this.channel?.addEventListener("message", (e) => this.listeners.forEach((l) => l(e.data as LiveChange)));
  }

  async load(): Promise<Snapshot> {
    const res = await fetch("/seed/snapshot.json");
    if (!res.ok) throw new Error("seed missing: run npm run seed");
    this.seed = ((await res.json()) as { snapshot: Snapshot }).snapshot;
    const store = readStore();
    let data = this.seed;
    for (const row of Object.values(store.states)) data = applyLiveChange(data, { tournamentId: "1", table: "match_state", op: "upsert", row });
    for (const row of store.events) data = applyLiveChange(data, { tournamentId: "1", table: "match_event", op: "upsert", row });
    return data;
  }

  subscribe(onChange: (c: LiveChange) => void, onStatus: (s: LiveStatus) => void) {
    this.listeners.add(onChange);
    setTimeout(() => onStatus("live"), 0);
    return () => void this.listeners.delete(onChange);
  }

  async serverNow() {
    return Date.now();
  }

  async send(cmd: StaffCommand) {
    if (!this.seed) await this.load();
    const store = readStore();
    const match = this.seed!.matches.find((m) => m.id === cmd.matchId);
    if (!match) throw new Error("No such match");
    const now = new Date().toISOString();
    const key = String(cmd.matchId);
    const state =
      store.states[key] ??
      newMatchState("1", key, "football", match.stage === "group" ? "league" : "knockout", now);
    const base = { tournamentId: "1", matchId: key, recordedBy: "local", recordedAt: now };
    const changes: LiveChange[] = [];
    let next: MatchState;
    if (cmd.kind === "event") {
      const event: ScoreEvent = { ...base, eventId: crypto.randomUUID(), type: cmd.type, side: cmd.side, minute: cmd.minute ?? null };
      next = applyEvent(state, event);
      store.events.push(event);
      changes.push({ tournamentId: "1", table: "match_event", op: "upsert", row: event });
    } else if (cmd.kind === "verify") {
      next = applyVerification(state, cmd.decision, now);
    } else {
      const action = cmd.kind === "period" ? cmd.action : cmd.kind === "penalties" ? "set_penalties" : cmd.kind;
      next = applyLifecycle(state, { ...base, action, ...(cmd.kind === "penalties" ? { homePens: cmd.homePens, awayPens: cmd.awayPens } : {}) });
    }
    store.states[key] = next;
    changes.push({ tournamentId: "1", table: "match_state", op: "upsert", row: { ...next, homeTeamId: null, awayTeamId: null } });
    localStorage.setItem(STORE_KEY, JSON.stringify(store));
    for (const c of changes) {
      this.listeners.forEach((l) => l(c));
      this.channel?.postMessage(c);
    }
  }
}

/** Local mode only: forget every local change and go back to the seed. */
export function resetLocalData() {
  localStorage.removeItem(STORE_KEY);
}
