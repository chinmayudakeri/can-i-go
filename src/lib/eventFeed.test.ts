import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parseIcs } from "./calendar/parseIcs";
import { buildEventFeed, googleCalendarUrl } from "./eventFeed";
import { makeOpportunity } from "./testFixtures";

const NOW = new Date("2026-10-20T12:00:00Z");
const reparse = (text: string) => {
  const r = parseIcs(text, { calendarId: "feed", calendarName: "feed", timezone: "America/Toronto", now: NOW });
  if (!r.ok) throw new Error(JSON.stringify(r.report.errors));
  return r;
};

describe("buildEventFeed", () => {
  const real = makeOpportunity({ id: "real-maple", name: "Maple Hacks", dataset: "real" });

  it("lists reviewed events with their open deadlines", () => {
    const text = buildEventFeed([real], NOW);
    expect(text).toContain("X-WR-CALNAME:Can I Go? student events");
    expect(text).toContain("UID:real-maple-attend@can-i-go-feed");
    expect(text).not.toContain("TRANSP:OPAQUE");
    const titles = reparse(text).events.map((e) => e.title);
    expect(titles).toContain("Maple Hacks");
    expect(titles.some((t) => t.includes("Maple Hacks") && /deadline|Apply by/.test(t))).toBe(real.applicationDeadline !== null);
  });

  it("leaves out demo, auto-added and ended events, and passed deadlines", () => {
    const demo = makeOpportunity({ id: "demo-x", name: "Demo Hack", dataset: "demo" });
    const auto = makeOpportunity({ id: "auto-x", name: "Auto Hack", dataset: "auto" });
    const ended = makeOpportunity({ id: "real-old", name: "Old Hack", dataset: "real", start: "2026-09-01T09:00:00-04:00", end: "2026-09-02T17:00:00-04:00" });
    const closed = makeOpportunity({ id: "real-closed", name: "Closed Hack", dataset: "real", applicationDeadline: "2026-10-01T23:59:00-04:00" });
    const text = buildEventFeed([demo, auto, ended, closed], NOW);
    expect(text).not.toMatch(/Demo Hack|Auto Hack|Old Hack/);
    expect(text).toContain("SUMMARY:Closed Hack");
    expect(text).not.toContain("deadline@");
  });

  it("uses whole days when the hours aren't published", () => {
    const allDay = makeOpportunity({ id: "real-day", name: "Day Hack", dataset: "real", start: "2026-11-14T00:00:00-05:00", end: "2026-11-15T23:59:59-05:00" });
    const text = buildEventFeed([allDay], NOW);
    expect(text).toContain("DTSTART;VALUE=DATE:20261114");
    expect(text).toContain("DTEND;VALUE=DATE:20261116");
    expect(text).toContain("SUMMARY:Day Hack (hours not published)");
  });

  it("never touches the browser-only calendar or feasibility code", () => {
    const source = readFileSync(path.join(__dirname, "eventFeed.ts"), "utf8");
    expect(source).not.toMatch(/from\s+["'][^"']*(?:calendar|feasibility|zonedTime)/);
  });
});

describe("googleCalendarUrl", () => {
  it("fills Google Calendar's new-event form", () => {
    const o = makeOpportunity({ id: "real-maple", name: "Maple Hacks", dataset: "real", start: "2026-11-14T09:00:00-05:00", end: "2026-11-15T17:00:00-05:00" });
    const url = new URL(googleCalendarUrl(o));
    expect(url.origin + url.pathname).toBe("https://calendar.google.com/calendar/render");
    expect(url.searchParams.get("action")).toBe("TEMPLATE");
    expect(url.searchParams.get("text")).toBe("Maple Hacks");
    expect(url.searchParams.get("dates")).toBe("20261114T140000Z/20261115T220000Z");
    expect(url.searchParams.get("details")).toContain("Official page:");
  });

  it("uses whole days when the hours aren't published, and marks demo events", () => {
    const o = makeOpportunity({ name: "Day Hack", dataset: "demo", start: "2026-11-14T00:00:00-05:00", end: "2026-11-15T23:59:59-05:00" });
    const url = new URL(googleCalendarUrl(o));
    expect(url.searchParams.get("dates")).toBe("20261114/20261116");
    expect(url.searchParams.get("text")).toBe("[DEMO] Day Hack");
  });
});
