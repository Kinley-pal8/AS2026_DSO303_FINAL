"use client";

// Keeps one tournament live on screen. The data comes from a LiveSource (AWS: API Gateway + AppSync;
// local: the bundled seed). Changes arrive over one AppSync subscription and are applied as they
// come; after a dropped connection the page reloads the whole state once, then resubscribes.
// The derived views (standings, discipline, schedule overlays) are the CST app's, unchanged.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import {
  computeDiscipline,
  type Discipline,
  computeStandings,
  type GroupCode,
  type GroupStandings,
  type Match,
  type Player,
  type Snapshot,
  type Team,
  withSchedule,
  withStoppages,
  withManOfTheMatch,
  withDisplayNames,
  withExtraTime,
  withShootouts,
} from "@/lib/tournament";
import { applyLiveChange, type LiveChange } from "@/lib/live/merge";
import type { LiveSource, LiveStatus } from "@/lib/live/source";

export type ConnectionState = LiveStatus;

export type TournamentContextValue = Snapshot & {
  teamsById: Map<number, Team>;
  matchesById: Map<number, Match>;
  playersById: Map<string, Player>;
  standings: Record<GroupCode, GroupStandings>;
  discipline: Discipline;
  connection: ConnectionState;
  /** Server time minus device time, in ms. Null until measured. */
  clockOffset: number | null;
  /** Device time when the data was loaded; "now" until the clock is measured. */
  renderedAt: number;
  source: LiveSource;
  local: { refresh: () => Promise<void> };
};

const TournamentContext = createContext<TournamentContextValue | null>(null);

// While the subscription is down and the page is visible, reload every 15-25 s (at random, so phones
// that lost the connection together don't all ask at once).
const POLL_MIN_MS = 15_000;
const POLL_JITTER_MS = 10_000;
const RESUBSCRIBE_DELAYS_MS = [2_000, 5_000, 10_000, 30_000];
const CLOCK_REMEASURE_MS = 5 * 60_000;

export function TournamentProvider({
  source,
  initial,
  renderedAt,
  children,
}: {
  source: LiveSource;
  initial: Snapshot;
  renderedAt: number;
  children: React.ReactNode;
}) {
  const [data, setData] = useState<Snapshot>(initial);
  const [connection, setConnection] = useState<ConnectionState>("connecting");
  const [clockOffset, setClockOffset] = useState<number | null>(null);
  const refreshing = useRef(false);
  // Changes that arrive while a full reload is in flight are applied again on top of it.
  const pending = useRef<LiveChange[] | null>(null);

  const refresh = useCallback(async () => {
    if (refreshing.current) return;
    refreshing.current = true;
    pending.current = [];
    try {
      const fresh = await source.load();
      const replay = pending.current ?? [];
      setData(replay.reduce(applyLiveChange, fresh));
    } catch {
      // Still offline; the next poll or reconnect tries again.
    } finally {
      pending.current = null;
      refreshing.current = false;
    }
  }, [source]);

  const measureClock = useCallback(async () => {
    try {
      const server = await source.serverNow();
      setClockOffset(server - Date.now());
    } catch {
      setClockOffset((prev) => prev ?? 0);
    }
  }, [source]);

  useEffect(() => {
    let unsubscribe: (() => void) | null = null;
    let pollTimer: ReturnType<typeof setTimeout> | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let attempt = 0;
    let disposed = false;
    let live = false;
    let hiddenSince: number | null = null;
    const visible = () => document.visibilityState === "visible";

    const schedulePoll = () => {
      if (pollTimer || disposed || live || !visible()) return;
      pollTimer = setTimeout(async () => {
        pollTimer = null;
        await refresh();
        schedulePoll();
      }, POLL_MIN_MS + Math.random() * POLL_JITTER_MS);
    };

    const subscribe = () => {
      if (disposed) return;
      unsubscribe?.();
      unsubscribe = source.subscribe(
        (change) => {
          pending.current?.push(change);
          setData((d) => applyLiveChange(d, change));
        },
        (status) => {
          if (disposed) return;
          if (status === "live") {
            attempt = 0;
            live = true;
            setConnection("live");
            // Catch anything that changed between the load (or a dropped connection) and now.
            refresh();
          } else if (status === "reconnecting") {
            live = false;
            setConnection("reconnecting");
            schedulePoll();
            if (!retryTimer) {
              const delay = RESUBSCRIBE_DELAYS_MS[Math.min(attempt++, RESUBSCRIBE_DELAYS_MS.length - 1)];
              retryTimer = setTimeout(() => {
                retryTimer = null;
                subscribe();
              }, delay);
            }
          }
        },
      );
    };

    const onVisibility = () => {
      if (!visible()) {
        hiddenSince = Date.now();
        return;
      }
      const hiddenFor = hiddenSince == null ? 0 : Date.now() - hiddenSince;
      hiddenSince = null;
      if (hiddenFor > CLOCK_REMEASURE_MS) measureClock();
      // Phones freeze background pages: catch up on return.
      if (hiddenFor > 15_000) refresh();
      if (!live) schedulePoll();
    };

    subscribe();
    const firstMeasure = setTimeout(measureClock, 0);
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("online", refresh);
    return () => {
      disposed = true;
      clearTimeout(firstMeasure);
      if (pollTimer) clearTimeout(pollTimer);
      if (retryTimer) clearTimeout(retryTimer);
      unsubscribe?.();
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("online", refresh);
    };
  }, [source, refresh, measureClock]);

  const value = useMemo<TournamentContextValue>(() => {
    const teams = withDisplayNames(data.teams, data.displayNames);
    const matches = withManOfTheMatch(
      withShootouts(
        withExtraTime(withStoppages(withSchedule(data.matches, data.kickoffChanges), data.stoppages), data.extraTimes, data.etBreaks),
        data.shootouts,
        data.kicks,
      ),
      data.motms ?? [],
    );
    return {
      ...data,
      teams,
      teamsById: new Map(teams.map((t) => [t.id, t])),
      matches,
      matchesById: new Map(matches.map((m) => [m.id, m])),
      playersById: new Map(data.players.map((p) => [p.id, p])),
      standings: computeStandings(teams, matches),
      discipline: computeDiscipline(matches, data.events),
      connection,
      clockOffset,
      renderedAt,
      source,
      local: { refresh },
    };
  }, [data, connection, clockOffset, renderedAt, source, refresh]);

  return <TournamentContext.Provider value={value}>{children}</TournamentContext.Provider>;
}

/** For chrome (header, nav) that also renders in the loading fallback, outside the provider. */
export function useOptionalTournament(): TournamentContextValue | null {
  return useContext(TournamentContext);
}

export function useTournament(): TournamentContextValue {
  const ctx = useContext(TournamentContext);
  if (!ctx) throw new Error("useTournament must be used inside <TournamentProvider>");
  return ctx;
}

/**
 * Server-aligned current time (ms), ticking every `intervalMs`.
 * Until the server clock has been measured it returns the load time.
 */
export function useServerNow(intervalMs = 1000): number {
  const { clockOffset, renderedAt } = useTournament();
  const [deviceNow, setDeviceNow] = useState<number | null>(null);

  useEffect(() => {
    const tick = () => setDeviceNow(Date.now());
    const start = setTimeout(tick, 0);
    const id = setInterval(tick, intervalMs);
    return () => {
      clearTimeout(start);
      clearInterval(id);
    };
  }, [intervalMs]);

  return deviceNow == null || clockOffset == null ? renderedAt : deviceNow + clockOffset;
}

const deviceAtLoad = typeof window === "undefined" ? null : Date.now();

/** Server time at a given device time. Pure, for tests. */
export function estimateServerNow(deviceNow: number, clockOffset: number | null, renderedAt: number, loadedAt: number | null): number {
  if (clockOffset != null) return deviceNow + clockOffset;
  return loadedAt == null ? renderedAt : renderedAt + Math.max(0, deviceNow - loadedAt);
}

/** Reads the server time right now, for a value taken at a moment. */
export function useServerTime(): () => number {
  const { clockOffset, renderedAt } = useTournament();
  return useCallback(() => estimateServerNow(Date.now(), clockOffset, renderedAt, deviceAtLoad), [clockOffset, renderedAt]);
}
