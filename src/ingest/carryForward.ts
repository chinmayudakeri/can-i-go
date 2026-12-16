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
  // The model sometimes proposes only the day this time: keep the listing's verified time of day on that
  // same day (in the same zone) while its quotes are still on the page, instead of a whole-day placeholder.
  for (const [field, placeholder] of [["start", "00:00:00"], ["end", "23:59:59"]] as const) {
    const was = listing[field], now = update[field];
    const sameDay = was.slice(0, 10) === now.slice(0, 10) && update.timezone === listing.timezone;
    if (!sameDay || now.slice(11, 19) !== placeholder || was.slice(11, 19) === placeholder || !stillStated(field)) continue;
    next[field] = was;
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
  // The same AI-estimated zone again: keep the listing's note, so a re-read doesn't show a reworded reason as a change.
  if (
    next.timezoneConfirmation?.basis === "estimated by AI" &&
    listing.timezoneConfirmation?.basis === "estimated by AI" &&
    next.timezone === listing.timezone
  ) {
    next.timezoneConfirmation = listing.timezoneConfirmation;
  }
  for (const key of ELIGIBILITY) {
    const field = `eligibility.${key}` as const;
    if (update.eligibility[key] !== null || listing.eligibility[key] === null || !stillStated(field)) continue;
    (next.eligibility as unknown as Record<string, unknown>)[key] = listing.eligibility[key as keyof EligibilityRequirements];
    next.evidence[field] = listing.evidence[field];
    carried.push(field);
  }
  // Schedule blocks: kept only if every session's quote (and time quote) is still on the page and the event
  // is the same (zone, start, end), so the sessions still sit inside it.
  const sq = listing.evidence.attendanceSessions?.sessionQuotes;
  if (
    !update.attendanceSessions?.length &&
    listing.attendanceSessions?.length &&
    sq?.length === listing.attendanceSessions.length &&
    next.timezone === listing.timezone &&
    next.start === listing.start &&
    next.end === listing.end &&
    sq.every((q) => quoteAppearsIn(q.quote, pageText) && (!q.timeQuote || quoteAppearsIn(q.timeQuote, pageText)))
  ) {
    next.attendanceSessions = listing.attendanceSessions;
    next.evidence.attendanceSessions = listing.evidence.attendanceSessions;
    carried.push("attendanceSessions");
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
