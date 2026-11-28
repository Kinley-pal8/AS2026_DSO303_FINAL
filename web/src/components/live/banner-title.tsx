"use client";

import { useTournamentTitle } from "../use-tournament-title";

/** The tournament's own name under the shared artwork. */
export function BannerTitle() {
  const { full } = useTournamentTitle();
  return (
    <h2 id="tournament-title" className="px-4 pt-2.5 pb-2.5 text-center font-display text-[19px] leading-tight font-bold text-balance text-brand-text lg:text-[22px]">
      {full}
    </h2>
  );
}
