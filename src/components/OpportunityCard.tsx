import Link from "next/link";
import type { FeedItem } from "@/lib/feed";
import { FORMAT_LABELS, TYPE_LABELS, formatEventDates } from "@/lib/format";
import { DatasetLabel } from "./DatasetLabel";
import { DeadlineText } from "./DeadlineText";
import { EligibilityBadge } from "./EligibilityBadge";
import { FeasibilitySummary } from "./FeasibilitySummary";
import { FeeLine } from "./FeeLine";
import { PlaceText } from "./PlaceText";
import { RelevanceReasons } from "./RelevanceReasons";
import { ShortlistButton } from "./ShortlistButton";
import type { OpportunityFeasibility } from "@/lib/feasibility/forOpportunity";

export function OpportunityCard({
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
  /** Without a profile, "Needs confirmation" would be on every card; the page asks for a profile instead. */
  hasProfile?: boolean;
}) {
  const { opportunity: o, eligibility, deadline, costs, relevance } = item;
  const href = `/events/${encodeURIComponent(o.id)}`;
  // On cards, only name the rules that rule you out; what needs confirmation is listed on the event page.
  const flagged = eligibility.status === "does-not-match" ? eligibility.checks.filter((c) => c.status === "does-not-match") : [];

  return (
    <article className={`card${deadline.kind === "passed" ? " card-passed" : ""}`}>
      <header className="card-header">
        <div className="chips">
          <DatasetLabel opportunity={o} />
          <span className="chip">{TYPE_LABELS[o.type]}</span>
          <span className="chip">{FORMAT_LABELS[o.format]}</span>
          {o.beginnerFriendly && <span className="chip chip-accent">Beginner friendly</span>}
        </div>
        <h2>
          <Link href={href}>{o.name}</Link>
        </h2>
        {o.organizer !== "Unknown" && <p className="muted">{o.organizer}</p>}
        <p className="when-where">
          {formatEventDates(o)} · <PlaceText opportunity={o} />
        </p>
      </header>

      {(hasProfile || eligibility.status !== "needs-confirmation") && (
        <section className="card-row" aria-label="Eligibility">
          <EligibilityBadge status={eligibility.status} />
          {flagged.length > 0 && <span className="muted small">{flagged.map((c) => c.label).join(", ")}</span>}
        </section>
      )}

      <div className="card-facts">
        <DeadlineText deadline={deadline} opportunity={o} now={now} />
        <FeeLine costs={costs} />
      </div>

      {/* Attendance comes before relevance so a conflict is never buried under reasons to go. */}
      {feasibility !== "off" && <FeasibilitySummary feasibility={feasibility} detailHref={href} />}

      <RelevanceReasons relevance={relevance} compact />

      <footer className="card-footer">
        <ShortlistButton name={o.name} saved={saved} onToggle={onToggleSave} />
        <Link href={href} className="details-link">
          Details →
        </Link>
      </footer>
    </article>
  );
}
