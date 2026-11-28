"use client";

import { useTournamentTitle } from "./use-tournament-title";

export function HeaderTitle() {
  const { title, subtitle } = useTournamentTitle();
  return (
    <div className="min-w-0 leading-tight">
      <p className="truncate font-display text-[17px] font-semibold lg:text-lg">{title}</p>
      <p className="truncate text-xs font-medium text-white/70">{subtitle}</p>
    </div>
  );
}
