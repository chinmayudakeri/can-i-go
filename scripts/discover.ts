/**
 * npm run discover                               → list candidate event pages and what would happen to each
 * npm run discover -- --ingest                   → extract feed items and allowed candidates into pending.json
 * npm run discover -- --ingest --auto-publish    → publish verified records to auto-listings.json, labelled NOT REVIEWED
 * npm run discover -- --search [--query "…"]     → also Google-search for event pages (config "searchQueries" by default);
 *                                                  found sites are fetched if robots.txt allows, and always wait for review
 * Options: --max-calls N, --max-candidates N (default 30), --dry-run (write nothing)
 *
 * Candidates come from data/real/feeds.json items and the links on data/real/seeds.json pages.
 * data/real/config.json "autoMode" decides which domains may be fetched: "allowlist" (default)
 * or "robots-only" (runs you start yourself only; unattended runs always use the allowlist).
 */
import { existsSync } from "node:fs";
import { parseArgs } from "node:util";
import { DEFAULT_MAX_CANDIDATES, isUnattended, resolveCallCap, UNATTENDED_MAX_CALLS, userBlockedReason } from "@/ingest/discover";
import { runDiscover } from "@/ingest/discoverRun";
import { DEFAULT_GEMINI_MODEL, GeminiProvider } from "@/ingest/extract/gemini";
import { createGuardedFetch } from "@/ingest/fetcher";
import { createStore } from "@/ingest/store";

function fail(message: string): never {
  console.error(`✗ ${message}`);
  process.exit(1);
}

async function main() {
  const { values } = parseArgs({
    options: {
      ingest: { type: "boolean", default: false },
      "auto-publish": { type: "boolean", default: false },
      search: { type: "boolean", default: false },
      query: { type: "string", multiple: true },
      "max-calls": { type: "string" },
      "max-candidates": { type: "string" },
      "dry-run": { type: "boolean", default: false },
      help: { type: "boolean", default: false },
    },
  });
  if (values.help) {
    console.log('Usage: npm run discover [-- --ingest [--auto-publish]] [--search [--query "…"]] [--max-calls N] [--max-candidates N] [--dry-run]');
    return;
  }
  if (values["auto-publish"] && !values.ingest) fail("--auto-publish needs --ingest");

  const unattended = isUnattended(process.env);
  const requested = values["max-calls"] === undefined ? undefined : Number(values["max-calls"]);
  let maxCalls: number;
  try {
    maxCalls = resolveCallCap(requested, { unattended });
  } catch (e) {
    fail((e as Error).message);
  }
  if (unattended && requested !== undefined && requested > UNATTENDED_MAX_CALLS) {
    console.log(`Note: unattended runs are capped at ${UNATTENDED_MAX_CALLS} calls; using ${maxCalls}.`);
  }
  const maxCandidates = values["max-candidates"] === undefined ? DEFAULT_MAX_CANDIDATES : Number(values["max-candidates"]);
  if (!Number.isInteger(maxCandidates) || maxCandidates < 0) fail("--max-candidates must be a whole number ≥ 0");

  const store = createStore();
  const config = await store.readConfig();
  // Every request and redirect hop: URL safety, the policy table, your blocklist, then robots.txt.
  const fetch = createGuardedFetch({ isBlockedHost: (u) => userBlockedReason(u, config) });

  let provider: GeminiProvider | undefined;
  if (values.query?.length && !values.search) fail("--query needs --search");
  if (values.ingest || values.search) {
    if (existsSync(".env")) process.loadEnvFile(".env");
    provider = new GeminiProvider({ apiKey: process.env.GEMINI_API_KEY ?? "", model: process.env.GEMINI_MODEL?.trim() || DEFAULT_GEMINI_MODEL });
  }

  console.log(
    `Discovering (${values.search ? "with Google search, " : ""}${values.ingest ? `extracting with at most ${maxCalls} call(s)${values["auto-publish"] ? ", auto-publishing" : ""}` : "listing only, no extraction"}${values["dry-run"] ? ", dry run" : ""}${unattended ? ", unattended" : ""})…`,
  );
  const report = await runDiscover({
    store,
    fetch,
    ingest: values.ingest,
    autoPublish: values["auto-publish"],
    search: values.search,
    queries: values.query,
    provider,
    maxCalls,
    maxCandidates,
    dryRun: values["dry-run"],
    unattended,
    now: new Date(),
    log: (m) => console.log(`  ${m}`),
  });

  console.log(`\nMode: ${report.mode}${report.modeWarning ? ` (${report.modeWarning})` : ""}`);
  if (values.search) console.log(`Search calls: ${report.searchCalls}`);
  console.log(`Candidates: ${report.candidates.length}`);
  for (const c of report.candidates) console.log(`  ${c.decision.fetch ? "✓ fetch" : "✗ skip "} ${c.url}\n      ${c.decision.reason} (found on ${c.foundOn})`);
  if (report.removed.length) {
    console.log(`Removed from auto-listings: ${report.removed.length}`);
    for (const r of report.removed) console.log(`  ${r.name} (${r.id}): ${r.reason}`);
  }
  for (const f of report.sourceFailures) console.log(`  could not read ${f.source}: ${f.reason}`);

  const ing = report.ingest;
  if (ing) {
    console.log(`
Documents: ${ing.documents}   Unchanged (no call): ${ing.skippedUnchanged}
Published (NOT REVIEWED): ${ing.autoPublished.length}${ing.autoPublished.length ? ` (${ing.autoPublished.join(", ")})` : ""}
New pending (for npm run review): ${ing.pending}
Rejected by the checks: ${ing.rejected.length}   Failed: ${ing.failed.length}
Calls used: ${ing.callsUsed}/${ing.callCap}${ing.deferred ? `; ${ing.deferred} left for the next run` : ""}`);
    for (const f of ing.failed) console.log(`  failed ${f.source}: ${f.reason}`);
    if (ing.stoppedEarly) fail(`stopped early: ${ing.stoppedEarly}`);
  }

  if (report.newDomains.length) {
    console.log(`\nNew domains used (terms not reviewed): ${report.newDomains.length}`);
    for (const d of report.newDomains) {
      console.log(`  ${d}\n      read its terms, then: npm run allow -- ${d}   or   npm run block -- ${d} --note "why"`);
    }
  }
  if (!values.ingest && report.candidates.some((c) => c.decision.fetch)) console.log("\nAdd --ingest to extract the ✓ candidates.");
}

main().catch((err: Error) => fail(err.message));
