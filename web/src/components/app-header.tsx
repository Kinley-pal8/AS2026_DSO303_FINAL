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
        <div className="ml-auto flex items-center gap-3 lg:gap-4">
          <DesktopNav />
          {/* Back to the MatchDay Live home page, which lists every tournament. A full load on purpose:
              the layout decides between home and tournament when the page loads. */}
          {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
          <a href="/?all=1" className="hidden text-xs font-semibold whitespace-nowrap text-white/80 hover:text-white sm:block lg:text-sm">All tournaments</a>
          <ConnectionPill />
        </div>
      </div>
    </header>
  );
}
