import { describe, expect, it } from "vitest";
import { escapeText, fold } from "./icsText";

describe("escapeText", () => {
  it("escapes backslashes, semicolons, commas and newlines (RFC 5545 TEXT)", () => {
    expect(escapeText("a\\b; c, d\ne")).toBe("a\\\\b\\; c\\, d\\ne");
  });
});

describe("fold", () => {
  it("folds at 75 octets with a leading space on continuation lines", () => {
    const folded = fold(`SUMMARY:${"x".repeat(100)}`).split("\r\n");
    expect(folded[0]).toHaveLength(75);
    expect(folded[1].startsWith(" ")).toBe(true);
    expect(folded.join("").replace(/ /g, "")).toBe(`SUMMARY:${"x".repeat(100)}`);
  });
});
