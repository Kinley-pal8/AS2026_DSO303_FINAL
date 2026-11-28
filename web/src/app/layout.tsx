import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import "./globals.css";

// Self-hosted Barlow (SIL Open Font License, src/fonts/OFL.txt): builds need no network access.
const barlow = localFont({
  variable: "--font-barlow",
  src: [
    { path: "../fonts/barlow-latin-400-normal.woff2", weight: "400" },
    { path: "../fonts/barlow-latin-500-normal.woff2", weight: "500" },
    { path: "../fonts/barlow-latin-600-normal.woff2", weight: "600" },
    { path: "../fonts/barlow-latin-700-normal.woff2", weight: "700" },
  ],
});

const barlowCondensed = localFont({
  variable: "--font-barlow-condensed",
  src: [
    { path: "../fonts/barlow-condensed-latin-500-normal.woff2", weight: "500" },
    { path: "../fonts/barlow-condensed-latin-600-normal.woff2", weight: "600" },
    { path: "../fonts/barlow-condensed-latin-700-normal.woff2", weight: "700" },
  ],
});

const TITLE = "MatchDay Live — live scores";
const DESCRIPTION = "Live scores, group tables and knockouts";

// Absolute base for share-image URLs: NEXT_PUBLIC_SITE_URL at build time (the CloudFront address),
// else localhost (local runs only).
function siteUrl(): URL {
  return new URL(process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000");
}

// Share images, favicon and app icons come from the files in src/app
// (opengraph-image.jpg, twitter-image.jpg, favicon.ico, icon.png, apple-icon.png).
export const metadata: Metadata = {
  metadataBase: siteUrl(),
  title: TITLE,
  description: DESCRIPTION,
  applicationName: "MatchDay Live",
  openGraph: {
    title: TITLE,
    description: DESCRIPTION,
    siteName: "MatchDay Live",
    type: "website",
  },
  twitter: {
    card: "summary_large_image",
    title: TITLE,
    description: DESCRIPTION,
  },
};

export const viewport: Viewport = {
  themeColor: "#135463",
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${barlow.variable} ${barlowCondensed.variable} antialiased`}>
      <body className="min-h-dvh bg-bg font-sans text-text">{children}</body>
    </html>
  );
}
