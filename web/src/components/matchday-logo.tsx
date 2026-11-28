/**
 * The MatchDay Live mark: a navy tile with a white "live pulse" and an orange dot. Drawn in SVG,
 * so it is sharp at any size and needs no image file. Used everywhere except CST tournaments,
 * which keep the Silver Jubilee logo.
 */
export function MatchdayLogo({ size = 40 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 40 40" role="img" aria-label="MatchDay Live" className="shrink-0">
      <rect width="40" height="40" rx="11" fill="#1e293b" />
      <rect x="1" y="1" width="38" height="38" rx="10" fill="none" stroke="#ffffff" strokeOpacity="0.25" strokeWidth="2" />
      <polyline points="7,22 13,22 16,15 21,28 25,18 28,22 33,22" fill="none" stroke="#ffffff" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx="31" cy="11" r="4" fill="#f97316" />
    </svg>
  );
}
