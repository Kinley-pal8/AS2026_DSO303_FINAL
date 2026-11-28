import type { Metadata } from "next";
import { TournamentData } from "@/components/tournament-data";
import { ListSkeleton } from "@/components/skeletons";

export const metadata: Metadata = { title: "Staff console — MatchDay Live", robots: { index: false } };

export default function ConsoleLayout({ children }: { children: React.ReactNode }) {
  return (
    <TournamentData
      fallback={
        <main className="mx-auto max-w-xl px-4 pt-6 lg:max-w-6xl lg:px-8">
          <ListSkeleton />
        </main>
      }
    >
      {children}
    </TournamentData>
  );
}
