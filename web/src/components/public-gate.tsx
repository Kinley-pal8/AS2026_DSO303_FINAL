"use client";

// The root address is the MatchDay Live home page; a tournament's pages show once one is chosen
// (?t=<id>, remembered for the tab). "All tournaments" links use ?all=1 to go back home.
// Local mode has a single tournament, so it always shows the tournament.
import { useEffect, useState } from "react";
import { chosenTournament, forgetTournament, runtimeConfig } from "@/lib/live/config";

export function PublicGate({ home, children }: { home: React.ReactNode; children: React.ReactNode }) {
  const [mode, setMode] = useState<"deciding" | "home" | "tournament">("deciding");

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.has("all")) forgetTournament();
    runtimeConfig().then((c) => {
      const showHome = Boolean(c.apiUrl) && !chosenTournament();
      // The home page lives at the root address, whichever public path was opened.
      if (showHome && (window.location.pathname !== "/" || window.location.search)) window.history.replaceState(null, "", "/");
      setMode(showHome ? "home" : "tournament");
    });
  }, []);

  if (mode === "deciding") return null;
  return <>{mode === "home" ? home : children}</>;
}
