import type { MetadataRoute } from "next";
import { siteUrl } from "@/lib/site";

export default function robots(): MetadataRoute.Robots {
  const base = siteUrl();
  // Pages that only show what's saved in your own browser aren't worth indexing.
  return {
    rules: { userAgent: "*", allow: "/", disallow: ["/shortlist", "/calendar", "/profile"] },
    ...(base ? { sitemap: new URL("/sitemap.xml", base).href } : {}),
  };
}
