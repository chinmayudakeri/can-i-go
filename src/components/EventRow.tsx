import Link from "next/link";
import { registrationFeeShort } from "@/lib/costs";
import type { FeedItem } from "@/lib/feed";
import type { OpportunityFeasibility } from "@/lib/feasibility/forOpportunity";
import { describeDeadlineShort, formatEventDatesCompact, sourceHost, startTile, trustOf } from "@/lib/format";
import { EligibilityBadge } from "./EligibilityBadge";
import { FeasibilitySummary } from "./FeasibilitySummary";
import { PlaceText } from "./PlaceText";
import { RelevanceReasons } from "./RelevanceReasons";
import { ShortlistButton } from "./ShortlistButton";

const DAY_MS = 86_400_000;
/** The date tile gets the accent border when the event starts within this many days. */
const TILE_SOON_DAYS = 14;

/**
 * One event as a compact row: date tile, name, source, dates, place, apply-by, fee and a shortlist star.
 * A second line carries eligibility, the attendance status (before relevance, never folded into a count)
 * and at most two reasons for or against. Phones show the tile and name with the facts underneath.
 */
export function EventRow({
  item,
  now,
  feasibility,
  saved,
  onToggleSave,
  hasProfile = true,
}: {
  item: FeedItem;
  now: Date;
  /** null while the browser's calendar data is loading; "off" when "Use my calendar" is off (nothing is shown). */
  feasibility: OpportunityFeasibility | null | "off";
  saved: boolean;
  onToggleSave: () => string | null;
  /** Without a profile, "Needs confirmation" would be on every row; the page asks for a profile instead. */
  hasProfile?: boolean;
}) {
  const { opportunity: o, eligibility, deadline, costs, relevance } = item;
  const href = `/events/${encodeURIComponent(o.id)}`;
  const trust = trustOf(o);
  const tile = startTile(o);
  const startsIn = new Date(o.start).getTime() - now.getTime();
  const tileSoon = startsIn >= 0 && startsIn <= TILE_SOON_DAYS * DAY_MS;
  const apply = describeDeadlineShort(deadline, now);
  const fee = registrationFeeShort(costs);
  const closed = deadline.kind === "passed" || item.ended;
  // Only the rules that rule you out are named here; what needs confirmation is on the event page.
  const flagged = eligibility.status === "does-not-match" ? eligibility.checks.filter((c) => c.status === "does-not-match") : [];
  const showEligibility = hasProfile || eligibility.status !== "needs-confirmation";
  const hasReasons = relevance.reasons.some((r) => r.tone !== "neutral");
  const hasNotes = showEligibility || feasibility !== "off" || hasReasons;

  return (
    <li className={`ev-row${closed ? " ev-row-closed" : ""}`}>
      <span className={`ev-tile${tileSoon ? " ev-tile-soon" : ""}`} aria-hidden="true">
        <small>{tile.month}</small>
        <b>{tile.day}</b>
      </span>

      <div className="ev-main">
        <Link href={href} className="ev-name">
          {o.name}
        </Link>
        <p className="ev-sub">
          {trust.kind === "demo" && (
            <span className="chip chip-demo" title="Fictional demo event">
              DEMO
            </span>
          )}
          {trust.kind === "auto" && (
            <span className="chip chip-auto" title="Added automatically. A person hasn't reviewed it yet.">
              {trust.label}
            </span>
          )}
          {o.organizer !== "Unknown" && <span>{o.organizer}</span>}
          {trust.kind !== "demo" && (
            <span className="ev-source">
              {trust.kind === "reviewed" && <span aria-hidden="true">✓ </span>}
              <span className="visually-hidden">Source: </span>
              {sourceHost(o.sourceUrl)}
            </span>
          )}
          {o.beginnerFriendly === true && <span className="tag">Beginner friendly</span>}
        </p>
      </div>

      <div className="ev-meta">
        <span className="ev-dates">{formatEventDatesCompact(o)}</span>
        <span className="ev-place">
          <PlaceText opportunity={o} />
        </span>
        <span className={`ev-apply ev-apply-${apply.tone}`}>
          <span className="visually-hidden">Apply by: </span>
          {apply.text}
        </span>
        <span className={`ev-fee ev-fee-${fee.kind}`}>
          <span className="visually-hidden">Fee: </span>
          {fee.text}
        </span>
      </div>

      <div className="ev-star">
        <ShortlistButton name={o.name} saved={saved} onToggle={onToggleSave} iconOnly />
      </div>

      {hasNotes && (
        <div className="ev-notes">
          {showEligibility && (
            <p className="ev-elig">
              <EligibilityBadge status={eligibility.status} small />
              {flagged.length > 0 && <span className="muted small">{flagged.map((c) => c.label).join(", ")}</span>}
            </p>
          )}
          {/* Attendance comes before relevance so a conflict is never buried under reasons to go. */}
          {feasibility !== "off" && <FeasibilitySummary feasibility={feasibility} detailHref={href} />}
          <RelevanceReasons relevance={relevance} compact />
        </div>
      )}
    </li>
  );
}
