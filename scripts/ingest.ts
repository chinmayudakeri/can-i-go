/**
 * npm run ingest                      → every feed in data/real/feeds.json
 * npm run ingest -- --url <link>      → one event page you chose
 * npm run ingest -- --url <link> --for <listing id>
 *                                     → a details page (FAQ, apply, info) that fills a reviewed listing's missing fields
 * npm run ingest -- --recheck         → every page of every upcoming reviewed listing (unchanged pages cost no call)
 * Options: --max-calls N (default 20), --dry-run (write nothing),
 *          --show-rejected (print every field of rejected records with its quote and why it was kept or discarded),
 *          --force (re-extract pages state.json recorded as rejected, even if unchanged; still capped)
 *
 * Results go to data/real/pending.json for `npm run review`. Nothing is published without your approval.
 */
import { existsSync } from "node:fs";
import { parseArgs } from "node:util";
import { SingleUrlAdapter, adaptersForFeeds, type SourceAdapter } from "@/ingest/adapters";
import { DEFAULT_MAX_CALLS } from "@/ingest/budget";
import { userBlockedReason } from "@/ingest/discover";
import { DEFAULT_GEMINI_MODEL, GeminiProvider } from "@/ingest/extract/gemini";
import { createGuardedFetch } from "@/ingest/fetcher";
import { allSourceUrls } from "@/ingest/dedupe";
import { detailsLinks } from "@/ingest/detailsLinks";
import { runIngest, type IngestReport } from "@/ingest/pipeline";
import { recheckUrls } from "@/ingest/recheck";
import { checkSitePolicy } from "@/ingest/policy";
import { formatRejected } from "@/ingest/review";
import { parseSafeUrl } from "@/ingest/safeUrl";
import { createStore } from "@/ingest/store";
import { waterlooDate } from "@/ingest/time";
import { localDate } from "@/lib/deadline";

function fail(message: string): never {
  console.error(`✗ ${message}`);
  process.exit(1);
}

async function main() {
  const { values } = parseArgs({
    options: {
      url: { type: "string", multiple: true },
      for: { type: "string" },
      recheck: { type: "boolean", default: false },
      "find-details": { type: "boolean", default: false },
      "max-calls": { type: "string" },
      "dry-run": { type: "boolean", default: false },
      "show-rejected": { type: "boolean", default: false },
      force: { type: "boolean", default: false },
      help: { type: "boolean", default: false },
    },
  });
  if (values.help) {
    console.log("Usage: npm run ingest [-- --url <link> [--for <listing id>] | --recheck | --find-details] [--max-calls N] [--dry-run] [--show-rejected] [--force]");
    return;
  }

  const maxCalls = values["max-calls"] === undefined ? DEFAULT_MAX_CALLS : Number(values["max-calls"]);
  if (!Number.isInteger(maxCalls) || maxCalls < 0) fail("--max-calls must be a whole number ≥ 0");

  const store = createStore();
  const supplementFor = values.for;
  if (supplementFor !== undefined) {
    if (!values.url?.length) fail("--for needs --url <details page>");
    if (!(await store.readListings()).some((l) => l.id === supplementFor)) fail(`--for: no reviewed listing with id ${supplementFor} in ${store.files.listings}`);
  }
  // Your blocklist (data/real/config.json) applies here too, on every request and redirect.
  const config = await store.readConfig();
  const fetch = createGuardedFetch({ isBlockedHost: (u) => userBlockedReason(u, config) });
  let adapters: SourceAdapter[] = [];
  /** `--find-details`: one run per listing, each reading that listing's details pages. */
  let detailRuns: { listingId: string; adapters: SourceAdapter[] }[] = [];
  if (values["find-details"]) {
    if (values.recheck || values.url?.length || supplementFor !== undefined) fail("--find-details finds the pages itself; don't combine it with --recheck, --url or --for");
    const today = waterlooDate(new Date().toISOString());
    const state = await store.readState();
    const upcoming = (await store.readListings()).filter((l) => localDate(l.end, l.timezone) >= today);
    for (const listing of upcoming) {
      let docs;
      try {
        docs = await new SingleUrlAdapter(listing.officialUrl, fetch).fetchDocuments();
      } catch (err) {
        console.log(`  skipped ${listing.id}: ${(err as Error).message}`);
        continue;
      }
      const known = new Set([...Object.keys(state).map((k) => k.slice("page:".length)), ...allSourceUrls(listing)]);
      const urls = detailsLinks(docs[0]?.text ?? "", docs[0]?.sourceUrl ?? listing.officialUrl).filter((u) => !known.has(u));
      const allowed = urls.filter((u) => {
        const url = parseSafeUrl(u);
        const policy = checkSitePolicy(url, "page");
        return policy.allowed && !userBlockedReason(url, config);
      });
      if (!allowed.length) continue;
      console.log(`  ${listing.id}: ${allowed.join(", ")}`);
      detailRuns.push({ listingId: listing.id, adapters: allowed.map((u) => new SingleUrlAdapter(u, fetch)) });
    }
    console.log(`Found ${detailRuns.reduce((n, r) => n + r.adapters.length, 0)} new details page(s) for ${detailRuns.length} listing(s).`);
  } else if (values.recheck) {
    if (values.url?.length || supplementFor !== undefined) fail("--recheck reads the listings' own pages; don't combine it with --url or --for");
    // Upcoming reviewed listings only: an event that's over doesn't need re-checking.
    const today = waterlooDate(new Date().toISOString());
    const urls = recheckUrls(await store.readListings(), await store.readState(), today);
    adapters = urls.flatMap((raw) => {
      const url = parseSafeUrl(raw);
      const policy = checkSitePolicy(url, "page");
      const refused = policy.allowed ? userBlockedReason(url, config) : policy.reason;
      if (refused) {
        console.log(`  skipped ${url.href}: ${refused}`);
        return [];
      }
      return [new SingleUrlAdapter(url.href, fetch)];
    });
    console.log(`Re-checking ${adapters.length} page(s) of upcoming reviewed listings.`);
  } else if (values.url?.length) {
    adapters = values.url.map((raw) => {
      const url = parseSafeUrl(raw);
      const policy = checkSitePolicy(url, "page");
      if (!policy.allowed) fail(`${url.hostname}: ${policy.reason}`);
      const blocked = userBlockedReason(url, config);
      if (blocked) fail(`${url.hostname}: ${blocked}`);
      return new SingleUrlAdapter(url.href, fetch);
    });
    console.log("Note: robots.txt is checked automatically, but checking that site's terms of service is up to you.");
  } else {
    const feeds = await store.readFeeds();
    if (!feeds.length) fail(`No feeds configured. Add some to ${store.files.feeds} or use --url <link>. See README → Stage 2.`);
    adapters = adaptersForFeeds(feeds, fetch);
  }

  // After input checks, so a refused URL or missing feed is reported even without a key.
  if (existsSync(".env")) process.loadEnvFile(".env");
  const provider = new GeminiProvider({
    apiKey: process.env.GEMINI_API_KEY ?? "",
    model: process.env.GEMINI_MODEL?.trim() || DEFAULT_GEMINI_MODEL,
  });

  console.log(`Extracting with ${provider.name}, at most ${maxCalls} call(s)${values["dry-run"] ? " (dry run)" : ""}…`);
  const run = (adapterList: SourceAdapter[], forId: string | undefined, calls: number) =>
    runIngest({ adapters: adapterList, provider, store, maxCalls: calls, dryRun: values["dry-run"], force: values.force, supplementFor: forId, log: (m) => console.log(`  ${m}`) });
  let report: IngestReport;
  if (values["find-details"]) {
    const reports: IngestReport[] = [];
    for (const r of detailRuns) {
      const left = maxCalls - reports.reduce((n, x) => n + x.callsUsed, 0);
      if (left <= 0) break;
      reports.push(await run(r.adapters, r.listingId, left));
    }
    report = combineReports(reports, maxCalls);
  } else {
    report = await run(adapters, supplementFor, maxCalls);
  }

  console.log(`
Documents: ${report.documents}
Unchanged (no call): ${report.skippedUnchanged}${report.reverified ? `, ${report.reverified} listing(s) re-verified` : ""}
New pending: ${report.pending}${report.needsReviewerTimezone ? ` (${report.needsReviewerTimezone} need a reviewer timezone)` : ""}
Rejected: ${report.rejected.length}
Failed (retried next run): ${report.failed.length}
Calls used: ${report.callsUsed}/${report.callCap}${report.deferred ? `; ${report.deferred} document(s) left for the next run` : ""}`);
  for (const r of report.rejected) console.log(`  rejected ${r.itemKey}: ${r.reason}`);
  if (values["show-rejected"] && report.rejected.length) {
    const width = Math.min(process.stdout.columns || 100, 140);
    console.log(`\n${formatRejected(report.rejected, width, [process.env.GEMINI_API_KEY ?? ""])}`);
  } else if (report.rejected.length) {
    console.log("  (add --show-rejected to see every field, its quote, and why it was kept or discarded)");
  }
  for (const f of report.failed) console.log(`  failed ${f.source}: ${f.reason}`);
  if (report.stoppedEarly) fail(`stopped early: ${report.stoppedEarly}`);
  if (report.pending) console.log("\nRun `npm run review` to approve or reject.");
}

/** Sums the reports of several runs (`--find-details` runs once per listing). */
function combineReports(reports: IngestReport[], callCap: number): IngestReport {
  const total: IngestReport = {
    documents: 0,
    skippedUnchanged: 0,
    reverified: 0,
    pending: 0,
    autoPublished: [],
    autoReverified: 0,
    needsReviewerTimezone: 0,
    rejected: [],
    failed: [],
    deferred: 0,
    callsUsed: 0,
    callCap,
    stoppedEarly: null,
  };
  for (const r of reports) {
    for (const key of Object.keys(total) as (keyof IngestReport)[]) {
      const value = r[key];
      if (typeof value === "number" && key !== "callCap") (total[key] as number) += value;
      else if (Array.isArray(value)) (total[key] as unknown[]).push(...value);
    }
    total.stoppedEarly ??= r.stoppedEarly;
  }
  return total;
}

main().catch((err: Error) => fail(err.message));
