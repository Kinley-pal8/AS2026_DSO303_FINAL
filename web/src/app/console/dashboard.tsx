"use client";

// Staff dashboard: every published tournament, each with its own link (/?t=<id>), so one
// deployment serves many tournaments. Organizers can also edit or remove their own tournaments
// (the API refuses anyone else).
import { useCallback, useEffect, useState } from "react";
import type { Session } from "@/lib/live/auth";
import { forgetTournament, type RuntimeConfig } from "@/lib/live/config";

type Tournament = { id: number; name: string; start_date: string | null; end_date: string | null; sports: string[] | null };
type Points = { win: number; draw: number; loss: number };

const LINK = "rounded-lg border border-border px-3 py-2 text-sm font-semibold text-brand-text";
const FIELD = "h-11 w-full rounded-xl border border-border bg-card px-3 text-base";

function dateRange(t: Tournament): string {
  const f = (d: string | null) => (d ? new Date(`${d.slice(0, 10)}T00:00:00`).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) : "");
  return [f(t.start_date), f(t.end_date)].filter(Boolean).join(" – ");
}

export function Dashboard({ config, session, currentTournament }: { config: RuntimeConfig; session: Session; currentTournament: string | null }) {
  const api = (config.apiUrl ?? "").replace(/\/?$/, "/");
  const [list, setList] = useState<Tournament[] | null>(null);
  const [copied, setCopied] = useState<number | null>(null);
  const [showAll, setShowAll] = useState(false);
  const [editing, setEditing] = useState<number | null>(null);
  const [message, setMessage] = useState<{ text: string; error?: boolean } | null>(null);

  const reload = useCallback(async () => {
    if (!config.apiUrl) return;
    const d = await fetch(`${api}tournaments`, { cache: "no-store" }).then((r) => (r.ok ? r.json() : { tournaments: [] })).catch(() => ({ tournaments: [] }));
    setList((d as { tournaments: Tournament[] }).tournaments);
  }, [api, config.apiUrl]);

  useEffect(() => {
    // Loads the tournament list from the public API.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    reload();
  }, [reload]);

  /** Calls the API as the signed-in user; throws a readable error. */
  const call = async (method: "PATCH" | "DELETE", id: number, body?: unknown) => {
    const res = await fetch(`${api}tournaments/${id}`, {
      method,
      headers: { "content-type": "application/json", authorization: session.idToken },
      body: body ? JSON.stringify(body) : undefined,
    });
    const json = (await res.json().catch(() => ({}))) as { error?: string };
    if (res.status === 401 || res.status === 403) throw new Error("Only this tournament's organizer can change it");
    if (!res.ok) throw new Error(json.error ?? `The server refused it (${res.status})`);
  };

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

  const remove = async (t: Tournament) => {
    if (!window.confirm(`Remove "${t.name}"? Its teams, matches, staff and followers are deleted too. This can't be undone.`)) return;
    setMessage(null);
    try {
      await call("DELETE", t.id);
      if (String(t.id) === currentTournament) {
        forgetTournament();
        // A full load on purpose: the console reloads without the removed tournament.
        // eslint-disable-next-line @next/next/no-location-assign-relative-destination
        window.location.assign("/console/");
        return;
      }
      setMessage({ text: `Removed "${t.name}".` });
      await reload();
    } catch (err) {
      setMessage({ text: (err as Error).message, error: true });
    }
  };

  if (!list) return <p className="rounded-2xl bg-card p-4 text-sm text-muted shadow-sm">Loading tournaments…</p>;
  // The open tournament first, then the newest.
  const sorted = [...list].sort((a, b) => (String(b.id) === currentTournament ? 1 : 0) - (String(a.id) === currentTournament ? 1 : 0) || b.id - a.id);
  const shown = showAll ? sorted : sorted.slice(0, 5);

  return (
    <section className="space-y-3 rounded-2xl bg-card p-4 shadow-sm">
      <div>
        <h2 className="font-display text-xl font-semibold">Tournaments</h2>
        <p className="text-sm text-muted">Each tournament has its own link for fans. Organizers can edit or remove their own.</p>
      </div>
      {list.length === 0 && <p className="text-sm text-muted">No tournaments yet. Create one with “Run a tournament”.</p>}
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
              <button className={LINK} onClick={() => setEditing(editing === t.id ? null : t.id)}>{editing === t.id ? "Cancel" : "Edit"}</button>
              <button className={`${LINK} text-card-red`} onClick={() => remove(t)}>Remove</button>
            </div>
            {editing === t.id && (
              <EditForm
                api={api}
                tournament={t}
                onSave={async (body) => {
                  await call("PATCH", t.id, body);
                  setEditing(null);
                  setMessage({ text: `Saved "${body.name ?? t.name}".` });
                  await reload();
                }}
              />
            )}
          </div>
        );
      })}
      {sorted.length > 5 && (
        <button className="text-sm font-semibold text-brand-text" onClick={() => setShowAll(!showAll)}>
          {showAll ? "Show fewer" : `Show all ${sorted.length}`}
        </button>
      )}
      {message && <p role="status" className={`rounded-xl bg-bg p-3 text-sm ${message.error ? "text-card-red" : "text-muted"}`}>{message.text}</p>}
    </section>
  );
}

function EditForm({ api, tournament, onSave }: {
  api: string;
  tournament: Tournament;
  onSave: (body: { name?: string; startDate?: string; endDate?: string; points?: Points }) => Promise<void>;
}) {
  const [points, setPoints] = useState<Points | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    fetch(`${api}tournaments/${tournament.id}`)
      .then((r) => r.json())
      .then((d: { sports?: { points_win: number; points_draw: number; points_loss: number }[] }) => {
        const s = d.sports?.[0];
        if (s) setPoints({ win: s.points_win, draw: s.points_draw, loss: s.points_loss });
      })
      .catch(() => undefined);
  }, [api, tournament.id]);

  return (
    <form
      className="space-y-2 border-t border-border pt-3"
      onSubmit={async (e) => {
        e.preventDefault();
        const f = new FormData(e.currentTarget);
        const next = { win: Number(f.get("win")), draw: Number(f.get("draw")), loss: Number(f.get("loss")) };
        const pointsChanged = points && (next.win !== points.win || next.draw !== points.draw || next.loss !== points.loss);
        setBusy(true);
        setError(null);
        try {
          await onSave({
            name: String(f.get("name")),
            startDate: String(f.get("start")),
            endDate: String(f.get("end")),
            ...(pointsChanged ? { points: next } : {}),
          });
        } catch (err) {
          setError((err as Error).message);
        } finally {
          setBusy(false);
        }
      }}
    >
      <input className={FIELD} name="name" defaultValue={tournament.name} required maxLength={120} aria-label="Name" />
      <div className="grid grid-cols-2 gap-2">
        <label className="text-sm text-muted">Starts<input className={FIELD} type="date" name="start" defaultValue={tournament.start_date?.slice(0, 10)} required /></label>
        <label className="text-sm text-muted">Ends<input className={FIELD} type="date" name="end" defaultValue={tournament.end_date?.slice(0, 10)} required /></label>
      </div>
      {points && (
        <div className="grid grid-cols-3 gap-2">
          <label className="text-sm text-muted">Win<input className={FIELD} type="number" name="win" min={0} max={10} defaultValue={points.win} required /></label>
          <label className="text-sm text-muted">Draw<input className={FIELD} type="number" name="draw" min={0} max={10} defaultValue={points.draw} required /></label>
          <label className="text-sm text-muted">Loss<input className={FIELD} type="number" name="loss" min={0} max={10} defaultValue={points.loss} required /></label>
        </div>
      )}
      <p className="text-xs text-muted">Points can change only until the first match is scheduled.</p>
      {error && <p className="text-sm text-card-red">{error}</p>}
      <button className="h-11 w-full rounded-xl bg-brand px-4 font-semibold text-white disabled:opacity-40" disabled={busy}>Save changes</button>
    </form>
  );
}
