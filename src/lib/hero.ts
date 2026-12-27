import { daysUntil, getDeadlineStatus } from "./deadline";
import { trustOf } from "./format";
import type { Opportunity } from "./types";

const DAY_MS = 24 * 60 * 60 * 1000;

/** Applications due within this many days are drawn in the warning colour. */
export const CLOSING_WARN_DAYS = 14;
export const CLOSING_NEXT_MAX = 6;
export const START_SOON_DAYS = 30;

/** Real and auto-added events that haven't ended. Demo events never count towards the headline numbers. */
function upcomingNonDemo(opps: Opportunity[], now: Date): Opportunity[] {
  return opps.filter((o) => trustOf(o).kind !== "demo" && new Date(o.end).getTime() > now.getTime());
}

export interface HeroStats {
  /** Shown non-demo events that haven't ended. */
  upcoming: number;
  /** A deadline is stated and hasn't passed. */
  openToApply: number;
  /** Starts within the next 30 days. */
  startingSoon: number;
  beginnerFriendly: number;
  /** The registration fee is stated and is 0. An unknown fee never counts as free. */
  free: number;
}

export function heroStats(opps: Opportunity[], now: Date): HeroStats {
  const list = upcomingNonDemo(opps, now);
  const t = now.getTime();
  return {
    upcoming: list.length,
    openToApply: list.filter((o) => ["open", "uncertain"].includes(getDeadlineStatus(o, now).kind)).length,
    startingSoon: list.filter((o) => {
      const start = new Date(o.start).getTime();
      return start >= t && start <= t + START_SOON_DAYS * DAY_MS;
    }).length,
    beginnerFriendly: list.filter((o) => o.beginnerFriendly === true).length,
    free: list.filter((o) => o.registrationFee?.amount === 0).length,
  };
}

export interface ClosingNextEntry {
  opportunity: Opportunity;
  /** Whole days left; 0 = closes today. */
  daysLeft: number;
  /** Within CLOSING_WARN_DAYS: drawn in the warning colour. */
  soon: boolean;
  /** 6..100: how full the meter is; fuller means closer. */
  meter: number;
}

export interface ClosingNext {
  entries: ClosingNextEntry[];
  /** Upcoming non-demo events that haven't published a deadline. */
  noDeadline: number;
}

/** Non-demo events with a stated, still-open deadline, soonest first. Events with no stated deadline are only counted. */
export function closingNext(opps: Opportunity[], now: Date, max = CLOSING_NEXT_MAX): ClosingNext {
  const list = upcomingNonDemo(opps, now);
  const entries = list
    .flatMap((opportunity) => {
      const d = getDeadlineStatus(opportunity, now);
      if (d.kind !== "open" && d.kind !== "uncertain") return [];
      const daysLeft = d.kind === "uncertain" ? 0 : daysUntil(d.deadline, now);
      return [{ opportunity, at: d.deadline.getTime(), daysLeft }];
    })
    .sort((a, b) => a.at - b.at || a.opportunity.name.localeCompare(b.opportunity.name))
    .slice(0, max)
    .map(({ opportunity, daysLeft }) => ({
      opportunity,
      daysLeft,
      soon: daysLeft <= CLOSING_WARN_DAYS,
      meter: Math.min(100, Math.max(6, Math.round(100 - (daysLeft / 60) * 100))),
    }));
  return { entries, noDeadline: list.filter((o) => getDeadlineStatus(o, now).kind === "unknown").length };
}
