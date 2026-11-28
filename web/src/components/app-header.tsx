import Link from "next/link";
import { JubileeLogo } from "./jubilee-logo";
import { ConnectionPill } from "./connection-pill";
import { DesktopNav } from "./bottom-nav";
import { HeaderTitle } from "./header-title";

export function AppHeader() {
  return (
    <header className="bg-brand text-white">
      <div className="mx-auto flex h-14 max-w-xl items-center gap-3 px-4 lg:h-16 lg:max-w-6xl lg:gap-6 lg:px-8">
        <Link href="/" className="flex min-w-0 items-center gap-2.5" aria-label="Home">
          {/* The intro animation lands its logo here. */}
          <JubileeLogo size={40} introTarget />
          <HeaderTitle />
        </Link>
        <div className="ml-auto flex items-center gap-4">
          <DesktopNav />
          <ConnectionPill />
        </div>
      </div>
    </header>
  );
}
