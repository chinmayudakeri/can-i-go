import { localDateOfMs } from "./zonedTime";
import type { AttendanceSession, Evidence, Opportunity } from "./types";

export interface ScheduleRow {
  /** "Sat, Nov 14", the day the session starts in the event's timezone. */
  day: string;
  /** "9:00 AM – 10:00 AM EST". A session that ends on a later local day names that day too. */
  time: string;
  label: string;
  /** "Required" (mandatory true), "Optional" (false), nothing when the source doesn't say. */
  tag: "Required" | "Optional" | null;
  /** The listing's quote for this session (real listings), shaped like other evidence. */
  evidence: Evidence | null;
}

export const SESSION_LABEL_FALLBACK = "Session";

const fmt = (timeZone: string, opts: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-US", { timeZone, ...opts });

/** The event's published schedule, in the event's own timezone, in time order. Empty without attendanceSessions. */
export function scheduleRows(o: Pick<Opportunity, "attendanceSessions" | "timezone" | "evidence">): ScheduleRow[] {
  const tz = o.timezone;
  const dayOf = fmt(tz, { weekday: "short", month: "short", day: "numeric" });
  const clock = fmt(tz, { hour: "numeric", minute: "2-digit" });
  const zone = fmt(tz, { hour: "numeric", timeZoneName: "short" });
  const quotes = o.evidence.attendanceSessions;
  const zoneName = (ms: number) => zone.formatToParts(new Date(ms)).find((p) => p.type === "timeZoneName")?.value ?? tz;

  return (o.attendanceSessions ?? [])
    // Evidence is stored in the listing's own order, so pair it before sorting.
    .map((s: AttendanceSession, i) => ({ s, q: quotes?.sessionQuotes?.[i] }))
    .sort((a, b) => Date.parse(a.s.start) - Date.parse(b.s.start))
    .map(({ s, q }) => {
      const [start, end] = [Date.parse(s.start), Date.parse(s.end)];
      const endText = localDateOfMs(start, tz) === localDateOfMs(end, tz) ? clock.format(end) : `${dayOf.format(end)}, ${clock.format(end)}`;
      return {
        day: dayOf.format(start),
        time: `${clock.format(start)} – ${endText} ${zoneName(end)}`,
        label: s.label ?? SESSION_LABEL_FALLBACK,
        tag: s.mandatory === true ? "Required" : s.mandatory === false ? "Optional" : null,
        evidence: quotes && q ? { quote: q.quote, timeQuote: q.timeQuote, sourceUrl: quotes.sourceUrl } : null,
      };
    });
}
