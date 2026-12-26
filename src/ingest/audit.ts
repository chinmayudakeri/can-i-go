import { localDate } from "@/lib/deadline";
import type { EligibilityRequirements, Evidence, EvidenceField, Opportunity } from "@/lib/types";
import { localTimeOfMs } from "@/lib/zonedTime";
import {
  type Check,
  checkAttendanceSession,
  checkDate,
  nameYearContext,
  checkMandatory,
  checkDeadlineTopic,
  checkLocation,
  checkMoney,
  checkPrograms,
  checkRequirement,
  checkStudentStatus,
  checkSupport,
  checkTeamSize,
} from "./evidence";
import { dedupeKey, localStartDate } from "./dedupe";
import { EXPERIENCE_LEVELS, STUDY_YEARS, SUPPORT_LEVELS } from "./extract/schema";

/**
 * Re-runs today's evidence checks over the quotes stored with reviewed listings. Rules get stricter
 * over time ("college students work in teams" no longer makes student status a requirement); a
 * listing approved under an older rule shows up here so its value can be set back to unknown.
 * Uses only the stored value and quote: the page isn't fetched. otherRequirements needs the page
 * text, so it isn't re-checked.
 */
export interface AuditFinding {
  listingId: string;
  name: string;
  field: string;
  reason: string;
}

type Checker = (value: never, quote: string) => Check<unknown>;

const ELIGIBILITY: Partial<Record<keyof EligibilityRequirements, Checker>> = {
  studentStatusRequired: checkStudentStatus as Checker,
  universities: checkRequirement(null, "universities") as Checker,
  programs: checkPrograms as Checker,
  years: checkRequirement(STUDY_YEARS, "years") as Checker,
  experienceLevels: checkRequirement(EXPERIENCE_LEVELS, "experienceLevels") as Checker,
};

const SIMPLE: Partial<Record<keyof Opportunity, Checker>> = {
  registrationFee: checkMoney as Checker,
  travelCostEstimate: checkMoney as Checker,
  teamSize: checkTeamSize as Checker,
  lodgingSupport: checkSupport("lodging", SUPPORT_LEVELS) as Checker,
  foodSupport: checkSupport("food", SUPPORT_LEVELS) as Checker,
  travelSupport: checkSupport("travel", SUPPORT_LEVELS) as Checker,
};

export function auditListing(o: Opportunity): AuditFinding[] {
  const findings: AuditFinding[] = [];
  const add = (field: string, reason: string) => findings.push({ listingId: o.id, name: o.name, field, reason });
  const ev = (field: EvidenceField): Evidence | undefined => o.evidence?.[field];

  for (const [key, check] of Object.entries(ELIGIBILITY) as [keyof EligibilityRequirements, Checker][]) {
    const value = o.eligibility[key];
    const e = ev(`eligibility.${key}`);
    if (value === null || !e) continue;
    const r = check(value as never, e.quote);
    if (!r.ok) add(`eligibility.${key}`, r.reason);
  }
  for (const [key, check] of Object.entries(SIMPLE) as [keyof Opportunity, Checker][]) {
    const value = o[key];
    const e = ev(key as EvidenceField);
    if (value === null || value === undefined || !e) continue;
    const r = check(value as never, e.quote);
    if (!r.ok) add(key, r.reason);
  }

  // Dates: the stored local date (and time, when the quote gives an exact instant) must still verify.
  const endDate = localDate(o.end, o.timezone);
  const dateCheck = (field: "start" | "end" | "applicationDeadline", iso: string, yearFrom: string[], latestBefore: string | null) => {
    const e = ev(field);
    if (!e) return;
    if (field === "applicationDeadline") {
      const topic = checkDeadlineTopic(e.quote);
      if (!topic.ok) return add(field, topic.reason);
    }
    const r = checkDate(localDate(iso, o.timezone), e.quote, yearFrom, e.timeQuote ?? null, latestBefore, o.timezone);
    if (!r.ok) return add(field, r.reason);
    const time = localTimeOfMs(Date.parse(iso), o.timezone).slice(0, 5);
    if (r.value.includes("T") && r.note?.startsWith("converted") && r.value.slice(11) !== time) add(field, `stored time ${time} isn't the quote's exact time (${r.value.slice(11)} in ${o.timezone})`);
  };
  const startQuote = ev("start")?.quote;
  const fromName = nameYearContext(o.name);
  dateCheck("start", o.start, fromName, null);
  dateCheck("end", o.end, [...(startQuote ? [startQuote] : []), ...fromName], null);
  if (o.applicationDeadline) dateCheck("applicationDeadline", o.applicationDeadline, [startQuote, ev("end")?.quote, ...fromName].filter((q): q is string => Boolean(q)), endDate);

  // Schedule blocks: each stored session must still verify against its own quote(s).
  if (o.attendanceSessions?.length) {
    const quotes = ev("attendanceSessions")?.sessionQuotes ?? [];
    const yearContext = [startQuote, ev("end")?.quote, ...fromName].filter((q): q is string => Boolean(q));
    o.attendanceSessions.forEach((s, i) => {
      const field = `attendanceSessions[${i}]`;
      const q = quotes[i];
      if (!q) return add(field, "no stored quote for this session");
      const local = (iso: string) => `${localDate(iso, o.timezone)}T${localTimeOfMs(Date.parse(iso), o.timezone).slice(0, 5)}`;
      const r = checkAttendanceSession({ ...s, start: local(s.start), end: local(s.end) }, q.quote, q.timeQuote ?? null, yearContext, o.timezone);
      if (!r.ok) return add(field, r.reason);
      if (s.mandatory !== null && checkMandatory(s.mandatory, `${q.quote} ${q.timeQuote ?? ""}`) !== s.mandatory) add(field, `"mandatory" ${s.mandatory} isn't supported by the quote's wording`);
    });
  }

  if (o.location && !o.locationEstimate && ev("location")) {
    const r = checkLocation(o.location, ev("location")!.quote);
    if (!r.ok) add("location", r.reason);
  }
  return findings;
}

/** The page an official URL names, ignoring "www.", a trailing slash and the fragment. */
function pageOf(url: string): string {
  try {
    const u = new URL(url);
    return `${u.hostname.replace(/^www\./, "")}${u.pathname.replace(/\/+$/, "")}${u.search}`;
  } catch {
    return url;
  }
}

/**
 * The same event listed twice: the same name and start date, or the same official page and start date
 * (an update that was added instead of merged, like a renamed event).
 */
export function findDuplicates(listings: Opportunity[]): AuditFinding[] {
  const findings: AuditFinding[] = [];
  listings.forEach((o, i) => {
    const earlier = listings.slice(0, i).find(
      (p) => dedupeKey(p) === dedupeKey(o) || (pageOf(p.officialUrl) === pageOf(o.officialUrl) && localStartDate(p) === localStartDate(o)),
    );
    if (earlier) findings.push({ listingId: o.id, name: o.name, field: "id", reason: `same event as ${earlier.id}` });
  });
  return findings;
}

export function auditListings(listings: Opportunity[]): AuditFinding[] {
  return [...listings.flatMap(auditListing), ...findDuplicates(listings)];
}
