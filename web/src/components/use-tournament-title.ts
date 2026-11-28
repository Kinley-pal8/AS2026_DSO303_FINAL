"use client";

import { useOptionalTournament } from "./tournament-provider";

const CST = { title: "CST Silver Jubilee", subtitle: "Departmental Football · 2026", full: "CST Silver Jubilee Departmental Football Tournament" };

/**
 * The header and banner titles. Every tournament uses the same CST artwork, but shows its own
 * name; the CST tournament (and local mode) keep their original wording.
 */
export function useTournamentTitle(): { title: string; subtitle: string; full: string } {
  const t = useOptionalTournament();
  const name = t?.source.tournament.name;
  if (!name || t?.source.mode === "local" || /^CST Silver Jubilee/i.test(name)) return CST;
  return { title: name, subtitle: "Football · MatchDay Live", full: name };
}
