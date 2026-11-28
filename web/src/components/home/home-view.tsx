"use client";

// The MatchDay Live home page: what the platform does, who it is for, and every tournament on it.
// Each tournament opens at its own link (/?t=<id>); staff go to the console.
import Image from "next/image";
import { useEffect, useState } from "react";
import banner from "@/assets/banner-wide.webp";
import { MatchdayLogo } from "@/components/matchday-logo";
import { runtimeConfig } from "@/lib/live/config";

type Tournament = { id: number; name: string; start_date: string | null; end_date: string | null; sports: string[] | null };

const SECONDARY = "inline-flex h-12 items-center justify-center rounded-xl border border-border bg-card px-5 font-semibold text-brand-text transition hover:border-brand active:scale-[0.98]";
const WRAP = "mx-auto max-w-6xl px-4 lg:px-8";

const AUDIENCES = [
  { title: "Organizers", text: "Create a tournament, add teams and fixtures, set the points, and invite your staff.", href: "/console/?create=1", cta: "Create a tournament" },
  { title: "Scorekeepers and officials", text: "Record every score from a phone at the venue. An official approves each result before it counts.", href: "/console/", cta: "Staff sign in" },
  { title: "Fans", text: "Follow every match live, check the tables and the bracket, and get result emails for your team.", href: "#tournaments", cta: "Find a tournament" },
];

const SPORTS = [
  { name: "Football", ready: true },
  { name: "Basketball", ready: false },
  { name: "Volleyball", ready: false },
  { name: "Futsal", ready: false },
];

const FEATURES = [
  { title: "Live scores", text: "Every score shows on every screen within seconds, without refreshing." },
  { title: "Verified results", text: "Only results an official approves count. Disputed ones wait." },
  { title: "Automatic standings", text: "Points, goal difference and form update the moment a result is confirmed." },
  { title: "Knockout brackets", text: "Group winners and match winners move into the next round by themselves." },
  { title: "Team alerts", text: "Fans follow a team and get an email when its result is confirmed." },
  { title: "Any sport, any device", text: "Each sport brings its own rules. One link per tournament, on phones and laptops alike." },
];

function status(t: Tournament, today: string): { label: string; tone: string } {
  const start = t.start_date?.slice(0, 10) ?? "";
  const end = t.end_date?.slice(0, 10) ?? start;
  if (start && today < start) return { label: "Upcoming", tone: "bg-white text-brand-text shadow-sm" };
  if (end && today > end) return { label: "Finished", tone: "bg-text/80 text-white" };
  return { label: "On now", tone: "bg-live text-white" };
}

function dates(t: Tournament): string {
  const f = (d: string | null) => (d ? new Date(`${d.slice(0, 10)}T00:00:00`).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) : "");
  return [f(t.start_date), f(t.end_date)].filter(Boolean).join(" – ");
}

export function HomeView() {
  const [list, setList] = useState<Tournament[] | null>(null);

  useEffect(() => {
    runtimeConfig().then(async (c) => {
      if (!c.apiUrl) {
        // Local mode has one tournament, served at the plain address.
        setList([{ id: 1, name: "CST Silver Jubilee Football (local data)", start_date: null, end_date: null, sports: ["football"] }]);
        return;
      }
      const d = await fetch(`${c.apiUrl.replace(/\/?$/, "/")}tournaments`).then((r) => (r.ok ? r.json() : { tournaments: [] })).catch(() => ({ tournaments: [] }));
      setList((d as { tournaments: Tournament[] }).tournaments);
    });
  }, []);

  const today = new Date().toISOString().slice(0, 10);
  const order = { "On now": 0, Upcoming: 1, Finished: 2 } as Record<string, number>;
  const sorted = [...(list ?? [])].sort((a, b) => order[status(a, today).label] - order[status(b, today).label] || b.id - a.id);

  return (
    <div className="min-h-dvh bg-bg">
      <header className="sticky top-0 z-30 border-b border-white/10 bg-brand text-white">
        <div className={`${WRAP} flex h-16 items-center gap-3`}>
          <MatchdayLogo size={38} />
          <p className="font-display text-lg font-semibold">MatchDay Live</p>
          <nav aria-label="Main" className="ml-auto flex items-center gap-1 sm:gap-2">
            <a href="#tournaments" className="hidden rounded-lg px-3 py-2 text-sm font-semibold text-white/80 hover:bg-white/10 hover:text-white sm:block">Tournaments</a>
            <a href="#features" className="hidden rounded-lg px-3 py-2 text-sm font-semibold text-white/80 hover:bg-white/10 hover:text-white md:block">Features</a>
            <a href="/console/" className="rounded-lg px-3 py-2 text-sm font-semibold text-white/80 hover:bg-white/10 hover:text-white">Staff sign in</a>
            <a href="/console/?create=1" className="hidden h-10 items-center rounded-lg bg-white px-4 text-sm font-semibold text-brand-text hover:bg-white/90 sm:inline-flex">Create a tournament</a>
          </nav>
        </div>
      </header>

      <main>
        {/* Hero */}
        <section className="bg-brand pb-14 text-white lg:pb-20">
          <div className={`${WRAP} grid items-center gap-10 pt-10 lg:grid-cols-2 lg:pt-16`}>
            <div>
              <h1 className="font-display text-4xl leading-[1.05] font-bold text-balance sm:text-5xl lg:text-6xl">Every score, live. Every result, verified.</h1>
              <p className="mt-5 max-w-xl text-lg text-white/80">
                Run a sports tournament where fans follow scores as they happen, officials approve each result, and the tables and brackets keep themselves up to date.
              </p>
              <ul aria-label="Sports" className="mt-6 flex flex-wrap gap-2 text-sm font-semibold">
                {SPORTS.map((sp) => (
                  <li key={sp.name} className={`rounded-full px-3 py-1 ${sp.ready ? "bg-accent text-white" : "bg-white/10 text-white/70 ring-1 ring-white/20"}`}>
                    {sp.name}{sp.ready ? "" : " · soon"}
                  </li>
                ))}
              </ul>
              <div className="mt-8 flex flex-wrap gap-3">
                <a href="/console/?create=1" className="inline-flex h-12 items-center justify-center rounded-xl bg-white px-5 font-semibold text-brand-text shadow-sm transition hover:bg-white/90 active:scale-[0.98]">
                  Create a tournament
                </a>
                <a href="#tournaments" className="inline-flex h-12 items-center justify-center rounded-xl border border-white/30 px-5 font-semibold text-white transition hover:bg-white/10 active:scale-[0.98]">
                  Explore tournaments
                </a>
              </div>
            </div>
            {/* A scoreboard sketch: what fans see. */}
            <div aria-hidden="true" className="mx-auto w-full max-w-md rotate-1 rounded-3xl bg-white/10 p-3 ring-1 ring-white/20 lg:max-w-lg">
              <div className="rounded-2xl bg-card p-5 text-text shadow-2xl">
                <div className="flex items-center justify-between text-xs font-semibold text-muted">
                  <span>Football · Group A · match 7</span>
                  <span className="inline-flex items-center gap-1.5 rounded-full bg-live px-2.5 py-1 text-white">
                    <span className="size-2 animate-pulse rounded-full bg-white" /> Live 63&apos;
                  </span>
                </div>
                <div className="mt-5 grid grid-cols-[1fr_auto_1fr] items-center gap-3 text-center">
                  <p className="font-display text-xl font-bold">River Otters</p>
                  <p className="font-display text-5xl font-bold tabular-nums">2–1</p>
                  <p className="font-display text-xl font-bold">Hill Eagles</p>
                </div>
                <ul className="mt-5 space-y-2 border-t border-border pt-4 text-sm">
                  <li className="flex justify-between"><span>⚽ Goal · River Otters</span><span className="text-muted">58&apos;</span></li>
                  <li className="flex justify-between"><span>🟨 Yellow card · Hill Eagles</span><span className="text-muted">41&apos;</span></li>
                  <li className="flex justify-between"><span>⚽ Goal · Hill Eagles</span><span className="text-muted">22&apos;</span></li>
                </ul>
              </div>
            </div>
          </div>
        </section>

        {/* Who it is for */}
        <section className={`${WRAP} -mt-8 grid gap-4 md:grid-cols-3`}>
          {AUDIENCES.map((a) => (
            <div key={a.title} className="flex flex-col rounded-2xl bg-card p-6 shadow-sm ring-1 ring-border/60">
              <h2 className="font-display text-xl font-semibold">{a.title}</h2>
              <p className="mt-2 flex-1 text-sm text-muted">{a.text}</p>
              <a href={a.href} className="mt-4 text-sm font-semibold text-brand-text hover:underline">{a.cta} →</a>
            </div>
          ))}
        </section>

        {/* Tournaments */}
        <section id="tournaments" className={`${WRAP} scroll-mt-20 py-16`}>
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <h2 className="font-display text-3xl font-bold">Tournaments</h2>
              <p className="mt-1 text-muted">Open one to follow its live scores, tables and bracket.</p>
            </div>
            <a href="/console/?create=1" className={SECONDARY}>Create your own</a>
          </div>
          {!list ? (
            <div className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {[0, 1, 2].map((i) => <div key={i} className="h-64 animate-pulse rounded-2xl bg-card ring-1 ring-border/60" />)}
            </div>
          ) : sorted.length === 0 ? (
            <p className="mt-6 rounded-2xl bg-card p-6 text-muted shadow-sm">No tournaments yet. Be the first to create one.</p>
          ) : (
            <ul className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {sorted.map((t) => {
                const s = status(t, today);
                return (
                  <li key={t.id}>
                    <a href={`/?t=${t.id}`} className="group block overflow-hidden rounded-2xl bg-card shadow-sm ring-1 ring-border/60 transition hover:-translate-y-0.5 hover:shadow-md">
                      <div className="relative aspect-[1990/750] bg-border">
                        {/* The CST artwork belongs to CST tournaments; others get a MatchDay cover. */}
                        {/^CST Silver Jubilee/i.test(t.name) ? (
                          <Image src={banner} alt="" fill sizes="(min-width: 1024px) 360px, (min-width: 640px) 50vw, 100vw" className="object-cover" placeholder="blur" />
                        ) : (
                          <Cover name={t.name} id={t.id} />
                        )}
                        <span className={`absolute top-3 left-3 rounded-full px-2.5 py-1 text-xs font-semibold ${s.tone}`}>{s.label}</span>
                      </div>
                      <div className="p-4">
                        <p className="font-display text-lg leading-snug font-semibold group-hover:text-brand-text">{t.name}</p>
                        <p className="mt-1 text-sm text-muted">{[dates(t), (t.sports ?? []).map((x) => x.charAt(0).toUpperCase() + x.slice(1)).join(", ")].filter(Boolean).join(" · ")}</p>
                        <p className="mt-3 text-sm font-semibold text-brand-text">Follow live →</p>
                      </div>
                    </a>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        {/* Features */}
        <section id="features" className="scroll-mt-20 bg-card py-16">
          <div className={WRAP}>
            <h2 className="font-display text-3xl font-bold">Built for match day</h2>
            <p className="mt-1 text-muted">Everything a local tournament needs, from the opening match to the final.</p>
            <ul className="mt-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {FEATURES.map((f) => (
                <li key={f.title} className="rounded-2xl bg-bg p-6 ring-1 ring-border/60">
                  <p className="font-display text-lg font-semibold">{f.title}</p>
                  <p className="mt-1.5 text-sm text-muted">{f.text}</p>
                </li>
              ))}
            </ul>
          </div>
        </section>

        {/* Closing call to action */}
        <section className={`${WRAP} py-16`}>
          <div className="flex flex-col items-start gap-5 rounded-3xl bg-brand p-8 text-white sm:flex-row sm:items-center sm:justify-between lg:p-12">
            <div>
              <h2 className="font-display text-3xl font-bold">Ready for your next tournament?</h2>
              <p className="mt-1 text-white/80">Set it up in minutes and share one link with every fan.</p>
            </div>
            <a href="/console/?create=1" className="inline-flex h-12 shrink-0 items-center rounded-xl bg-white px-5 font-semibold text-brand-text hover:bg-white/90">Create a tournament</a>
          </div>
        </section>
      </main>

      <footer className="border-t border-border">
        <div className={`${WRAP} flex flex-wrap items-center justify-between gap-3 py-6 text-sm text-muted`}>
          <p>MatchDay Live · DSO303 Cloud Native Solution Design</p>
          <a href="/console/" className="font-semibold text-brand-text">Staff sign in</a>
        </div>
      </footer>
    </div>
  );
}

/** A generated cover: a gradient picked from the id, the tournament's initials and the sport. */
function Cover({ name, id }: { name: string; id: number }) {
  const gradients = [
    "from-brand via-[#1e3a8a] to-[#1d4ed8]",
    "from-[#1e293b] via-[#7c2d12] to-[#f97316]",
    "from-[#0f172a] via-[#155e75] to-[#0891b2]",
    "from-[#1e293b] via-[#4c1d95] to-[#7c3aed]",
  ];
  const initials = name.split(/\s+/).filter((w) => /^[A-Za-z0-9]/.test(w)).slice(0, 2).map((w) => w[0].toUpperCase()).join("");
  return (
    <div aria-hidden="true" className={`absolute inset-0 overflow-hidden bg-gradient-to-br ${gradients[id % gradients.length]}`}>
      <span className="absolute -top-10 -right-8 size-32 rounded-full border-[8px] border-white/10" />
      <span className="absolute top-0 left-0 h-1 w-full bg-accent" />
      <span className="absolute bottom-3 left-4 font-display text-5xl font-bold text-white/90">{initials}</span>
      <span className="absolute right-4 bottom-4 rounded-full bg-white/15 px-2.5 py-0.5 text-xs font-semibold text-white">Football</span>
    </div>
  );
}
