import { describe, expect, it } from "vitest";
import { makeOpportunity } from "@/lib/testFixtures";
import { dedupeKey, dedupeListings, listingId, localStartDate, mergeOpportunities, normalizeName, upsertListing } from "./dedupe";

const real = (overrides: Parameters<typeof makeOpportunity>[0] = {}) =>
  makeOpportunity({ id: "real-maple-hacks-2026-11-14", name: "Maple Hacks 2026", ...overrides });

describe("normalizeName", () => {
  it("ignores case, accents, punctuation and years", () => {
    expect(normalizeName("Maple Hacks 2026!")).toBe("maple hacks");
    expect(normalizeName("  MAPLE   hacks ")).toBe("maple hacks");
    expect(normalizeName("Hack'n Québec — 2027")).toBe("hackn quebec");
    expect(normalizeName("Team 404 Hacks")).toBe("team 404 hacks");
  });
});

describe("dedupe keys and ids", () => {
  it("uses the start date in the event's own timezone", () => {
    const late = { start: "2026-11-14T23:30:00Z", timezone: "Etc/UTC" };
    expect(localStartDate(late)).toBe("2026-11-14");
    expect(localStartDate({ ...late, timezone: "Asia/Tokyo" })).toBe("2026-11-15");
  });

  it("treats the same name on the same date as one event", () => {
    expect(dedupeKey(real())).toBe(dedupeKey(real({ name: "MAPLE HACKS" })));
    expect(dedupeKey(real())).not.toBe(dedupeKey(real({ start: "2027-11-14T09:00:00-05:00", end: "2027-11-14T17:00:00-05:00" })));
  });

  it("builds real- ids", () => {
    expect(listingId(real())).toBe("real-maple-hacks-2026-11-14");
  });
});

describe("mergeOpportunities", () => {
  const older = real({ sourceUrl: "https://a.example/maple", lastVerified: "2026-10-01", registrationFee: { amount: 10, currency: "CAD" } });
  const newer = real({ id: "real-other", sourceUrl: "https://b.example/maple", sourceUrls: ["https://c.example/maple"], lastVerified: "2026-10-15", registrationFee: { amount: 15, currency: "CAD" } });

  it("keeps every source URL and the latest verification date", () => {
    const { merged } = mergeOpportunities(older, newer);
    expect(merged.sourceUrls).toEqual(["https://b.example/maple", "https://c.example/maple", "https://a.example/maple"]);
    expect(merged.lastVerified).toBe("2026-10-15");
    expect(merged.id).toBe(older.id);
  });

  it("takes values (and their evidence) from the more recently verified record, whichever side it's on", () => {
    expect(mergeOpportunities(older, newer).merged.registrationFee?.amount).toBe(15);
    const { merged, conflicts } = mergeOpportunities(newer, older);
    expect(merged.registrationFee?.amount).toBe(15);
    expect(merged.lastVerified).toBe("2026-10-15");
    expect(merged.sourceUrl).toBe("https://b.example/maple");
    expect(conflicts).toEqual(["registrationFee"]);
  });
});

describe("mergeOpportunities and details pages", () => {
  const FAQ = "https://a.example/faq";
  const listing = real({
    sourceUrl: "https://a.example/maple",
    sourceUrls: ["https://a.example/maple", FAQ],
    lastVerified: "2026-10-01",
    registrationFee: { amount: 0, currency: "CAD" },
    evidence: { ...real().evidence, registrationFee: { quote: "Free to attend.", sourceUrl: FAQ, basis: "stated" } },
  });

  it("keeps a value a details page verified when the re-read main page doesn't state it", () => {
    const reread = real({ sourceUrl: "https://a.example/maple", lastVerified: "2026-11-01", registrationFee: null, evidence: { ...real().evidence, registrationFee: undefined } });
    const { merged, conflicts } = mergeOpportunities(listing, reread);
    expect(merged.registrationFee).toEqual({ amount: 0, currency: "CAD" });
    expect(merged.evidence.registrationFee?.sourceUrl).toBe(FAQ);
    expect(conflicts).not.toContain("registrationFee");
  });

  it("lets the main page's own newer value win, and drops values its own page no longer states", () => {
    const reread = real({ sourceUrl: "https://a.example/maple", lastVerified: "2026-11-01", registrationFee: { amount: 5, currency: "CAD" } });
    expect(mergeOpportunities(listing, reread).merged.registrationFee?.amount).toBe(5);
    const own = { ...listing, evidence: { ...listing.evidence, registrationFee: { quote: "Free to attend.", sourceUrl: "https://a.example/maple", basis: "stated" as const } } };
    const gone = real({ sourceUrl: "https://a.example/maple", lastVerified: "2026-11-01", registrationFee: null });
    expect(mergeOpportunities(own, gone).merged.registrationFee).toBeNull();
  });
});

describe("upsertListing", () => {
  it("adds new events and merges duplicates", () => {
    const first = upsertListing([], real({ sourceUrl: "https://a.example/maple", lastVerified: "2026-10-01" }));
    expect(first).toMatchObject({ action: "added", id: "real-maple-hacks-2026-11-14" });
    expect(first.listings[0].sourceUrls).toEqual(["https://a.example/maple"]);

    const second = upsertListing(first.listings, real({ name: "Maple Hacks", sourceUrl: "https://b.example/maple", lastVerified: "2026-10-12" }));
    expect(second.action).toBe("updated");
    expect(second.listings).toHaveLength(1);
    expect(second.listings[0].sourceUrls).toEqual(["https://b.example/maple", "https://a.example/maple"]);
    expect(second.listings[0].lastVerified).toBe("2026-10-12");
  });

  it("updates the listing with the same id when the event was renamed (an approved update)", () => {
    const listed = [real({ lastVerified: "2026-10-01" })];
    const renamed = upsertListing(listed, real({ name: "MapleHacks Weekend", lastVerified: "2026-10-12" }));
    expect(renamed).toMatchObject({ action: "updated", id: "real-maple-hacks-2026-11-14" });
    expect(renamed.listings).toHaveLength(1);
    expect(renamed.listings[0].name).toBe("MapleHacks Weekend");
    expect(upsertListing(listed, real({ id: "real-other", name: "MapleHacks Weekend" })).listings).toHaveLength(2);
  });

  it("collapses duplicates within a list", () => {
    const list = dedupeListings([
      real({ sourceUrl: "https://a.example/1" }),
      real({ id: "real-x", name: "maple hacks", sourceUrl: "https://b.example/2" }),
      real({ id: "real-other-event", name: "Other Event" }),
    ]);
    expect(list.map((o) => o.name)).toEqual(["maple hacks", "Other Event"]);
    expect(list[0].sourceUrls).toHaveLength(2);
  });
});

describe("mergeOpportunities: attendance sessions", () => {
  const sessions = [{ start: "2026-11-14T09:00:00-05:00", end: "2026-11-14T10:00:00-05:00", label: "Opening ceremony", mandatory: true }];
  const faq = "https://maple.example/schedule";
  const withSessions = real({ attendanceSessions: sessions, lastVerified: "2026-10-01", evidence: { attendanceSessions: { quote: "q", sourceUrl: faq, sessionQuotes: [{ quote: "q" }] } } });
  const newer = real({ lastVerified: "2026-11-01" });

  it("keeps sessions verified on a page the newer record didn't read, and reports them as a change when dropped", () => {
    const { merged } = mergeOpportunities(withSessions, newer);
    expect(merged.attendanceSessions).toEqual(sessions);
    expect(merged.evidence.attendanceSessions?.sourceUrl).toBe(faq);
  });

  it("takes the newer record's own sessions, or drops sessions from a page it did read or outside its span", () => {
    const own = real({ lastVerified: "2026-11-01", attendanceSessions: [{ ...sessions[0], label: "Kickoff" }], evidence: { attendanceSessions: { quote: "k", sourceUrl: "https://maple.example/", sessionQuotes: [{ quote: "k" }] } } });
    expect(mergeOpportunities(withSessions, own).merged.attendanceSessions![0].label).toBe("Kickoff");
    const samePage = { ...withSessions, evidence: { attendanceSessions: { quote: "q", sourceUrl: newer.sourceUrl, sessionQuotes: [{ quote: "q" }] } } };
    const dropped = mergeOpportunities(samePage, newer);
    expect(dropped.merged.attendanceSessions).toBeUndefined();
    expect(dropped.conflicts).toContain("attendanceSessions");
    const shorter = { ...newer, end: "2026-11-14T09:30:00-05:00" };
    expect(mergeOpportunities(withSessions, shorter).merged.attendanceSessions).toBeUndefined();
  });
});
