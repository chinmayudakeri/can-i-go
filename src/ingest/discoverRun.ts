import type { Opportunity } from "@/lib/types";
import { adaptersForFeeds, SingleUrlAdapter, type RawDocument, type SourceAdapter } from "./adapters";
import { dedupeKey } from "./dedupe";
import {
  DEFAULT_DISCOVER_KEYWORDS,
  DEFAULT_MAX_CANDIDATES,
  decideCandidate,
  effectiveAutoMode,
  harvestCandidates,
  recordDomains,
  removeBlocked,
  type AutoMode,
  type Candidate,
  type CandidateDecision,
} from "./discover";
import type { ExtractionProvider } from "./extract/types";
import type { GuardedFetch } from "./fetcher";
import { runIngest, type IngestReport } from "./pipeline";
import type { Store } from "./store";
import { waterlooDate } from "./time";

export interface DiscoverOptions {
  store: Store;
  /** Built with the config blocklist (createGuardedFetch({ isBlockedHost })); robots.txt is checked there. */
  fetch: GuardedFetch;
  /** Extract candidates (and feed items). Without it the run only lists what it would do. */
  ingest: boolean;
  /** Publish verified records to auto-listings.json (requires ingest). */
  autoPublish: boolean;
  provider?: ExtractionProvider;
  /** Already resolved with resolveCallCap. */
  maxCalls: number;
  maxCandidates?: number;
  dryRun?: boolean;
  unattended: boolean;
  now: Date;
  sleep?: (ms: number) => Promise<void>;
  log?: (message: string) => void;
}

export interface DiscoverReport {
  mode: AutoMode;
  modeWarning: string | null;
  candidates: (Candidate & { decision: CandidateDecision })[];
  /** Auto listings removed at the start: blocked domain, or now reviewed. */
  removed: { id: string; name: string; reason: string }[];
  /** Domains fetched for the first time in robots-only mode ("terms not reviewed"). */
  newDomains: string[];
  /** Feeds or seed pages that couldn't be read. */
  sourceFailures: { source: string; reason: string }[];
  ingest: IngestReport | null;
}

/** Already-fetched documents, so feed items aren't downloaded twice in one run. */
function staticAdapter(name: string, docs: RawDocument[]): SourceAdapter {
  return { name, fetchDocuments: async () => docs };
}

/**
 * One discovery run:
 * 1. drop auto listings on blocked domains (and ones a person has since reviewed);
 * 2. read feeds and seed pages, harvest candidate event pages, decide which may be fetched;
 * 3. with `ingest`, extract feed items and allowed candidates (capped), publishing to
 *    auto-listings.json with `autoPublish` or to pending.json otherwise;
 * 4. log every domain fetched on robots-only terms.
 */
export async function runDiscover(o: DiscoverOptions): Promise<DiscoverReport> {
  const log = o.log ?? (() => {});
  if (o.autoPublish && !o.ingest) throw new Error("--auto-publish needs --ingest");
  if (o.ingest && !o.provider) throw new Error("--ingest needs an extraction provider");

  const config = await o.store.readConfig();
  const { mode, warning } = effectiveAutoMode(config, { unattended: o.unattended });
  if (warning) log(`! ${warning}`);

  // 1. Cleanup.
  const [auto, listings, state] = await Promise.all([o.store.readAutoListings(), o.store.readListings(), o.store.readState()]);
  const { kept, removed } = removeBlocked(auto, config);
  const reviewedKeys = new Set(listings.map(dedupeKey));
  const stillAuto: Opportunity[] = [];
  for (const a of kept) {
    if (reviewedKeys.has(dedupeKey(a))) removed.push({ id: a.id, name: a.name, reason: "now a reviewed listing" });
    else stillAuto.push(a);
  }
  if (removed.length && !o.dryRun) {
    const gone = new Set(removed.map((r) => r.id));
    for (const [key, entry] of Object.entries(state)) {
      if (entry.outcome === "auto" && entry.listingId && gone.has(entry.listingId)) state[key] = { textHash: entry.textHash, lastFetched: entry.lastFetched, outcome: "rejected" };
    }
    await o.store.writeAutoListings(stillAuto);
    await o.store.writeState(state);
  }
  for (const r of removed) log(`− removed ${r.name} (${r.id}): ${r.reason}`);

  // 2. Sources and candidates.
  const [feeds, seeds] = await Promise.all([o.store.readFeeds(), o.store.readSeeds()]);
  const sourceFailures: DiscoverReport["sourceFailures"] = [];
  const feedDocs: RawDocument[] = [];
  for (const adapter of adaptersForFeeds(feeds, o.fetch)) {
    try {
      feedDocs.push(...(await adapter.fetchDocuments()));
    } catch (e) {
      sourceFailures.push({ source: adapter.name, reason: (e as Error).message });
    }
  }
  const harvested: Candidate[] = harvestCandidates(feedDocs, DEFAULT_DISCOVER_KEYWORDS, Infinity);
  for (const seed of seeds) {
    try {
      const docs = await new SingleUrlAdapter(seed.url, o.fetch).fetchDocuments();
      harvested.push(...harvestCandidates(docs, seed.keywords ?? DEFAULT_DISCOVER_KEYWORDS, Infinity));
    } catch (e) {
      sourceFailures.push({ source: seed.name, reason: (e as Error).message });
    }
  }
  const seen = new Set<string>();
  const unique = harvested.filter((c) => !seen.has(c.url) && !!seen.add(c.url)).slice(0, o.maxCandidates ?? DEFAULT_MAX_CANDIDATES);
  const ownHosts = [...feeds, ...seeds].map((s) => new URL(s.url).hostname.toLowerCase());
  const candidates = unique.map((c) => ({ ...c, decision: decideCandidate(c.url, { mode, config, ownHosts }) }));
  for (const f of sourceFailures) log(`✗ ${f.source}: ${f.reason}`);

  const report: DiscoverReport = { mode, modeWarning: warning, candidates, removed, newDomains: [], sourceFailures, ingest: null };
  if (!o.ingest) return report;

  // 3. Extract. Domains count as used only once a page was actually fetched.
  const used: string[] = [];
  const candidateAdapters: SourceAdapter[] = candidates.flatMap((c) => {
    if (!c.decision.fetch) return [];
    const decision = c.decision;
    const page = new SingleUrlAdapter(c.url, o.fetch);
    return [
      {
        name: page.name,
        fetchDocuments: async () => {
          const docs = await page.fetchDocuments();
          if (decision.logDomain) used.push(decision.domain);
          return docs;
        },
      },
    ];
  });
  report.ingest = await runIngest({
    adapters: [staticAdapter("Feeds", feedDocs), ...candidateAdapters],
    provider: o.provider!,
    store: o.store,
    maxCalls: o.maxCalls,
    dryRun: o.dryRun,
    autoPublish: o.autoPublish,
    sleep: o.sleep,
    log,
  });

  // 4. Domain log.
  const domains = await o.store.readDomainsUsed();
  const { log: nextLog, newDomains } = recordDomains(domains, used, waterlooDate(o.now.toISOString()));
  report.newDomains = newDomains;
  if (newDomains.length && !o.dryRun) await o.store.writeDomainsUsed(nextLog);
  return report;
}
