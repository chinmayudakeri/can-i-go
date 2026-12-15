import { describe, expect, it } from "vitest";
import { makeOpportunity } from "@/lib/testFixtures";
import { recheckUrls } from "./recheck";
import type { ItemState } from "./types";

const entry = (extra: Partial<ItemState>): ItemState => ({ textHash: "h", lastFetched: "2026-12-01T00:00:00Z", outcome: "approved", ...extra });

describe("recheckUrls", () => {
  const upcoming = makeOpportunity({ id: "real-a", start: "2027-01-10T09:00:00-05:00", end: "2027-01-11T17:00:00-05:00", sourceUrl: "https://a.example/", sourceUrls: ["https://a.example/", "https://a.example/rules"] });
  const past = makeOpportunity({ id: "real-old", start: "2026-10-01T09:00:00-04:00", end: "2026-10-02T17:00:00-04:00", sourceUrl: "https://old.example/" });

  it("reads each recorded page by the URL it was first read from, details pages included", () => {
    const state = {
      "page:https://a.example/": entry({ listingId: "real-a" }),
      "page:https://a.example/#details": entry({ outcome: "rejected", supplementOf: "real-a" }),
      "page:https://a.example/rules.html": entry({ supplementOf: "real-a" }),
      "page:https://other.example/": entry({ outcome: "rejected" }),
    };
    expect(recheckUrls([upcoming], state, "2026-12-15")).toEqual(["https://a.example/", "https://a.example/rules.html"]);
  });

  it("falls back to source URLs when nothing is recorded, and skips events that are over", () => {
    expect(recheckUrls([upcoming, past], {}, "2026-12-15")).toEqual(["https://a.example/", "https://a.example/rules"]);
  });
});
