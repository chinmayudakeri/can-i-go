import type { EventLocation, Opportunity, TimezoneConfirmation } from "@/lib/types";
import { isHttpUrl, parseOpportunities } from "@/lib/validate";
import { listingIdFromDate } from "./dedupe";
import { localToIso, waterlooDate } from "./time";

/**
 * The reviewer-confirmed timezone path. When every required fact verifies
 * except the timezone (the location doesn't say enough to derive it), the
 * record waits in pending as a draft with its verified LOCAL times. It
 * becomes a listing once the extraction model estimates a real IANA zone
 * (basis "estimated by AI", labelled as such everywhere), or, if it can't, when
 * a reviewer types one and says how they checked it.
 */

export const NEEDS_REVIEWER_TIMEZONE = "needs reviewer timezone";
export const CONFIRMED_BY_REVIEWER = "confirmed by reviewer";
export const ESTIMATED_BY_AI = "estimated by AI";
export { TIMEZONE_CONFIRMED_LABEL } from "@/lib/format";

/** Everything verified, except that times are local wall-clock strings ("YYYY-MM-DD" or "YYYY-MM-DDTHH:mm"). */
export type TimezoneDraft = Omit<Opportunity, "id" | "timezone" | "start" | "end" | "applicationDeadline" | "exactCutoffUnknown" | "timezoneConfirmation"> & {
  startLocal: string;
  endLocal: string;
  deadlineLocal: string | null;
};

export class ReviewInputError extends Error {}

/** "YYYY-MM-DD" → that day at `fallback`; "YYYY-MM-DDTHH:mm" → with seconds. Comparable as strings within one zone. */
export function localFull(local: string, fallback: string): string {
  return local.includes("T") ? `${local}:00`.slice(0, 19) : `${local}T${fallback}`;
}

export function draftId(draft: Pick<TimezoneDraft, "name" | "startLocal">): string {
  return listingIdFromDate(draft.name, draft.startLocal.slice(0, 10));
}

const IANA_ZONES = new Set(Intl.supportedValuesOf("timeZone"));
/** Region/City names only: rules out abbreviations like "EST" that Intl also accepts. */
const AREA_ZONE = /^(Africa|America|Antarctica|Asia|Atlantic|Australia|Europe|Indian|Pacific)\/[A-Za-z_]+(\/[A-Za-z_]+)?$/;

/**
 * The reviewer's zone must be a real IANA name (not "EST" or "Toronto"). The runtime's list keeps some
 * zones under older names (America/Indianapolis, Asia/Calcutta), so a current name that resolves to a
 * listed zone is accepted too (America/Indiana/Indianapolis, Asia/Kolkata).
 */
export function validateReviewerTimezone(input: unknown): string {
  const zone = typeof input === "string" ? input.trim() : "";
  if (!zone) throw new ReviewInputError("enter an IANA timezone, e.g. America/Toronto");
  if (!IANA_ZONES.has(zone) && !(AREA_ZONE.test(zone) && IANA_ZONES.has(resolvedZone(zone) ?? ""))) {
    throw new ReviewInputError(`"${zone}" is not an IANA timezone (e.g. America/Toronto, America/Vancouver)`);
  }
  return zone;
}

function resolvedZone(zone: string): string | null {
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone: zone }).resolvedOptions().timeZone;
  } catch {
    return null;
  }
}

/** A short note or URL saying how the zone was verified. URLs must be http(s). */
export function validateReviewerNote(input: unknown): string {
  const note = typeof input === "string" ? input.replace(/[\u0000-\u001F\u007F-\u009F]/g, "").trim() : "";
  if (note.length < 8) throw new ReviewInputError("add a short note or URL (at least 8 characters) saying how you verified the timezone");
  if (note.length > 500) throw new ReviewInputError("keep the note under 500 characters");
  if (/^[a-z][a-z0-9+.-]*:/i.test(note) && !/^https?:\/\//i.test(note)) throw new ReviewInputError("only http(s) links are allowed in the note");
  if (/^https?:\/\//i.test(note) && !isHttpUrl(note.split(/\s/)[0])) throw new ReviewInputError("that link isn't a valid URL");
  return note;
}

/**
 * Draft + zone → Opportunity. Date-only start/end cover the whole day; a
 * date-only deadline is end of day with exactCutoffUnknown, as for derived zones.
 */
export function finalizeDraft(draft: TimezoneDraft, timezone: string, confirmation?: TimezoneConfirmation): Opportunity {
  const toIso = (local: string, fallback: string) => {
    const full = localFull(local, fallback);
    return localToIso(full.slice(0, 10), full.slice(11), timezone);
  };
  const { startLocal, endLocal, deadlineLocal, ...rest } = draft;
  return {
    ...rest,
    id: draftId(draft),
    timezone,
    start: toIso(startLocal, "00:00:00"),
    end: toIso(endLocal, "23:59:59"),
    applicationDeadline: deadlineLocal ? toIso(deadlineLocal, "23:59:59") : null,
    exactCutoffUnknown: deadlineLocal ? !deadlineLocal.includes("T") : false,
    ...(confirmation ? { timezoneConfirmation: confirmation } : {}),
  };
}

/**
 * Validates a draft's structure (every field except the timezone) by
 * converting it with UTC purely as a probe. The probe result is discarded and
 * never stored; the real zone only ever comes from the reviewer.
 */
export function validateDraft(draft: TimezoneDraft, where: string): void {
  if (typeof draft?.startLocal !== "string" || typeof draft.endLocal !== "string") throw new ReviewInputError(`${where}: draft needs local start and end`);
  parseOpportunities([finalizeDraft(draft, "Etc/UTC")], where, { real: true });
}

/** Turns a flagged draft into a listing with the reviewer's zone and note. Throws ReviewInputError on bad input. */
export function confirmTimezone(draft: TimezoneDraft, input: { timezone: unknown; note: unknown; now?: Date }): Opportunity {
  const timezone = validateReviewerTimezone(input.timezone);
  const note = validateReviewerNote(input.note);
  const confirmedOn = waterlooDate((input.now ?? new Date()).toISOString());
  const opportunity = finalizeDraft(draft, timezone, { basis: CONFIRMED_BY_REVIEWER, note, confirmedOn });
  parseOpportunities([opportunity], "confirmed listing", { real: true });
  return opportunity;
}

export interface PlaceEstimate {
  timezone: string;
  /** null unless the model named at least a venue or a city. */
  location: EventLocation | null;
  note: string;
}

const cleanText = (v: unknown, max: number): string | null => {
  if (typeof v !== "string") return null;
  const s = v.replace(/[\u0000-\u001F\u007F-\u009F]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
  return s || null;
};

/**
 * The model's { location, timezone, reason } → a zone, an optional location and a
 * clean one-line note, or null when it gave no zone or one that isn't in the
 * runtime's IANA list.
 */
export function parsePlaceEstimate(raw: unknown): PlaceEstimate | null {
  const r = raw as { timezone?: unknown; reason?: unknown; location?: unknown } | null;
  let timezone: string;
  try {
    timezone = validateReviewerTimezone(r?.timezone);
  } catch {
    return null;
  }
  const l = (r?.location ?? null) as Record<string, unknown> | null;
  const loc = l && typeof l === "object" ? { venue: cleanText(l.venue, 120), city: cleanText(l.city, 80), region: cleanText(l.region, 80), country: cleanText(l.country, 80) } : null;
  const location = loc && (loc.venue || loc.city) ? loc : null;
  return { timezone, location, note: cleanText(r?.reason, 300) ?? "No reason given." };
}
