import { describe, expect, it } from "vitest";
import { buildOpportunity } from "./extract/extractOpportunity";
import { carryForward } from "./carryForward";
import { PAGE, PAGE_URL, goodResponse } from "./testFixtures";

const FETCHED = "2026-10-18T16:00:00.000Z";
const NONE = { value: null, quote: null, basis: null };
const listing = buildOpportunity(goodResponse(), PAGE, PAGE_URL, FETCHED).opportunity!;
/** The same page read again, but the model skipped the fee, food, deadline and the university rule. */
const lossy = buildOpportunity(
  goodResponse({ registrationFee: NONE, foodSupport: NONE, applicationDeadline: NONE, description: NONE, organizer: NONE, applyUrl: NONE }, { universities: NONE }),
  PAGE,
  PAGE_URL,
  "2026-11-01T16:00:00.000Z",
).opportunity!;

describe("carryForward", () => {
  it("keeps facts whose quotes are still on the page, with their evidence", () => {
    const { opportunity: o, carried } = carryForward(listing, lossy, PAGE);
    expect(carried).toEqual(["applicationDeadline", "registrationFee", "foodSupport", "eligibility.universities", "description", "organizer", "applyUrl"]);
    expect(o).toMatchObject({
      registrationFee: listing.registrationFee,
      foodSupport: "full",
      applicationDeadline: listing.applicationDeadline,
      exactCutoffUnknown: listing.exactCutoffUnknown,
      eligibility: { universities: "any" },
      description: listing.description,
      organizer: listing.organizer,
      applyUrl: listing.applyUrl,
      lastVerified: "2026-11-01",
    });
    expect(o.evidence.registrationFee).toEqual(listing.evidence.registrationFee);
  });

  it("keeps a stated location over an AI estimate (or none) while its quote is on the page, in the same zone", () => {
    const guessed = {
      ...lossy,
      location: { venue: null, city: "Kitchener", region: "ON", country: "Canada" },
      locationEstimate: { basis: "estimated by AI" as const, note: "x" },
      timezoneConfirmation: { basis: "estimated by AI" as const, note: "x", confirmedOn: "2026-11-01" },
      evidence: { ...lossy.evidence, location: undefined },
    };
    const { opportunity: o, carried } = carryForward(listing, guessed, PAGE);
    expect(carried).toContain("location");
    expect(o.location).toEqual(listing.location);
    expect(o.evidence.location).toEqual(listing.evidence.location);
    expect(o.locationEstimate).toBeUndefined();
    expect(o.timezoneConfirmation).toBeUndefined();
    expect(carryForward(listing, { ...guessed, location: null }, PAGE).opportunity.location).toEqual(listing.location);
    expect(carryForward(listing, guessed, PAGE.replace("Where: Fictional Hall, Waterloo, ON", "")).opportunity.location).toEqual(guessed.location);
    expect(carryForward(listing, { ...guessed, timezone: "America/Vancouver" }, PAGE).carried).not.toContain("location");
    expect(carryForward(listing, lossy, PAGE).carried).not.toContain("location");
  });

  it("drops facts the page no longer states", () => {
    const changed = PAGE.replace("Registration fee: none, participation is free.", "Registration details coming soon.").replace("All meals are provided.", "");
    const { opportunity: o, carried } = carryForward(listing, lossy, changed);
    expect(o.registrationFee).toBeNull();
    expect(o.foodSupport).toBeNull();
    expect(carried).not.toContain("registrationFee");
  });

  it("keeps a deadline that had already passed, even once the page takes it down", () => {
    const closed = PAGE.replace("Applications close November 1 at 11:59 PM ET.", "Applications are closed.");
    expect(carryForward(listing, lossy, closed, "2026-11-05T12:00:00.000Z").opportunity.applicationDeadline).toBe(listing.applicationDeadline);
    // Before it passed, a deadline the page no longer states is dropped.
    expect(carryForward(listing, lossy, closed, "2026-10-20T12:00:00.000Z").opportunity.applicationDeadline).toBeNull();
  });

  it("never overrides a value the new read has", () => {
    const { opportunity: o, carried } = carryForward(listing, listing, PAGE);
    expect(carried).toEqual([]);
    expect(o).toEqual(listing);
  });
});
