import type { Metadata } from "next";
import { Inter, JetBrains_Mono } from "next/font/google";
import Link from "next/link";
import type { ReactNode } from "react";
import autoListings from "@data/real/auto-listings.json";
import realListings from "@data/real/listings.json";
import { CalendarToggle } from "@/components/CalendarToggle";
import { NavLinks } from "@/components/NavLinks";
import { siteUrl } from "@/lib/site";
import "./globals.css";

const inter = Inter({ subsets: ["latin"], weight: ["400", "500", "600", "700"], variable: "--font-inter", display: "swap" });
const jetbrainsMono = JetBrains_Mono({ subsets: ["latin"], weight: ["400", "500"], variable: "--font-jetbrains-mono", display: "swap" });

export const metadata: Metadata = {
  // Absolute link-preview URLs once data/site.json has the site's address.
  metadataBase: siteUrl() ?? undefined,
  title: { default: "Can I Go?", template: "%s · Can I Go?" },
  description: "Find student events and check whether you can actually go.",
  openGraph: { siteName: "Can I Go?", type: "website", description: "Find student events and check whether you can actually go." },
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${inter.variable} ${jetbrainsMono.variable}`}>
      <body>
        <a href="#main" className="skip-link">
          Skip to content
        </a>
        <header className="site-header">
          <Link href="/" className="brand">
            <span className="brand-mark" aria-hidden="true" />
            Can I Go?
          </Link>
          <NavLinks />
          <CalendarToggle />
        </header>
        <div className="demo-banner" role="note">
          {realListings.length > 0 || autoListings.length > 0
            ? "DEMO events are fictional."
            : "Demo mode: every event shown is fictional."}{" "}
          {autoListings.length > 0 && "“Auto-added” events haven't been reviewed yet. "}
          Your calendar stays in this browser.
        </div>
        <main id="main">{children}</main>
      </body>
    </html>
  );
}
