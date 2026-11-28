"use client";

import { JubileeLogo } from "./jubilee-logo";
import { MatchdayLogo } from "./matchday-logo";
import { useIsCst } from "./use-tournament-title";

/** The header logo: the Silver Jubilee logo for CST tournaments, the MatchDay Live mark otherwise. */
export function TournamentLogo({ size = 40 }: { size?: number }) {
  // Only the CST logo is the intro animation's landing spot.
  return useIsCst() ? <JubileeLogo size={size} introTarget /> : <MatchdayLogo size={size} />;
}
