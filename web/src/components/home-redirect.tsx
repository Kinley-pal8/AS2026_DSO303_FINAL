"use client";

// The plain address (no ?t=) opens the home page, which lists every tournament (each with its
// own link, /?t=<id>) and leads staff to the console. Local mode has one tournament, so it stays put.
import { useEffect } from "react";
import { chosenTournament, runtimeConfig } from "@/lib/live/config";

export function HomeRedirect() {
  useEffect(() => {
    if (chosenTournament()) return;
    runtimeConfig().then((c) => {
      if (c.apiUrl) window.location.replace("/home/");
    });
  }, []);
  return null;
}
