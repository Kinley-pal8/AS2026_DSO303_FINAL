"use client";

// The plain address (no ?t=) is for staff: it opens the console, where they choose or manage a
// tournament. Fans always arrive with a tournament's own link (/?t=<id>). Local mode has one
// tournament, so it stays put.
import { useEffect } from "react";
import { chosenTournament, runtimeConfig } from "@/lib/live/config";

export function HomeRedirect() {
  useEffect(() => {
    if (chosenTournament()) return;
    runtimeConfig().then((c) => {
      if (c.apiUrl) window.location.replace("/console/");
    });
  }, []);
  return null;
}
