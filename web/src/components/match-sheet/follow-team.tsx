"use client";

// FR8: a fan follows a team by email. AWS sends a confirmation email first; after that, every
// confirmed result for the team arrives by email (SNS, filtered by team).
import { useEffect, useState } from "react";
import { teamShort } from "@/data/team-names";
import { runtimeConfig } from "@/lib/live/config";
import type { Team } from "@/lib/tournament";
import { useTournament } from "../tournament-provider";

export function FollowTeam({ home, away }: { home?: Team; away?: Team }) {
  const { source } = useTournament();
  const [api, setApi] = useState<string | null>(null);
  const [message, setMessage] = useState<{ text: string; error?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    runtimeConfig().then((c) => setApi(c.apiUrl ? c.apiUrl.replace(/\/?$/, "/") : null));
  }, []);

  const teams = [home, away].filter((t): t is Team => !!t);
  // Local mode has no email service, and "to be decided" sides can't be followed yet.
  if (source.mode === "local" || !api || teams.length === 0) return null;

  return (
    <form
      className="mt-6 space-y-2 rounded-xl bg-bg p-3 ring-1 ring-border"
      onSubmit={async (e) => {
        e.preventDefault();
        const form = e.currentTarget;
        const f = new FormData(form);
        const teamId = String(f.get("team"));
        const email = String(f.get("email")).trim();
        setBusy(true);
        setMessage(null);
        try {
          const res = await fetch(`${api}tournaments/${source.tournament.id}/teams/${teamId}/follow`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ email }),
          });
          const json = (await res.json().catch(() => ({}))) as { error?: string };
          if (!res.ok) throw new Error(json.error ?? `That didn't work (${res.status})`);
          const name = teams.find((t) => String(t.id) === teamId);
          setMessage({ text: `Almost done: open the email from AWS Notifications and tap "Confirm subscription" to get results for ${name ? teamShort(name) : "the team"}.` });
          form.reset();
        } catch (err) {
          setMessage({ text: (err as Error).message, error: true });
        } finally {
          setBusy(false);
        }
      }}
    >
      <p className="text-sm font-semibold">Get result emails</p>
      <p className="text-xs text-muted">We email you each confirmed result for the team you follow.</p>
      <div className="grid grid-cols-[auto_1fr] gap-2">
        <select name="team" className="h-11 rounded-lg border border-border bg-card px-2 text-sm" aria-label="Team" defaultValue={String(teams[0].id)}>
          {teams.map((t) => <option key={t.id} value={t.id}>{teamShort(t)}</option>)}
        </select>
        <input name="email" type="email" required placeholder="Your email" autoComplete="email" className="h-11 min-w-0 rounded-lg border border-border bg-card px-3 text-sm" />
      </div>
      <button className="h-11 w-full rounded-lg bg-brand text-sm font-semibold text-white disabled:opacity-40" disabled={busy}>Follow</button>
      {message && <p role="status" className={`text-xs ${message.error ? "text-card-red" : "text-muted"}`}>{message.text}</p>}
    </form>
  );
}
