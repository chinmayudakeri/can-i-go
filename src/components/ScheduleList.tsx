import { EvidenceNote } from "@/components/EvidenceNote";
import { scheduleRows } from "@/lib/schedule";
import type { Opportunity } from "@/lib/types";

/** The published session schedule, in the event's timezone. Event information, so it's shown whatever the calendar switch says. */
export function ScheduleList({ opportunity: o }: { opportunity: Opportunity }) {
  const rows = scheduleRows(o);
  if (rows.length === 0) return null;
  return (
    <section className="panel" aria-labelledby="schedule-heading">
      <h2 id="schedule-heading">Schedule</h2>
      <p className="muted small">Times are in the event&apos;s timezone ({o.timezone}).</p>
      <ul className="schedule">
        {rows.map((r, i) => (
          <li key={i}>
            <span className="schedule-when">
              <strong>{r.day}</strong> · {r.time}
            </span>
            <span className="schedule-label">
              {r.label}
              {r.tag && <span className="chip">{r.tag}</span>}
            </span>
            {r.evidence && <EvidenceNote evidence={r.evidence} />}
          </li>
        ))}
      </ul>
    </section>
  );
}
