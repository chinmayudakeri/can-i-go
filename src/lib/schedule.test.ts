import { describe, expect, it } from "vitest";
import { scheduleRows } from "./schedule";
import { makeOpportunity } from "./testFixtures";

const sessions = [
  { start: "2026-11-14T13:00:00-05:00", end: "2026-11-14T14:30:00-05:00", label: "Hacking", mandatory: null },
  { start: "2026-11-14T09:00:00-05:00", end: "2026-11-14T10:00:00-05:00", label: "Opening ceremony", mandatory: true },
];

describe("scheduleRows", () => {
  it("is empty without sessions", () => {
    expect(scheduleRows(makeOpportunity({ attendanceSessions: undefined }))).toEqual([]);
  });

  it("shows time-ordered rows in the event's timezone with tags only when stated", () => {
    const o = makeOpportunity({ timezone: "America/Toronto", attendanceSessions: sessions });
    const rows = scheduleRows(o);
    expect(rows.map((r) => [r.day, r.time, r.label, r.tag])).toEqual([
      ["Sat, Nov 14", "9:00 AM – 10:00 AM EST", "Opening ceremony", "Required"],
      ["Sat, Nov 14", "1:00 PM – 2:30 PM EST", "Hacking", null],
    ]);
  });

  it("reads times in the event zone, not the offset the string was written with", () => {
    const o = makeOpportunity({
      timezone: "Asia/Kolkata",
      attendanceSessions: [{ start: "2026-11-14T12:00:00-05:00", end: "2026-11-14T13:00:00-05:00", label: null, mandatory: false }],
    });
    const [r] = scheduleRows(o);
    expect([r.time, r.label, r.tag]).toEqual(["10:30 PM – 11:30 PM GMT+5:30", "Session", "Optional"]);
  });

  it("names the end day when a session crosses midnight", () => {
    const o = makeOpportunity({
      timezone: "America/Toronto",
      attendanceSessions: [{ start: "2026-11-14T23:00:00-05:00", end: "2026-11-15T01:00:00-05:00", label: "Overnight hacking", mandatory: true }],
    });
    expect(scheduleRows(o)[0]).toMatchObject({ day: "Sat, Nov 14", time: "11:00 PM – Sun, Nov 15, 1:00 AM EST" });
  });

  it("pairs each quote with its own session even after sorting", () => {
    const o = makeOpportunity({
      attendanceSessions: sessions,
      evidence: {
        ...makeOpportunity().evidence,
        attendanceSessions: { quote: "x", sourceUrl: "https://e.org/s", sessionQuotes: [{ quote: "Hacking 1 PM" }, { quote: "Opening 9 AM", timeQuote: "9:00" }] },
      },
    });
    const rows = scheduleRows(o);
    expect(rows[0].evidence).toEqual({ quote: "Opening 9 AM", timeQuote: "9:00", sourceUrl: "https://e.org/s" });
    expect(rows[1].evidence?.quote).toBe("Hacking 1 PM");
    expect(scheduleRows(makeOpportunity({ attendanceSessions: sessions }))[0].evidence).toBeNull();
  });
});
