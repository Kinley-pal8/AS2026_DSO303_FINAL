"use client";

import { useTournamentTitle } from "../use-tournament-title";

/**
 * Live page banner for tournaments other than CST: drawn in CSS (no image), in the MatchDay
 * Live colours, with the sport and the tournament's name. Same proportions as the CST artwork,
 * so the page below doesn't move.
 */
export function GenericBanner() {
  const { full } = useTournamentTitle();
  return (
    <section aria-labelledby="tournament-title" className="overflow-hidden rounded-2xl bg-card shadow-sm ring-1 ring-border/60">
      <div className="relative flex aspect-[1620/660] flex-col justify-end overflow-hidden bg-gradient-to-br from-brand via-[#1e3a8a] to-[#1d4ed8] p-5 text-white sm:aspect-[1990/750] lg:p-7">
        {/* Decoration: a pitch-line circle and an orange stripe. */}
        <span aria-hidden="true" className="absolute -top-16 -right-10 size-56 rounded-full border-[10px] border-white/10" />
        <span aria-hidden="true" className="absolute top-6 -right-6 size-24 rounded-full border-4 border-white/10" />
        <span aria-hidden="true" className="absolute top-0 left-0 h-1.5 w-full bg-accent" />
        <span className="mb-2 inline-flex w-fit items-center gap-1.5 rounded-full bg-white/15 px-3 py-1 text-xs font-semibold tracking-wide uppercase">
          <span className="size-2 rounded-full bg-accent" /> Football
        </span>
        <h2 id="tournament-title" className="font-display text-2xl leading-tight font-bold text-balance sm:text-3xl lg:text-4xl">
          {full}
        </h2>
        <p className="mt-1 text-sm text-white/75">Live scores · verified results · MatchDay Live</p>
      </div>
    </section>
  );
}
