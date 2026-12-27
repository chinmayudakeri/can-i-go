import { describe, expect, it } from "vitest";
import { describeDeadlineShort, describeTimezoneSource, formatEventDatesCompact, formatPlace, locationUnknown, staleDays, startTile, trustOf } from "./format";
import { getDeadlineStatus } from "./deadline";
import { explainRelevance } from "./relevance";
import { registrationFeeShort, summarizeCosts } from "./costs";
import { NOW, makeOpportunity, makeProfile } from "./testFixtures";
import { parseOpportunities } from "./validate";

describe("formatPlace (cards)", () => {
  it('says "Location not stated" for an in-person or hybrid event without one, never "Online"', () => {
    expect(formatPlace(makeOpportunity({ format: "in-person", location: null }))).toBe("Location not stated");
    expect(formatPlace(makeOpportunity({ format: "hybrid", location: null }))).toBe("Location not stated (or online)");
    expect(formatPlace(makeOpportunity({ format: "online", location: null }))).toBe("Online");
    expect(locationUnknown(makeOpportunity({ format: "in-person", location: null }))).toBe(true);
    expect(locationUnknown(makeOpportunity({ format: "online", location: null }))).toBe(false);
  });

  it("travel reasons say the location isn't stated instead of skipping travel", () => {
    const o = makeOpportunity({ format: "in-person", location: null });
    const { reasons } = explainRelevance(o, makeProfile({ startingLocation: "Waterloo" }), summarizeCosts(o));
    expect(reasons.map((r) => r.text)).toContain("Location not stated, so travel can't be compared");
  });

  it("shows city and region when the country is stated", () => {
    expect(formatPlace(makeOpportunity())).toBe("Waterloo, ON");
  });

  it("never adds a country the source doesn't state (cards stay short; the event page says it's not stated)", () => {
    const o = makeOpportunity({ location: { venue: null, city: "Waterloo", region: "ON", country: null } });
    expect(formatPlace(o)).toBe("Waterloo, ON");
  });

  it("falls back to the venue when there's no city", () => {
    const o = makeOpportunity({ format: "hybrid", location: { venue: "Fictional Hall", city: null, region: null, country: null } });
    expect(formatPlace(o)).toBe("Fictional Hall or online");
  });

  it("travel reasons don't assume a city that isn't stated", () => {
    const o = makeOpportunity({ location: { venue: "Fictional Hall", city: null, region: null, country: null } });
    const reasons = explainRelevance(o, makeProfile(), summarizeCosts(o)).reasons.map((r) => r.text);
    expect(reasons).toContain("City not stated, so travel can't be compared");
  });
});

describe("location estimates", () => {
  it("validation needs a location and a note for an estimate", () => {
    const base = makeOpportunity({ format: "in-person" });
    expect(() => parseOpportunities([{ ...base, locationEstimate: { basis: "estimated by AI", note: "x" } }], "t")).not.toThrow();
    expect(() => parseOpportunities([{ ...base, location: null, locationEstimate: { basis: "estimated by AI", note: "x" } }], "t")).toThrow(/needs a location/);
    expect(() => parseOpportunities([{ ...base, locationEstimate: { basis: "guessed", note: "x" } as never }], "t")).toThrow(/locationEstimate/);
  });
});

describe("trustOf", () => {
  it("only reviewed listings count as reviewed; anything unstamped is DEMO", () => {
    expect(trustOf({ dataset: "real" })).toMatchObject({ kind: "reviewed", reviewed: true });
    expect(trustOf({ dataset: "auto" })).toMatchObject({ kind: "auto", label: "Auto-added · not reviewed", reviewed: false });
    expect(trustOf({ dataset: "demo" }).kind).toBe("demo");
    expect(trustOf({}).kind).toBe("demo");
  });

  it("labels an AI-estimated timezone as such", () => {
    const o = makeOpportunity({ dataset: "real", timezoneConfirmation: { basis: "estimated by AI", note: "x", confirmedOn: "2026-11-30" } });
    expect(describeTimezoneSource(o)).toEqual({ label: "Timezone estimated by AI", detail: null });
  });

  it("auto-added listings show how their timezone was decided; demo events don't", () => {
    expect(describeTimezoneSource(makeOpportunity({ dataset: "auto" }))?.label).toBe("Derived from the stated location");
    expect(describeTimezoneSource(makeOpportunity({ dataset: "demo" }))).toBeNull();
  });
});

describe("staleDays", () => {
  const now = new Date("2026-12-13T12:00:00Z");
  it("counts days since the last check once it's over two weeks", () => {
    expect(staleDays({ dataset: "real", lastVerified: "2026-11-20" }, now)).toBe(23);
    expect(staleDays({ dataset: "auto", lastVerified: "2026-11-28" }, now)).toBe(15);
    expect(staleDays({ dataset: "real", lastVerified: "2026-11-29" }, now)).toBeNull();
  });
  it("never flags demo events", () => {
    expect(staleDays({ dataset: undefined, lastVerified: "2026-01-01" }, now)).toBeNull();
  });
});

describe("row formatting", () => {
  it("tile month and day come from the event's own timezone", () => {
    // 2027-01-17 02:00 UTC is still the 16th in Toronto.
    expect(startTile({ start: "2027-01-17T02:00:00Z", timezone: "America/Toronto" })).toEqual({ month: "JAN", day: "16" });
    expect(startTile({ start: "2027-03-05T09:00:00-05:00", timezone: "America/Toronto" })).toEqual({ month: "MAR", day: "5" });
  });

  it("compact dates drop the year, except across a year boundary", () => {
    const base = { timezone: "America/Toronto" };
    expect(formatEventDatesCompact(makeOpportunity({ ...base, start: "2027-01-16T09:00:00-05:00", end: "2027-01-17T17:00:00-05:00" }))).toBe("Jan 16–17");
    expect(formatEventDatesCompact(makeOpportunity({ ...base, start: "2027-01-16T09:00:00-05:00", end: "2027-01-16T17:00:00-05:00" }))).toBe("Jan 16");
    expect(formatEventDatesCompact(makeOpportunity({ ...base, start: "2026-12-14T09:00:00-05:00", end: "2027-01-17T17:00:00-05:00" }))).toBe("Dec 14, 2026–Jan 17, 2027");
  });

  it("apply-by says Not published, Closed or days left", () => {
    const at = (applicationDeadline: string | null) => describeDeadlineShort(getDeadlineStatus(makeOpportunity({ applicationDeadline }), NOW), NOW);
    expect(at(null)).toEqual({ text: "Not published", tone: "muted" });
    expect(at("2026-10-01T23:59:00-04:00")).toEqual({ text: "Closed", tone: "muted" });
    expect(at("2026-10-27T23:59:00-04:00")).toEqual({ text: "10d left", tone: "ok" });
    expect(at("2026-10-20T23:59:00-04:00").tone).toBe("warn");
  });

  it("fee is Free, an amount or Unknown (never a dash)", () => {
    const fee = (registrationFee: { amount: number; currency: string } | null) => registrationFeeShort(summarizeCosts(makeOpportunity({ registrationFee })));
    expect(fee({ amount: 0, currency: "CAD" })).toEqual({ text: "Free", kind: "free" });
    expect(fee({ amount: 25, currency: "CAD" })).toEqual({ text: "$25", kind: "paid" });
    expect(fee(null)).toEqual({ text: "Unknown", kind: "unknown" });
  });
});
