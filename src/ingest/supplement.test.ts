import { describe, expect, it } from "vitest";
import { buildOpportunity } from "./extract/extractOpportunity";
import { applySupplement, buildSupplement } from "./supplement";
import { PAGE, PAGE_URL, f, goodResponse } from "./testFixtures";

const FETCHED = "2026-10-18T16:00:00.000Z";
const NONE = { value: null, quote: null, basis: null };

/** The listing as first approved: dates and place, but no deadline, fee, team size or eligibility. */
function sparseListing() {
  const raw = goodResponse(
    { applicationDeadline: NONE, registrationFee: NONE, teamSize: NONE, foodSupport: NONE, travelSupport: NONE, applyUrl: NONE },
    { studentStatusRequired: NONE, universities: NONE, experienceLevels: NONE },
  );
  const { opportunity } = buildOpportunity(raw, PAGE, PAGE_URL, FETCHED);
  if (!opportunity) throw new Error("fixture listing didn't build");
  return opportunity;
}

const FAQ_URL = "https://maple.example/faq";
const FAQ = `Maple Hacks FAQ
When do applications close?
Applications close October 30 at 11:59 PM ET.
How much does it cost?
Registration fee: none, participation is free.
How big can teams be?
Teams can have up to four people.
Who can apply?
Open to all university students.
Do I need to be a student?
Yes, you must be a current university student.`;

/** A model response for the FAQ: it can't see dates or a venue, so those are null. */
function faqResponse(overrides: Record<string, unknown> = {}) {
  return {
    ...goodResponse(
      {
        name: f("Maple Hacks", "Maple Hacks FAQ"),
        organizer: NONE,
        description: NONE,
        type: NONE,
        format: NONE,
        location: NONE,
        start: NONE,
        end: NONE,
        applicationDeadline: f("2026-10-30T23:59", "Applications close October 30 at 11:59 PM ET."),
        applyUrl: NONE,
        teamSize: f({ min: 1, max: 4 }, "Teams can have up to four people."),
        foodSupport: NONE,
        travelSupport: NONE,
        beginnerFriendly: NONE,
      },
      {
        studentStatusRequired: f(true, "Yes, you must be a current university student."),
        universities: f({ openToAll: true, list: [] }, "Open to all university students."),
        experienceLevels: NONE,
      },
    ),
    ...overrides,
  };
}

const build = (raw: unknown, text = FAQ, url = FAQ_URL, listing = sparseListing()) => buildSupplement(raw, text, url, FETCHED, listing);

describe("buildSupplement", () => {
  it("fills only the fields the listing is missing, each with its own quote", () => {
    const listing = sparseListing();
    const r = build(faqResponse(), FAQ, FAQ_URL, listing);
    expect(r.rejectReason).toBeNull();
    expect(r.patch!.filled).toEqual(["registrationFee", "teamSize", "eligibility.studentStatusRequired", "eligibility.universities", "applicationDeadline"]);
    const o = r.opportunity!;
    expect(o).toMatchObject({
      id: listing.id,
      name: listing.name,
      start: listing.start,
      end: listing.end,
      applicationDeadline: "2026-10-30T23:59:00-04:00",
      exactCutoffUnknown: false,
      registrationFee: { amount: 0, currency: "CAD" },
      teamSize: { min: 1, max: 4 },
      eligibility: { studentStatusRequired: true, universities: "any" },
      sourceUrls: [PAGE_URL, FAQ_URL],
    });
    expect(o.evidence.applicationDeadline).toEqual({ quote: "Applications close October 30 at 11:59 PM ET.", sourceUrl: FAQ_URL, basis: "stated" });
    // Evidence from the original page is kept.
    expect(o.evidence.start?.sourceUrl).toBe(PAGE_URL);
  });

  it("never overwrites a value the listing already has", () => {
    const base = sparseListing();
    const listing = {
      ...base,
      registrationFee: { amount: 20, currency: "CAD" },
      evidence: { ...base.evidence, registrationFee: { quote: "Registration: C$20", sourceUrl: PAGE_URL, basis: "stated" as const } },
    };
    const r = build(faqResponse(), FAQ, FAQ_URL, listing);
    expect(r.patch!.filled).not.toContain("registrationFee");
    expect(r.opportunity!.registrationFee).toEqual({ amount: 20, currency: "CAD" });
  });

  it("lets a deadline without a year take it from the listing's dates", () => {
    const text = FAQ.replace("Applications close October 30 at 11:59 PM ET.", "Applications close October 30.");
    const r = build(faqResponse({ applicationDeadline: f("2026-10-30", "Applications close October 30.") }), text);
    expect(r.opportunity).toMatchObject({ applicationDeadline: "2026-10-30T23:59:59-04:00", exactCutoffUnknown: true });
  });

  it("drops a deadline after the event ends", () => {
    const text = `${FAQ}\nLate applications: December 1, 2026.`;
    const r = build(faqResponse({ applicationDeadline: f("2026-12-01", "Late applications: December 1, 2026.") }), text);
    expect(r.patch!.filled).not.toContain("applicationDeadline");
    expect(r.fields.find((x) => x.field === "applicationDeadline")).toMatchObject({ status: "discarded" });
  });

  it("refuses a page on another site that doesn't name the event", () => {
    const r = build(faqResponse({ name: NONE }), FAQ, "https://other.example/faq");
    expect(r.opportunity).toBeNull();
    expect(r.rejectReason).toMatch(/website/);
  });

  it("accepts a page on another site that names the event", () => {
    const r = build(faqResponse(), FAQ, "https://other.example/faq");
    expect(r.rejectReason).toBeNull();
  });

  it("accepts another site whose event has the same start date and first name word", () => {
    const text = `${FAQ.replace("Maple Hacks FAQ", "Maple 2026 is coming")}\nWhen: November 14–15, 2026`;
    const r = build(faqResponse({ name: f("Maple", "Maple 2026 is coming"), start: f("2026-11-14", "When: November 14–15, 2026") }), text, "https://other.example/");
    expect(r.rejectReason).toBeNull();
    // Without the matching start date it isn't enough.
    const noDate = build(faqResponse({ name: f("Maple", "Maple 2026 is coming") }), text, "https://other.example/");
    expect(noDate.rejectReason).toMatch(/website/);
  });

  it("refuses a page about another edition (different start date)", () => {
    const text = `${FAQ}\nWhen: November 13–14, 2027`;
    const r = build(faqResponse({ start: f("2027-11-13", "When: November 13–14, 2027") }), text);
    expect(r.opportunity).toBeNull();
    expect(r.rejectReason).toMatch(/start date/);
  });

  it("reads the page as about the listing even if the model says it isn't one event", () => {
    const r = build(faqResponse({ isEvent: false }));
    expect(r.rejectReason).toBeNull();
  });

  it("rejects a page that adds nothing new", () => {
    const listing = sparseListing();
    const full = applySupplement(listing, build(faqResponse(), FAQ, FAQ_URL, listing).patch!);
    const r = build(faqResponse(), FAQ, FAQ_URL, full.opportunity!);
    expect(r.opportunity).toBeNull();
    expect(r.rejectReason).toMatch(/nothing/);
  });

  it("replaces an AI-estimated location with a stated one in the same timezone", () => {
    const listing = {
      ...sparseListing(),
      location: { venue: "Somewhere", city: "Waterloo", region: "ON", country: null },
      locationEstimate: { basis: "estimated by AI" as const, note: "guess" },
      timezoneConfirmation: { basis: "estimated by AI" as const, note: "guess", confirmedOn: "2026-10-18" },
    };
    const text = `${FAQ}\nWhere: Fictional Hall, Waterloo, ON`;
    const r = build(faqResponse({ location: f({ venue: "Fictional Hall", city: "Waterloo", region: "ON", country: null }, "Where: Fictional Hall, Waterloo, ON") }), text, FAQ_URL, listing);
    expect(r.opportunity!.location).toEqual({ venue: "Fictional Hall", city: "Waterloo", region: "ON", country: null });
    expect(r.opportunity!.locationEstimate).toBeUndefined();
    expect(r.opportunity!.timezoneConfirmation).toBeUndefined();
  });

  it("keeps a stated location even if the details page names another", () => {
    const text = `${FAQ}\nWhere: Other Hall, Waterloo, ON`;
    const r = build(faqResponse({ location: f({ venue: "Other Hall", city: "Waterloo", region: "ON", country: null }, "Where: Other Hall, Waterloo, ON") }), text);
    expect(r.opportunity!.location?.venue).toBe("Fictional Hall");
  });
});

describe("applySupplement", () => {
  it("skips fields that were filled since the page was read", () => {
    const listing = sparseListing();
    const { patch } = build(faqResponse(), FAQ, FAQ_URL, listing);
    const changed = { ...listing, teamSize: { min: 2, max: 5 } };
    const r = applySupplement(changed, patch!);
    expect(r.opportunity!.teamSize).toEqual({ min: 2, max: 5 });
    expect("applied" in r && r.applied).not.toContain("teamSize");
  });
});
