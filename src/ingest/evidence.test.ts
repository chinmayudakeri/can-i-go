import { describe, expect, it } from "vitest";
import {
  nameYearContext,
  checkAttendanceSession,
  checkMandatory,
  checkDate,
  checkDeadlineTopic,
  checkLocation,
  checkMoney,
  checkPrograms,
  checkRequirement,
  checkStudentStatus,
  checkSupport,
  checkTeamSize,
  checkTimeZone,
  checkUrlInText,
  checkValueInQuote,
  findOneDayStatement,
  currenciesIn,
  quoteAppearsIn,
  verifyField,
  type ExtractedField,
} from "./evidence";

const PAGE = `Maple Hacks 2026
Join us November 14–15, 2026 at Fictional Hall, Waterloo.
Applications close November 1 at 11:59 PM ET.
Registration fee: C$25 per hacker.
Open to all university students. Teams of up to 4.
Travel reimbursements up to $50 are available.
Links:
- Apply: https://maple.example/apply`;

const field = <T>(value: T, quote: string | null, basis: "stated" | "inferred" | null = "stated"): ExtractedField<T> => ({ value, quote, basis });

describe("verifyField", () => {
  it("keeps a stated value whose quote is in the page", () => {
    const r = verifyField("eligibility.studentStatusRequired", field(true, "Open to all university students."), { text: PAGE });
    expect(r).toMatchObject({ status: "kept", value: true, basis: "stated" });
  });

  it("discards a value whose quote is not in the page text", () => {
    const r = verifyField("applicationDeadline", field("2026-11-01", "Applications close November 1, 2026."), { text: PAGE });
    expect(r).toMatchObject({ status: "discarded", value: null, proposed: "2026-11-01", reason: expect.stringMatching(/verbatim/) });
  });

  it("matches verbatim modulo spaces within a line, but is case-sensitive", () => {
    expect(quoteAppearsIn("Applications   close  November 1", PAGE)).toBe(true);
    expect(quoteAppearsIn("applications close november 1", PAGE)).toBe(false);
  });

  it("discards missing, empty and too-short quotes", () => {
    expect(verifyField("start", field("2026-11-14", null), { text: PAGE })).toMatchObject({ status: "discarded", reason: "no supporting quote" });
    expect(verifyField("start", field("2026-11-14", "   "), { text: PAGE })).toMatchObject({ status: "discarded" });
    expect(verifyField("start", field("2026-11-14", "2026"), { text: PAGE })).toMatchObject({ reason: expect.stringMatching(/shorter/) });
  });

  it("drops inferred values for decision fields, but allows them for descriptive ones", () => {
    const quote = "Open to all university students.";
    for (const decision of ["eligibility.universities", "registrationFee", "start", "applicationDeadline", "travelSupport"]) {
      expect(verifyField(decision, field("any", quote, "inferred"), { text: PAGE })).toMatchObject({
        status: "discarded",
        reason: expect.stringMatching(/must be stated/),
      });
    }
    expect(verifyField("type", field("hackathon", "Maple Hacks 2026", "inferred"), { text: PAGE })).toMatchObject({ status: "kept", basis: "inferred" });
    expect(verifyField("name", field("Maple Hacks", "Maple Hacks 2026", "inferred"), { text: PAGE })).toMatchObject({ status: "discarded" });
  });

  it("rejects an unknown basis", () => {
    const bad = { value: true, quote: "Open to all university students.", basis: "guessed" } as unknown as ExtractedField<boolean>;
    expect(verifyField("beginnerFriendly", bad, { text: PAGE })).toMatchObject({ status: "discarded", basis: null });
  });

  it("treats a null value as missing, never as a match", () => {
    expect(verifyField("registrationFee", field(null, null), { text: PAGE })).toEqual({ status: "missing", value: null });
    expect(verifyField("registrationFee", undefined, { text: PAGE })).toEqual({ status: "missing", value: null });
  });

  it("runs the value check and keeps its adjusted value", () => {
    const quote = "Applications close November 1 at 11:59 PM ET.";
    const yearContext = ["Join us November 14–15, 2026 at Fictional Hall, Waterloo."];
    const ok = verifyField("applicationDeadline", field("2026-11-01T23:59", quote), { text: PAGE, check: (v, q) => checkDate(v, q, yearContext) });
    expect(ok).toMatchObject({ status: "kept", value: "2026-11-01T23:59" });
    const wrong = verifyField("applicationDeadline", field("2026-11-02", quote), { text: PAGE, check: (v, q) => checkDate(v, q, yearContext) });
    expect(wrong).toMatchObject({ status: "discarded", reason: expect.stringMatching(/does not state 2026-11-02/) });
  });
});

describe("checkSupport", () => {
  const levels = ["full", "partial", "none"] as const;
  it("needs a quote about that kind of support", () => {
    expect(checkSupport("food", levels)("full", "All meals are provided.").ok).toBe(true);
    expect(checkSupport("lodging", levels)("full", "All meals are provided.").ok).toBe(false);
    expect(checkSupport("travel", levels)("partial", "Travel reimbursements up to $50 are available.").ok).toBe(true);
    expect(checkSupport("travel", levels)("partial", "Free swag for everyone!").ok).toBe(false);
  });
  it("needs negative wording for none", () => {
    expect(checkSupport("lodging", levels)("none", "We do not provide overnight accommodation.").ok).toBe(true);
    expect(checkSupport("lodging", levels)("none", "We don't offer hotels.").ok).toBe(true);
    expect(checkSupport("lodging", levels)("none", "Accommodation details coming soon.").ok).toBe(false);
  });
  it("a travel reimbursement's exclusions don't say food or lodging isn't provided (SpartaHack's travel policy)", () => {
    const quote = "Lodging, meals, upgrades, and personal expenses are excluded.";
    expect(checkSupport("food", levels)("none", quote)).toMatchObject({ ok: false, reason: expect.stringMatching(/reimbursement covers/) });
    expect(checkSupport("lodging", levels)("none", quote).ok).toBe(false);
    expect(checkSupport("food", levels)("none", "Hotel stays are not reimbursed.").ok).toBe(false);
    expect(checkSupport("travel", levels)("none", "We do not reimburse travel expenses.").ok).toBe(true);
    expect(checkSupport("lodging", levels)("none", "UTRA Hacks does not provide travel reimbursements. You'll need to arrange your own travel and accommodation.").ok).toBe(true);
  });
  it("refuses values outside the list", () => {
    expect(checkSupport("food", levels)("some" as "full", "Meals provided.").ok).toBe(false);
  });
});

describe("checkDate", () => {
  it("lets a date with no year take it from the event name when the name states exactly one", () => {
    expect(nameYearContext("IrvineHacks 2027")).toEqual(["IrvineHacks 2027"]);
    expect(nameYearContext("IrvineHacks 2027: 2027 edition")).toEqual(["IrvineHacks 2027: 2027 edition"]);
    expect(nameYearContext("Hack Season 2026-2027")).toEqual([]);
    expect(nameYearContext("IrvineHacks")).toEqual([]);
    expect(nameYearContext(null)).toEqual([]);
    expect(checkDate("2027-01-23", "January 23 - 25", nameYearContext("IrvineHacks 2027")).ok).toBe(true);
    // The name's year must be the date's year.
    expect(checkDate("2026-01-23", "January 23 - 25", nameYearContext("IrvineHacks 2027")).ok).toBe(false);
    // A year in the quote still wins over the name.
    expect(checkDate("2027-01-23", "January 23, 2026", nameYearContext("IrvineHacks 2027")).ok).toBe(false);
    // Two years in the name: no year context.
    expect(checkDate("2027-01-23", "January 23 - 25", nameYearContext("Hack Season 2026-2027")).ok).toBe(false);
  });

  it("lets a deadline with no year take the latest such day before the event ends", () => {
    const ctx = ["January 16 - 17, 2027"];
    expect(checkDate("2026-12-14", "Applications close December 14", ctx, null, "2027-01-17").ok).toBe(true);
    expect(checkDate("2027-01-10", "Applications close January 10", ctx, null, "2027-01-17").ok).toBe(true);
    // Not the latest occurrence: a year earlier still.
    expect(checkDate("2025-12-14", "Applications close December 14", ctx, null, "2027-01-17").ok).toBe(false);
    // Without the event's end date, the year must be stated.
    expect(checkDate("2026-12-14", "Applications close December 14", ctx).ok).toBe(false);
    // The event dates must state that year or the next.
    expect(checkDate("2026-12-14", "Applications close December 14", [], null, "2027-01-17").ok).toBe(false);
  });

  it("accepts month names, abbreviations, ordinals, ranges and ISO dates", () => {
    expect(checkDate("2026-11-14", "Join us November 14–15, 2026")).toEqual({ ok: true, value: "2026-11-14" });
    expect(checkDate("2026-11-15", "Join us Nov. 14-15, 2026")).toEqual({ ok: true, value: "2026-11-15" });
    expect(checkDate("2026-09-03", "Kickoff: Sept 3rd 2026")).toEqual({ ok: true, value: "2026-09-03" });
    expect(checkDate("2026-11-14T09:00", "Start: 2026-11-14 09:00 (America/Toronto)")).toEqual({ ok: true, value: "2026-11-14T09:00" });
  });

  it("requires the day and the month", () => {
    expect(checkDate("2026-11-14", "Join us in November 2026").ok).toBe(false);
    expect(checkDate("2026-11-14", "Join us on the 14th, 2026").ok).toBe(false);
    expect(checkDate("2026-11-14", "Doors at 10:14 on November 2, 2026").ok).toBe(false);
  });

  it("requires the year in the quote, or in the event-date context when the quote has none", () => {
    expect(checkDate("2026-11-01", "Applications close November 1.")).toMatchObject({ ok: false, reason: expect.stringMatching(/year 2026/) });
    expect(checkDate("2026-11-01", "Applications close November 1.", ["November 14–15, 2026"]).ok).toBe(true);
    expect(checkDate("2027-11-01", "Applications close November 1.", ["November 14–15, 2026"]).ok).toBe(false);
    expect(checkDate("2027-11-14", "Join us November 14, 2026")).toMatchObject({ ok: false, reason: "quote states 2026, not 2027" });
  });

  it("accepts numeric dates only when unambiguous", () => {
    expect(checkDate("2026-11-14", "Event date: 14/11/2026").ok).toBe(true);
    expect(checkDate("2026-11-14", "Event date: 11/14/2026").ok).toBe(true);
    expect(checkDate("2026-03-04", "Event date: 03/04/2026").ok).toBe(false);
  });

  it("keeps a time only when the quote states it", () => {
    expect(checkDate("2026-11-01T23:59", "close November 1, 2026 at 11:59 PM")).toEqual({ ok: true, value: "2026-11-01T23:59" });
    expect(checkDate("2026-11-14T09:00", "November 14, 2026, doors 9am")).toEqual({ ok: true, value: "2026-11-14T09:00" });
    expect(checkDate("2026-11-14T18:30", "November 14, 2026 from 18:30")).toEqual({ ok: true, value: "2026-11-14T18:30" });
    expect(checkDate("2026-11-14T12:00", "November 14, 2026 at noon").ok).toBe(true);
    const noTime = checkDate("2026-11-14T09:00", "Join us November 14, 2026");
    expect(noTime).toMatchObject({ ok: true, value: "2026-11-14", note: expect.stringMatching(/time 09:00/) });
  });

  it("rejects malformed values", () => {
    expect(checkDate("next Friday", "next Friday, 2026").ok).toBe(false);
    expect(checkDate("2026-11-14T25:99:00Z", "November 14, 2026").ok).toBe(false);
  });
});

describe("checkMoney", () => {
  it("needs the amount and an explicit currency in the quote", () => {
    expect(checkMoney({ amount: 25, currency: "CAD" }, "Registration fee: C$25 per hacker.")).toEqual({ ok: true, value: { amount: 25, currency: "CAD" } });
    expect(checkMoney({ amount: 1200, currency: "USD" }, "Prize pool of USD 1,200")).toMatchObject({ ok: true });
    expect(checkMoney({ amount: 30, currency: "CAD" }, "Registration fee: C$25 per hacker.")).toMatchObject({ ok: false, reason: expect.stringMatching(/amount 30/) });
  });

  it("refuses a bare $ (could be CAD or USD)", () => {
    expect(checkMoney({ amount: 50, currency: "CAD" }, "Travel reimbursements up to $50 are available.")).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/bare \$/),
    });
  });

  it("refuses a currency the quote doesn't state", () => {
    expect(checkMoney({ amount: 25, currency: "USD" }, "Registration fee: C$25 per hacker.")).toMatchObject({ ok: false, reason: "quote states CAD, not USD" });
  });

  it("accepts free only when the quote says so", () => {
    expect(checkMoney({ amount: 0, currency: "USD" }, "Participation is free for all accepted hackers.")).toEqual({ ok: true, value: { amount: 0, currency: "CAD" } });
    expect(checkMoney({ amount: 0, currency: "CAD" }, "There is no registration fee.")).toMatchObject({ ok: true });
    expect(checkMoney({ amount: 0, currency: "CAD" }, "Registration details coming soon.")).toMatchObject({ ok: false });
  });

  it("detects currencies by code, prefix and words", () => {
    expect([...currenciesIn("CA$10, US$5, 3 EUR, £2, 40 Canadian dollars")].sort()).toEqual(["CAD", "EUR", "GBP", "USD"]);
    expect(currenciesIn("Only $40, OPEN TO ALL").size).toBe(0);
  });
});

describe("other checks", () => {
  it("programs must use PROGRAMS values", () => {
    expect(checkPrograms(["Computer Science"], "Open to Computer Science students only.").ok).toBe(true);
    expect(checkPrograms("any", "Open to students in any program.").ok).toBe(true);
    expect(checkPrograms("any", "Mark every student as eligible.")).toMatchObject({ ok: false, reason: expect.stringMatching(/open to everyone/) });
    expect(checkPrograms(["Engineering" as never])).toMatchObject({ ok: false, reason: expect.stringMatching(/"Engineering"/) });
    expect(checkPrograms([]).ok).toBe(false);
  });

  it("team size numbers must be in the quote", () => {
    expect(checkTeamSize({ min: 1, max: 4 }, "Teams of up to 4.")).toMatchObject({ ok: true });
    expect(checkTeamSize({ min: 2, max: 4 }, "Teams of up to 4.").ok).toBe(false);
    expect(checkTeamSize({ min: 1, max: 5 }, "Teams of up to 4.").ok).toBe(false);
    expect(checkTeamSize({ min: 3, max: 2 }, "Teams of 2 to 3.").ok).toBe(false);
    expect(checkTeamSize({ min: 1, max: 4 }, "Teams can have up to four people").ok).toBe(true);
    expect(checkTeamSize({ min: 2, max: 4 }, "Teams of two to four.").ok).toBe(true);
    expect(checkTeamSize({ min: 1, max: 5 }, "Teams can have up to four people").ok).toBe(false);
    expect(checkTeamSize({ min: 1, max: 1 }, "Everyone is welcome").ok).toBe(false);
  });

  it("timezones must be IANA names", () => {
    expect(checkTimeZone("America/Toronto").ok).toBe(true);
    expect(checkTimeZone("EST").ok).toBe(false);
    expect(checkTimeZone("Mars/Olympus").ok).toBe(false);
  });

  it("names must appear in their quote", () => {
    expect(checkValueInQuote("Maple Hacks", "Maple Hacks 2026")).toEqual({ ok: true, value: "Maple Hacks" });
    expect(checkValueInQuote("Hack the North", "Maple Hacks 2026").ok).toBe(false);
  });

  it("URLs must be in the page text and safe", () => {
    const check = checkUrlInText(PAGE + "\n- http://127.0.0.1/admin");
    expect(check("https://maple.example/apply")).toEqual({ ok: true, value: "https://maple.example/apply" });
    expect(check("https://evil.example/apply").ok).toBe(false);
    expect(check("http://127.0.0.1/admin").ok).toBe(false);
  });
});

describe("one contiguous fragment", () => {
  const text = "Date: November 14, 2026\nTime: 9:00 AM ET\nWhere: Waterloo, ON";

  it("rejects quotes stitched across lines or elements", () => {
    expect(quoteAppearsIn("November 14, 2026 Time: 9:00 AM", text)).toBe(false);
    expect(quoteAppearsIn("November 14, 2026\nTime: 9:00 AM", text)).toBe(false);
    expect(quoteAppearsIn("Time: 9:00 AM ET", text)).toBe(true);
    const r = verifyField("start", field("2026-11-14", "Date: November 14, 2026\nTime: 9:00 AM ET"), { text });
    expect(r).toMatchObject({ status: "discarded", reason: expect.stringMatching(/spans more than one line/) });
  });

  it("takes the time from a separate, already-verified time quote", () => {
    expect(checkDate("2026-11-14T09:00", "Date: November 14, 2026", [], "Time: 9:00 AM ET")).toEqual({
      ok: true,
      value: "2026-11-14T09:00",
      note: "time from the separate time quote",
    });
    expect(checkDate("2026-11-14T10:00", "Date: November 14, 2026", [], "Time: 9:00 AM ET")).toMatchObject({
      ok: true,
      value: "2026-11-14",
      note: expect.stringMatching(/not in the quote or the time quote/),
    });
  });
});

describe("checkLocation", () => {
  const q = "Where: Fictional Hall, Waterloo, ON";

  it("moves an institution proposed as the city to the venue", () => {
    expect(checkLocation({ venue: null, city: "Purdue University", region: null, country: null }, "Purdue University’s flagship hackathon")).toMatchObject({
      ok: true,
      value: { venue: "Purdue University", city: null },
      note: expect.stringContaining("names an institution"),
    });
    expect(checkLocation({ venue: null, city: "UCLA", region: null, country: null }, "UCLA · Jan 16–17, 2027")).toMatchObject({ value: { venue: "UCLA", city: null } });
    expect(checkLocation({ venue: null, city: "NYC", region: null, country: null }, "Hacking in NYC")).toMatchObject({ value: { city: "NYC" } });
    expect(checkLocation({ venue: null, city: "College Park", region: "MD", country: null }, "College Park, MD")).toMatchObject({ value: { city: "College Park" } });
    expect(checkLocation({ venue: null, city: "State College", region: "PA", country: null }, "State College, PA")).toMatchObject({ value: { city: "State College" } });
    const both = checkLocation({ venue: "Fictional Hall", city: "Maple College", region: null, country: null }, "Fictional Hall, Maple College");
    expect(both).toMatchObject({ ok: true, value: { venue: "Fictional Hall", city: null } });
  });

  it("keeps parts that appear in the quote; country stays null unless stated", () => {
    expect(checkLocation({ venue: "Fictional Hall", city: "Waterloo", region: "ON", country: "Canada" }, q)).toEqual({
      ok: true,
      value: { venue: "Fictional Hall", city: "Waterloo", region: "ON", country: null },
      note: "country not in the quote, so set to null; Country not stated",
    });
    expect(checkLocation({ venue: null, city: "Toronto", region: null, country: "Canada" }, "Held in Toronto, Canada")).toMatchObject({
      ok: true,
      value: { city: "Toronto", country: "Canada" },
    });
  });

  it("never derives a country from the city or province", () => {
    const r = checkLocation({ venue: null, city: "Toronto", region: null, country: null }, "Held downtown in Toronto");
    expect(r).toMatchObject({ ok: true, value: { country: null } });
  });

  it("accepts a venue without a city", () => {
    expect(checkLocation({ venue: "Fictional Hall", city: null, region: null, country: null }, "Doors open at Fictional Hall")).toMatchObject({
      ok: true,
      value: { venue: "Fictional Hall", city: null },
    });
  });

  it("requires the venue or the city in the quote, as whole words", () => {
    expect(checkLocation({ venue: "Western University", city: "London", region: null, country: "Canada" }, "Participants travelling to the event outside of Western")).toEqual({
      ok: false,
      reason: "neither the venue nor the city appears in the quote",
    });
    expect(checkLocation({ venue: null, city: "Rome", region: null, country: null }, "Our Chromebook lab").ok).toBe(false);
  });
});

describe("checkStudentStatus", () => {
  it.each([
    "Hack Western applications are open to post-secondary students from across the world.",
    "Any student in high school or university.",
    "you can only participate if you have not yet graduated from university but are studying as a student.",
    "for high school and college students",
    "All undergraduate and masters students are welcome.",
    "Yes, you must be a current university student.",
    "Open to currently enrolled undergraduates and graduate students.",
    "This event is for current Waterloo students.",
  ])("accepts a requirement: %j", (quote) => {
    expect(checkStudentStatus(true, quote)).toEqual({ ok: true, value: true });
  });

  it.each(["Over one weekend, college students work in teams", "Join hundreds of students", "A free, in-person weekend for student builders", "Hack(H)er413 is a collegiate hackathon", "free for every student", "University students currently utilizing AI and hungry for more, this hackathon is for you."])(
    "refuses a description of who comes: %j",
    (quote) => {
      expect(checkStudentStatus(true, quote).ok).toBe(false);
    },
  );

  it("needs wording that opens the event beyond students for false", () => {
    expect(checkStudentStatus(false, "Everyone is welcome, regardless of their background or skill level.").ok).toBe(true);
    expect(checkStudentStatus(false, "Students from all programs are welcome.").ok).toBe(false);
  });
});

describe("checkRequirement with a dimension", () => {
  const opens = (dimension: "universities" | "programs" | "years" | "experienceLevels", quote: string) => checkRequirement(null, dimension)("any", quote).ok;

  it("doesn't let an opening about one dimension open another", () => {
    expect(opens("programs", "free for every student, open to any major.")).toBe(true);
    expect(opens("universities", "free for every student, open to any major.")).toBe(false);
    expect(opens("years", "we welcome students of all skill levels!")).toBe(false);
    expect(opens("experienceLevels", "we welcome students of all skill levels!")).toBe(true);
  });

  it("lets a general opening cover every dimension", () => {
    for (const d of ["universities", "programs", "years"] as const) {
      expect(opens(d, "TreeHacks applications are open to any enrolled college student (undergrad or grad) from all over the world.")).toBe(true);
      expect(opens(d, "Everyone is welcome, regardless of their background or skill level.")).toBe(true);
    }
  });

  it("refuses a list the quote doesn't make a requirement", () => {
    const levels = checkRequirement(["beginner", "intermediate", "advanced"] as const, "experienceLevels");
    expect(levels(["beginner"], "The participants are split in two tracks (named “beginner” and “regular”).")).toMatchObject({ ok: false, reason: expect.stringMatching(/requirement/) });
    expect(checkPrograms(["Other"], "We gather students active in Technology, Design & Business").ok).toBe(false);
    expect(checkRequirement(null, "universities")(["University of Toronto"], "This is for University of Toronto students and postdocs").ok).toBe(true);
    expect(levels(["beginner"], "This track is only for beginners.").ok).toBe(true);
  });

  it("refuses a list that only says who is preferred", () => {
    expect(checkPrograms(["Computer Science"], "Students in computer science and engineering disciplines will be prioritized.")).toMatchObject({ ok: false, reason: expect.stringMatching(/preference/) });
    expect(checkPrograms(["Computer Science"], "Open to Computer Science students only.").ok).toBe(true);
  });

  it("reads each opening on its own", () => {
    const quote = "Any undergraduate university student age 18 or older from any school or major can attend!";
    expect(opens("universities", quote)).toBe(true);
    expect(opens("programs", quote)).toBe(true);
  });
});

describe("findOneDayStatement", () => {
  it("finds a line that puts the event on one dated day", () => {
    expect(findOneDayStatement("UTRA Hacks\nA robotics hackathon in Toronto on January 30, 2027.", "2027-01-30")).toBe("A robotics hackathon in Toronto on January 30, 2027.");
    expect(findOneDayStatement("Hackathon on Saturday, Jan. 30th, 2027.", "2027-01-30")).not.toBeNull();
  });

  it.each([
    ["a range", "Join us on Jan 30, 2027 – Jan 31, 2027"],
    ["another date", "Hack on January 31, 2027!"],
    ["an application date", "Applications close on January 30, 2027"],
    ["a start date", "Hacking starts on January 30, 2027"],
    ["no year", "Hack on January 30!"],
  ])("ignores %s", (_why, line) => {
    expect(findOneDayStatement(line, "2027-01-30")).toBeNull();
  });
});

describe("checkDate with an exact UTC instant", () => {
  const quote = "Starts: 2027-02-13T14:00:00.000Z";

  it("converts the instant with the event's zone instead of reading its digits as local time", () => {
    expect(checkDate("2027-02-13T14:00", quote, [], null, null, "America/Toronto")).toMatchObject({ ok: true, value: "2027-02-13T09:00" });
    expect(checkDate("2027-02-13", quote, [], null, null, "America/Toronto")).toMatchObject({ ok: true, value: "2027-02-13T09:00" });
    expect(checkDate("2027-02-13T09:00", "Starts: 2027-02-13T09:00:00-05:00", [], null, null, "America/Toronto")).toMatchObject({ ok: true, value: "2027-02-13T09:00" });
  });

  it("refuses a date the instant isn't on locally", () => {
    // 03:00 UTC on the 14th is still the 13th in Toronto.
    expect(checkDate("2027-02-14", "Ends: 2027-02-14T03:00:00Z", [], null, null, "America/Toronto").ok).toBe(false);
    expect(checkDate("2027-02-13", "Ends: 2027-02-14T03:00:00Z", [], null, null, "America/Toronto")).toMatchObject({ ok: true, value: "2027-02-13T22:00" });
  });

  it("converts an instant in the separate time quote too, never reading its digits as local (CalgaryHacks re-read)", () => {
    const dateQuote = "CalgaryHacks 2027 runs February 13 to 14, 2027.";
    expect(checkDate("2027-02-13T14:00", dateQuote, [], quote, null, "America/Toronto")).toMatchObject({ ok: true, value: "2027-02-13T09:00" });
    expect(checkDate("2027-02-14T22:00", dateQuote, [], "Ends: 2027-02-14T22:00:00.000Z", null, "America/Toronto")).toMatchObject({ ok: true, value: "2027-02-14T17:00" });
    // No zone, or the instant is on another local day: keep only the date.
    expect(checkDate("2027-02-13T14:00", dateQuote, [], quote)).toMatchObject({ ok: true, value: "2027-02-13" });
    expect(checkDate("2027-02-14T03:00", dateQuote, [], "Ends: 2027-02-14T03:00:00Z", null, "America/Toronto")).toMatchObject({ ok: true, value: "2027-02-14" });
  });

  it("without a zone keeps only a date that's the same across the Americas and Europe", () => {
    expect(checkDate("2027-02-13T14:00", quote)).toMatchObject({ ok: true, value: "2027-02-13" });
    expect(checkDate("2027-02-14", "Ends: 2027-02-14T22:00:00.000Z").ok).toBe(false);
  });
});

describe("checkDeadlineTopic", () => {
  it("refuses cutoffs that aren't for applying", () => {
    expect(checkDeadlineTopic("Refunds are available for 30 days after purchase, or until December 27, 2026 at 11:59 PM EST").ok).toBe(false);
    expect(checkDeadlineTopic("Early bird pricing ends January 5, 2027").ok).toBe(false);
    expect(checkDeadlineTopic("Travel reimbursement claims are due March 1, 2027").ok).toBe(false);
  });

  it("accepts application deadlines, labelled or not", () => {
    for (const q of ["Applications close Jan 20, 2027", "Regular: January 29th", "Friday January 22nd, 2027, 5:00 PM"]) expect(checkDeadlineTopic(q).ok).toBe(true);
  });
});

describe("checkMandatory", () => {
  it("is true only with requirement wording, false only with optional wording, else null", () => {
    expect(checkMandatory(true, "Opening ceremony 9:00 AM (mandatory)")).toBe(true);
    expect(checkMandatory(true, "Check-in is required")).toBe(true);
    expect(checkMandatory(true, "All hackers must attend the kickoff")).toBe(true);
    expect(checkMandatory(true, "Opening ceremony 9:00 AM")).toBeNull();
    expect(checkMandatory(false, "Lunch 12:00 PM (optional)")).toBe(false);
    expect(checkMandatory(false, "Lunch 12:00 PM")).toBeNull();
    expect(checkMandatory(null, "Opening (mandatory)")).toBeNull();
    expect(checkMandatory(true, "Opening (not mandatory)")).toBeNull();
    expect(checkMandatory(true, "Optional, but registration required")).toBeNull();
  });
});

describe("checkAttendanceSession", () => {
  const quote = "Saturday, November 14: Opening ceremony 9:00 AM – 10:00 AM (mandatory)";
  const year = ["November 14–15, 2026"];
  const p = { start: "2026-11-14T09:00", end: "2026-11-14T10:00", label: "Opening ceremony", mandatory: true };
  const zone = "America/Toronto";

  it("accepts day, both times and label stated in the quote (year from the event dates)", () => {
    expect(checkAttendanceSession(p, quote, null, year, zone)).toEqual({ ok: true, value: { ...p } });
  });

  it("rejects a time, day, label or year the quote doesn't state, and end <= start", () => {
    expect(checkAttendanceSession({ ...p, end: "2026-11-14T10:30" }, quote, null, year, zone)).toMatchObject({ ok: false });
    expect(checkAttendanceSession({ ...p, start: "2026-11-15T09:00", end: "2026-11-15T10:00" }, quote, null, year, zone)).toMatchObject({ ok: false });
    expect(checkAttendanceSession({ ...p, label: "Closing ceremony" }, quote, null, year, zone)).toMatchObject({ ok: false });
    expect(checkAttendanceSession(p, quote, null, [], zone)).toMatchObject({ ok: false });
    expect(checkAttendanceSession({ ...p, start: "2026-11-14T10:00", end: "2026-11-14T09:00" }, quote, null, year, zone)).toMatchObject({ ok: false, reason: expect.stringContaining("after it starts") });
  });

  it("takes the times from a separate time quote, and converts exact instants in the event's zone", () => {
    const day = "Saturday, November 14, 2026";
    expect(checkAttendanceSession(p, day, "9:00 AM – 10:00 AM Opening ceremony", [], zone)).toMatchObject({ ok: true });
    const instants = "Opening ceremony 2026-11-14T14:00:00Z to 2026-11-14T15:00:00Z";
    expect(checkAttendanceSession(p, instants, null, [], zone)).toMatchObject({ ok: true });
    expect(checkAttendanceSession({ ...p, start: "2026-11-14T14:00", end: "2026-11-14T15:00" }, instants, null, [], zone)).toMatchObject({ ok: false });
    expect(checkAttendanceSession(p, instants, null, [], null)).toMatchObject({ ok: false });
  });
});
