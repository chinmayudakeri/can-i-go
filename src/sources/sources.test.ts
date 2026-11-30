import { describe, expect, it } from "vitest";
import { getDeadlineStatus } from "@/lib/deadline";
import { summarizeCosts } from "@/lib/costs";
import { NOW, makeOpportunity } from "@/lib/testFixtures";
import { InvalidOpportunityError, parseOpportunities } from "@/lib/validate";
import type { Opportunity } from "@/lib/types";
import { AutoSource } from "./autoSource";
import { DemoSource } from "./demoSource";
import { RealSource } from "./realSource";
import { CombinedSource, type OpportunitySource } from "./index";

const fixed = (name: string, opps: Opportunity[]): OpportunitySource => ({
  name,
  getOpportunities: async () => opps,
});

describe("DemoSource", () => {
  it("loads valid, clearly fictional demo events", async () => {
    const opps = await new DemoSource().getOpportunities();
    expect(opps.length).toBeGreaterThanOrEqual(10);
    for (const o of opps) {
      expect(o.name).toMatch(/\(Demo\)/);
      expect(o.organizer).toMatch(/fictional/);
      expect(new URL(o.officialUrl).hostname).toBe("example.org");
      for (const m of [o.registrationFee, o.travelCostEstimate]) if (m) expect(m.currency).toBe("CAD");
    }
  });

  it("writes every date with the UTC offset its timezone actually has on that date", async () => {
    const offsetIn = (timeZone: string, iso: string) => {
      const name = new Intl.DateTimeFormat("en-CA", { timeZone, timeZoneName: "longOffset" })
        .formatToParts(new Date(iso))
        .find((p) => p.type === "timeZoneName")!.value;
      return name === "GMT" ? "+00:00" : name.replace("GMT", "");
    };
    for (const o of await new DemoSource().getOpportunities()) {
      for (const iso of [o.start, o.end, o.applicationDeadline]) {
        if (iso) expect(`${o.id} ${iso.slice(-6)}`).toBe(`${o.id} ${offsetIn(o.timezone, iso)}`);
      }
    }
  });

  it("covers the edge cases the UI must handle", async () => {
    const opps = await new DemoSource().getOpportunities();
    const kinds = opps.map((o) => getDeadlineStatus(o, NOW).kind);
    expect(kinds).toContain("passed");
    expect(kinds).toContain("unknown");
    expect(kinds).toContain("uncertain");
    expect(opps.some((o) => !summarizeCosts(o).complete)).toBe(true);
    expect(opps.some((o) => o.eligibility.universities === null)).toBe(true);
    expect(opps.some((o) => o.format === "online")).toBe(true);
    expect(opps.some((o) => o.format === "hybrid")).toBe(true);
  });
});

describe("RealSource", () => {
  it("loads reviewed listings (none yet) and stamps them as real", async () => {
    const opps = await new RealSource().getOpportunities();
    expect(Array.isArray(opps)).toBe(true);
    for (const o of opps) {
      expect(o.dataset).toBe("real");
      expect(o.id).toMatch(/^real-/);
    }
  });

  it("keeps demo and real data apart: demo events are stamped demo, ids never overlap", async () => {
    const demo = await new DemoSource().getOpportunities();
    const real = await new RealSource().getOpportunities();
    expect(demo.every((o) => o.dataset === "demo" && o.id.startsWith("demo-"))).toBe(true);
    expect(real.some((o) => demo.some((d) => d.id === o.id))).toBe(false);
  });
});

describe("AutoSource", () => {
  it("stamps every auto-added listing as auto, never real, with auto- ids", async () => {
    const auto = await new AutoSource().getOpportunities();
    const real = await new RealSource().getOpportunities();
    for (const o of auto) {
      expect(o.dataset).toBe("auto");
      expect(o.id).toMatch(/^auto-/);
    }
    expect(auto.some((o) => real.some((r) => r.id === o.id))).toBe(false);
  });
});

describe("CombinedSource", () => {
  it("merges sources and lets later ones win on duplicate ids", async () => {
    const a = makeOpportunity({ id: "x", name: "Old" });
    const b = makeOpportunity({ id: "x", name: "New" });
    const c = makeOpportunity({ id: "y" });
    const merged = await new CombinedSource([fixed("A", [a]), fixed("B", [b, c])]).getOpportunities();
    expect(merged.map((o) => [o.id, o.name])).toEqual([
      ["x", "New"],
      ["y", "Test Event"],
    ]);
  });

  it("fails loudly if any source fails", async () => {
    const broken: OpportunitySource = { name: "Broken", getOpportunities: () => Promise.reject(new Error("down")) };
    await expect(new CombinedSource([fixed("A", []), broken]).getOpportunities()).rejects.toThrow("down");
  });
});

describe("parseOpportunities", () => {
  it("accepts an in-person event whose source doesn't state a location", () => {
    expect(parseOpportunities([{ ...makeOpportunity(), format: "in-person", location: null }], "Test")[0].location).toBeNull();
  });

  it("rejects non-arrays and malformed events with a useful message", () => {
    expect(() => parseOpportunities({}, "Test")).toThrow(InvalidOpportunityError);
    expect(() => parseOpportunities([{ ...makeOpportunity(), start: "nope" }], "Test")).toThrow(/test-event.*start/);
    expect(() => parseOpportunities([makeOpportunity(), makeOpportunity()], "Test")).toThrow(/duplicate id/);
    expect(() => parseOpportunities([{ ...makeOpportunity(), location: { venue: null, city: null, region: "ON", country: null } }], "Test")).toThrow(/venue or a city/);
    const badProgram = makeOpportunity({ eligibility: { ...makeOpportunity().eligibility, programs: ["Engineering" as never] } });
    expect(() => parseOpportunities([badProgram], "Test")).toThrow(/unknown program.*"Engineering"/);
  });
});
