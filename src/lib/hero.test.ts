import { describe, expect, it } from "vitest";
import { closingNext, heroStats } from "./hero";
import { NOW, makeOpportunity } from "./testFixtures";

const day = (n: number) => new Date(NOW.getTime() + n * 86_400_000).toISOString();
const ev = (id: string, startIn: number, over: Parameters<typeof makeOpportunity>[0] = {}) =>
  makeOpportunity({ id, name: id, dataset: "real", start: day(startIn), end: day(startIn + 2), applicationDeadline: null, registrationFee: null, beginnerFriendly: false, ...over });

describe("heroStats", () => {
  it("counts only non-demo events that haven't ended", () => {
    const stats = heroStats(
      [ev("real", 5), ev("auto", 6, { dataset: "auto" }), ev("demo", 7, { dataset: "demo" }), ev("over", -10)],
      NOW,
    );
    expect(stats.upcoming).toBe(2);
  });

  it("an event in progress is upcoming but doesn't start within 30 days", () => {
    const stats = heroStats([ev("now", -1, { end: day(3) })], NOW);
    expect(stats.upcoming).toBe(1);
    expect(stats.startingSoon).toBe(0);
  });

  it("counts a stated, unpassed deadline as open to apply; no deadline or a passed one is not", () => {
    const stats = heroStats(
      [
        ev("open", 20, { applicationDeadline: day(5) }),
        ev("none", 20),
        ev("passed", 20, { applicationDeadline: day(-1) }),
        ev("today-unknown-time", 20, { applicationDeadline: day(0.5), exactCutoffUnknown: true }),
      ],
      NOW,
    );
    expect(stats.openToApply).toBe(2);
  });

  it("starting within 30 days includes day 30 and excludes day 31", () => {
    const stats = heroStats([ev("a", 1), ev("b", 30), ev("c", 31)], NOW);
    expect(stats.startingSoon).toBe(2);
  });

  it("free means a stated fee of 0; an unknown fee is never free", () => {
    const stats = heroStats(
      [ev("free", 5, { registrationFee: { amount: 0, currency: "CAD" } }), ev("paid", 5, { registrationFee: { amount: 10, currency: "CAD" } }), ev("unknown", 5)],
      NOW,
    );
    expect(stats.free).toBe(1);
  });

  it("beginner friendly counts only true, not unknown", () => {
    const stats = heroStats([ev("y", 5, { beginnerFriendly: true }), ev("n", 5, { beginnerFriendly: false }), ev("u", 5, { beginnerFriendly: null })], NOW);
    expect(stats.beginnerFriendly).toBe(1);
  });
});

describe("closingNext", () => {
  it("lists open deadlines soonest first, at most six, and skips demo events", () => {
    const opps = [
      ...[9, 3, 20, 1, 40, 5, 7, 15].map((d) => ev(`e${d}`, 60, { applicationDeadline: day(d) })),
      ev("demo", 60, { dataset: "demo", applicationDeadline: day(0.2) }),
    ];
    const { entries } = closingNext(opps, NOW);
    expect(entries.map((e) => e.opportunity.id)).toEqual(["e1", "e3", "e5", "e7", "e9", "e15"]);
  });

  it("marks deadlines within 14 days as soon and fills the meter more the closer it is", () => {
    const { entries } = closingNext([ev("near", 60, { applicationDeadline: day(2.5) }), ev("far", 60, { applicationDeadline: day(30.5) })], NOW);
    expect(entries.map((e) => [e.daysLeft, e.soon])).toEqual([
      [2, true],
      [30, false],
    ]);
    expect(entries[0].meter).toBeGreaterThan(entries[1].meter);
    expect(entries.every((e) => e.meter >= 6 && e.meter <= 100)).toBe(true);
  });

  it("counts upcoming events with no published deadline, and never lists them or passed deadlines", () => {
    const { entries, noDeadline } = closingNext(
      [ev("a", 20), ev("b", 20), ev("passed", 20, { applicationDeadline: day(-3) }), ev("over", -10), ev("open", 20, { applicationDeadline: day(4) })],
      NOW,
    );
    expect(entries.map((e) => e.opportunity.id)).toEqual(["open"]);
    expect(noDeadline).toBe(2);
  });

  it("is empty when no deadline is open", () => {
    expect(closingNext([ev("a", 20)], NOW)).toEqual({ entries: [], noDeadline: 1 });
  });
});
