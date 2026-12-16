import type { EligibilityRequirements, EvidenceField, Opportunity } from "@/lib/types";

/**
 * Two records are the same event when their normalized names and local start
 * dates match. Merging keeps every source URL and the latest verification.
 */

/** Lowercase, accent-free, punctuation-free, without 4-digit years: "Hack the North 2026!" → "hack the north". */
export function normalizeName(name: string): string {
  return name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/['’]/g, "")
    .replace(/(?<!\d)(?:19|20)\d{2}(?!\d)/g, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/** The start date (YYYY-MM-DD) in the event's own timezone. */
export function localStartDate(opp: Pick<Opportunity, "start" | "timezone">): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: opp.timezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(
    new Date(opp.start),
  );
}

export function dedupeKey(opp: Pick<Opportunity, "name" | "start" | "timezone">): string {
  return dedupeKeyFromDate(opp.name, localStartDate(opp));
}

/** Same key from a name and a local start date (YYYY-MM-DD), for records whose timezone isn't known yet. */
export function dedupeKeyFromDate(name: string, localDate: string): string {
  return `${normalizeName(name)}|${localDate}`;
}

/** Stable id for a real listing; the "real-" prefix can never collide with "demo-" ids. */
export function listingId(opp: Pick<Opportunity, "name" | "start" | "timezone">): string {
  return listingIdFromDate(opp.name, localStartDate(opp));
}

export function listingIdFromDate(name: string, localDate: string): string {
  const slug = normalizeName(name).replace(/ /g, "-").slice(0, 60).replace(/-+$/, "") || "event";
  return `real-${slug}-${localDate}`;
}

export function allSourceUrls(opp: Opportunity): string[] {
  return [...new Set([opp.sourceUrl, ...(opp.sourceUrls ?? [])])];
}

const IGNORED_IN_CONFLICTS = new Set(["id", "sourceUrl", "sourceUrls", "lastVerified", "evidence"]);

export interface MergeResult {
  merged: Opportunity;
  /** Top-level fields whose values differ between the two records. */
  conflicts: string[];
}

/**
 * Merges two records of the same event. Field values (and their evidence)
 * come from the more recently verified record, so every value keeps the quote
 * it was checked against; incoming wins ties. The existing id is kept, all
 * source URLs are kept, and lastVerified is the later of the two.
 */
export function mergeOpportunities(existing: Opportunity, incoming: Opportunity): MergeResult {
  const winner = incoming.lastVerified >= existing.lastVerified ? incoming : existing;
  const loser = winner === incoming ? existing : incoming;
  const kept = keptFromOtherPages(winner, loser);
  const keys = new Set<keyof Opportunity>([...(Object.keys(winner) as (keyof Opportunity)[]), ...(loser.attendanceSessions ? (["attendanceSessions"] as const) : [])]);
  const conflicts = [...keys].filter(
    (key) => !IGNORED_IN_CONFLICTS.has(key) && JSON.stringify(kept.merged[key]) !== JSON.stringify(loser[key]),
  );
  const sourceUrls = [...new Set([...allSourceUrls(winner), ...allSourceUrls(loser)])];
  return {
    merged: {
      ...kept.merged,
      id: existing.id,
      sourceUrl: winner.sourceUrl,
      sourceUrls,
      lastVerified: winner.lastVerified,
    },
    conflicts,
  };
}

const OTHER_PAGE_FIELDS = ["applicationDeadline", "registrationFee", "travelCostEstimate", "lodgingSupport", "foodSupport", "travelSupport", "teamSize", "beginnerFriendly"] as const;
const ELIGIBILITY_FIELDS = ["studentStatusRequired", "universities", "programs", "years", "experienceLevels", "otherRequirements"] as const;

/**
 * A value the newer record lacks, but the older one verified on a page the newer one didn't read
 * (a details page), is kept with its evidence: re-reading the main page doesn't erase what the FAQ said.
 */
function keptFromOtherPages(winner: Opportunity, loser: Opportunity): { merged: Opportunity } {
  const winnerPages = new Set(allSourceUrls(winner));
  const fromOtherPage = (field: EvidenceField) => {
    const ev = loser.evidence?.[field];
    return ev !== undefined && !winnerPages.has(ev.sourceUrl);
  };
  const merged: Opportunity = { ...winner, eligibility: { ...winner.eligibility }, evidence: { ...winner.evidence } };
  for (const field of OTHER_PAGE_FIELDS) {
    if (winner[field] !== null || loser[field] === null || !fromOtherPage(field)) continue;
    (merged as unknown as Record<string, unknown>)[field] = loser[field];
    if (field === "applicationDeadline") merged.exactCutoffUnknown = loser.exactCutoffUnknown;
    merged.evidence[field] = loser.evidence[field];
  }
  for (const key of ELIGIBILITY_FIELDS) {
    const field = `eligibility.${key}` as const;
    if (winner.eligibility[key] !== null || loser.eligibility[key] === null || !fromOtherPage(field)) continue;
    (merged.eligibility as unknown as Record<string, unknown>)[key] = loser.eligibility[key as keyof EligibilityRequirements];
    merged.evidence[field] = loser.evidence[field];
  }
  // Sessions the newer record lacks, verified on a page it didn't read, stay while they fit its event.
  const sq = loser.evidence?.attendanceSessions;
  if (
    !winner.attendanceSessions?.length &&
    loser.attendanceSessions?.length &&
    sq &&
    fromOtherPage("attendanceSessions") &&
    winner.timezone === loser.timezone &&
    loser.attendanceSessions.every((x) => Date.parse(x.start) >= Date.parse(winner.start) && Date.parse(x.end) <= Date.parse(winner.end))
  ) {
    merged.attendanceSessions = loser.attendanceSessions;
    merged.evidence.attendanceSessions = sq;
  }
  return { merged };
}

export interface UpsertResult {
  listings: Opportunity[];
  action: "added" | "updated";
  id: string;
  conflicts: string[];
}

/** Adds `incoming` to `listings`, merging it into an existing record of the same event if there is one. */
export function upsertListing(listings: Opportunity[], incoming: Opportunity): UpsertResult {
  const key = dedupeKey(incoming);
  // Same name and start date, or the same id: an update to a listing whose event was renamed carries its id.
  let index = listings.findIndex((l) => dedupeKey(l) === key);
  if (index === -1) index = listings.findIndex((l) => l.id === incoming.id);
  if (index === -1) {
    const added = { ...incoming, sourceUrls: allSourceUrls(incoming) };
    return { listings: [...listings, added], action: "added", id: added.id, conflicts: [] };
  }
  const { merged, conflicts } = mergeOpportunities(listings[index], incoming);
  const next = [...listings];
  next[index] = merged;
  return { listings: next, action: "updated", id: merged.id, conflicts };
}

/** Collapses duplicates within one list. */
export function dedupeListings(list: Opportunity[]): Opportunity[] {
  return list.reduce<Opportunity[]>((acc, opp) => upsertListing(acc, opp).listings, []);
}
