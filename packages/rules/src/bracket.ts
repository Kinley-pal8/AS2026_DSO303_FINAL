// Knockout advancement (FR7). A tie names where its winner (and, for a semi-final, its loser) goes.

export interface BracketTie {
  matchId: string;
  homeTeamId: string | null;
  awayTeamId: string | null;
  /** Where the winner goes: the next tie and which side of it. Null for the final. */
  winnerTo: { matchId: string; side: "home" | "away" } | null;
  /** Where the loser goes (semi-finals → third place match). */
  loserTo?: { matchId: string; side: "home" | "away" } | null;
}

export interface Placement {
  matchId: string;
  side: "home" | "away";
  teamId: string;
}

/** The placements to write once a knockout tie's winner is confirmed. */
export function advance(tie: BracketTie, winner: "home" | "away"): Placement[] {
  const winnerId = winner === "home" ? tie.homeTeamId : tie.awayTeamId;
  const loserId = winner === "home" ? tie.awayTeamId : tie.homeTeamId;
  if (!winnerId || !loserId) throw new Error(`Tie ${tie.matchId} does not have both teams yet`);
  const out: Placement[] = [];
  if (tie.winnerTo) out.push({ ...tie.winnerTo, teamId: winnerId });
  if (tie.loserTo) out.push({ ...tie.loserTo, teamId: loserId });
  return out;
}
