"use client";

import { useOptionalTournament } from "./tournament-provider";

/**
 * Back to the MatchDay Live home page, which lists every tournament. A full load on purpose: the
 * layout decides between home and tournament when the page loads. Local mode has one tournament.
 */
export function AllTournamentsLink() {
  const t = useOptionalTournament();
  if (t?.source.mode === "local") return null;
  return (
    // eslint-disable-next-line @next/next/no-html-link-for-pages
    <a href="/?all=1" className="hidden text-xs font-semibold whitespace-nowrap text-white/80 hover:text-white sm:block lg:text-sm">
      All tournaments
    </a>
  );
}
