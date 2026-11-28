import { ConnectionPill } from "./connection-pill";
import { DesktopNav } from "./bottom-nav";
import { HeaderTitle } from "./header-title";
import { AllTournamentsLink } from "./all-tournaments-link";
import { LogoLink } from "./logo-link";
import { TournamentLogo } from "./tournament-logo";

export function AppHeader() {
  return (
    <header className="bg-brand text-white">
      <div className="mx-auto flex h-14 max-w-xl items-center gap-3 px-4 lg:h-16 lg:max-w-6xl lg:gap-6 lg:px-8">
        <LogoLink>
          {/* The intro animation lands its logo here. */}
          <TournamentLogo size={40} />
          <HeaderTitle />
        </LogoLink>
        <div className="ml-auto flex items-center gap-3 lg:gap-4">
          <DesktopNav />
          <AllTournamentsLink />
          <ConnectionPill />
        </div>
      </div>
    </header>
  );
}
