import { describe, expect, it } from "vitest";
import { buildOpportunity } from "./extract/extractOpportunity";
import { carryForward } from "./carryForward";
import { PAGE, PAGE_URL, PAGE_WITH_SCHEDULE, f, goodResponse, session } from "./testFixtures";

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

  it("keeps a verified time of day when the update only has the same day (CalgaryHacks)", () => {
    const dayOnly = buildOpportunity(
      goodResponse({ start: f("2026-11-14", "November 14–15, 2026"), end: f("2026-11-15", "November 14–15, 2026") }),
      PAGE,
      PAGE_URL,
      "2026-11-01T16:00:00.000Z",
    ).opportunity!;
    expect(dayOnly.start.slice(11, 19)).toBe("00:00:00");
    const { opportunity: o, carried } = carryForward(listing, dayOnly, PAGE);
    expect(carried).toEqual(expect.arrayContaining(["start", "end"]));
    expect([o.start, o.end]).toEqual([listing.start, listing.end]);
    expect(o.evidence.start).toEqual(listing.evidence.start);
    const moved = buildOpportunity(
      goodResponse({ start: f("2026-11-21", "November 21–22, 2026"), end: f("2026-11-22", "November 21–22, 2026") }),
      PAGE.replace("November 14–15, 2026, starting", "November 21–22, 2026, starting"),
      PAGE_URL,
      "2026-11-01T16:00:00.000Z",
    ).opportunity!;
    expect(carryForward(listing, moved, PAGE).carried).not.toContain("start");
    expect(carryForward(listing, dayOnly, PAGE.replace("starting at 9:00 AM ET and ending at 5:00 PM ET", "")).carried).not.toContain("start");
  });

  it("keeps the listing's AI timezone note when the re-read estimates the same zone", () => {
    const was = { basis: "estimated by AI" as const, note: "Held at the venue in Waterloo.", confirmedOn: "2026-10-18" };
    const now = { basis: "estimated by AI" as const, note: "The venue is in Waterloo, Ontario.", confirmedOn: "2026-11-01" };
    const o = carryForward({ ...listing, timezoneConfirmation: was }, { ...lossy, timezoneConfirmation: now }, PAGE).opportunity;
    expect(o.timezoneConfirmation).toEqual(was);
    const moved = carryForward({ ...listing, timezoneConfirmation: was }, { ...lossy, timezone: "America/Vancouver", timezoneConfirmation: now }, PAGE).opportunity;
    expect(moved.timezoneConfirmation).toEqual(now);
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

describe("carryForward: attendance sessions", () => {
  const withSessions = buildOpportunity(goodResponse({ attendanceSessions: [session()] }), PAGE_WITH_SCHEDULE, PAGE_URL, FETCHED).opportunity!;
  const without = buildOpportunity(goodResponse(), PAGE_WITH_SCHEDULE, PAGE_URL, "2026-11-01T16:00:00.000Z").opportunity!;

  it("keeps the listing's sessions, with their evidence, while every quote is still on the page", () => {
    const { opportunity: o, carried } = carryForward(withSessions, without, PAGE_WITH_SCHEDULE);
    expect(carried).toContain("attendanceSessions");
    expect(o.attendanceSessions).toEqual(withSessions.attendanceSessions);
    expect(o.evidence.attendanceSessions).toEqual(withSessions.evidence.attendanceSessions);
  });

  it("drops them when a quote left the page, or the zone, start or end changed", () => {
    expect(carryForward(withSessions, without, PAGE).opportunity.attendanceSessions).toBeUndefined();
    expect(carryForward(withSessions, { ...without, timezone: "America/Vancouver" }, PAGE_WITH_SCHEDULE).carried).not.toContain("attendanceSessions");
    expect(carryForward(withSessions, { ...without, end: "2026-11-15T18:00:00-05:00" }, PAGE_WITH_SCHEDULE).carried).not.toContain("attendanceSessions");
  });

  it("keeps the update's own sessions when it has some", () => {
    const { opportunity: o, carried } = carryForward(withSessions, withSessions, PAGE_WITH_SCHEDULE);
    expect(carried).not.toContain("attendanceSessions");
    expect(o.attendanceSessions).toEqual(withSessions.attendanceSessions);
  });
});
