import { summarizeCosts, type CostSummary } from "./costs";
import { daysUntil, getDeadlineStatus, localDate, type DeadlineStatus } from "./deadline";
import { trustOf } from "./format";
import { checkEligibility, type EligibilityResult, type EligibilityStatus } from "./eligibility";
import { explainRelevance, type Relevance } from "./relevance";
import type { Opportunity, OpportunityType, StudentProfile } from "./types";

export interface FeedItem {
  opportunity: Opportunity;
  eligibility: EligibilityResult;
  deadline: DeadlineStatus;
  /** The event is over, so there's nothing left to apply to even if no deadline was published. */
  ended: boolean;
  costs: CostSummary;
  relevance: Relevance;
}

export type LocationFilter = "any" | "online" | "in-person" | `city:${string}`;
export type DeadlineFilter = "hide-passed" | "only-passed" | "all";
export type SortKey = "deadline" | "start" | "relevance" | "cost";

export interface FeedFilters {
  query: string;
  /** Empty = all types. */
  types: OpportunityType[];
  topic: string | null;
  location: LocationFilter;
  beginnerFriendlyOnly: boolean;
  eligibility: EligibilityStatus | "any";
  deadline: DeadlineFilter;
}

export const DEFAULT_FILTERS: FeedFilters = {
  query: "",
  types: [],
  topic: null,
  location: "any",
  beginnerFriendlyOnly: false,
  eligibility: "any",
  deadline: "hide-passed",
};

export function buildFeedItem(opp: Opportunity, profile: StudentProfile | null, now: Date): FeedItem {
  const costs = summarizeCosts(opp);
  return {
    opportunity: opp,
    eligibility: checkEligibility(opp, profile),
    deadline: getDeadlineStatus(opp, now),
    ended: new Date(opp.end).getTime() <= now.getTime(),
    costs,
    relevance: explainRelevance(opp, profile, costs),
  };
}

/** Search ignores case and accents: "montreal" finds "Montréal". */
const fold = (s: string) => s.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

function matchesQuery(opp: Opportunity, query: string): boolean {
  const terms = fold(query).split(/\s+/).filter(Boolean);
  if (terms.length === 0) return true;
  const place = opp.location ? [opp.location.venue, opp.location.city, opp.location.region, opp.location.country].filter(Boolean).join(" ") : "";
  const haystack = fold([opp.name, opp.organizer, opp.description, opp.type, place, opp.format === "online" ? "online" : "", ...opp.tags].join(" "));
  return terms.every((t) => haystack.includes(t));
}

function matchesLocation(opp: Opportunity, location: LocationFilter): boolean {
  if (location === "any") return true;
  if (location === "online") return opp.format !== "in-person";
  if (location === "in-person") return opp.format !== "online";
  const city = cityKey(location.slice("city:".length));
  return opp.format !== "online" && opp.location?.city != null && cityKey(opp.location.city) === city;
}

/** "Montréal" and "Montreal" are one city in the filter: compared without accents, case or extra spaces. */
export function cityKey(city: string): string {
  return fold(city).replace(/\s+/g, " ").trim();
}

export function filterFeed(items: FeedItem[], f: FeedFilters): FeedItem[] {
  return items.filter(({ opportunity: o, eligibility, deadline, ended }) => {
    const closed = ended || deadline.kind === "passed";
    if (!matchesQuery(o, f.query)) return false;
    if (f.types.length > 0 && !f.types.includes(o.type)) return false;
    if (f.topic && !o.tags.includes(f.topic)) return false;
    if (!matchesLocation(o, f.location)) return false;
    if (f.beginnerFriendlyOnly && o.beginnerFriendly !== true) return false;
    if (f.eligibility !== "any" && eligibility.status !== f.eligibility) return false;
    if (f.deadline === "hide-passed" && closed) return false;
    if (f.deadline === "only-passed" && !closed) return false;
    return true;
  });
}

export const CLOSING_SOON_DAYS = 7;

export interface ClosingSoon {
  item: FeedItem;
  /** Whole days left (0 = closes today), or null when the cutoff is today and may already have passed. */
  daysLeft: number | null;
}

/**
 * Shown events (not demo) whose application deadline is still open and closes within `days` days,
 * soonest first. Only what the filters already show: nothing hidden is pulled back in.
 */
export function closingSoon(items: FeedItem[], now: Date, days = CLOSING_SOON_DAYS): ClosingSoon[] {
  return items
    .flatMap((item): (ClosingSoon & { at: number })[] => {
      const d = item.deadline;
      if (trustOf(item.opportunity).kind === "demo" || item.ended) return [];
      if (d.kind === "uncertain") return [{ item, daysLeft: null, at: d.deadline.getTime() }];
      if (d.kind !== "open") return [];
      const left = daysUntil(d.deadline, now);
      return left <= days ? [{ item, daysLeft: left, at: d.deadline.getTime() }] : [];
    })
    .sort((a, b) => a.at - b.at)
    .map(({ item, daysLeft }) => ({ item, daysLeft }));
}

/** Lower rank sorts first. Open deadlines (soonest first), then unknown, then passed. */
function deadlineRank(d: DeadlineStatus): [number, number] {
  switch (d.kind) {
    case "uncertain":
    case "open":
      return [0, d.deadline.getTime()];
    case "unknown":
      return [1, 0];
    case "passed":
      return [2, -d.deadline.getTime()]; // most recently passed first
  }
}

/** Fully-known costs first (cheapest first), then partially known, then nothing known. */
function costRank(c: CostSummary): [number, number] {
  if (c.complete && c.knownTotal) return [0, c.knownTotal.amount];
  if (c.knownTotal) return [1, c.knownTotal.amount];
  return [2, 0];
}

function compareTuples(a: [number, number], b: [number, number]): number {
  return a[0] - b[0] || a[1] - b[1];
}

const byStart = (a: FeedItem, b: FeedItem) =>
  new Date(a.opportunity.start).getTime() - new Date(b.opportunity.start).getTime();
const byName = (a: FeedItem, b: FeedItem) => a.opportunity.name.localeCompare(b.opportunity.name);
const byDeadline = (a: FeedItem, b: FeedItem) => compareTuples(deadlineRank(a.deadline), deadlineRank(b.deadline));

const COMPARATORS: Record<SortKey, (a: FeedItem, b: FeedItem) => number> = {
  deadline: (a, b) => byDeadline(a, b) || byStart(a, b) || byName(a, b),
  start: (a, b) => byStart(a, b) || byName(a, b),
  relevance: (a, b) =>
    b.relevance.forCount - b.relevance.againstCount - (a.relevance.forCount - a.relevance.againstCount) ||
    byDeadline(a, b) ||
    byName(a, b),
  cost: (a, b) => compareTuples(costRank(a.costs), costRank(b.costs)) || byDeadline(a, b) || byName(a, b),
};

export function sortFeed(items: FeedItem[], sort: SortKey): FeedItem[] {
  return [...items].sort(COMPARATORS[sort]);
}

export function getFeed(
  opportunities: Opportunity[],
  profile: StudentProfile | null,
  filters: FeedFilters,
  sort: SortKey,
  now: Date,
): FeedItem[] {
  const items = opportunities.map((o) => buildFeedItem(o, profile, now));
  return sortFeed(filterFeed(items, filters), sort);
}

/** Options for the filter dropdowns, derived from the data so they never go stale. */
/** One entry per city, spelled the way most listings spell it (ties: the accented form, then alphabetical). */
function uniqueCities(cities: string[]): string[] {
  const groups = new Map<string, Map<string, number>>();
  for (const c of cities) {
    const spellings = groups.get(cityKey(c)) ?? new Map<string, number>();
    spellings.set(c, (spellings.get(c) ?? 0) + 1);
    groups.set(cityKey(c), spellings);
  }
  return [...groups.values()]
    .map((spellings) => [...spellings].sort((a, b) => b[1] - a[1] || b[0].normalize("NFD").length - a[0].normalize("NFD").length || a[0].localeCompare(b[0]))[0][0])
    .sort((a, b) => a.localeCompare(b));
}

export function getFilterOptions(opportunities: Opportunity[]) {
  const unique = (xs: string[]) => [...new Set(xs)].sort((a, b) => a.localeCompare(b));
  return {
    types: unique(opportunities.map((o) => o.type)) as OpportunityType[],
    topics: unique(opportunities.flatMap((o) => o.tags)),
    cities: uniqueCities(opportunities.flatMap((o) => (o.format !== "online" && o.location?.city ? [o.location.city] : []))),
  };
}

export interface MonthGroup {
  /** "2027-02" */
  month: string;
  /** "February 2027" */
  label: string;
  items: FeedItem[];
}

/** Consecutive items grouped by the month each event starts in (its own timezone), keeping their order. */
export function groupByStartMonth(items: FeedItem[]): MonthGroup[] {
  const groups: MonthGroup[] = [];
  for (const item of items) {
    const month = localDate(item.opportunity.start, item.opportunity.timezone).slice(0, 7);
    const last = groups[groups.length - 1];
    if (last?.month === month) {
      last.items.push(item);
      continue;
    }
    const label = new Date(`${month}-01T12:00:00Z`).toLocaleDateString("en-CA", { month: "long", year: "numeric", timeZone: "UTC" });
    groups.push({ month, label, items: [item] });
  }
  return groups;
}
