import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { makeOpportunity } from "@/lib/testFixtures";
import type { Opportunity } from "@/lib/types";
import { auditListing, auditListings } from "./audit";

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
