import { trustOf } from "./format";
import { CRLF, basicDate, escapeText, fold, utc } from "./icsText";
import type { Opportunity } from "./types";

/**
 * The public event feed (/events.ics): every reviewed listing that hasn't ended, with its application
 * deadline while it's still open, for subscribing in a calendar app. Built only from public listing
 * data: it never sees anyone's calendar, profile or shortlist, and imports nothing from the browser-only
 * calendar and feasibility code. Demo and not-yet-reviewed events are left out.
 */

export const FEED_PATH = "/events.ics";

/** Local wall-clock parts of an instant in a zone. */
function localParts(iso: string, timeZone: string): { date: string; time: string } {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(iso));
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "00";
  return { date: `${get("year")}-${get("month")}-${get("day")}`, time: `${get("hour")}:${get("minute")}:${get("second")}` };
}

const dayAfter = (date: string) => new Date(Date.parse(`${date}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

function place(o: Opportunity): string | null {
  if (o.format === "online") return "Online";
  if (!o.location) return null;
  const text = [o.location.venue, o.location.city, o.location.region, o.location.country].filter(Boolean).join(", ");
  if (o.locationEstimate) return `${text} (estimated, check the official page)`;
  return o.format === "hybrid" ? `${text} (or online)` : text;
}

export function buildEventFeed(opportunities: Opportunity[], now: Date): string {
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Can I Go//Event feed//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    "X-WR-CALNAME:Can I Go? student events",
    "REFRESH-INTERVAL;VALUE=DURATION:P1D",
    "X-PUBLISHED-TTL:P1D",
  ];
  const stamp = utc(now.getTime());
  const listed = opportunities
    .filter((o) => trustOf(o).kind === "reviewed" && Date.parse(o.end) >= now.getTime())
    .sort((a, b) => Date.parse(a.start) - Date.parse(b.start) || a.id.localeCompare(b.id));

  for (const o of listed) {
    const description = [
      `Official page: ${o.officialUrl}`,
      o.applyUrl ? `Apply: ${o.applyUrl}` : null,
      `Source: ${o.sourceUrl} (last verified ${o.lastVerified})`,
      "From Can I Go?: facts quoted from the event's own website. Check the official page before you apply or travel.",
    ]
      .filter(Boolean)
      .join("\n");
    // Every entry is free time (TRANSPARENT): following the feed isn't a commitment to go.
    const event = (uid: string, summary: string, start: string, end: string, location: string | null) =>
      lines.push(
        "BEGIN:VEVENT",
        `UID:${o.id}-${uid}@can-i-go-feed`,
        `DTSTAMP:${stamp}`,
        start,
        end,
        `SUMMARY:${escapeText(summary)}`,
        `DESCRIPTION:${escapeText(description)}`,
        ...(location ? [`LOCATION:${escapeText(location)}`] : []),
        `URL:${o.officialUrl}`,
        "TRANSP:TRANSPARENT",
        "END:VEVENT",
      );

    const start = localParts(o.start, o.timezone);
    const end = localParts(o.end, o.timezone);
    if (start.time === "00:00:00" && end.time === "23:59:59") {
      // Hours not published: whole days, so no invented times.
      event("attend", `${o.name} (hours not published)`, `DTSTART;VALUE=DATE:${basicDate(start.date)}`, `DTEND;VALUE=DATE:${basicDate(dayAfter(end.date))}`, place(o));
    } else {
      event("attend", o.name, `DTSTART:${utc(Date.parse(o.start))}`, `DTEND:${utc(Date.parse(o.end))}`, place(o));
    }

    if (o.applicationDeadline && Date.parse(o.applicationDeadline) >= now.getTime()) {
      const due = Date.parse(o.applicationDeadline);
      if (o.exactCutoffUnknown) {
        const date = localParts(o.applicationDeadline, o.timezone).date;
        event("deadline", `Apply by: ${o.name} (exact time not published)`, `DTSTART;VALUE=DATE:${basicDate(date)}`, `DTEND;VALUE=DATE:${basicDate(dayAfter(date))}`, null);
      } else {
        event("deadline", `Application deadline: ${o.name}`, `DTSTART:${utc(due)}`, `DTEND:${utc(due)}`, null);
      }
    }
  }
  lines.push("END:VCALENDAR");
  return lines.map(fold).join(CRLF) + CRLF;
}

/**
 * A link that opens Google Calendar's "new event" form filled in with this event. Nothing is sent until
 * the person clicks it. Hours that weren't published become whole days, as in the feed.
 */
export function googleCalendarUrl(o: Opportunity): string {
  const start = localParts(o.start, o.timezone);
  const end = localParts(o.end, o.timezone);
  const allDay = start.time === "00:00:00" && end.time === "23:59:59";
  const dates = allDay ? `${basicDate(start.date)}/${basicDate(dayAfter(end.date))}` : `${utc(Date.parse(o.start))}/${utc(Date.parse(o.end))}`;
  const demo = trustOf(o).kind === "demo";
  const params = new URLSearchParams({
    action: "TEMPLATE",
    text: `${demo ? "[DEMO] " : ""}${o.name}`,
    dates,
    details: `${demo ? "DEMO: this event is fictional.\n" : ""}Official page: ${o.officialUrl}\nFrom Can I Go?: check the official page before you apply or travel.`,
    ...(place(o) ? { location: place(o)! } : {}),
  });
  return `https://calendar.google.com/calendar/render?${params}`;
}
