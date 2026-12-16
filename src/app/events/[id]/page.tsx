"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useMemo } from "react";
import { CostList } from "@/components/CostList";
import { DatasetLabel } from "@/components/DatasetLabel";
import { DeadlineText } from "@/components/DeadlineText";
import { downloadFile } from "@/components/download";
import { EligibilityBadge } from "@/components/EligibilityBadge";
import { EvidenceNote } from "@/components/EvidenceNote";
import { FeasibilityPanel } from "@/components/FeasibilityPanel";
import { PlaceText } from "@/components/PlaceText";
import { ShortlistButton } from "@/components/ShortlistButton";
import { ScheduleList } from "@/components/ScheduleList";
import { RelevanceReasons } from "@/components/RelevanceReasons";
import { StateMessage } from "@/components/StateMessage";
import { TimezoneSource } from "@/components/TimezoneSource";
import { useNow } from "@/hooks/useNow";
import { useOpportunities } from "@/hooks/useOpportunities";
import { useProfile } from "@/hooks/useProfile";
import { useStudentContext } from "@/hooks/useStudentContext";
import { exportShortlistIcs } from "@/lib/calendar/exportIcs";
import { googleCalendarUrl } from "@/lib/eventFeed";
import { eventHoursUnknown } from "@/lib/feasibility/attendance";
import { feasibilityFor } from "@/lib/feasibility/forOpportunity";
import { buildFeedItem } from "@/lib/feed";
import { COUNTRY_NOT_STATED, FORMAT_LABELS, formatDate, formatDateTime, sourceHost, staleDays, SUPPORT_LABELS, trustOf, TYPE_LABELS } from "@/lib/format";
import type { Opportunity, StudentProfile, SupportLevel } from "@/lib/types";

export default function EventDetailPage() {
  const { id } = useParams<{ id: string }>();
  const opps = useOpportunities();
  const { state: profileState } = useProfile();

  if (opps.status === "loading" || profileState.status === "loading") {
    return <StateMessage kind="loading" title="Loading event…" />;
  }
  if (opps.status === "error") {
    return (
      <StateMessage kind="error" title="Couldn't load this event">
        <p>{opps.error}</p>
        <button type="button" onClick={opps.retry}>
          Try again
        </button>
      </StateMessage>
    );
  }

  const opportunity = opps.opportunities.find((o) => o.id === decodeURIComponent(id));
  if (!opportunity) {
    return (
      <StateMessage kind="empty" title="Event not found">
        <p>It may have been removed from its source.</p>
        <Link href="/">Back to Discover</Link>
      </StateMessage>
    );
  }

  return (
    <EventDetail
      opportunity={opportunity}
      opportunities={opps.opportunities}
      profile={profileState.status === "ready" ? profileState.profile : null}
      profileError={profileState.status === "error" ? profileState.error : null}
    />
  );
}

function EventDetail({
  opportunity: o,
  opportunities,
  profile,
  profileError,
}: {
  opportunity: Opportunity;
  opportunities: Opportunity[];
  profile: StudentProfile | null;
  profileError: string | null;
}) {
  const now = useNow();
  const item = useMemo(() => buildFeedItem(o, profile, now), [o, profile, now]);
  const { state: student, shortlist } = useStudentContext(opportunities, profile);
  const feasibility = useMemo(() => (student.status === "ready" ? feasibilityFor(o, student.ctx, now) : null), [o, student, now]);
  // Hidden while the switch is off, and while it's still being read (so it doesn't flash).
  const showFeasibility = student.status === "ready";
  const { eligibility, deadline, costs, relevance } = item;
  const sources = [...new Set([o.sourceUrl, ...(o.sourceUrls ?? [])])];
  const hoursUnknown = eventHoursUnknown(o);
  // Only support the source mentions; unstated ones would just repeat "Not stated".
  const stated = (
    [
      ["Food", o.foodSupport, o.evidence.foodSupport],
      ["Travel", o.travelSupport, o.evidence.travelSupport],
      ["Lodging", o.lodgingSupport, o.evidence.lodgingSupport],
    ] as const
  ).filter(([, level]) => level !== null);

  return (
    <article className="detail">
      <p>
        <Link href="/">← Back to Discover</Link>
      </p>

      {trustOf(o).kind === "auto" && (
        <p className="notice notice-auto" role="note">
          <strong>Not reviewed.</strong> Added automatically from {sourceHost(o.sourceUrl)} and last checked on{" "}
          {formatDate(`${o.lastVerified}T12:00:00Z`, "UTC")}. Every detail shown was matched to a quote on that page, but a
          person hasn&apos;t reviewed it yet; check the <a href={o.officialUrl}>official page</a> before relying on it.
        </p>
      )}

      {staleDays(o, now) !== null && (
        <p className="notice" role="note">
          Last checked against its website {staleDays(o, now)} days ago, so details may have changed. Check the{" "}
          <a href={o.officialUrl} target="_blank" rel="noreferrer">
            official page
          </a>{" "}
          before relying on them.
        </p>
      )}

      <header className="detail-header">
        <div className="chips">
          <DatasetLabel opportunity={o} />
          <span className="chip">{TYPE_LABELS[o.type]}</span>
          <span className="chip">{FORMAT_LABELS[o.format]}</span>
          {o.beginnerFriendly === true && <span className="chip chip-accent">Beginner friendly</span>}
        </div>
        <h1>{o.name}</h1>
        {o.organizer !== "Unknown" && <p className="muted">{o.organizer}</p>}
        <p>{o.description}</p>
        <div className="link-row">
          <a href={o.officialUrl} target="_blank" rel="noreferrer">
            Official page
          </a>
          {o.applyUrl && deadline.kind === "passed" ? (
            // Still linked (late or waitlist applications), but not the main action any more.
            <a href={o.applyUrl} target="_blank" rel="noreferrer">
              Application page (deadline passed)
            </a>
          ) : o.applyUrl ? (
            <a href={o.applyUrl} target="_blank" rel="noreferrer" className="button">
              Apply
            </a>
          ) : (
            <span className="muted">No application link published</span>
          )}
          <ShortlistButton
            name={o.name}
            saved={shortlist.isSaved(o.id)}
            onToggle={() => (shortlist.isSaved(o.id) ? shortlist.remove(o.id) : shortlist.add(o.id))}
          />
          <button
            type="button"
            className="secondary"
            aria-label={`Download ${o.name} as a calendar file (.ics)`}
            onClick={() => downloadFile(`${o.id}.ics`, exportShortlistIcs([o], new Date(), o.name), "text/calendar")}
          >
            Download .ics
          </button>
          <a href={googleCalendarUrl(o)} target="_blank" rel="noreferrer">
            Add to Google Calendar
          </a>
        </div>
      </header>

      <section className="panel">
        <h2>When and where</h2>
        <dl className="facts">
          <dt>Starts</dt>
          <dd>
            {hoursUnknown ? `${formatDate(o.start, o.timezone)} (time not stated)` : formatDateTime(o.start, o.timezone)}
            {o.evidence.start && <EvidenceNote evidence={o.evidence.start} />}
          </dd>
          <dt>Ends</dt>
          <dd>
            {hoursUnknown ? `${formatDate(o.end, o.timezone)} (time not stated)` : formatDateTime(o.end, o.timezone)}
            {/* One quote often gives both dates ("February 13–14, 2027"): show it once. */}
            {o.evidence.end && (o.evidence.end.quote !== o.evidence.start?.quote || o.evidence.end.timeQuote !== o.evidence.start?.timeQuote) && (
              <EvidenceNote evidence={o.evidence.end} />
            )}
          </dd>
          <dt>Timezone</dt>
          <dd>
            <TimezoneSource opportunity={o} />
          </dd>
          <dt>Location</dt>
          <dd>
            {o.location && o.format !== "online" && !o.locationEstimate ? (
              <>
                {[o.location.venue, o.location.city, o.location.region, o.location.country ?? COUNTRY_NOT_STATED].filter(Boolean).join(", ")}
                {o.format === "hybrid" && " (or join online)"}
              </>
            ) : (
              <PlaceText opportunity={o} />
            )}
            {o.evidence.location && <EvidenceNote evidence={o.evidence.location} />}
          </dd>
          <dt>Team size</dt>
          <dd>
            {o.teamSize ? (o.teamSize.min === o.teamSize.max ? o.teamSize.min : `${o.teamSize.min}–${o.teamSize.max}`) : "Not stated"}
          </dd>
          {showFeasibility && (
            <>
              <dt>Calendar</dt>
              <dd>{feasibility ? feasibility.view.label : "Checking…"} (see below)</dd>
            </>
          )}
        </dl>
      </section>

      <ScheduleList opportunity={o} />

      {showFeasibility && (
        <FeasibilityPanel
          feasibility={feasibility}
          coverage={student.status === "ready" ? student.ctx.coverage : []}
          calendarError={student.status === "ready" ? student.calendarError : null}
        />
      )}

      <section className="panel">
        <h2>Application deadline</h2>
        <DeadlineText deadline={deadline} opportunity={o} now={now} />
        {o.evidence.applicationDeadline && <EvidenceNote evidence={o.evidence.applicationDeadline} />}
      </section>

      <section className="panel">
        <div className="panel-head">
          <h2>Eligibility</h2>
          <EligibilityBadge status={eligibility.status} />
        </div>
        {profileError && <p className="notice notice-warn">Couldn&apos;t read your profile: {profileError}</p>}
        {!profile && !profileError && (
          <p className="notice">
            <Link href="/profile">Add your profile</Link> to check these against your details.
          </p>
        )}
        <table className="checks">
          <thead>
            <tr>
              <th scope="col">Requirement</th>
              <th scope="col">What the source says</th>
              <th scope="col">Result</th>
            </tr>
          </thead>
          <tbody>
            {eligibility.checks.map((c, i) => (
              <tr key={`${c.field}-${i}`}>
                <th scope="row">{c.label}</th>
                <td>
                  {c.requirement}
                  {c.evidence && <EvidenceNote evidence={c.evidence} />}
                </td>
                <td>
                  <EligibilityBadge status={c.status} small />
                  <p className="small">{c.explanation}</p>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section className="panel">
        <h2>Cost and support</h2>
        <CostList costs={{ ...costs, lines: costs.lines.filter((l) => l.key === "registration") }} opportunity={o} showEvidence hideTotal />
        {stated.length > 0 ? (
          <dl className="facts">
            {stated.map(([label, level, evidence]) => (
              <Support key={label} label={label} level={level} evidence={evidence} />
            ))}
          </dl>
        ) : (
          <p className="muted">The source doesn't mention food, travel or lodging support.</p>
        )}
      </section>

      <section className="panel">
        <h2>Fit</h2>
        <RelevanceReasons relevance={relevance} />
        {o.tags.length > 0 && (
          <p className="chips">
            {o.tags.map((t) => (
              <span key={t} className="chip">
                {t}
              </span>
            ))}
          </p>
        )}
      </section>

      <footer className="source-footer">
        {trustOf(o).kind === "demo" && <p className="demo-note">DEMO: this event is fictional.</p>}
        {trustOf(o).kind === "auto" && <p className="demo-note">Auto-added: not reviewed by a person.</p>}
        {sources.length > 1 ? (
          <>
            <p>Sources:</p>
            <ul>
              {sources.map((url) => (
                <li key={url}>
                  <a href={url} target="_blank" rel="noreferrer">
                    {url}
                  </a>
                </li>
              ))}
            </ul>
          </>
        ) : (
          <p>
            Source:{" "}
            <a href={o.sourceUrl} target="_blank" rel="noreferrer">
              {o.sourceUrl}
            </a>
          </p>
        )}
        <p>
          {trustOf(o).kind === "auto" ? "Last checked" : "Last verified"}: {formatDate(`${o.lastVerified}T12:00:00Z`, "UTC")}
        </p>
      </footer>
    </article>
  );
}

function Support({
  label,
  level,
  evidence,
}: {
  label: string;
  level: SupportLevel | null;
  evidence: Opportunity["evidence"][keyof Opportunity["evidence"]];
}) {
  return (
    <>
      <dt>{label}</dt>
      <dd>
        {level ? SUPPORT_LABELS[level] : <span className="unknown">Not stated</span>}
        {evidence && <EvidenceNote evidence={evidence} />}
      </dd>
    </>
  );
}
