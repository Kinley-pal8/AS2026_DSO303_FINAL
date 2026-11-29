"use client";

// Staff console: scorekeepers record a match from a phone (FR2), officials approve or dispute the
// result (FR4, FR5). Every tap goes to API Gateway → SQS → the Scoring Service; the score on this
// screen changes when AppSync pushes it back, exactly as fans see it.
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { useTournament, useServerNow } from "@/components/tournament-provider";
import { teamShort } from "@/data/team-names";
import { formatDay, formatTime } from "@/lib/format";
import { clockMinute, isFinished, isLive, stageName, type Match } from "@/lib/tournament";
import { confirmSignUp, currentSession, signIn, signOut, signUp, type Session } from "@/lib/live/auth";
import { chosenTournament, runtimeConfig, type RuntimeConfig } from "@/lib/live/config";
import { resetLocalData, type StaffCommand } from "@/lib/live/source";
import { Dashboard } from "./dashboard";
import { Organizer } from "./organizer";

const BUTTON = "h-12 rounded-xl px-4 font-semibold transition active:scale-[0.98] disabled:opacity-40";
const PRIMARY = `${BUTTON} bg-brand text-white`;
const SECONDARY = `${BUTTON} border border-border bg-card text-text`;

export default function ConsolePage() {
  const t = useTournament();
  const [config, setConfig] = useState<RuntimeConfig>({});
  const [session, setSession] = useState<Session | null>(null);
  // The tournament this tab chose (?t=); none means "all tournaments" (the admin view).
  const [chosen, setChosen] = useState<string | null>(null);
  const local = t.source.mode === "local";

  useEffect(() => {
    runtimeConfig().then(setConfig);
    // Session and the chosen tournament live in sessionStorage, readable only after mount.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setSession(currentSession());
    setChosen(chosenTournament());
  }, []);
  const scoring = local || chosen !== null;

  return (
    <>
      <header className="bg-brand text-white">
        <div className="mx-auto flex h-14 max-w-xl items-center gap-3 px-4 lg:h-16 lg:max-w-6xl lg:px-8">
          <div className="min-w-0 leading-tight">
            <p className="truncate font-display text-[17px] font-semibold">Staff console</p>
            <p className="truncate text-xs text-white/70">{scoring ? t.source.tournament.name : "All tournaments"}</p>
          </div>
          {scoring && (
            <Link href={local || !chosen ? "/" : `/?t=${chosen}`} className="ml-auto text-sm font-medium text-white/80 underline-offset-4 hover:underline">
              Public view
            </Link>
          )}
        </div>
      </header>
      <main className="mx-auto max-w-xl space-y-4 px-4 py-4 lg:max-w-6xl lg:px-8 lg:py-8">
        {local ? (
          <p className="rounded-xl bg-card p-3 text-sm text-muted">
            Local mode: changes stay in this browser and show in other tabs at once. Deploy to AWS for the real flow.{" "}
            <button className="font-semibold text-brand-text underline" onClick={() => { resetLocalData(); location.reload(); }}>
              Reset local data
            </button>
          </p>
        ) : session ? (
          <p className="flex items-center justify-between rounded-xl bg-card p-3 text-sm">
            <span className="truncate">Signed in as {session.email}</span>
            <button className="font-semibold text-brand-text" onClick={() => { signOut(); setSession(null); }}>
              Sign out
            </button>
          </p>
        ) : (
          <SignIn config={config} onSignedIn={setSession} />
        )}
        {/* Phones: tournaments, then scoring, then organizer tools. Laptops: scoring on the left,
            tournaments and organizer tools on the right. */}
        <div className="space-y-4 lg:grid lg:grid-cols-2 lg:items-start lg:gap-x-8 lg:gap-y-4 lg:space-y-0">
          {!local && session && (
            <div className="lg:col-start-2 lg:row-start-1">
              <Dashboard config={config} session={session} currentTournament={chosen} />
            </div>
          )}
          {(local || session) && scoring && (
            <div className="lg:col-start-1 lg:row-span-2 lg:row-start-1">
              <MatchConsole token={session?.idToken} />
            </div>
          )}
          {!local && session && !scoring && (
            <p className="rounded-2xl bg-card p-4 text-sm text-muted shadow-sm lg:col-start-1 lg:row-start-1">
              Choose a tournament from the list to score its matches, or create a new one with “Run a tournament”.
            </p>
          )}
          {!local && session && (
            <div className="lg:col-start-2 lg:row-start-2">
              <Organizer config={config} session={session} onSession={setSession} currentTournament={chosen ?? ""} />
            </div>
          )}
        </div>
      </main>
    </>
  );
}

function SignIn({ config, onSignedIn }: { config: RuntimeConfig; onSignedIn: (s: Session) => void }) {
  const [mode, setMode] = useState<"in" | "up" | "confirm">("in");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (mode === "in") onSignedIn(await signIn(config, email, password));
      else if (mode === "up") {
        await signUp(config, email, password);
        setMode("confirm");
      } else {
        await confirmSignUp(config, email, code);
        onSignedIn(await signIn(config, email, password));
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const field = "h-12 w-full rounded-xl border border-border bg-card px-3 text-base";
  return (
    <form onSubmit={submit} className="space-y-3 rounded-2xl bg-card p-4 shadow-sm">
      <p className="font-display text-xl font-semibold">{mode === "in" ? "Sign in" : mode === "up" ? "Create an account" : "Check your email"}</p>
      <p className="text-sm text-muted">Organizers, scorekeepers and officials only. Fans don&apos;t need an account.</p>
      {mode !== "confirm" ? (
        <>
          <input className={field} type="email" autoComplete="email" placeholder="Email" value={email} onChange={(e) => setEmail(e.target.value)} required />
          <input className={field} type="password" autoComplete={mode === "in" ? "current-password" : "new-password"} placeholder="Password (10+ characters)" value={password} onChange={(e) => setPassword(e.target.value)} required minLength={10} />
        </>
      ) : (
        <input className={field} inputMode="numeric" placeholder="Code from the email" value={code} onChange={(e) => setCode(e.target.value)} required />
      )}
      {error && <p className="text-sm text-card-red">{error}</p>}
      <button className={`${PRIMARY} w-full`} disabled={busy}>
        {mode === "in" ? "Sign in" : mode === "up" ? "Create account" : "Confirm"}
      </button>
      {mode !== "confirm" && (
        <button type="button" className="w-full text-sm font-semibold text-brand-text" onClick={() => setMode(mode === "in" ? "up" : "in")}>
          {mode === "in" ? "New organizer? Create an account" : "Have an account? Sign in"}
        </button>
      )}
    </form>
  );
}

/** Live matches first, then those waiting for an official, then unplayed ones nearest to now. */
function pickList(matches: Match[], now: number): Match[] {
  const live = matches.filter((m) => isLive(m));
  const pending = matches.filter((m) => m.verification === "pending" || m.verification === "disputed");
  const upcoming = matches
    .filter((m) => m.status === "scheduled" && m.home_team_id != null && m.away_team_id != null)
    .sort((a, b) => Math.abs(Date.parse(a.kickoff_at) - now) - Math.abs(Date.parse(b.kickoff_at) - now))
    .slice(0, 12);
  const seen = new Set<number>();
  return [...live, ...pending, ...upcoming].filter((m) => (seen.has(m.id) ? false : (seen.add(m.id), true)));
}

function MatchConsole({ token }: { token?: string }) {
  const t = useTournament();
  const now = useServerNow(5000);
  const list = useMemo(() => pickList(t.matches, now), [t.matches, now]);
  const [selected, setSelected] = useState<number | null>(null);
  const match = (selected != null ? t.matchesById.get(selected) : null) ?? list[0] ?? null;
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; error?: boolean } | null>(null);

  const send = async (cmd: StaffCommand, label: string) => {
    setBusy(true);
    setMessage(null);
    try {
      await t.source.send(cmd, token);
      setMessage({ text: `${label}: sent` });
    } catch (err) {
      setMessage({ text: (err as Error).message, error: true });
    } finally {
      setBusy(false);
    }
  };

  if (!match) return <p className="rounded-xl bg-card p-4 text-sm text-muted">No matches to score right now.</p>;
  const home = t.teamsById.get(match.home_team_id ?? -1);
  const away = t.teamsById.get(match.away_team_id ?? -1);
  const minute = clockMinute(match, now);
  const lastPeriod = match.status === "second_half";
  const id = match.id;
  const level = match.home_score === match.away_score;
  const knockout = match.stage !== "group";

  return (
    <section className="space-y-4">
      <label className="block text-sm font-medium text-muted">
        Match
        <select
          className="mt-1 h-12 w-full rounded-xl border border-border bg-card px-3 text-base text-text"
          value={match.id}
          onChange={(e) => setSelected(Number(e.target.value))}
        >
          {list.map((m) => (
            <option key={m.id} value={m.id}>
              {`${teamShort(t.teamsById.get(m.home_team_id ?? -1), "TBD")} v ${teamShort(t.teamsById.get(m.away_team_id ?? -1), "TBD")} · ${formatDay(m.kickoff_at)} ${formatTime(m.kickoff_at)}`}
            </option>
          ))}
        </select>
      </label>

      <div className="rounded-2xl bg-card p-4 text-center shadow-sm">
        <p className="text-xs font-medium text-muted">
          {stageName(match) ?? `Group ${match.group_code}`} · match {match.id}
        </p>
        <div className="mt-2 grid grid-cols-[1fr_auto_1fr] items-center gap-3">
          <p className="font-display text-lg font-semibold">{teamShort(home, "TBD")}</p>
          <p className="font-display text-5xl font-bold tabular-nums">
            {match.home_score}-{match.away_score}
          </p>
          <p className="font-display text-lg font-semibold">{teamShort(away, "TBD")}</p>
        </div>
        <p className="mt-2 text-sm font-medium text-muted">
          {match.status === "scheduled" && "Not started"}
          {isLive(match) && match.status !== "half_time" && `${match.status === "first_half" ? "First" : "Second"} half${minute ? ` · ${minute.minute}'` : ""}`}
          {match.status === "half_time" && "Half-time"}
          {isFinished(match) && (match.verification === "pending" ? "Full time · waiting for an official" : match.verification === "disputed" ? "Disputed · correct it and end again" : "Full time · confirmed")}
        </p>
      </div>

      {match.status === "scheduled" && (
        <button className={`${PRIMARY} w-full`} disabled={busy || !home || !away} onClick={() => send({ kind: "start", matchId: id }, "Kick-off")}>
          Start match
        </button>
      )}

      {(isLive(match) && match.status !== "half_time") || match.verification === "disputed" ? (
        <div className="grid grid-cols-2 gap-3">
          {(["home", "away"] as const).map((side) => (
            <div key={side} className="space-y-2">
              <p className="truncate text-center text-sm font-semibold">{teamShort(side === "home" ? home : away)}</p>
              <button className={`${PRIMARY} w-full`} disabled={busy} onClick={() => send({ kind: "event", matchId: id, type: "goal", side, minute: minute?.minute }, "Goal")}>
                Goal
              </button>
              <button className={`${SECONDARY} w-full`} disabled={busy} onClick={() => send({ kind: "event", matchId: id, type: "own_goal", side, minute: minute?.minute }, "Own goal")}>
                Own goal
              </button>
              <div className="grid grid-cols-2 gap-2">
                <button className={`${SECONDARY}`} disabled={busy} aria-label="Yellow card" onClick={() => send({ kind: "event", matchId: id, type: "yellow_card", side, minute: minute?.minute }, "Yellow card")}>
                  <span className="inline-block h-5 w-3.5 rounded-sm bg-card-yellow align-middle" />
                </button>
                <button className={`${SECONDARY}`} disabled={busy} aria-label="Red card" onClick={() => send({ kind: "event", matchId: id, type: "red_card", side, minute: minute?.minute }, "Red card")}>
                  <span className="inline-block h-5 w-3.5 rounded-sm bg-card-red align-middle" />
                </button>
              </div>
            </div>
          ))}
        </div>
      ) : null}

      {match.status === "first_half" && (
        <button className={`${SECONDARY} w-full`} disabled={busy} onClick={() => send({ kind: "period", matchId: id, action: "end_period" }, "Half-time")}>
          Half-time
        </button>
      )}
      {match.status === "half_time" && (
        <button className={`${PRIMARY} w-full`} disabled={busy} onClick={() => send({ kind: "period", matchId: id, action: "start_period" }, "Second half")}>
          Start second half
        </button>
      )}
      {lastPeriod && knockout && level && (
        <PenaltyEntry busy={busy} onSave={(homePens, awayPens) => send({ kind: "penalties", matchId: id, homePens, awayPens }, "Penalties")} />
      )}
      {(lastPeriod || match.verification === "disputed") && (
        <button className={`${PRIMARY} w-full`} disabled={busy} onClick={() => send({ kind: "end", matchId: id }, "Full time")}>
          End match
        </button>
      )}

      {match.verification === "pending" && (
        <div className="space-y-2 rounded-2xl bg-card p-4 shadow-sm">
          <p className="font-semibold">Official: is this result right?</p>
          <p className="text-sm text-muted">It counts in the standings only once you approve it. The scorekeeper who ended the match can&apos;t approve it.</p>
          <div className="grid grid-cols-2 gap-3">
            <button className={PRIMARY} disabled={busy} onClick={() => send({ kind: "verify", matchId: id, decision: "approve" }, "Approved")}>
              Approve
            </button>
            <button className={SECONDARY} disabled={busy} onClick={() => send({ kind: "verify", matchId: id, decision: "dispute" }, "Disputed")}>
              Dispute
            </button>
          </div>
        </div>
      )}

      {message && (
        <p role="status" className={`rounded-xl p-3 text-sm ${message.error ? "bg-card text-card-red" : "bg-card text-muted"}`}>
          {message.text}
        </p>
      )}
    </section>
  );
}

function PenaltyEntry({ busy, onSave }: { busy: boolean; onSave: (home: number, away: number) => void }) {
  const [home, setHome] = useState("");
  const [away, setAway] = useState("");
  const input = "h-12 w-16 rounded-xl border border-border bg-card text-center text-lg tabular-nums";
  return (
    <div className="flex items-center justify-center gap-3 rounded-2xl bg-card p-3">
      <span className="text-sm font-medium text-muted">Penalties</span>
      <input className={input} inputMode="numeric" value={home} onChange={(e) => setHome(e.target.value.replace(/\D/g, ""))} aria-label="Home penalties" />
      <span>-</span>
      <input className={input} inputMode="numeric" value={away} onChange={(e) => setAway(e.target.value.replace(/\D/g, ""))} aria-label="Away penalties" />
      <button className={SECONDARY} disabled={busy || home === "" || away === "" || home === away} onClick={() => onSave(Number(home), Number(away))}>
        Save
      </button>
    </div>
  );
}
