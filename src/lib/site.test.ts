import { describe, expect, it } from "vitest";
import { siteUrl } from "./site";

describe("siteUrl", () => {
  it("takes the origin of the configured address", () => {
    expect(siteUrl(" https://can-i-go.example/some/path ")?.href).toBe("https://can-i-go.example/");
  });

  it("is null when empty or not an http(s) URL", () => {
    expect(siteUrl("")).toBeNull();
    expect(siteUrl("not a url")).toBeNull();
    expect(siteUrl("ftp://x.example")).toBeNull();
  });
});
