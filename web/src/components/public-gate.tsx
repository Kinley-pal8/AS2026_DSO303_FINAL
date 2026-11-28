"use client";

// The root address is the MatchDay Live home page unless it carries ?t=<id>. The other public pages
// (matches, groups, knockouts) also accept the tournament this tab chose earlier. "All tournaments"
// links use ?all=1, which forgets that choice.
// Local mode has a single tournament, so it always shows the tournament.
import { useEffect, useState } from "react";
import { chosenTournament, forgetTournament, runtimeConfig } from "@/lib/live/config";

export function PublicGate({ home, children }: { home: React.ReactNode; children: React.ReactNode }) {
  const [mode, setMode] = useState<"deciding" | "home" | "tournament">("deciding");

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.has("all")) forgetTournament();
    runtimeConfig().then((c) => {
      const atRoot = window.location.pathname === "/";
      const chosen = atRoot ? params.get("t") : chosenTournament();
      const showHome = Boolean(c.apiUrl) && !(chosen && /^\d+$/.test(chosen));
      // The home page lives at the root address, whichever public path was opened.
      if (showHome && (window.location.pathname !== "/" || window.location.search)) window.history.replaceState(null, "", "/");
      setMode(showHome ? "home" : "tournament");
    });
  }, []);

  if (mode === "deciding") return null;
  return <>{mode === "home" ? home : children}</>;
}
