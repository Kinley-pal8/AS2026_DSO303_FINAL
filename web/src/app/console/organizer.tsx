"use client";

// Organizer tools (FR1, FR11): create a football tournament, add its teams and matches, and invite
// scorekeepers and officials. Every form calls the Fixtures Service through API Gateway; new
// matches reach the Scoring Service as MatchScheduled events, like an import.
import { useCallback, useEffect, useState } from "react";
import { refreshSession, type Session } from "@/lib/live/auth";
import type { RuntimeConfig } from "@/lib/live/config";

const BUTTON = "h-12 rounded-xl px-4 font-semibold transition active:scale-[0.98] disabled:opacity-40";
const PRIMARY = `${BUTTON} bg-brand text-white`;
const FIELD = "h-12 w-full rounded-xl border border-border bg-card px-3 text-base";
const CARD = "space-y-3 rounded-2xl bg-card p-4 shadow-sm";

type Team = { id: number; name: string; short_code?: string | null; group_code?: string | null };
type Fixture = { id: number; number: number; stage: string; group_code: string | null; home_team_id: number | null; away_team_id: number | null; kickoff_at: string };

const GROUPS = ["A", "B", "C", "D", "E", "F", "G", "H"];
const STAGES = [
  { value: "group", label: "Group stage" },
  { value: "round_of_16", label: "Round of 16" },
  { value: "quarter_final", label: "Quarter-final" },
  { value: "semi_final", label: "Semi-final" },
  { value: "third_place", label: "3rd place match" },
  { value: "final", label: "Final" },
];
const stageLabel = (m: Fixture) => (m.stage === "group" ? `Group ${m.group_code ?? "A"}` : STAGES.find((s) => s.value === m.stage)?.label ?? m.stage);

export function Organizer({ config, session, onSession, currentTournament }: {
  config: RuntimeConfig;
  session: Session;
  onSession: (s: Session) => void;
  currentTournament: string;
}) {
  const api = (config.apiUrl ?? "").replace(/\/?$/, "/");
  // Rendered only after sign-in (in the browser), so reading the address here is safe.
  // ?setup=1 means "just created": open this section on the new tournament.
  const params = typeof window !== "undefined" ? new URLSearchParams(window.location.search) : null;
  const justCreated = params?.has("setup") ?? false;
  // ?create=1 comes from the home page's "Create a tournament".
  const [open, setOpen] = useState(justCreated || (params?.has("create") ?? false));
  // Start empty: the tournament the console happens to show may belong to someone else.
  const [tid, setTid] = useState(justCreated ? currentTournament : "");
  const [teams, setTeams] = useState<Team[]>([]);
  const [fixtures, setFixtures] = useState<Fixture[]>([]);
  const [message, setMessage] = useState<{ text: string; error?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  // Which stage the match form is set to: group matches also need a group.
  const [stage, setStage] = useState("group");

  const load = useCallback(async (id: string) => {
    if (!/^\d+$/.test(id)) return;
    const [snap, fx] = await Promise.all([
      fetch(`${api}tournaments/${id}/snapshot`).then((r) => (r.ok ? r.json() : null)),
      fetch(`${api}tournaments/${id}/fixtures`).then((r) => (r.ok ? r.json() : null)),
    ]).catch(() => [null, null]);
    setTeams((snap?.snapshot?.teams as Team[] | undefined) ?? []);
    setFixtures((fx?.fixtures as Fixture[] | undefined) ?? []);
  }, [api]);

  useEffect(() => {
    // Loads the chosen tournament's teams and matches from the API.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (open) load(tid);
  }, [open, tid, load]);

  /** POST as the signed-in organizer; returns the JSON body or throws a readable error. */
  const post = async (path: string, body: unknown, s: Session = session) => {
    const res = await fetch(`${api}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: s.idToken },
      body: JSON.stringify(body),
    });
    const json = await res.json().catch(() => ({}));
    if (res.status === 401 || res.status === 403) throw new Error(`You aren't the organizer of tournament ${tid}. Create your own in step 1, or enter the number of one you organize.`);
    if (!res.ok) throw new Error((json as { error?: string }).error ?? `The server refused it (${res.status})`);
    return json as Record<string, unknown>;
  };

  const run = async (work: () => Promise<string>) => {
    setBusy(true);
    setMessage(null);
    try {
      setMessage({ text: await work() });
    } catch (err) {
      setMessage({ text: (err as Error).message, error: true });
    } finally {
      setBusy(false);
    }
  };

  const teamName = (id: number | null) => teams.find((t) => t.id === id)?.name ?? "To be decided";

  if (!open) {
    return (
      <button className={`${CARD} w-full text-left`} onClick={() => setOpen(true)}>
        <span className="block font-display text-lg font-semibold">Run a tournament</span>
        <span className="block text-sm text-muted">Organizers: create a tournament, add teams and matches, invite staff.</span>
      </button>
    );
  }

  return (
    <section className="space-y-4">
      <div className="flex items-center justify-between">
        <h2 className="font-display text-xl font-semibold">Run a tournament</h2>
        <button className="text-sm font-semibold text-brand-text" onClick={() => setOpen(false)}>Close</button>
      </div>

      <form
        className={CARD}
        onSubmit={(e) => {
          e.preventDefault();
          const form = e.currentTarget;
          const f = new FormData(form);
          run(async () => {
            const out = await post("tournaments", {
              name: String(f.get("name")),
              startDate: String(f.get("start")),
              endDate: String(f.get("end")),
              format: "league",
              sports: [{ sport: String(f.get("sport") ?? "football"), points: { win: Number(f.get("win")), draw: Number(f.get("draw")), loss: Number(f.get("loss")) } }],
            });
            // The new organizer role counts at once with a fresh token (permissions are cached per token).
            onSession(await refreshSession(config, session));
            form.reset();
            // Switch the whole console (header, matches, these steps) to the new tournament.
            // A full load on purpose: the tournament's data is loaded once per page.
            // eslint-disable-next-line @next/next/no-location-assign-relative-destination
            window.location.assign(`/console/?t=${out.id}&setup=1`);
            return `Created tournament ${out.id}. Opening it…`;
          });
        }}
      >
        <p className="font-semibold">1. Create a tournament</p>
        <input className={FIELD} name="name" placeholder="Name, for example Inter-college Cup" required maxLength={120} />
        <label className="block text-sm text-muted">
          Sport
          <select className={FIELD} name="sport" defaultValue="football">
            <option value="football">Football</option>
            <option value="basketball" disabled>Basketball (coming soon)</option>
            <option value="volleyball" disabled>Volleyball (coming soon)</option>
          </select>
        </label>
        <div className="grid grid-cols-2 gap-2">
          <label className="text-sm text-muted">Starts<input className={FIELD} type="date" name="start" required /></label>
          <label className="text-sm text-muted">Ends<input className={FIELD} type="date" name="end" required /></label>
        </div>
        <p className="text-sm text-muted">Points for each result in the standings</p>
        <div className="grid grid-cols-3 gap-2">
          <label className="text-sm text-muted">Win<input className={FIELD} type="number" name="win" min={0} max={10} defaultValue={3} required /></label>
          <label className="text-sm text-muted">Draw<input className={FIELD} type="number" name="draw" min={0} max={10} defaultValue={1} required /></label>
          <label className="text-sm text-muted">Loss<input className={FIELD} type="number" name="loss" min={0} max={10} defaultValue={0} required /></label>
        </div>
        <button className={`${PRIMARY} w-full`} disabled={busy}>Create tournament</button>
      </form>

      <div className={CARD}>
        <label className="block text-sm text-muted">
          Working on tournament
          <input className={FIELD} inputMode="numeric" placeholder="Created above, or the number of one you organize" value={tid} onChange={(e) => setTid(e.target.value.replace(/\D/g, ""))} />
        </label>
        {tid && (
          <p className="text-sm">
            <a className="font-semibold text-brand-text underline" href={`/?t=${tid}`}>Public view</a>
            {" · "}
            <a className="font-semibold text-brand-text underline" href={`/console/?t=${tid}`}>Score its matches</a>
          </p>
        )}
      </div>

      {!tid ? (
        <p className="rounded-2xl bg-card p-4 text-sm text-muted shadow-sm">
          Create your tournament first (step 1). Then you can add its teams and matches and invite staff.
        </p>
      ) : (
      <>

      <form
        className={CARD}
        onSubmit={(e) => {
          e.preventDefault();
          const form = e.currentTarget;
          const f = new FormData(form);
          run(async () => {
            const name = String(f.get("name"));
            await post(`tournaments/${tid}/teams`, { sport: "football", name, code: String(f.get("code")), group: String(f.get("group") ?? "A") });
            form.reset();
            await load(tid);
            return `Added ${name} to group ${String(f.get("group") ?? "A")}.`;
          });
        }}
      >
        <p className="font-semibold">2. Teams ({teams.length})</p>
        {teams.length > 0 && (
          <ul className="space-y-0.5 text-sm text-muted">
            {GROUPS.filter((g) => teams.some((t) => (t.group_code ?? "A") === g)).map((g) => (
              <li key={g}>
                <span className="font-semibold text-text">Group {g}:</span>{" "}
                {teams.filter((t) => (t.group_code ?? "A") === g).map((t) => t.name).join(", ")}
              </li>
            ))}
          </ul>
        )}
        <input className={FIELD} name="name" placeholder="Team name" required maxLength={120} />
        <div className="grid grid-cols-2 gap-2">
          <input className={FIELD} name="code" placeholder="Short code, 2–4 letters" required minLength={2} maxLength={4} pattern="[A-Za-z]{2,4}" />
          <select className={FIELD} name="group" defaultValue="A" aria-label="Group">
            {GROUPS.map((g) => <option key={g} value={g}>Group {g}</option>)}
          </select>
        </div>
        <button className={`${PRIMARY} w-full`} disabled={busy}>Add team</button>
      </form>

      <form
        className={CARD}
        onSubmit={(e) => {
          e.preventDefault();
          const f = new FormData(e.currentTarget);
          run(async () => {
            const home = Number(f.get("home"));
            const away = Number(f.get("away"));
            if (home === away) throw new Error("Pick two different teams");
            const group = stage === "group" ? String(f.get("group") ?? "A") : null;
            await post(`tournaments/${tid}/fixtures`, {
              sport: "football", stage, ...(group ? { group } : {}), homeTeamId: home, awayTeamId: away,
              kickoffAt: new Date(String(f.get("kickoff"))).toISOString(),
            });
            await load(tid);
            const where = group ? `group ${group}` : STAGES.find((s) => s.value === stage)?.label.toLowerCase();
            return `Scheduled ${teamName(home)} v ${teamName(away)} (${where}).`;
          });
        }}
      >
        <p className="font-semibold">3. Matches ({fixtures.length})</p>
        {fixtures.length > 0 && (
          <ul className="space-y-1 text-sm text-muted">
            {fixtures.map((m) => (
              <li key={m.id}>#{m.number} · {stageLabel(m)} · {teamName(m.home_team_id)} v {teamName(m.away_team_id)}</li>
            ))}
          </ul>
        )}
        <div className="grid grid-cols-2 gap-2">
          <select className={FIELD} name="stage" value={stage} onChange={(e) => setStage(e.target.value)} aria-label="Stage">
            {STAGES.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
          </select>
          {stage === "group" ? (
            <select className={FIELD} name="group" defaultValue="A" aria-label="Group">
              {GROUPS.map((g) => <option key={g} value={g}>Group {g}</option>)}
            </select>
          ) : (
            <p className="self-center text-xs text-muted">Pick the two teams once you know who goes through.</p>
          )}
        </div>
        <div className="grid grid-cols-2 gap-2">
          <select className={FIELD} name="home" required defaultValue="">
            <option value="" disabled>Home team</option>
            {teams.map((t) => <option key={t.id} value={t.id}>{t.name} ({t.group_code ?? "A"})</option>)}
          </select>
          <select className={FIELD} name="away" required defaultValue="">
            <option value="" disabled>Away team</option>
            {teams.map((t) => <option key={t.id} value={t.id}>{t.name} ({t.group_code ?? "A"})</option>)}
          </select>
        </div>
        <input className={FIELD} type="datetime-local" name="kickoff" required />
        <button className={`${PRIMARY} w-full`} disabled={busy || teams.length < 2}>Add match</button>
      </form>

      <form
        className={CARD}
        onSubmit={(e) => {
          e.preventDefault();
          const form = e.currentTarget;
          const f = new FormData(form);
          run(async () => {
            const email = String(f.get("email"));
            const role = String(f.get("role"));
            await post(`tournaments/${tid}/members`, { email, role });
            form.reset();
            return `Invited ${email} as ${role}. They should sign out and in again before scoring.`;
          });
        }}
      >
        <p className="font-semibold">4. Invite staff</p>
        <p className="text-sm text-muted">They create an account on this page first. Their access covers this tournament only.</p>
        <input className={FIELD} type="email" name="email" placeholder="Their email" required />
        <select className={FIELD} name="role" defaultValue="scorekeeper">
          <option value="scorekeeper">Scorekeeper</option>
          <option value="official">Official</option>
          <option value="organizer">Organizer</option>
        </select>
        <button className={`${PRIMARY} w-full`} disabled={busy}>Invite</button>
      </form>

      </>
      )}

      {message && (
        <p role="status" className={`rounded-xl p-3 text-sm ${message.error ? "bg-card text-card-red" : "bg-card text-muted"}`}>
          {message.text}
        </p>
      )}
    </section>
  );
}
