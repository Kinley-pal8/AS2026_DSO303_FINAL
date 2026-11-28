import type { MetadataRoute } from "next";

// Built once at export time (the site is static files).
export const dynamic = "force-static";

// "Add to Home screen" icon and colours.
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "MatchDay Live",
    short_name: "MatchDay",
    description: "Live scores, group tables and knockouts",
    start_url: "/",
    display: "standalone",
    background_color: "#f5f7fa",
    theme_color: "#1e293b",
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png" },
      { src: "/icons/maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
