import type { EligibilityRequirements, EvidenceField, Opportunity } from "@/lib/types";
import { quoteAppearsIn } from "./evidence";
import { NO_DESCRIPTION } from "./supplement";

/**
 * Re-reading a page is an AI call, and the model doesn't always propose every
 * field it found last time. When an update leaves a field empty that the
 * reviewed listing has, and the listing's quote for it is still verbatim on the
 * page just read, the fact still stands: keep it, with its evidence. Decided in
 * code from the page text; values the page no longer supports are dropped.
 */

const FIELDS = ["applicationDeadline", "registrationFee", "travelCostEstimate", "lodgingSupport", "foodSupport", "travelSupport", "teamSize", "beginnerFriendly"] as const;
const ELIGIBILITY = ["studentStatusRequired", "universities", "programs", "years", "experienceLevels", "otherRequirements"] as const;

export interface CarryResult {
  opportunity: Opportunity;
  /** Field names kept from the listing because their quotes are still on the page. */
  carried: string[];
}

/**
 * `readAt` (ISO): when the page was read. A deadline that had already passed by then is kept even if the
 * page took it down: sites often remove "Apply by …" once applications close, and it's still passed.
 */
export function carryForward(listing: Opportunity, update: Opportunity, pageText: string, readAt?: string): CarryResult {
  const next: Opportunity = { ...update, eligibility: { ...update.eligibility }, evidence: { ...update.evidence } };
  const carried: string[] = [];
  const stillStated = (field: EvidenceField) => {
    const ev = listing.evidence?.[field];
    return ev !== undefined && quoteAppearsIn(ev.quote, pageText) && (!ev.timeQuote || quoteAppearsIn(ev.timeQuote, pageText));
  };

  for (const field of FIELDS) {
    const passed = field === "applicationDeadline" && listing.applicationDeadline !== null && readAt !== undefined && Date.parse(listing.applicationDeadline) < Date.parse(readAt);
    if (update[field] !== null || listing[field] === null || !(stillStated(field) || passed)) continue;
    (next as unknown as Record<string, unknown>)[field] = listing[field];
    if (field === "applicationDeadline") next.exactCutoffUnknown = listing.exactCutoffUnknown;
    next.evidence[field] = listing.evidence[field];
    carried.push(field);
  }
  // A stated location is never replaced by an AI estimate, or by nothing, while its quote is still on the
  // page. Only in the same zone, so the update's dates (computed in its zone) stay right.
  const estimatedOrMissing = update.location === null || update.locationEstimate !== undefined;
  if (estimatedOrMissing && listing.location !== null && !listing.locationEstimate && update.timezone === listing.timezone && stillStated("location")) {
    next.location = listing.location;
    next.evidence.location = listing.evidence.location;
    delete next.locationEstimate;
    if (listing.timezoneConfirmation) next.timezoneConfirmation = listing.timezoneConfirmation;
    else delete next.timezoneConfirmation;
    carried.push("location");
  }
  for (const key of ELIGIBILITY) {
    const field = `eligibility.${key}` as const;
    if (update.eligibility[key] !== null || listing.eligibility[key] === null || !stillStated(field)) continue;
    (next.eligibility as unknown as Record<string, unknown>)[key] = listing.eligibility[key as keyof EligibilityRequirements];
    next.evidence[field] = listing.evidence[field];
    carried.push(field);
  }
  // No evidence record for these: the text itself must still be on the page.
  if (update.description === NO_DESCRIPTION && listing.description !== NO_DESCRIPTION && quoteAppearsIn(listing.description, pageText)) {
    next.description = listing.description;
    carried.push("description");
  }
  if (update.organizer === "Unknown" && listing.organizer !== "Unknown" && quoteAppearsIn(listing.organizer, pageText)) {
    next.organizer = listing.organizer;
    carried.push("organizer");
  }
  if (update.applyUrl === null && listing.applyUrl !== null && pageText.includes(listing.applyUrl)) {
    next.applyUrl = listing.applyUrl;
    carried.push("applyUrl");
  }
  return { opportunity: next, carried };
}
