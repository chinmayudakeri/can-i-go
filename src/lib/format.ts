import { daysUntil, type DeadlineStatus } from "./deadline";
import type { EventFormat, Opportunity, OpportunityType, SupportLevel, Transport } from "./types";

export const TYPE_LABELS: Record<OpportunityType, string> = {
  hackathon: "Hackathon",
  conference: "Conference",
  workshop: "Workshop",
  competition: "Competition",
  "career-fair": "Career fair",
  meetup: "Meetup",
};

export const FORMAT_LABELS: Record<EventFormat, string> = {
  "in-person": "In person",
  online: "Online",
  hybrid: "Hybrid",
};

export const SUPPORT_LABELS: Record<SupportLevel, string> = {
  full: "Provided",
  partial: "Partly provided",
  none: "Not provided",
};

export const TRANSPORT_LABELS: Record<Transport, string> = {
  "walk-bike": "Walk / bike",
  transit: "Local transit",
  car: "Car",
  "train-bus": "Intercity train / bus",
  plane: "Plane",
};

/** Topics offered on the profile page. Event tags use the same vocabulary. */
export const TOPICS = [
  "AI",
  "Careers",
  "Climate",
  "Data science",
  "Design",
  "Fintech",
  "Game dev",
  "Hardware",
  "Health tech",
  "Robotics",
  "Security",
  "Web",
];

/** Date and time in the event's own timezone, with the zone shown. */
export function formatDateTime(iso: string, timeZone: string): string {
  return new Intl.DateTimeFormat("en-US", {
    timeZone,
    weekday: "short",
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  }).format(new Date(iso));
}

export function formatDate(iso: string, timeZone?: string): string {
  return new Intl.DateTimeFormat("en-US", { timeZone, month: "short", day: "numeric", year: "numeric" }).format(
    new Date(iso),
  );
}

/** "devfest.example.org" from a URL, without "www.". */
export function sourceHost(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

export function formatEventDates(opp: Opportunity): string {
  const opts: Intl.DateTimeFormatOptions = { timeZone: opp.timezone, month: "short", day: "numeric", year: "numeric" };
  const fmt = new Intl.DateTimeFormat("en-US", opts);
  return fmt.formatRange(new Date(opp.start), new Date(opp.end));
}

export interface Trust {
  kind: "reviewed" | "auto" | "demo";
  label: string;
  /** True only for listings a person approved in `npm run review`. */
  reviewed: boolean;
}

/**
 * How much to trust a listing. Only "real" (approved in `npm run review`) is
 * reviewed; "auto" (published by `discover --auto-publish`) never is; anything
 * else is a fictional DEMO event.
 */
export function trustOf(o: Pick<Opportunity, "dataset">): Trust {
  if (o.dataset === "real") return { kind: "reviewed", label: "Reviewed", reviewed: true };
  if (o.dataset === "auto") return { kind: "auto", label: "Auto-added · not reviewed", reviewed: false };
  return { kind: "demo", label: "DEMO", reviewed: false };
}

export const STALE_AFTER_DAYS = 14;

/**
 * Whole days since a real or auto-added listing was last checked against its source, when that's more
 * than STALE_AFTER_DAYS; otherwise null. Demo events are never stale.
 */
export function staleDays(o: Pick<Opportunity, "dataset" | "lastVerified">, now: Date): number | null {
  if (trustOf(o).kind === "demo") return null;
  const days = Math.floor((now.getTime() - Date.parse(`${o.lastVerified}T12:00:00Z`)) / 86_400_000);
  return days > STALE_AFTER_DAYS ? days : null;
}

export const COUNTRY_NOT_STATED = "Country not stated";
export const TIMEZONE_CONFIRMED_LABEL = "Timezone confirmed by reviewer";
export const TIMEZONE_ESTIMATED_LABEL = "Timezone estimated by AI";

/** How a real or auto-added listing's timezone was decided, for the detail page. Demo events have none. */
export function describeTimezoneSource(opp: Opportunity): { label: string; detail: string | null } | null {
  if (trustOf(opp).kind === "demo") return null;
  const c = opp.timezoneConfirmation;
  if (c?.basis === "estimated by AI") return { label: TIMEZONE_ESTIMATED_LABEL, detail: null };
  if (c) return { label: TIMEZONE_CONFIRMED_LABEL, detail: `on ${formatDate(`${c.confirmedOn}T12:00:00Z`, "UTC")}: ${c.note}` };
  return { label: "Derived from the stated location", detail: null };
}

export const LOCATION_NOT_STATED = "Location not stated";
export const LOCATION_ESTIMATED_LABEL = "Estimated by AI";

/** True when an in-person or hybrid event's source doesn't say where it is. */
export function locationUnknown(opp: Opportunity): boolean {
  return opp.format !== "online" && !opp.location;
}

/** Short place for cards and lists. Never adds a country; the event page says "Country not stated" when it's missing. */
export function formatPlace(opp: Opportunity): string {
  if (opp.format === "online") return "Online";
  if (!opp.location) return opp.format === "hybrid" ? `${LOCATION_NOT_STATED} (or online)` : LOCATION_NOT_STATED;
  const { venue, city, region } = opp.location;
  const place = [city ?? venue, region].filter(Boolean).join(", ");
  return opp.format === "hybrid" ? `${place} or online` : place;
}

export function describeDeadline(d: DeadlineStatus, opp: Opportunity, now: Date): { text: string; tone: "ok" | "warn" | "bad" | "muted" } {
  const when = (date: Date) => formatDateTime(date.toISOString(), opp.timezone);
  switch (d.kind) {
    case "unknown":
      return { text: "Deadline not published", tone: "muted" };
    case "passed":
      return { text: `Deadline passed (${formatDate(d.deadline.toISOString(), opp.timezone)})`, tone: "bad" };
    case "uncertain":
      return {
        text: `Closes ${formatDate(d.deadline.toISOString(), opp.timezone)}. Exact time unknown, so it may already be closed`,
        tone: "warn",
      };
    case "open": {
      const days = daysUntil(d.deadline, now);
      const left = days === 0 ? "less than a day left" : days === 1 ? "1 day left" : `${days} days left`;
      const date = d.cutoffUnknown ? `${formatDate(d.deadline.toISOString(), opp.timezone)} (exact time unknown)` : when(d.deadline);
      return { text: `Apply by ${date} · ${left}`, tone: days <= 3 ? "warn" : "ok" };
    }
  }
}

const MONTHS_SHORT = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];

/** Month ("JAN") and day ("16") of the event's start, in its own timezone, for the date tile on a row. */
export function startTile(opp: Pick<Opportunity, "start" | "timezone">): { month: string; day: string } {
  const [, m, d] = new Intl.DateTimeFormat("en-CA", { timeZone: opp.timezone, year: "numeric", month: "2-digit", day: "2-digit" })
    .format(new Date(opp.start))
    .split("-");
  return { month: MONTHS_SHORT[Number(m) - 1], day: String(Number(d)) };
}

/** "Jan 16–17"; the year only when the dates cross a year ("Dec 14, 2026 – Jan 17, 2027"). Rows sit under a month and year heading. */
export function formatEventDatesCompact(opp: Opportunity): string {
  const year = (iso: string) => new Intl.DateTimeFormat("en-US", { timeZone: opp.timezone, year: "numeric" }).format(new Date(iso));
  const crossesYear = year(opp.start) !== year(opp.end);
  const fmt = new Intl.DateTimeFormat("en-US", { timeZone: opp.timezone, month: "short", day: "numeric", ...(crossesYear ? { year: "numeric" as const } : {}) });
  return fmt.formatRange(new Date(opp.start), new Date(opp.end)).replace(/\s*–\s*/, "–");
}

/** The apply-by cell on a row: short, with the same tones as describeDeadline. */
export function describeDeadlineShort(d: DeadlineStatus, now: Date): { text: string; tone: "ok" | "warn" | "bad" | "muted" } {
  switch (d.kind) {
    case "unknown":
      return { text: "Not published", tone: "muted" };
    case "passed":
      return { text: "Closed", tone: "muted" };
    case "uncertain":
      return { text: "Closes today", tone: "warn" };
    case "open": {
      const days = daysUntil(d.deadline, now);
      return { text: days === 0 ? "<1d left" : `${days}d left`, tone: days <= 7 ? "warn" : "ok" };
    }
  }
}
