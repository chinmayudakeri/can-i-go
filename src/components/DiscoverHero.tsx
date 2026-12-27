"use client";

import Link from "next/link";
import { useCalendarEnabled } from "@/hooks/useCalendarEnabled";
import { closingNext, heroStats } from "@/lib/hero";
import { formatEventDatesCompact } from "@/lib/format";
import type { Opportunity } from "@/lib/types";
import { PlaceText } from "./PlaceText";

/** Two columns on a wide screen: what this is and the headline numbers, and the applications closing next. */
export function DiscoverHero({ opportunities, now }: { opportunities: Opportunity[]; now: Date }) {
  const { ready, enabled } = useCalendarEnabled();
  const stats = heroStats(opportunities, now);
  const closing = closingNext(opportunities, now);

  const cells: { n: number; label: string; accent?: boolean }[] = [
    { n: stats.openToApply, label: "open to apply" },
    { n: stats.startingSoon, label: "start in 30 days", accent: true },
    { n: stats.beginnerFriendly, label: "beginner friendly" },
    { n: stats.free, label: "free to enter" },
  ];

  return (
    <section className="hero" aria-labelledby="hero-title">
      <div className="hero-copy">
        <p className="pill label">For Waterloo students · checked weekly</p>
        <h1 id="hero-title">
          {stats.upcoming === 0
            ? "No upcoming hackathons right now."
            : `${stats.upcoming} upcoming ${stats.upcoming === 1 ? "hackathon" : "hackathons"}, checked at the source.`}
        </h1>
        <p className="lede">
          Every event is read from its own website, and each date, deadline and rule shows the sentence it came from. Add your
          calendar and we&apos;ll tell you <em>which ones you can actually make</em>.
        </p>
        <ul className="stats" aria-label="At a glance">
          {cells.map((c) => (
            <li key={c.label} className="stat">
              <span className={`stat-n${c.accent ? " stat-n-accent" : ""}`}>{c.n}</span>
              <span className="stat-t">{c.label}</span>
            </li>
          ))}
        </ul>
        <div className="hero-buttons">
          <a href="#events" className="button">
            Browse all events
          </a>
          {/* The calendar is only offered while "Use my calendar" is on; otherwise the page explains how the app works. */}
          {ready && enabled ? (
            <Link href="/calendar" className="button secondary">
              Import my calendar
            </Link>
          ) : (
            <Link href="/about" className="button secondary">
              How it works
            </Link>
          )}
        </div>
      </div>

      <aside className="hero-panel panel-box" aria-labelledby="closing-title">
        <div className="panel-box-head">
          <h2 id="closing-title" className="label">
            Applications closing next
          </h2>
        </div>
        {closing.entries.length === 0 ? (
          <p className="panel-box-empty muted">No published deadlines right now.</p>
        ) : (
          <ul className="closing-list">
            {closing.entries.map(({ opportunity: o, daysLeft, soon, meter }) => (
              <li key={o.id} className="closing-row">
                <div className="closing-top">
                  <div className="closing-text">
                    <Link href={`/events/${encodeURIComponent(o.id)}`} className="closing-name">
                      {o.name}
                    </Link>
                    <p className="closing-sub">
                      <PlaceText opportunity={o} /> · {formatEventDatesCompact(o)}
                    </p>
                  </div>
                  <span className={`closing-left${soon ? " closing-left-warn" : ""}`}>{daysLeft === 0 ? "today" : `${daysLeft}d left`}</span>
                </div>
                <span className="meter" aria-hidden="true">
                  <i className={soon ? "meter-warn" : undefined} style={{ width: `${meter}%` }} />
                </span>
              </li>
            ))}
          </ul>
        )}
        {closing.noDeadline > 0 && (
          <p className="panel-box-foot">
            {closing.noDeadline} more {closing.noDeadline === 1 ? "hasn't" : "haven't"} published a deadline yet.
          </p>
        )}
      </aside>
    </section>
  );
}
