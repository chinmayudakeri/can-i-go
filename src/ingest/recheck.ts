import { localDate } from "@/lib/deadline";
import type { Opportunity } from "@/lib/types";
import { allSourceUrls } from "./dedupe";
import { DETAILS_KEY_SUFFIX } from "./pipeline";
import type { IngestState } from "./types";

/**
 * The pages `ingest --recheck` reads: every page recorded for an upcoming reviewed listing (its own
 * page and its details pages), requested by the URL it was first read from. State is keyed by that
 * URL, so a page that redirects (".../rules.html" → ".../rules") is still recognized, and a details
 * page is read as one again rather than as a new event page. A listing with nothing recorded in state
 * falls back to its source URLs.
 */
export function recheckUrls(listings: Opportunity[], state: IngestState, today: string): string[] {
  const urls: string[] = [];
  for (const listing of listings) {
    if (localDate(listing.end, listing.timezone) < today) continue;
    const recorded = Object.entries(state)
      .filter(([key, entry]) => key.startsWith("page:") && (entry.supplementOf ?? entry.listingId) === listing.id)
      .map(([key]) => key.slice("page:".length).replace(new RegExp(`${DETAILS_KEY_SUFFIX}$`), ""));
    urls.push(...(recorded.length ? recorded : allSourceUrls(listing)));
  }
  return [...new Set(urls)];
}
