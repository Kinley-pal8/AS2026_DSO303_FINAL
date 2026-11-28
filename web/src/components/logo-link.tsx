"use client";

import Link from "next/link";
import { useOptionalTournament } from "./tournament-provider";

/** The header logo: back to this tournament's Live page (the root address needs ?t=<id>). */
export function LogoLink({ children }: { children: React.ReactNode }) {
  const t = useOptionalTournament();
  const href = t && t.source.mode !== "local" ? `/?t=${t.source.tournament.id}` : "/";
  return (
    <Link href={href} className="flex min-w-0 items-center gap-2.5" aria-label="This tournament's live page">
      {children}
    </Link>
  );
}
