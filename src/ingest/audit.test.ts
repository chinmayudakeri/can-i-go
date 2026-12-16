import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { makeOpportunity } from "@/lib/testFixtures";
import type { Opportunity } from "@/lib/types";
import { buildOpportunity } from "./extract/extractOpportunity";
import { PAGE_URL, PAGE_WITH_SCHEDULE, goodResponse, session } from "./testFixtures";
import { auditListing, auditListings, findDuplicates } from "./audit";

const URL = "https://maple.example/";
const stated = (quote: string, extra: object = {}) => ({ quote, sourceUrl: URL, basis: "stated" as const, ...extra });

function listing(overrides: Partial<Opportunity> = {}, evidence: Opportunity["evidence"] = {}): Opportunity {
  const base = makeOpportunity({
    dataset: "real",
    start: "2027-02-13T09:00:00-05:00",
    end: "2027-02-14T17:00:00-05:00",
    timezone: "America/Toronto",
    applicationDeadline: null,
    location: null,
    ...overrides,
  });
  return { ...base, evidence: { start: stated("February 13–14, 2027"), end: stated("February 13–14, 2027"), ...evidence } };
}

describe("findDuplicates", () => {
  it("flags the same event listed twice: same name and date, or same page and date", () => {
    const a = listing({ id: "real-hack-ville-2027-01-23", name: "hack{ville} 2027", officialUrl: "https://www.hackville.io/" });
    const renamed = listing({ id: "real-hackville-2027-01-23", name: "Hackville", officialUrl: "https://hackville.io" });
    expect(findDuplicates([a, renamed])).toEqual([expect.objectContaining({ listingId: "real-hackville-2027-01-23", reason: "same event as real-hack-ville-2027-01-23" })]);
    expect(findDuplicates([a, listing({ id: "real-x", name: "hack ville", officialUrl: "https://other.example/" })])).toHaveLength(1);
    // Another edition on the same page, or another event on the same date, isn't a duplicate.
    expect(findDuplicates([a, listing({ id: "real-y", name: "Hackville", officialUrl: "https://hackville.io/", start: "2028-01-22T09:00:00-05:00", end: "2028-01-23T17:00:00-05:00" })])).toEqual([]);
    expect(findDuplicates([a, listing({ id: "real-z", name: "Other Hacks", officialUrl: "https://other.example/" })])).toEqual([]);
  });
});

describe("auditListing", () => {
  it("passes a listing whose quotes still verify", () => {
    expect(auditListing(listing())).toEqual([]);
  });

  it("flags a value an older, looser rule let through", () => {
    const o = listing(
      { eligibility: { ...makeOpportunity().eligibility, studentStatusRequired: true, programs: ["Other"] } },
      { "eligibility.studentStatusRequired": stated("Join hundreds of students"), "eligibility.programs": stated("We gather students active in Design") },
    );
    expect(auditListing(o).map((f) => f.field)).toEqual(["eligibility.studentStatusRequired", "eligibility.programs"]);
  });

  it("flags a time read from the digits of an exact UTC instant", () => {
    const o = listing({ start: "2027-02-13T14:00:00-05:00" }, { start: stated("Starts: 2027-02-13T14:00:00.000Z") });
    expect(auditListing(o)).toEqual([expect.objectContaining({ field: "start", reason: expect.stringMatching(/09:00/) })]);
  });

  it("flags a refund cutoff stored as the application deadline", () => {
    const o = listing({ applicationDeadline: "2027-01-10T23:59:59-05:00" }, { applicationDeadline: stated("Refunds are available until January 10, 2027") });
    expect(auditListing(o)).toEqual([expect.objectContaining({ field: "applicationDeadline" })]);
  });
});

describe("reviewed listings", () => {
  it("all pass today's evidence checks (fix or null the value if a rule got stricter)", () => {
    const listings = JSON.parse(readFileSync(path.join(process.cwd(), "data/real/listings.json"), "utf8")) as Opportunity[];
    expect(auditListings(listings)).toEqual([]);
  });
});

describe("auditListing: attendance sessions", () => {
  const good = buildOpportunity(goodResponse({ attendanceSessions: [session()] }), PAGE_WITH_SCHEDULE, PAGE_URL, "2026-10-18T16:00:00.000Z").opportunity!;

  it("passes sessions that still verify against their stored quotes", () => {
    expect(auditListing(good)).toEqual([]);
  });

  it("flags a session whose time, label or mandatory flag its quote doesn't support, or that has no quote", () => {
    const [s] = good.attendanceSessions!;
    const withSession = (patch: object) => ({ ...good, attendanceSessions: [{ ...s, ...patch }] });
    expect(auditListing(withSession({ end: "2026-11-14T10:30:00-05:00" })).map((f) => f.field)).toEqual(["attendanceSessions[0]"]);
    expect(auditListing(withSession({ label: "Closing ceremony" }))).toHaveLength(1);
    const optional = { ...good, attendanceSessions: [{ ...s, mandatory: false }] };
    expect(auditListing(optional)[0].reason).toContain("mandatory");
    const noQuote = { ...good, evidence: { ...good.evidence, attendanceSessions: { quote: "x", sourceUrl: URL } } };
    expect(auditListing(noQuote)[0].reason).toContain("no stored quote");
  });
});
