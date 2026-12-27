"use client";

import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { DiscoverHero } from "@/components/DiscoverHero";
import { EventRow } from "@/components/EventRow";
import { StateMessage } from "@/components/StateMessage";
import { useNow } from "@/hooks/useNow";
import { useOpportunities } from "@/hooks/useOpportunities";
import { useProfile } from "@/hooks/useProfile";
import { useStudentContext, type StudentContextState } from "@/hooks/useStudentContext";
import { FEED_PATH } from "@/lib/eventFeed";
import { feasibilityForAll } from "@/lib/feasibility/forOpportunity";
import { ELIGIBILITY_LABELS } from "@/lib/eligibility";
import { DEFAULT_FILTERS, closingSoon, getFeed, getFilterOptions, groupByStartMonth, type FeedFilters, type FeedItem, type SortKey } from "@/lib/feed";
import { parseFeedParams, toFeedParams } from "@/lib/feedParams";
import { TYPE_LABELS, trustOf } from "@/lib/format";
import type { Opportunity } from "@/lib/types";

export default function DiscoverPage() {
  return (
    <Suspense fallback={<StateMessage kind="loading" title="Loading events…" />}>
      <Discover />
    </Suspense>
  );
}

function Discover() {
  const opps = useOpportunities();
  const { state: profileState } = useProfile();

  if (opps.status === "loading" || profileState.status === "loading") {
    return (
      <>
        <h1 className="visually-hidden">Discover events</h1>
        <StateMessage kind="loading" title="Loading events…" />
      </>
    );
  }
  if (opps.status === "error") {
    return (
      <>
        <h1 className="visually-hidden">Discover events</h1>
        <StateMessage kind="error" title="Couldn't load events">
          <p>{opps.error}</p>
          <button type="button" onClick={opps.retry}>
            Try again
          </button>
        </StateMessage>
      </>
    );
  }
  if (opps.opportunities.length === 0) {
    return (
      <>
        <h1 className="visually-hidden">Discover events</h1>
        <StateMessage kind="empty" title="No events available yet">
          <p>No source returned any events. Check back later.</p>
        </StateMessage>
      </>
    );
  }
  return <Feed opportunities={opps.opportunities} profileState={profileState} />;
}

function ProfileHint({ state }: { state: ReturnType<typeof useProfile>["state"] }) {
  if (state.status === "error") {
    return (
      <p className="notice notice-warn" role="alert">
        Couldn&apos;t read your saved profile ({state.error}). Eligibility can&apos;t be checked.
      </p>
    );
  }
  if (state.status === "ready" && !state.profile) {
    return (
      <p className="notice">
        <Link href="/profile">Add your profile</Link> to check eligibility and see why events fit you.
      </p>
    );
  }
  return null;
}

/** Local text state, pushed to the URL after a short pause so typing never lags. */
function SearchBox({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const [text, setText] = useState(value);
  const lastSent = useRef(value);
  const onChangeRef = useRef(onChange);
  useEffect(() => {
    onChangeRef.current = onChange;
  });

  useEffect(() => {
    // Only adopt URL changes we didn't make ourselves (e.g. "Reset filters").
    if (value !== lastSent.current) {
      lastSent.current = value;
      setText(value);
    }
  }, [value]);

  useEffect(() => {
    if (text === lastSent.current) return;
    const id = setTimeout(() => {
      lastSent.current = text;
      onChangeRef.current(text);
    }, 250);
    return () => clearTimeout(id);
  }, [text]);

  return (
    <label className="bar-search">
      <span className="visually-hidden">Search events</span>
      <input
        type="search"
        value={text}
        placeholder="Search name, organizer, topic, city…"
        onChange={(e) => setText(e.target.value)}
      />
    </label>
  );
}

function Feed({ opportunities, profileState }: { opportunities: Opportunity[]; profileState: ReturnType<typeof useProfile>["state"] }) {
  const profile = profileState.status === "ready" ? profileState.profile : null;
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const now = useNow();

  const { filters, sort } = useMemo(
    () => parseFeedParams(new URLSearchParams(searchParams.toString())),
    [searchParams],
  );
  const options = useMemo(() => getFilterOptions(opportunities), [opportunities]);
  const items = useMemo(
    () => getFeed(opportunities, profile, filters, sort, now),
    [opportunities, profile, filters, sort, now],
  );

  const update = useCallback(
    (next: Partial<FeedFilters>, nextSort: SortKey = sort) => {
      const qs = toFeedParams({ ...filters, ...next }, nextSort).toString();
      router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
    },
    [filters, sort, router, pathname],
  );
  const reset = () => router.replace(pathname, { scroll: false });
  const { state: student, shortlist } = useStudentContext(opportunities, profile);
  const shortlistProps: ShortlistProps = {
    isSaved: shortlist.isSaved,
    toggle: (id) => (shortlist.isSaved(id) ? shortlist.remove(id) : shortlist.add(id)),
  };

  const isFiltered = toFeedParams(filters, sort).toString() !== "";
  const cityChosen = filters.location.startsWith("city:");
  // Filters kept inside "More filters"; the count tells you something is set in there.
  const moreActive = filters.types.length + (filters.topic ? 1 : 0) + (cityChosen ? 1 : 0) + (filters.eligibility !== "any" ? 1 : 0);

  return (
    <>
      <DiscoverHero opportunities={opportunities} now={now} />

      <section className="events" id="events" aria-labelledby="events-title">
        <div className="events-head">
          <div>
            <p className="label">All upcoming</p>
            <h2 id="events-title">Every event, by month</h2>
          </div>
          <p className="events-links">
            <Link href="/about">How it works</Link>
            <span aria-hidden="true"> · </span>
            {/* A plain link: it's a file for calendar apps, not a page. */}
            <a href={FEED_PATH} aria-label="Calendar feed of all real listings (.ics): subscribe to its link in your calendar app">
              Calendar feed (.ics)<span aria-hidden="true"> →</span>
            </a>
          </p>
        </div>

        <ProfileHint state={profileState} />
        <StudentNotices state={student} />

        <form className="bar" role="search" onSubmit={(e) => e.preventDefault()} aria-label="Search and filter events">
          <div className="bar-top">
            <SearchBox value={filters.query} onChange={(query) => update({ query })} />
            <label className="bar-field">
              <span className="label">Show</span>
              <select value={filters.deadline} onChange={(e) => update({ deadline: e.target.value as FeedFilters["deadline"] })}>
                <option value="hide-passed">Open and upcoming</option>
                <option value="only-passed">Closed or past</option>
                <option value="all">All events</option>
              </select>
            </label>
            <label className="bar-field">
              <span className="label">Sort</span>
              <select value={sort} onChange={(e) => update({}, e.target.value as SortKey)}>
                <option value="start">Event date</option>
                <option value="relevance">Best fit for you</option>
                <option value="deadline">Application deadline</option>
                <option value="cost">Estimated cost</option>
              </select>
            </label>
          </div>

          <div className="bar-chips">
            <div role="group" aria-label="Location" className="chip-group">
              <FilterChip pressed={filters.location === "any"} onClick={() => update({ location: "any" })}>
                All
              </FilterChip>
              <FilterChip pressed={filters.location === "in-person"} onClick={() => update({ location: filters.location === "in-person" ? "any" : "in-person" })}>
                In person
              </FilterChip>
              <FilterChip pressed={filters.location === "online"} onClick={() => update({ location: filters.location === "online" ? "any" : "online" })}>
                Online
              </FilterChip>
            </div>
            <FilterChip pressed={filters.beginnerFriendlyOnly} onClick={() => update({ beginnerFriendlyOnly: !filters.beginnerFriendlyOnly })}>
              Beginner friendly
            </FilterChip>
            {isFiltered && (
              <button type="button" className="secondary small-button" onClick={reset}>
                Reset filters
              </button>
            )}
          </div>

          <details className="more-filters">
            <summary>More filters{moreActive > 0 ? ` (${moreActive})` : ""}</summary>
            <div className="more-grid">
              <fieldset className="field">
                <legend>Type</legend>
                {options.types.map((t) => (
                  <label key={t} className="check">
                    <input
                      type="checkbox"
                      checked={filters.types.includes(t)}
                      onChange={(e) =>
                        update({ types: e.target.checked ? [...filters.types, t] : filters.types.filter((x) => x !== t) })
                      }
                    />
                    {TYPE_LABELS[t]}
                  </label>
                ))}
              </fieldset>

              <label className="field">
                <span>Topic</span>
                <select value={filters.topic ?? ""} onChange={(e) => update({ topic: e.target.value || null })}>
                  <option value="">Any topic</option>
                  {options.topics.map((t) => (
                    <option key={t}>{t}</option>
                  ))}
                </select>
              </label>

              <label className="field">
                <span>City</span>
                <select
                  value={cityChosen ? filters.location : ""}
                  onChange={(e) => {
                    if (e.target.value) update({ location: e.target.value as FeedFilters["location"] });
                    else if (cityChosen) update({ location: "any" });
                  }}
                >
                  <option value="">Any city</option>
                  {options.cities.map((c) => (
                    <option key={c} value={`city:${c}`}>
                      {c}
                    </option>
                  ))}
                </select>
              </label>

              <label className="field">
                <span>Eligibility</span>
                <select
                  value={filters.eligibility}
                  onChange={(e) => update({ eligibility: e.target.value as FeedFilters["eligibility"] })}
                >
                  <option value="any">Any</option>
                  {Object.entries(ELIGIBILITY_LABELS).map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          </details>
        </form>

        <div aria-label="Results" role="region">
          <p className="result-count label" aria-live="polite">
            {items.length} of {opportunities.length} events
          </p>
          <ClosingSoon items={items} now={now} />
          {items.length === 0 ? (
            <StateMessage kind="empty" title="No events match these filters">
              <p>
                {filters.deadline === "hide-passed" ? "Closed and past events are hidden. " : ""}
                Try removing a filter.
              </p>
              <button type="button" onClick={() => update(DEFAULT_FILTERS)}>
                Clear filters
              </button>
            </StateMessage>
          ) : (
            <>
              <FeedSection
                hasProfile={profile !== null}
                byMonth={sort === "start"}
                id="real-listings"
                title="Real listings"
                note="Checked against each event's own website."
                items={items.filter((i) => trustOf(i.opportunity).kind === "reviewed")}
                empty={
                  opportunities.some((o) => trustOf(o).kind === "reviewed")
                    ? "No real listings match these filters."
                    : "No real listings have been reviewed yet."
                }
                now={now}
                student={student}
                shortlist={shortlistProps}
              />
              {opportunities.some((o) => trustOf(o).kind === "auto") && (
                <FeedSection
                  hasProfile={profile !== null}
                  byMonth={sort === "start"}
                  id="auto-listings"
                  title="Auto-added (not reviewed)"
                  note="Found automatically, not reviewed yet. Check the official page."
                  items={items.filter((i) => trustOf(i.opportunity).kind === "auto")}
                  empty="No auto-added events match these filters."
                  now={now}
                  student={student}
                  shortlist={shortlistProps}
                />
              )}
              <FeedSection
                hasProfile={profile !== null}
                byMonth={sort === "start"}
                id="demo-listings"
                title="Demo (fictional)"
                note="Made-up events for trying the app."
                items={items.filter((i) => trustOf(i.opportunity).kind === "demo")}
                empty="No demo events match these filters."
                now={now}
                student={student}
                shortlist={shortlistProps}
              />
            </>
          )}
        </div>
      </section>
    </>
  );
}

/** A toggle chip. The visible pill sits inside a 44px-tall button so the touch target stays large. */
function FilterChip({ pressed, onClick, children }: { pressed: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" className="chip-button" aria-pressed={pressed} onClick={onClick}>
      <span className="chip-face">{children}</span>
    </button>
  );
}

type ShortlistProps = { isSaved: (id: string) => boolean; toggle: (id: string) => string | null };

function StudentNotices({ state }: { state: StudentContextState }) {
  if (state.status !== "ready") return null;
  return (
    <>
      {state.calendarError && (
        <p className="notice notice-warn" role="alert">
          Couldn&apos;t read your saved calendar ({state.calendarError}). Attendance can&apos;t be checked.
        </p>
      )}
      {state.shortlistError && (
        <p className="notice notice-warn" role="alert">
          Couldn&apos;t read your shortlist ({state.shortlistError}).
        </p>
      )}
      {!state.calendarError && !state.ctx.calendarsConnected && (
        <p className="notice">
          No calendar connected: attendance feasibility has not been checked. <Link href="/calendar">Import a calendar</Link>.
        </p>
      )}
    </>
  );
}

/** One line naming the shown events whose applications close within a week. */
function ClosingSoon({ items, now }: { items: FeedItem[]; now: Date }) {
  const soon = closingSoon(items, now);
  if (soon.length === 0) return null;
  const left = (d: number | null) => (d === null ? "may already be closed" : d === 0 ? "closes today" : d === 1 ? "1 day left" : `${d} days left`);
  return (
    <p className="notice closing-soon">
      <strong>Closing soon:</strong>{" "}
      {soon.map(({ item, daysLeft }, i) => (
        <span key={item.opportunity.id}>
          {i > 0 && " · "}
          <Link href={`/events/${encodeURIComponent(item.opportunity.id)}`}>{item.opportunity.name}</Link> ({left(daysLeft)})
        </span>
      ))}
    </p>
  );
}

function FeedSection({
  id,
  title,
  note,
  items,
  empty,
  now,
  student,
  shortlist,
  hasProfile,
  byMonth = false,
}: {
  id: string;
  title: string;
  note: ReactNode;
  items: FeedItem[];
  empty: string;
  now: Date;
  student: StudentContextState;
  shortlist: ShortlistProps;
  hasProfile: boolean;
  /** Sorted by start date: a heading for each month. */
  byMonth?: boolean;
}) {
  const checks = useMemo(
    () => feasibilityForAll(items.map((i) => i.opportunity), student.status === "ready" ? student.ctx : null, now),
    [items, student, now],
  );
  // Off: rows say nothing about attendance. Loading: the box shows "Checking…".
  const showFeasibility = student.status !== "off";
  return (
    <section className="feed-section" aria-labelledby={id}>
      <h3 id={id} className="feed-section-title">
        {title} <span className="count">{items.length}</span>
      </h3>
      <p className="muted small feed-note">{note}</p>
      {items.length === 0 ? (
        <p className="muted">{empty}</p>
      ) : (
        <div className="ev-panel">
          <div className="ev-head" aria-hidden="true">
            <span />
            <span>Event</span>
            <span className="ev-head-meta">
              <span>Dates</span>
              <span>Where</span>
              <span>Apply by</span>
              <span>Fee</span>
            </span>
            <span />
          </div>
          {(byMonth ? groupByStartMonth(items) : [{ month: "all", label: null, items }]).map((group) => (
            <div key={group.month} className="month-group">
              {group.label && (
                <h4 className="ev-month">
                  {group.label} · {group.items.length}
                </h4>
              )}
              <ul className="ev-list">
                {group.items.map((item) => (
                  <EventRow
                    key={item.opportunity.id}
                    item={item}
                    now={now}
                    feasibility={showFeasibility ? (checks.get(item.opportunity.id) ?? null) : "off"}
                    hasProfile={hasProfile}
                    saved={shortlist.isSaved(item.opportunity.id)}
                    onToggleSave={() => shortlist.toggle(item.opportunity.id)}
                  />
                ))}
              </ul>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
