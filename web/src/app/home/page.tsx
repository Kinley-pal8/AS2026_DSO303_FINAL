import type { Metadata } from "next";
import { HomeView } from "./home-view";

export const metadata: Metadata = {
  title: "MatchDay Live — live scores for any tournament",
  description: "Run a football tournament: live scores on every phone, results verified by an official, standings and brackets that update themselves.",
};

export default function HomePage() {
  return <HomeView />;
}
