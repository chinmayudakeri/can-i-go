import type { MetadataRoute } from "next";
import { trustOf } from "@/lib/format";
import { siteUrl } from "@/lib/site";
import { opportunitySource } from "@/sources";

/** Public pages and every reviewed listing's event page. Empty until data/site.json has the site's address. */
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const base = siteUrl();
  if (!base) return [];
  const at = (path: string) => new URL(path, base).href;
  const listings = (await opportunitySource.getOpportunities()).filter((o) => trustOf(o).kind === "reviewed");
  return [
    { url: at("/"), changeFrequency: "daily" },
    { url: at("/about"), changeFrequency: "monthly" },
    { url: at("/privacy"), changeFrequency: "monthly" },
    ...listings.map((o) => ({ url: at(`/events/${encodeURIComponent(o.id)}`), lastModified: o.lastVerified, changeFrequency: "weekly" as const })),
  ];
}
