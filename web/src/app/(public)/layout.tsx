import { AppHeader } from "@/components/app-header";
import { BottomNav } from "@/components/bottom-nav";
import { HomeView } from "@/components/home/home-view";
import { IntroGate } from "@/components/intro/intro-gate";
import { MatchSheetProvider } from "@/components/match-sheet/match-sheet";
import { NoticeTicker } from "@/components/notice-ticker";
import { PageSkeleton } from "@/components/skeletons";
import { PublicGate } from "@/components/public-gate";
import { TournamentData } from "@/components/tournament-data";

const MAIN = "mx-auto max-w-xl px-4 pt-4 pb-[calc(var(--nav-height)+env(safe-area-inset-bottom)+1.5rem)] lg:max-w-6xl lg:px-8 lg:pt-8 lg:pb-12";

export default function PublicLayout({ children }: { children: React.ReactNode }) {
  return (
    // No tournament chosen (the root address): the MatchDay Live home page instead.
    <PublicGate home={<HomeView />}>
      {/* Outside the data boundary: the intro starts at first paint while data loads underneath. */}
      <IntroGate />
      <TournamentData
        fallback={
          <>
            <AppHeader />
            <main className={MAIN}>
              <PageSkeleton />
            </main>
            <BottomNav />
          </>
        }
      >
        {/* Tapping any match opens its detail sheet. */}
        <MatchSheetProvider>
          <AppHeader />
          <main className={MAIN}>
            {children}
          </main>
          {/* Organisers' notices (schedule changes and the like), live: a ticker above the tab bar. */}
          <NoticeTicker />
          <BottomNav />
        </MatchSheetProvider>
      </TournamentData>
    </PublicGate>
  );
}
