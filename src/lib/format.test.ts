import { describe, expect, it } from "vitest";
import { describeTimezoneSource, formatPlace, locationUnknown, staleDays, trustOf } from "./format";
import { explainRelevance } from "./relevance";
import { summarizeCosts } from "./costs";
import { makeOpportunity, makeProfile } from "./testFixtures";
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
