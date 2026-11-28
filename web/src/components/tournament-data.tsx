"use client";

// Loads the tournament in the browser (the site is static files), then hands it to the provider,
// which keeps it live. Shows the page skeleton while loading.
import { useEffect, useState } from "react";
import type { Snapshot } from "@/lib/tournament";
import { liveSource, type LiveSource } from "@/lib/live/source";
import { TournamentProvider } from "./tournament-provider";

type Loaded = { source: LiveSource; snapshot: Snapshot; renderedAt: number };

export function TournamentData({ children, fallback }: { children: React.ReactNode; fallback: React.ReactNode }) {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const source = await liveSource();
        const snapshot = await source.load();
        if (!cancelled) setLoaded({ source, snapshot, renderedAt: Date.now() });
      } catch {
        if (!cancelled) setFailed(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  if (failed) return <LoadError />;
  if (!loaded) return <>{fallback}</>;
  return (
    <TournamentProvider source={loaded.source} initial={loaded.snapshot} renderedAt={loaded.renderedAt}>
      {children}
    </TournamentProvider>
  );
}

function LoadError() {
  return (
    <main className="mx-auto max-w-xl px-4 pt-10">
      <div className="rounded-2xl bg-card p-6 text-center shadow-sm">
        <p className="font-display text-2xl font-semibold">Scores are taking a moment</p>
        <p className="mt-2 text-sm text-muted">We couldn&apos;t reach the scoreboard. Check your connection and try again.</p>
        <a href="" className="mt-5 inline-flex h-12 items-center rounded-full bg-brand px-6 font-semibold text-white">
          Try again
        </a>
      </div>
    </main>
  );
}
