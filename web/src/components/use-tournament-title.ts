"use client";

import { useOptionalTournament, type TournamentContextValue } from "./tournament-provider";

const CST = { title: "CST Silver Jubilee", subtitle: "Departmental Football · 2026", full: "CST Silver Jubilee Departmental Football Tournament" };
const GENERIC = { title: "MatchDay Live", subtitle: "Live scores · verified results", full: "MatchDay Live" };

/** The CST Silver Jubilee tournament (and local mode, which is a copy of it) keeps its own look. */
export function isCstTournament(t: TournamentContextValue | null): boolean {
  if (!t) return false;
  return t.source.mode === "local" || /^CST Silver Jubilee/i.test(t.source.tournament.name);
}

/** True for CST tournaments: they show the Silver Jubilee logo, artwork, sponsors and intro. */
export function useIsCst(): boolean {
  return isCstTournament(useOptionalTournament());
}

/** The header and banner titles: CST keeps its wording; every other tournament shows its name. */
export function useTournamentTitle(): { title: string; subtitle: string; full: string } {
  const t = useOptionalTournament();
  if (!t) return GENERIC;
  if (isCstTournament(t)) return CST;
  return { title: t.source.tournament.name, subtitle: "Football · MatchDay Live", full: t.source.tournament.name };
}
