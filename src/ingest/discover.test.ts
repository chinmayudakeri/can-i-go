import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { makeOpportunity } from "@/lib/testFixtures";
import {
  DEFAULT_CONFIG,
  InvalidConfigError,
  TERMS_NOT_REVIEWED,
  UNATTENDED_MAX_CALLS,
  allowDomain,
  blockDomain,
  blockedReason,
  decideCandidate,
  effectiveAutoMode,
  harvestCandidates,
  isUnattended,
  normalizeDomain,
  parseConfig,
  parseSearchResults,
  parseSeeds,
  recordDomains,
  removeBlocked,
  resolveCallCap,
  type DiscoverConfig,
} from "./discover";
import { runDiscover } from "./discoverRun";
import { MockProvider } from "./extract/mock";
import type { GuardedFetch } from "./fetcher";
import { createStore, type Store } from "./store";
import { PAGE, goodResponse } from "./testFixtures";

const rule = (domain: string, note = "") => ({ domain, note, date: "2026-11-01" });
const config = (c: Partial<DiscoverConfig> = {}): DiscoverConfig => ({ ...DEFAULT_CONFIG, ...c });

describe("normalizeDomain", () => {
  it("lowercases and strips www, a trailing dot and a URL around the host", () => {
    expect(normalizeDomain("WWW.Example.org.")).toBe("example.org");
    expect(normalizeDomain("https://www.hack.example/2026?x=1")).toBe("hack.example");
  });

  it("refuses anything that isn't a plain hostname", () => {
    for (const bad of ["", "localhost", "a b.org", "example", "*.example.org"]) expect(() => normalizeDomain(bad)).toThrow(InvalidConfigError);
  });
});

describe("parseConfig", () => {
  it("defaults to allowlist mode with empty lists", () => {
    expect(parseConfig(undefined)).toEqual(DEFAULT_CONFIG);
    expect(parseConfig({})).toEqual(DEFAULT_CONFIG);
  });

  it("reads rules with their dates and normalizes domains", () => {
    const c = parseConfig({
      autoMode: "robots-only",
      allowedDomains: [{ domain: "WWW.Hack.example", note: "terms ok", addedOn: "2026-11-01" }],
      blockedDomains: [{ domain: "bad.example", note: "no bots", blockedOn: "2026-11-02" }],
    });
    expect(c).toEqual({
      autoMode: "robots-only",
      allowedDomains: [{ domain: "hack.example", note: "terms ok", date: "2026-11-01" }],
      blockedDomains: [{ domain: "bad.example", note: "no bots", date: "2026-11-02" }],
    });
  });

  it("rejects unknown modes, bad dates and non-lists", () => {
    expect(() => parseConfig({ autoMode: "anything" })).toThrow(/autoMode/);
    expect(() => parseConfig({ allowedDomains: [{ domain: "a.example", addedOn: "yesterday" }] })).toThrow(/addedOn/);
    expect(() => parseConfig({ blockedDomains: "a.example" })).toThrow(/must be a list/);
  });
});

describe("parseSeeds", () => {
  it("accepts seed pages and refuses sites whose terms forbid automated access", () => {
    expect(parseSeeds([{ name: "Club", url: "https://club.example/events" }])).toEqual([{ name: "Club", url: "https://club.example/events", keywords: undefined }]);
    expect(() => parseSeeds([{ name: "Devpost", url: "https://devpost.com/hackathons" }])).toThrow(/Devpost/);
    expect(() => parseSeeds([{ name: "Luma", url: "https://lu.ma/waterloo" }])).toThrow(/Luma/);
    expect(() => parseSeeds([{ name: "Bad", url: "https://club.example", keywords: [""] }])).toThrow(/keywords/);
  });
});

describe("unattended runs", () => {
  it("are detected from the environment", () => {
    expect(isUnattended({ GITHUB_ACTIONS: "true" })).toBe(true);
    expect(isUnattended({ CAN_I_GO_UNATTENDED: "1" })).toBe(true);
    expect(isUnattended({})).toBe(false);
  });

  it("always use the allowlist, even when config says robots-only", () => {
    const c = config({ autoMode: "robots-only" });
    expect(effectiveAutoMode(c, { unattended: false })).toEqual({ mode: "robots-only", warning: null });
    expect(effectiveAutoMode(c, { unattended: true }).mode).toBe("allowlist");
  });

  it("have a lower default call cap and a hard ceiling", () => {
    expect(resolveCallCap(undefined, { unattended: true })).toBe(10);
    expect(resolveCallCap(1000, { unattended: true })).toBe(UNATTENDED_MAX_CALLS);
    expect(resolveCallCap(1000, { unattended: false })).toBe(1000);
    expect(() => resolveCallCap(-1, { unattended: false })).toThrow(InvalidConfigError);
  });
});

describe("harvestCandidates", () => {
  it("takes keyword links from a page's Links list, dropping fragments, duplicates and the page itself", () => {
    const text = [
      "Upcoming events",
      "Links:",
      "- Maple Hacks: https://maple.example/2026#apply",
      "- Maple Hacks again: https://maple.example/2026",
      "- Bake sale: https://club.example/bake-sale",
      "- https://other.example/hackathon",
      "- Home: https://club.example/events",
      "- Mail: mailto:hack@club.example",
    ].join("\n");
    expect(harvestCandidates([{ sourceUrl: "https://club.example/events", text }])).toEqual([
      { url: "https://maple.example/2026", foundOn: "https://club.example/events", label: "Maple Hacks" },
      { url: "https://other.example/hackathon", foundOn: "https://club.example/events", label: "" },
    ]);
  });

  it("takes a feed item's URL when the item mentions a keyword", () => {
    const docs = [
      { sourceUrl: "https://feed.example/cal.ics", text: "Event: Maple Hacks\nURL: https://maple.example/2026" },
      { sourceUrl: "https://feed.example/cal.ics", text: "Event: Board meeting\nURL: https://club.example/board" },
    ];
    expect(harvestCandidates(docs).map((c) => [c.url, c.label])).toEqual([["https://maple.example/2026", "Maple Hacks"]]);
  });

  it("ignores a keyword in the domain, so a hackathon site's own nav links aren't candidates", () => {
    const text = [
      "Links:",
      "- Pricing: https://www.hackathonradar.example/pricing?from=discover_locked",
      "- Europe: https://www.hackathonradar.example/discover/europe",
      "- Hack the Valley: https://www.hackathonradar.example/database/hackathon/hack-the-valley-11-2026",
    ].join("\n");
    expect(harvestCandidates([{ sourceUrl: "https://www.hackathonradar.example/discover/toronto", text }]).map((c) => c.url)).toEqual([
      "https://www.hackathonradar.example/database/hackathon/hack-the-valley-11-2026",
    ]);
  });

  it("stops at the candidate limit", () => {
    const text = `Links:\n${Array.from({ length: 5 }, (_, i) => `- Hack ${i}: https://h${i}.example/`).join("\n")}`;
    expect(harvestCandidates([{ sourceUrl: "https://club.example", text }], undefined, 2)).toHaveLength(2);
  });
});

describe("parseSearchResults", () => {
  it("keeps only http(s) URLs from the answer, with their names, deduplicated", () => {
    const answer = [
      "Here are some events:",
      "https://maple.example/2026 | Maple Hacks 2026",
      "- https://maple.example/2026#faq | Maple again",
      "ftp://files.example/x | not a page",
      "https://other.example/hack. | Other Hack",
      "javascript:alert(1) | nope",
    ].join("\n");
    expect(parseSearchResults(answer, "q")).toEqual([
      { url: "https://maple.example/2026", foundOn: "search: q", label: "Maple Hacks 2026", fromSearch: true },
      { url: "https://other.example/hack", foundOn: "search: q", label: "Other Hack", fromSearch: true },
    ]);
  });

  it("returns nothing for an empty answer and stops at the limit", () => {
    expect(parseSearchResults("", "q")).toEqual([]);
    const many = Array.from({ length: 5 }, (_, i) => `https://h${i}.example/`).join("\n");
    expect(parseSearchResults(many, "q", 2)).toHaveLength(2);
  });
});

describe("decideCandidate", () => {
  const opts = (c: Partial<DiscoverConfig> = {}, mode: "allowlist" | "robots-only" = "allowlist") => ({ mode, config: config(c), ownHosts: ["club.example"] });

  it("never fetches policy-blocked or user-blocked sites, in any mode", () => {
    expect(decideCandidate("https://devpost.com/x", opts({}, "robots-only"))).toMatchObject({ fetch: false, reason: expect.stringMatching(/Devpost/) });
    expect(decideCandidate("https://sub.bad.example/x", opts({ blockedDomains: [rule("bad.example", "no bots")] }, "robots-only"))).toMatchObject({
      fetch: false,
      reason: "bad.example is on your blocklist (no bots)",
    });
  });

  it("refuses unsafe URLs", () => {
    expect(decideCandidate("http://127.0.0.1/hack", opts())).toMatchObject({ fetch: false, domain: null });
  });

  it("fetches your own sources and allowlisted domains without logging them", () => {
    expect(decideCandidate("https://club.example/hack", opts())).toMatchObject({ fetch: true, logDomain: false });
    expect(decideCandidate("https://www.maple.example/2026", opts({ allowedDomains: [rule("maple.example")] }))).toMatchObject({ fetch: true, logDomain: false });
  });

  it("in allowlist mode skips other domains and says how to allow them", () => {
    expect(decideCandidate("https://maple.example/2026", opts())).toMatchObject({ fetch: false, reason: "not on the allowlist (npm run allow -- maple.example)" });
  });

  it("fetches search results on any unblocked domain, even in allowlist mode, logging them as terms not reviewed", () => {
    expect(decideCandidate("https://maple.example/2026", { ...opts(), fromSearch: true })).toMatchObject({ fetch: true, logDomain: true, domain: "maple.example" });
    expect(decideCandidate("https://devpost.com/x", { ...opts(), fromSearch: true })).toMatchObject({ fetch: false });
    expect(decideCandidate("https://maple.example/2026", { ...opts({ blockedDomains: [rule("maple.example", "x")] }), fromSearch: true })).toMatchObject({ fetch: false });
  });

  it("in robots-only mode fetches other domains and logs them as terms not reviewed", () => {
    expect(decideCandidate("https://maple.example/2026", opts({}, "robots-only"))).toMatchObject({ fetch: true, logDomain: true, domain: "maple.example" });
  });
});

describe("domain log and lists", () => {
  it("records only new domains, with today's date", () => {
    const { log, newDomains } = recordDomains({ "old.example": { firstUsed: "2026-01-01", terms: "allowed" } }, ["old.example", "new.example", "new.example"], "2026-11-29");
    expect(newDomains).toEqual(["new.example"]);
    expect(log["new.example"]).toEqual({ firstUsed: "2026-11-29", terms: TERMS_NOT_REVIEWED });
    expect(log["old.example"].terms).toBe("allowed");
  });

  it("allowing a domain updates the allowlist and its log entry", () => {
    const r = allowDomain(DEFAULT_CONFIG, { "maple.example": { firstUsed: "2026-11-01", terms: TERMS_NOT_REVIEWED } }, "www.Maple.example", "read terms", "2026-11-29");
    expect(r.config.allowedDomains).toEqual([{ domain: "maple.example", note: "read terms", date: "2026-11-29" }]);
    expect(r.log["maple.example"]).toEqual({ firstUsed: "2026-11-01", terms: "allowed on 2026-11-29: read terms" });
  });

  it("won't allow a blocked domain", () => {
    expect(() => allowDomain(config({ blockedDomains: [rule("maple.example", "x")] }), {}, "maple.example", "", "2026-11-29")).toThrow(/blocklist/);
  });

  it("blocking needs a note and removes the domain (and its subdomains) from the allowlist", () => {
    expect(() => blockDomain(DEFAULT_CONFIG, {}, "maple.example", " ", "2026-11-29")).toThrow(/note/);
    const r = blockDomain(config({ allowedDomains: [rule("maple.example"), rule("sub.maple.example"), rule("other.example")] }), {}, "maple.example", "no bots", "2026-11-29");
    expect(r.config.allowedDomains.map((a) => a.domain)).toEqual(["other.example"]);
    expect(r.config.blockedDomains).toEqual([{ domain: "maple.example", note: "no bots", date: "2026-11-29" }]);
    expect(r.log["maple.example"].terms).toBe("blocked on 2026-11-29: no bots");
  });
});

describe("removeBlocked / blockedReason", () => {
  const listing = (id: string, url: string) => makeOpportunity({ id, sourceUrl: url, officialUrl: url });

  it("drops auto listings with any source on a blocked domain", () => {
    const { kept, removed } = removeBlocked(
      [listing("auto-a", "https://maple.example/2026"), listing("auto-b", "https://bad.example/hack"), listing("auto-c", "https://devpost.com/x")],
      config({ blockedDomains: [rule("bad.example", "no bots")] }),
    );
    expect(kept.map((o) => o.id)).toEqual(["auto-a"]);
    expect(removed.map((r) => r.id)).toEqual(["auto-b", "auto-c"]);
  });

  it("keeps listings from a Luma iCal feed, which the policy allows", () => {
    const url = new URL("https://api.lu.ma/ics/get?entity=calendar&id=x");
    expect(blockedReason(url, DEFAULT_CONFIG)).toMatch(/Luma/);
    expect(blockedReason(url, DEFAULT_CONFIG, ["page", "ics-feed", "rss-feed"])).toBeNull();
  });
});

describe("runDiscover", () => {
  const SEED = "https://club.example/events";
  const EVENT = "https://maple.example/2026";
  const seedHtml = `<html><body><h1>Events</h1><a href="${EVENT}">Maple Hacks</a> <a href="https://club.example/bake-sale">Bake sale</a></body></html>`;
  const pages: Record<string, string> = { [SEED]: seedHtml, [EVENT]: PAGE };
  let dir: string;
  let store: Store;
  let fetched: string[];

  const fetch: GuardedFetch = async (url) => {
    fetched.push(url);
    const text = pages[url];
    if (text === undefined) throw new Error(`404 ${url}`);
    return { url, status: 200, contentType: url === EVENT ? "text/plain" : "text/html", text, fetchedAt: "2026-10-18T16:00:00.000Z" };
  };
  const run = (o: Partial<Parameters<typeof runDiscover>[0]> = {}) =>
    runDiscover({ store, fetch, ingest: false, autoPublish: false, maxCalls: 5, unattended: false, now: new Date("2026-11-29T12:00:00Z"), sleep: async () => {}, ...o });
  const writeData = (file: string, data: unknown) => writeFile(path.join(dir, file), JSON.stringify(data));

  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), "can-i-go-discover-"));
    store = createStore(dir);
    fetched = [];
    await writeData("seeds.json", [{ name: "Club", url: SEED }]);
  });
  afterEach(() => rm(dir, { recursive: true, force: true }));

  it("without --ingest only lists candidates and fetches nothing but the seed", async () => {
    const report = await run();
    expect(report.candidates).toEqual([expect.objectContaining({ url: EVENT, decision: expect.objectContaining({ fetch: false }) })]);
    expect(fetched).toEqual([SEED]);
    expect(report.ingest).toBeNull();
  });

  it("refuses --auto-publish without --ingest", async () => {
    await expect(run({ autoPublish: true })).rejects.toThrow(/needs --ingest/);
  });

  it("in robots-only mode extracts to pending and logs the domain as terms not reviewed", async () => {
    await writeData("config.json", { autoMode: "robots-only" });
    const report = await run({ ingest: true, provider: new MockProvider(() => goodResponse()) });
    expect(fetched).toEqual([SEED, EVENT]);
    expect(report.ingest).toMatchObject({ pending: 1, autoPublished: [] });
    expect(report.newDomains).toEqual(["maple.example"]);
    expect(await store.readDomainsUsed()).toEqual({ "maple.example": { firstUsed: "2026-11-29", terms: TERMS_NOT_REVIEWED } });
    expect(await store.readAutoListings()).toEqual([]);
  });

  it("unattended runs ignore robots-only and skip domains not on the allowlist", async () => {
    await writeData("config.json", { autoMode: "robots-only" });
    const report = await run({ ingest: true, unattended: true, provider: new MockProvider(() => goodResponse()) });
    expect(report.mode).toBe("allowlist");
    expect(report.modeWarning).toMatch(/unattended/);
    expect(fetched).toEqual([SEED]);
  });

  it("--auto-publish puts allowlisted, fully verified events in auto-listings, never listings", async () => {
    await writeData("config.json", { allowedDomains: [{ domain: "maple.example", addedOn: "2026-11-01" }] });
    const report = await run({ ingest: true, autoPublish: true, provider: new MockProvider(() => goodResponse()) });
    expect(report.ingest?.autoPublished).toEqual(["Maple Hacks 2026"]);
    expect(report.newDomains).toEqual([]);
    const [auto] = await store.readAutoListings();
    expect(auto.id).toBe("auto-maple-hacks-2026-11-14");
    expect(await store.readListings()).toEqual([]);
    expect(await store.readPending()).toEqual([]);
  });

  it("takes down auto listings once their domain is blocked, and records the rejection", async () => {
    await writeData("config.json", { allowedDomains: [{ domain: "maple.example", addedOn: "2026-11-01" }] });
    await run({ ingest: true, autoPublish: true, provider: new MockProvider(() => goodResponse()) });
    await writeData("config.json", { blockedDomains: [{ domain: "maple.example", note: "terms changed", blockedOn: "2026-11-29" }] });
    const report = await run();
    expect(report.removed).toEqual([expect.objectContaining({ id: "auto-maple-hacks-2026-11-14", reason: expect.stringMatching(/blocklist/) })]);
    expect(await store.readAutoListings()).toEqual([]);
    expect(Object.values(await store.readState())).toEqual([expect.objectContaining({ outcome: "rejected" })]);
    expect(report.candidates[0].decision.fetch).toBe(false);
  });

  it("drops an auto listing once the same event is reviewed", async () => {
    await writeData("config.json", { allowedDomains: [{ domain: "maple.example", addedOn: "2026-11-01" }] });
    await run({ ingest: true, autoPublish: true, provider: new MockProvider(() => goodResponse()) });
    const [auto] = await store.readAutoListings();
    await store.writeListings([{ ...auto, id: "real-maple-hacks-2026-11-14" }]);
    const report = await run();
    expect(report.removed).toEqual([expect.objectContaining({ reason: "now a reviewed listing" })]);
    expect(await store.readAutoListings()).toEqual([]);
  });

  it("reports seeds it couldn't read and carries on", async () => {
    await writeData("seeds.json", [{ name: "Gone", url: "https://gone.example/" }, { name: "Club", url: SEED }]);
    const report = await run();
    expect(report.sourceFailures).toEqual([{ source: "Gone", reason: "404 https://gone.example/" }]);
    expect(report.candidates).toHaveLength(1);
  });

  it("searches for candidates, fetches them even unattended, and never auto-publishes what they produce", async () => {
    await writeData("seeds.json", []);
    const provider = new MockProvider(() => goodResponse(), undefined, () => `${EVENT} | Maple Hacks 2026`);
    const report = await run({ ingest: true, autoPublish: true, unattended: true, search: true, queries: ["hackathon Ontario"], provider });
    expect(provider.searches).toEqual(["hackathon Ontario"]);
    expect(report.searchCalls).toBe(1);
    expect(report.candidates).toEqual([expect.objectContaining({ url: EVENT, fromSearch: true, decision: expect.objectContaining({ fetch: true }) })]);
    expect(report.ingest).toMatchObject({ pending: 1, autoPublished: [], callCap: 4 });
    expect(await store.readAutoListings()).toEqual([]);
    expect(report.newDomains).toEqual(["maple.example"]);
  });

  it("uses config searchQueries, and reports a failed search without stopping", async () => {
    await writeData("config.json", { searchQueries: ["a", "b"] });
    const provider = new MockProvider(() => goodResponse(), undefined, (q) => (q === "a" ? Promise.reject(new Error("down")) : ""));
    const report = await run({ search: true, provider });
    expect(provider.searches).toEqual(["a", "b"]);
    expect(report.sourceFailures).toEqual([{ source: 'search "a"', reason: "down" }]);
  });

  it("dry runs write nothing", async () => {
    await writeData("config.json", { autoMode: "robots-only" });
    await run({ ingest: true, dryRun: true, provider: new MockProvider(() => goodResponse()) });
    expect(await store.readPending()).toEqual([]);
    expect(await store.readDomainsUsed()).toEqual({});
  });
});
