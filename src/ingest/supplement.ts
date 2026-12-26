import { localDate } from "@/lib/deadline";
import type { EligibilityRequirements, Evidence, EvidenceField, Opportunity } from "@/lib/types";
import { parseOpportunities } from "@/lib/validate";
import { allSourceUrls, normalizeName } from "./dedupe";
import type { LocationValue } from "./evidence";
import { nameYearContext } from "./evidence";
import { withBackoff } from "./backoff";
import { buildOpportunity, type ExtractOptions } from "./extract/extractOpportunity";
import { prepareText } from "./extract/prompt";
import { localToIso } from "./time";
import { localFull } from "./timezoneDraft";
import { deriveTimeZone } from "./timezones";
import type { FieldReport } from "./types";

/**
 * Details pages: an FAQ, apply or info page for an event that's already a
 * reviewed listing. The page is checked with the same evidence rules as any
 * other, but only fills fields the listing doesn't have yet (deadline, fee,
 * eligibility, support, team size, ...). It never changes the name, dates or a
 * stated location, and the result still waits for `npm run review`.
 */

const ELIGIBILITY_KEYS = ["studentStatusRequired", "universities", "programs", "years", "experienceLevels", "otherRequirements"] as const;

/** Simple fields filled when the listing's value is null. Each has the same name in FieldReport and EvidenceField. */
const NULLABLE_FIELDS = ["registrationFee", "travelCostEstimate", "lodgingSupport", "foodSupport", "travelSupport", "teamSize", "beginnerFriendly"] as const;

export const NO_DESCRIPTION = "No description stated by the source.";

export interface SupplementPatch {
  listingId: string;
  /** The details page every filled value was verified against. */
  sourceUrl: string;
  fill: Partial<Pick<Opportunity, (typeof NULLABLE_FIELDS)[number] | "applyUrl" | "applicationDeadline" | "exactCutoffUnknown" | "description" | "organizer" | "location">>;
  eligibility: Partial<EligibilityRequirements>;
  evidence: Partial<Record<EvidenceField, Evidence>>;
  /** Field names in the order they were filled, for review. */
  filled: string[];
}

export interface SupplementResult {
  patch: SupplementPatch | null;
  /** The listing with the patch applied, for review. */
  opportunity: Opportunity | null;
  fields: FieldReport[];
  rejectReason: string | null;
}

const hostOf = (url: string) => {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
};

/** Pure: verified fields from a details page, limited to what the listing is missing. */
export function buildSupplement(raw: unknown, text: string, sourceUrl: string, fetchedAt: string, listing: Opportunity): SupplementResult {
  const startDate = localDate(listing.start, listing.timezone);
  const endDate = localDate(listing.end, listing.timezone);
  // The page is read as a details page for this listing, so the model's "not one event" flag doesn't apply.
  const asEvent = typeof raw === "object" && raw !== null && !Array.isArray(raw) ? { ...raw, isEvent: true } : raw;
  const built = buildOpportunity(asEvent, text, sourceUrl, fetchedAt, {
    deadlineYearQuotes: [listing.evidence?.start?.quote, listing.evidence?.end?.quote, ...nameYearContext(listing.name)].filter((q): q is string => Boolean(q)),
    deadlineLatestBefore: endDate,
  });
  const fields = built.fields;
  const reject = (reason: string): SupplementResult => ({ patch: null, opportunity: null, fields, rejectReason: reason });
  const kept = (field: string) => fields.find((f) => f.field === field && f.status === "kept");

  // Same event? Any start date the page states must match. Then the page must be on the listing's own site,
  // name it, or state the same start date under a name with the same first word ("uOttaHack 9" for "uOttaHack Hackathon").
  const keptName = kept("name");
  const keptStart = kept("start");
  if (typeof keptStart?.value === "string" && keptStart.value.slice(0, 10) !== startDate) {
    return reject(`the page's start date (${keptStart.value.slice(0, 10)}) isn't ${listing.name}'s (${startDate})`);
  }
  const pageName = typeof keptName?.value === "string" ? normalizeName(keptName.value) : null;
  const sameSite = allSourceUrls(listing).some((u) => hostOf(u) === hostOf(sourceUrl));
  const sameName = pageName === normalizeName(listing.name);
  const firstWord = (n: string) => n.split(" ")[0];
  const sameStartAndWord = typeof keptStart?.value === "string" && pageName !== null && pageName !== "" && firstWord(pageName) === firstWord(normalizeName(listing.name));
  if (!sameSite && !sameName && !sameStartAndWord) return reject(`not on ${listing.name}'s website and doesn't name it`);
  if (built.rejectReason && /not about one specific event|not valid JSON|not a JSON object/.test(built.rejectReason)) return reject(built.rejectReason);

  const patch: SupplementPatch = { listingId: listing.id, sourceUrl, fill: {}, eligibility: {}, evidence: {}, filled: [] };
  const evidenceFor = (r: FieldReport): Evidence => ({
    quote: r.quote!,
    sourceUrl,
    basis: r.basis === "inferred" ? "inferred" : "stated",
    ...(r.timeQuote && r.reason === "time from the separate time quote" ? { timeQuote: r.timeQuote } : {}),
  });

  for (const key of NULLABLE_FIELDS) {
    const r = kept(key);
    if (!r || listing[key] !== null) continue;
    (patch.fill as Record<string, unknown>)[key] = r.value;
    patch.evidence[key] = evidenceFor(r);
    patch.filled.push(key);
  }

  for (const key of ELIGIBILITY_KEYS) {
    const r = kept(`eligibility.${key}`);
    if (!r || listing.eligibility[key] !== null) continue;
    (patch.eligibility as unknown as Record<string, unknown>)[key] = r.value;
    patch.evidence[`eligibility.${key}`] = evidenceFor(r);
    patch.filled.push(`eligibility.${key}`);
  }

  const deadline = kept("applicationDeadline");
  if (deadline && listing.applicationDeadline === null && typeof deadline.value === "string") {
    const local = deadline.value;
    if (localFull(local, "23:59:59") <= localFull(endDate, "23:59:59")) {
      const full = localFull(local, "23:59:59");
      patch.fill.applicationDeadline = localToIso(full.slice(0, 10), full.slice(11), listing.timezone);
      patch.fill.exactCutoffUnknown = !local.includes("T");
      patch.evidence.applicationDeadline = evidenceFor(deadline);
      patch.filled.push("applicationDeadline");
    } else {
      Object.assign(deadline, { status: "discarded", reason: "deadline is after the event ends" });
    }
  }

  const applyUrl = kept("applyUrl");
  if (applyUrl && listing.applyUrl === null) {
    patch.fill.applyUrl = applyUrl.value as string;
    patch.filled.push("applyUrl");
  }
  const description = kept("description");
  if (description && listing.description === NO_DESCRIPTION) {
    patch.fill.description = description.value as string;
    patch.filled.push("description");
  }
  const organizer = kept("organizer");
  if (organizer && listing.organizer === "Unknown") {
    patch.fill.organizer = organizer.value as string;
    patch.filled.push("organizer");
  }

  // A stated location replaces an AI estimate, but only if it gives the same timezone: the listing's times stay put.
  const location = kept("location");
  if (location && listing.locationEstimate && listing.format !== "online") {
    const value = location.value as LocationValue;
    const zone = deriveTimeZone(value).timezone;
    if (zone === listing.timezone) {
      patch.fill.location = value;
      patch.evidence.location = evidenceFor(location);
      patch.filled.push("location");
    } else {
      Object.assign(location, { status: "discarded", reason: `its timezone (${zone ?? "unknown"}) isn't the listing's (${listing.timezone})` });
    }
  }

  if (patch.filled.length === 0) return reject(`nothing ${listing.name} is missing is stated on this page`);
  const applied = applySupplement(listing, patch);
  if (!applied.opportunity) return reject(applied.reason);
  return { patch, opportunity: applied.opportunity, fields, rejectReason: null };
}

/** A details page for `listing`: one extraction call, then only the fields the listing is missing. */
export async function extractSupplement(text: string, sourceUrl: string, listing: Opportunity, options: ExtractOptions): Promise<SupplementResult> {
  const prepared = prepareText(text);
  const raw = await withBackoff(() => options.provider.extract({ text: prepared, sourceUrl, detailsFor: listing.name }), { budget: options.budget, sleep: options.sleep });
  return buildSupplement(raw, prepared, sourceUrl, options.fetchedAt, listing);
}

/**
 * Applies a patch to the listing as it is now (it may have changed since the
 * page was read): only fields that are still missing are filled. Validated as a
 * real listing; returns the reason on failure.
 */
export function applySupplement(listing: Opportunity, patch: SupplementPatch): { opportunity: Opportunity; applied: string[] } | { opportunity: null; reason: string } {
  const next: Opportunity = { ...listing, eligibility: { ...listing.eligibility }, evidence: { ...listing.evidence } };
  const applied: string[] = [];
  const isOpen = (field: string): boolean => {
    if (field.startsWith("eligibility.")) return listing.eligibility[field.slice("eligibility.".length) as keyof EligibilityRequirements] === null;
    if (field === "description") return listing.description === NO_DESCRIPTION;
    if (field === "organizer") return listing.organizer === "Unknown";
    if (field === "location") return Boolean(listing.locationEstimate);
    return (listing as unknown as Record<string, unknown>)[field] === null;
  };
  for (const field of patch.filled) {
    if (!isOpen(field)) continue;
    if (field.startsWith("eligibility.")) {
      const key = field.slice("eligibility.".length) as keyof EligibilityRequirements;
      (next.eligibility as unknown as Record<string, unknown>)[key] = patch.eligibility[key];
    } else if (field === "applicationDeadline") {
      next.applicationDeadline = patch.fill.applicationDeadline ?? null;
      next.exactCutoffUnknown = patch.fill.exactCutoffUnknown ?? false;
    } else if (field === "location") {
      next.location = patch.fill.location ?? null;
      delete next.locationEstimate;
      // The stated location gives the same zone, so an AI-estimated zone is now derived from it.
      if (next.timezoneConfirmation?.basis === "estimated by AI") delete next.timezoneConfirmation;
    } else {
      (next as unknown as Record<string, unknown>)[field] = (patch.fill as Record<string, unknown>)[field];
    }
    const ev = patch.evidence[field as EvidenceField];
    if (ev) next.evidence = { ...next.evidence, [field]: ev };
    applied.push(field);
  }
  if (applied.length === 0) return { opportunity: null, reason: "the listing already has every field this page fills" };
  next.sourceUrls = [...new Set([...allSourceUrls(listing), patch.sourceUrl])];
  try {
    parseOpportunities([next], `details page for ${listing.id}`, { real: true });
  } catch (err) {
    return { opportunity: null, reason: (err as Error).message };
  }
  return { opportunity: next, applied };
}
