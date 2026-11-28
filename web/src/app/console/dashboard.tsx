"use client";

// Staff dashboard: every published tournament, with its own share link (/?t=<id>), so one
// deployment serves many tournaments. Reads the public tournament list from the Fixtures API.
import { useEffect, useState } from "react";
import type { RuntimeConfig } from "@/lib/live/config";

type Tournament = { id: number; name: string; start_date: string | null; end_date: string | null; sports: string[] | null };

const LINK = "rounded-lg border border-border px-3 py-2 text-sm font-semibold text-brand-text";

function dateRange(t: Tournament): string {
  const f = (d: string | null) => (d ? new Date(`${d.slice(0, 10)}T00:00:00`).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) : "");
  return [f(t.start_date), f(t.end_date)].filter(Boolean).join(" – ");
}

export function Dashboard({ config, currentTournament }: { config: RuntimeConfig; currentTournament: string }) {
  const [list, setList] = useState<Tournament[] | null>(null);
  const [copied, setCopied] = useState<number | null>(null);
  const [showAll, setShowAll] = useState(false);

  useEffect(() => {
    if (!config.apiUrl) return;
    fetch(`${config.apiUrl.replace(/\/?$/, "/")}tournaments`)
      .then((r) => (r.ok ? r.json() : { tournaments: [] }))
      .then((d: { tournaments: Tournament[] }) => setList(d.tournaments))
      .catch(() => setList([]));
  }, [config.apiUrl]);

  const share = async (id: number) => {
    const url = `${location.origin}/?t=${id}`;
    try {
      await navigator.clipboard.writeText(url);
    } catch {
      window.prompt("Copy this link", url);
    }
    setCopied(id);
    setTimeout(() => setCopied(null), 2000);
  };

  if (!list) return <p className="rounded-2xl bg-card p-4 text-sm text-muted shadow-sm">Loading tournaments…</p>;
  // The open tournament first, then the newest.
  const sorted = [...list].sort((a, b) => (String(b.id) === currentTournament ? 1 : 0) - (String(a.id) === currentTournament ? 1 : 0) || b.id - a.id);
  const shown = showAll ? sorted : sorted.slice(0, 4);

  return (
    <section className="space-y-3 rounded-2xl bg-card p-4 shadow-sm">
      <div>
        <h2 className="font-display text-xl font-semibold">Tournaments</h2>
        <p className="text-sm text-muted">Each tournament has its own link. Share it with fans; staff score from its console.</p>
      </div>
      {shown.map((t) => {
        const open = String(t.id) === currentTournament;
        return (
          <div key={t.id} className={`space-y-2 rounded-xl border p-3 ${open ? "border-brand" : "border-border"}`}>
            <div>
              <p className="font-semibold">
                {t.name} {open && <span className="ml-1 rounded bg-brand px-1.5 py-0.5 text-xs font-semibold text-white">Open</span>}
              </p>
              <p className="text-sm text-muted">{[dateRange(t), (t.sports ?? []).join(", ")].filter(Boolean).join(" · ")} · #{t.id}</p>
            </div>
            <div className="flex flex-wrap gap-2">
              {!open && <a className={LINK} href={`/console/?t=${t.id}`}>Open console</a>}
              <a className={LINK} href={`/?t=${t.id}`}>Public page</a>
              <button className={LINK} onClick={() => share(t.id)}>{copied === t.id ? "Link copied" : "Copy share link"}</button>
            </div>
          </div>
        );
      })}
      {sorted.length > 4 && (
        <button className="text-sm font-semibold text-brand-text" onClick={() => setShowAll(!showAll)}>
          {showAll ? "Show fewer" : `Show all ${sorted.length}`}
        </button>
      )}
    </section>
  );
}
