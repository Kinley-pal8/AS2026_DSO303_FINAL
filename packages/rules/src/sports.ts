// Sport rules as configuration (proposal: "The Scoring Service reads each sport's rules from a
// configuration, so the same code scores both"). Adding a sport means adding an entry here, not code.

export type SportId = "football" | "basketball";

/** Event types any sport may use. Each sport lists the ones it accepts. */
export type EventType =
  | "goal"
  | "own_goal"
  | "free_throw"
  | "field_goal"
  | "three_pointer"
  | "yellow_card"
  | "red_card"
  | "foul"
  | "substitution";

export type KnockoutTieBreak = "penalties" | "overtime";

export interface SportRules {
  sport: SportId;
  /** Number of regular periods (2 halves, 4 quarters). */
  periods: number;
  periodName: string;
  periodPlural: string;
  /** Regular period length in minutes. */
  periodMinutes: number;
  /** Points added to the scoring side for each scoring event. Events not listed score nothing. */
  scoreValues: Partial<Record<EventType, number>>;
  /** Event types credited to the opponent of the side recorded (football own goal). */
  creditsOpponent: EventType[];
  /** Every event type this sport accepts. */
  allowedEvents: EventType[];
  /** Can a league match end level? */
  drawAllowedInLeague: boolean;
  /** How a level knockout match is decided. */
  knockoutTieBreak: KnockoutTieBreak;
}

export const SPORTS: Record<SportId, SportRules> = {
  football: {
    sport: "football",
    periods: 2,
    periodName: "half",
    periodPlural: "halves",
    periodMinutes: 45,
    scoreValues: { goal: 1, own_goal: 1 },
    creditsOpponent: ["own_goal"],
    allowedEvents: ["goal", "own_goal", "yellow_card", "red_card", "foul", "substitution"],
    drawAllowedInLeague: true,
    knockoutTieBreak: "penalties",
  },
  basketball: {
    sport: "basketball",
    periods: 4,
    periodName: "quarter",
    periodPlural: "quarters",
    periodMinutes: 10,
    scoreValues: { free_throw: 1, field_goal: 2, three_pointer: 3 },
    creditsOpponent: [],
    allowedEvents: ["free_throw", "field_goal", "three_pointer", "foul", "substitution"],
    drawAllowedInLeague: false,
    knockoutTieBreak: "overtime",
  },
};

export function sportRules(sport: string): SportRules {
  const rules = SPORTS[sport as SportId];
  if (!rules) throw new Error(`Unknown sport: ${sport}`);
  return rules;
}

/** League points per result, set per tournament (FR6). */
export interface PointsRules {
  win: number;
  draw: number;
  loss: number;
}

export const DEFAULT_POINTS: PointsRules = { win: 3, draw: 1, loss: 0 };
