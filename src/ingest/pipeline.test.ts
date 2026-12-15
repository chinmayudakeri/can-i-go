import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { RetryableError } from "./backoff";
import { MockProvider } from "./extract/mock";
import { ProviderError } from "./extract/types";
import { runIngest } from "./pipeline";
import { approvePending, rejectPending } from "./review";
import { createStore, type Store } from "./store";
import { PAGE, f, fakeAdapter, goodResponse, makeDoc } from "./testFixtures";

const noSleep = async () => {};
let dir: string;
let store: Store;
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "can-i-go-pipeline-"));
  store = createStore(dir);
});
afterEach(() => rm(dir, { recursive: true, force: true }));

const good = () => new MockProvider(() => goodResponse());
const ingest = (docs: Parameters<typeof fakeAdapter>[0], provider: MockProvider, maxCalls?: number) =>
  runIngest({ adapters: [fakeAdapter(docs)], provider, store, maxCalls, sleep: noSleep });

async function approveAll() {
  let data = { pending: await store.readPending(), listings: await store.readListings(), state: await store.readState() };
  while (data.pending.length) data = approvePending(data, 0);
  await store.writeListings(data.listings);
  await store.writePending(data.pending);
  await store.writeState(data.state);
}

describe("runIngest", () => {
  it("writes verified records to pending, never straight to listings", async () => {
    const report = await ingest([makeDoc()], good());
    expect(report).toMatchObject({ documents: 1, pending: 1, callsUsed: 1, callCap: 20 });
    const [record] = await store.readPending();
    expect(record).toMatchObject({ itemKey: makeDoc().itemKey, updateOf: null, opportunity: { id: "real-maple-hacks-2026-11-14" } });
    expect(await store.readListings()).toEqual([]);
    expect(Object.values(await store.readState())[0]).toMatchObject({ outcome: "pending" });
  });

  it("skips extraction when a page is unchanged", async () => {
    const provider = good();
    await ingest([makeDoc()], provider);
    const second = await ingest([makeDoc({ fetchedAt: "2026-10-19T16:00:00.000Z" })], provider);
    expect(provider.calls).toHaveLength(1);
    expect(second).toMatchObject({ skippedUnchanged: 1, pending: 0, callsUsed: 0 });
  });

  it("re-extracts when the page text changes, replacing the pending record", async () => {
    const provider = good();
    await ingest([makeDoc()], provider);
    await ingest([makeDoc({ text: `${PAGE}\nSponsor announcements coming soon.` })], provider);
    expect(provider.calls).toHaveLength(2);
    expect(await store.readPending()).toHaveLength(1);
  });

  it("bumps lastVerified on approved listings whose page is unchanged, without a call", async () => {
    const provider = good();
    await ingest([makeDoc()], provider);
    await approveAll();
    const report = await ingest([makeDoc({ fetchedAt: "2026-10-25T16:00:00.000Z" })], provider);
    expect(provider.calls).toHaveLength(1);
    expect(report.reverified).toBe(1);
    expect((await store.readListings())[0].lastVerified).toBe("2026-10-25");
  });

  it("doesn't propose rejected pages again unless they change", async () => {
    const provider = good();
    await ingest([makeDoc()], provider);
    const data = rejectPending({ pending: await store.readPending(), listings: [], state: await store.readState() }, 0);
    await store.writePending(data.pending);
    await store.writeState(data.state);
    await ingest([makeDoc()], provider);
    expect(provider.calls).toHaveLength(1);
    expect(await store.readPending()).toEqual([]);
  });

  it("respects the call cap and leaves the rest for the next run", async () => {
    const provider = good();
    const docs = Array.from({ length: 25 }, (_, i) => makeDoc({ itemKey: `page:https://maple.example/${i}`, text: `${PAGE}\nRef ${i}` }));
    const report = await ingest(docs, provider);
    expect(provider.calls).toHaveLength(20);
    expect(report).toMatchObject({ callsUsed: 20, pending: 20, deferred: 5 });

    const next = await ingest(docs, provider);
    expect(provider.calls).toHaveLength(25);
    expect(next).toMatchObject({ skippedUnchanged: 20, callsUsed: 5, deferred: 0 });
  });

  it("counts retries against the cap", async () => {
    const provider = new MockProvider(() => {
      throw new RetryableError("429");
    });
    const docs = [1, 2, 3].map((i) => makeDoc({ itemKey: `k${i}`, text: `${PAGE}\n${i}` }));
    const report = await ingest(docs, provider, 7);
    expect(provider.calls).toHaveLength(7);
    expect(report).toMatchObject({ callsUsed: 7, deferred: 1 });
    // Doc 1 gave up after 5 attempts; doc 2 ran out of calls mid-retry and says why; doc 3 never started.
    expect(report.failed.map((x) => x.reason)).toEqual(["429", "extraction call cap reached (7 per run) while retrying after: 429"]);
  });

  it("explains a cap hit mid-retry instead of silently deferring (e.g. --max-calls 1 and a 503)", async () => {
    const provider = new MockProvider(() => {
      throw new RetryableError("Gemini HTTP 503 UNAVAILABLE (rate limited or busy)");
    });
    const report = await ingest([makeDoc()], provider, 1);
    expect(provider.calls).toHaveLength(1);
    expect(report).toMatchObject({ callsUsed: 1, deferred: 0 });
    expect(report.failed).toEqual([
      { source: makeDoc().itemKey, reason: "extraction call cap reached (1 per run) while retrying after: Gemini HTTP 503 UNAVAILABLE (rate limited or busy)" },
    ]);
    expect(await store.readState()).toEqual({}); // retried next run
  });

  it("keeps every field's outcome on rejected records (for --show-rejected)", async () => {
    const provider = new MockProvider(() => goodResponse({ start: f("2026-11-14", "not on the page at all") }));
    const report = await ingest([makeDoc()], provider);
    expect(report.rejected).toHaveLength(1);
    const [rejected] = report.rejected;
    expect(rejected).toMatchObject({ itemKey: makeDoc().itemKey, sourceUrl: makeDoc().sourceUrl, reason: "required fields missing or unverified: start" });
    expect(rejected.fields.find((x) => x.field === "start")).toMatchObject({ status: "discarded", quote: "not on the page at all", basis: "stated" });
    expect(rejected.fields.find((x) => x.field === "location")).toMatchObject({ status: "kept" });
  });

  it("backs off on a rate limit and then succeeds", async () => {
    const provider = new MockProvider((_input, i) => {
      if (i === 0) throw new RetryableError("429", 10);
      return goodResponse();
    });
    const report = await ingest([makeDoc()], provider);
    expect(provider.calls).toHaveLength(2);
    expect(report.pending).toBe(1);
  });

  it("retries provider failures next run instead of recording them", async () => {
    const broken = new MockProvider(() => {
      throw new Error("socket hang up");
    });
    const report = await ingest([makeDoc()], broken);
    expect(report.failed[0].reason).toBe("socket hang up");
    expect(await store.readState()).toEqual({});
    const provider = good();
    await ingest([makeDoc()], provider);
    expect(provider.calls).toHaveLength(1);
  });

  it("stops the whole run on a fatal provider error (e.g. invalid key)", async () => {
    const provider = new MockProvider(() => {
      throw new ProviderError("Gemini HTTP 400: API key not valid", true);
    });
    const docs = [1, 2, 3].map((i) => makeDoc({ itemKey: `k${i}`, text: `${PAGE}\n${i}` }));
    const report = await ingest(docs, provider);
    expect(provider.calls).toHaveLength(1);
    expect(report.stoppedEarly).toMatch(/API key/);
  });

  it("records malformed or unusable output as rejected without crashing", async () => {
    const outputs: unknown[] = ["garbage", null, { isEvent: false }, goodResponse({ start: f("2026-11-14", "not on the page at all") })];
    const provider = new MockProvider((_input, i) => outputs[i]);
    const docs = outputs.map((_, i) => makeDoc({ itemKey: `k${i}`, text: `${PAGE}\n${i}` }));
    const report = await ingest(docs, provider);
    expect(report.rejected).toHaveLength(4);
    expect(report.pending).toBe(0);
    expect(Object.values(await store.readState()).every((s) => s.outcome === "failed")).toBe(true);
  });

  it("records adapter failures and carries on", async () => {
    const failing = { name: "broken feed", fetchDocuments: () => Promise.reject(new Error("HTTP 503")) };
    const report = await runIngest({ adapters: [failing, fakeAdapter([makeDoc()])], provider: good(), store, sleep: noSleep });
    expect(report.failed).toEqual([{ source: "broken feed", reason: "HTTP 503" }]);
    expect(report.pending).toBe(1);
  });

  it("writes nothing on a dry run", async () => {
    await runIngest({ adapters: [fakeAdapter([makeDoc()])], provider: good(), store, dryRun: true, sleep: noSleep });
    expect(await store.readPending()).toEqual([]);
    expect(await store.readState()).toEqual({});
  });
});

describe("--force", () => {
  const unusable = () => new MockProvider(() => goodResponse({ start: f("2026-11-14", "not on the page at all") }));

  it("re-extracts a page the checks rejected, even though it's unchanged", async () => {
    await ingest([makeDoc()], unusable());
    expect(Object.values(await store.readState())[0].outcome).toBe("failed");

    const skipped = good();
    await ingest([makeDoc()], skipped);
    expect(skipped.calls).toHaveLength(0);

    const forced = good();
    const report = await runIngest({ adapters: [fakeAdapter([makeDoc()])], provider: forced, store, force: true, sleep: noSleep });
    expect(forced.calls).toHaveLength(1);
    expect(report.pending).toBe(1);
    expect(Object.values(await store.readState())[0].outcome).toBe("pending");
  });

  it("re-extracts a page you rejected in review", async () => {
    await ingest([makeDoc()], good());
    const data = rejectPending({ pending: await store.readPending(), listings: [], state: await store.readState() }, 0);
    await store.writePending(data.pending);
    await store.writeState(data.state);
    const forced = good();
    await runIngest({ adapters: [fakeAdapter([makeDoc()])], provider: forced, store, force: true, sleep: noSleep });
    expect(forced.calls).toHaveLength(1);
  });

  it("still skips unchanged pending and approved pages, and respects the cap", async () => {
    const docs = [1, 2, 3].map((i) => makeDoc({ itemKey: `k${i}`, text: `${PAGE}\n${i}` }));
    await ingest(docs, good());
    const data = approvePending({ pending: await store.readPending(), listings: [], state: await store.readState() }, 0); // k1 approved, k2 and k3 pending
    await store.writeListings(data.listings);
    await store.writePending(data.pending);
    await store.writeState(data.state);
    const forced = good();
    await runIngest({ adapters: [fakeAdapter(docs)], provider: forced, store, force: true, sleep: noSleep });
    expect(forced.calls).toHaveLength(0);

    const rejectedDocs = [4, 5, 6].map((i) => makeDoc({ itemKey: `r${i}`, text: `${PAGE}\n${i}` }));
    await ingest(rejectedDocs, unusable());
    const capped = good();
    const report = await runIngest({ adapters: [fakeAdapter(rejectedDocs)], provider: capped, store, force: true, maxCalls: 2, sleep: noSleep });
    expect(capped.calls).toHaveLength(2);
    expect(report.deferred).toBe(1);
  });
});

describe("duplicates across sources", () => {
  it("merges the same event from two pages into one listing with both sources", async () => {
    const a = makeDoc({ itemKey: "page:https://maple.example/2026", sourceUrl: "https://maple.example/2026" });
    const b = makeDoc({ itemKey: "page:https://club.example/maple", sourceUrl: "https://club.example/maple", fetchedAt: "2026-10-20T16:00:00.000Z" });
    await ingest([a, b], good());
    expect(await store.readPending()).toHaveLength(2);
    await approveAll();
    const listings = await store.readListings();
    expect(listings).toHaveLength(1);
    expect(listings[0].sourceUrls?.sort()).toEqual(["https://club.example/maple", "https://maple.example/2026"]);
    expect(listings[0].lastVerified).toBe("2026-10-20");
  });

  it("marks a new extraction of an existing event as an update to it", async () => {
    await ingest([makeDoc()], good());
    await approveAll();
    await ingest([makeDoc({ itemKey: "page:https://club.example/maple", sourceUrl: "https://club.example/maple" })], good());
    const [record] = await store.readPending();
    expect(record.updateOf).toBe("real-maple-hacks-2026-11-14");
    expect(record.opportunity!.id).toBe("real-maple-hacks-2026-11-14");
  });

  it("a re-read of a listing's own page that renames the event is still an update to it (hack{ville} → Hackville)", async () => {
    await ingest([makeDoc()], good());
    await approveAll();
    const renamed = PAGE.replace("Maple Hacks 2026\n", "MapleHacks Weekend\n");
    const provider = new MockProvider(() => goodResponse({ name: f("MapleHacks Weekend", "MapleHacks Weekend") }));
    await ingest([makeDoc({ text: renamed, fetchedAt: "2026-10-25T16:00:00.000Z" })], provider);
    const [record] = await store.readPending();
    expect(record.opportunity!.name).toBe("MapleHacks Weekend");
    expect(record.updateOf).toBe("real-maple-hacks-2026-11-14");
    expect(record.opportunity!.id).toBe("real-maple-hacks-2026-11-14");
    await approveAll();
    expect((await store.readListings()).map((l) => [l.id, l.name])).toEqual([["real-maple-hacks-2026-11-14", "MapleHacks Weekend"]]);
  });

  it("a renamed event on the same page with a different start date is a new edition, not an update", async () => {
    await ingest([makeDoc()], good());
    await approveAll();
    const next = PAGE.replace("Maple Hacks 2026\n", "MapleHacks Weekend\n").replace("November 14–15, 2026", "November 21–22, 2026");
    const provider = new MockProvider(() =>
      goodResponse({
        name: f("MapleHacks Weekend", "MapleHacks Weekend"),
        start: f("2026-11-21", "November 21–22, 2026"),
        end: f("2026-11-22", "November 21–22, 2026"),
      }),
    );
    await ingest([makeDoc({ text: next, fetchedAt: "2026-10-25T16:00:00.000Z" })], provider);
    const [record] = await store.readPending();
    expect(record.updateOf).toBeNull();
  });
});

describe("runIngest with autoPublish", () => {
  const autoIngest = (docs: Parameters<typeof fakeAdapter>[0], provider: MockProvider) =>
    runIngest({ adapters: [fakeAdapter(docs)], provider, store, autoPublish: true, sleep: noSleep });

  it("publishes a fully verified new event to auto-listings, not listings or pending", async () => {
    const report = await autoIngest([makeDoc()], good());
    expect(report).toMatchObject({ autoPublished: ["Maple Hacks 2026"], pending: 0 });
    expect((await store.readAutoListings()).map((o) => o.id)).toEqual(["auto-maple-hacks-2026-11-14"]);
    expect(await store.readListings()).toEqual([]);
    expect(await store.readPending()).toEqual([]);
    expect(Object.values(await store.readState())[0]).toMatchObject({ outcome: "auto", listingId: "auto-maple-hacks-2026-11-14" });
  });

  it("sends an update to a reviewed listing to pending instead", async () => {
    await ingest([makeDoc()], good());
    await approveAll();
    const report = await autoIngest([makeDoc({ itemKey: "page:https://maple.example/other", text: `${PAGE}\nMore info soon.` })], good());
    expect(report.autoPublished).toEqual([]);
    expect(report.pending).toBe(1);
    expect(await store.readAutoListings()).toEqual([]);
  });

  it("never auto-publishes a record whose timezone the AI estimated", async () => {
    const provider = new MockProvider(
      () => goodResponse({ location: f(null, null, null) }),
      () => ({ timezone: "America/Toronto", reason: "Waterloo, Ontario." }),
    );
    const report = await autoIngest([makeDoc()], provider);
    expect(report).toMatchObject({ autoPublished: [], pending: 1, callsUsed: 2 });
    expect((await store.readPending())[0].opportunity?.timezoneConfirmation?.basis).toBe("estimated by AI");
    expect(await store.readAutoListings()).toEqual([]);
  });

  it("bumps lastVerified on unchanged auto listings without a call", async () => {
    const provider = good();
    await autoIngest([makeDoc()], provider);
    const report = await autoIngest([makeDoc({ fetchedAt: "2026-10-25T16:00:00.000Z" })], provider);
    expect(provider.calls).toHaveLength(1);
    expect(report.autoReverified).toBe(1);
    expect((await store.readAutoListings())[0].lastVerified).toBe("2026-10-25");
  });

  it("takes an auto listing down when its page changes and no longer passes the checks", async () => {
    await autoIngest([makeDoc()], good());
    const report = await autoIngest([makeDoc({ text: `${PAGE}\nUpdated.` })], new MockProvider(() => goodResponse({ start: f(null, null, null) })));
    expect(report.rejected).toHaveLength(1);
    expect(await store.readAutoListings()).toEqual([]);
  });

  it("takes an auto listing down when its page changes and a plain ingest sends it to pending", async () => {
    await autoIngest([makeDoc()], good());
    await ingest([makeDoc({ text: `${PAGE}\nUpdated.` })], good());
    expect(await store.readAutoListings()).toEqual([]);
    expect(await store.readPending()).toHaveLength(1);
  });

  it("replaces an auto listing whose event was renamed on its page", async () => {
    await autoIngest([makeDoc()], good());
    const renamed = PAGE.replace("Maple Hacks 2026", "Maple Hacks 2026 Fall");
    await autoIngest([makeDoc({ text: renamed })], new MockProvider(() => goodResponse({ name: f("Maple Hacks 2026 Fall", "Maple Hacks 2026 Fall") })));
    expect((await store.readAutoListings()).map((o) => o.id)).toEqual(["auto-maple-hacks-fall-2026-11-14"]);
  });
});

describe("details pages (--for)", () => {
  const FAQ_URL = "https://maple.example/faq";
  const FAQ = `Maple Hacks FAQ
Lodging: we do not provide overnight accommodation.`;
  const NONE = { value: null, quote: null, basis: null };
  const faqDoc = (text = FAQ) => makeDoc({ itemKey: `page:${FAQ_URL}`, sourceUrl: FAQ_URL, text });
  const faqProvider = () =>
    new MockProvider(() => goodResponse({ start: NONE, end: NONE, location: NONE, lodgingSupport: f("none", "Lodging: we do not provide overnight accommodation.") }));

  async function approvedListing() {
    await ingest([makeDoc()], good());
    await approveAll();
    return (await store.readListings())[0];
  }

  it("fills a missing field on the reviewed listing after review, and nothing else", async () => {
    const listing = await approvedListing();
    expect(listing.lodgingSupport).toBeNull();
    const report = await runIngest({ adapters: [fakeAdapter([faqDoc()])], provider: faqProvider(), store, supplementFor: listing.id, sleep: noSleep });
    expect(report.pending).toBe(1);
    const [record] = await store.readPending();
    expect(record).toMatchObject({ updateOf: listing.id, supplement: { listingId: listing.id, filled: ["lodgingSupport"] } });
    // Still waiting for review.
    expect((await store.readListings())[0].lodgingSupport).toBeNull();
    await approveAll();
    const [after] = await store.readListings();
    expect(after).toMatchObject({ ...listing, lodgingSupport: "none", sourceUrls: [listing.sourceUrl, FAQ_URL], evidence: expect.any(Object) });
    expect(after.evidence.lodgingSupport).toMatchObject({ sourceUrl: FAQ_URL });
    expect((await store.readState())[`page:${FAQ_URL}`]).toMatchObject({ outcome: "approved", supplementOf: listing.id });
  });

  it("reads the page as a details page again on later runs, and doesn't re-verify the listing", async () => {
    const listing = await approvedListing();
    await runIngest({ adapters: [fakeAdapter([faqDoc()])], provider: faqProvider(), store, supplementFor: listing.id, sleep: noSleep });
    await approveAll();
    const later = await runIngest({ adapters: [fakeAdapter([{ ...faqDoc(), fetchedAt: "2026-12-01T16:00:00.000Z" }])], provider: faqProvider(), store, sleep: noSleep });
    expect(later).toMatchObject({ skippedUnchanged: 1, reverified: 0 });
    const changed = await runIngest({ adapters: [fakeAdapter([faqDoc(`${FAQ}\nMore soon.`)])], provider: faqProvider(), store, sleep: noSleep });
    // The field is filled now, so the changed page adds nothing: rejected as a details page, not as an event.
    expect(changed.rejected[0].reason).toMatch(/nothing/);
  });

  it("re-reads the listing's own page as a details page without touching its main record", async () => {
    const listing = await approvedListing();
    const before = (await store.readState())[makeDoc().itemKey];
    const report = await runIngest({ adapters: [fakeAdapter([makeDoc()])], provider: good(), store, supplementFor: listing.id, sleep: noSleep });
    expect(report.skippedUnchanged).toBe(0);
    expect((await store.readState())[makeDoc().itemKey]).toEqual(before);
    expect((await store.readState())[`${makeDoc().itemKey}#details`]).toMatchObject({ supplementOf: listing.id });
  });

  it("fails clearly when the listing id doesn't exist", async () => {
    const report = await runIngest({ adapters: [fakeAdapter([faqDoc()])], provider: faqProvider(), store, supplementFor: "real-nope", sleep: noSleep });
    expect(report.failed[0].reason).toMatch(/no reviewed listing/);
  });
});
