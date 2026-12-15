import type { Opportunity } from "@/lib/types";
import { InvalidOpportunityError, parseOpportunities } from "@/lib/validate";
import type { SourceAdapter } from "./adapters";
import { BudgetExhaustedError, CallBudget, DEFAULT_MAX_CALLS } from "./budget";
import { dedupeKey, dedupeKeyFromDate, localStartDate, upsertListing } from "./dedupe";
import { AUTO_ID_PREFIX } from "./discover";
import { extractOpportunity } from "./extract/extractOpportunity";
import { ProviderError, type ExtractionProvider } from "./extract/types";
import { hashText } from "./hash";
import type { Store } from "./store";
import { waterlooDate } from "./time";
import { carryForward } from "./carryForward";
import { prepareText } from "./extract/prompt";
import { extractSupplement } from "./supplement";
import { NEEDS_REVIEWER_TIMEZONE } from "./timezoneDraft";
import type { FieldReport, PendingRecord } from "./types";

/** State key suffix for a listing's own page read again as a details page. */
export const DETAILS_KEY_SUFFIX = "#details";

export interface IngestOptions {
  adapters: SourceAdapter[];
  provider: ExtractionProvider;
  store: Store;
  maxCalls?: number;
  dryRun?: boolean;
  /**
   * Re-extract pages that state.json recorded as rejected (by the checks, or by you in review),
   * even if their text is unchanged. Pending and approved pages are still skipped. Calls stay capped.
   */
  force?: boolean;
  /**
   * `discover --auto-publish`: a record that passes every check, needs no reviewer timezone and
   * isn't an update to a reviewed listing goes to auto-listings.json (shown as not reviewed)
   * instead of pending.json. Never writes listings.json.
   */
  autoPublish?: boolean;
  /**
   * `ingest --url <page> --for <listing id>`: the pages are details pages (FAQ, apply, info) for that
   * reviewed listing. They only fill its missing fields, and the result still waits for review.
   * A page recorded as a details page in state.json is read as one again on later runs.
   */
  supplementFor?: string;
  sleep?: (ms: number) => Promise<void>;
  log?: (message: string) => void;
}

export interface IngestReport {
  documents: number;
  /** Unchanged since last run, so no extraction call was made. */
  skippedUnchanged: number;
  /** Unchanged and already approved: lastVerified bumped without a call. */
  reverified: number;
  /** New records added to pending.json. */
  pending: number;
  /** Names published to auto-listings.json this run (autoPublish only). */
  autoPublished: string[];
  /** Unchanged auto listings whose lastVerified was bumped. */
  autoReverified: number;
  /** Of those, records waiting for the reviewer to type a timezone. */
  needsReviewerTimezone: number;
  /** Extracted but rejected (missing required facts or invalid), with every field's outcome for --show-rejected. */
  rejected: { itemKey: string; sourceUrl: string; reason: string; fields: FieldReport[] }[];
  /** Adapters or documents that failed (network, blocked by policy/robots, provider error). Retried next run. */
  failed: { source: string; reason: string }[];
  /** Documents left for a later run because the call cap was reached. */
  deferred: number;
  callsUsed: number;
  callCap: number;
  /** Set when the run stopped early on a configuration error (e.g. invalid API key). */
  stoppedEarly: string | null;
}

/**
 * Fetch → hash check → extract (capped) → verify/validate → pending.json.
 * Nothing goes to listings.json except a lastVerified bump for unchanged,
 * already-approved pages; new data always waits for `npm run review`.
 */
export async function runIngest(options: IngestOptions): Promise<IngestReport> {
  const { adapters, provider, store, dryRun = false, force = false, autoPublish = false, sleep, log = () => {} } = options;
  const budget = new CallBudget(options.maxCalls ?? DEFAULT_MAX_CALLS);
  const [state, pendingList, listings, autoListings] = await Promise.all([
    store.readState(),
    store.readPending(),
    store.readListings(),
    store.readAutoListings(),
  ]);
  let pending = pendingList;
  let nextListings: Opportunity[] = listings;
  let listingsChanged = false;
  let nextAuto: Opportunity[] = autoListings;
  let autoChanged = false;

  const report: IngestReport = {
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
    callCap: budget.cap,
    stoppedEarly: null,
  };

  run: for (const adapter of adapters) {
    let docs;
    try {
      docs = await adapter.fetchDocuments();
    } catch (err) {
      report.failed.push({ source: adapter.name, reason: (err as Error).message });
      log(`✗ ${adapter.name}: ${(err as Error).message}`);
      continue;
    }
    log(`${adapter.name}: ${docs.length} document(s)`);

    for (const fetched of docs) {
      // `--for <id>` on the listing's own page: tracked under its own key, so the page's main record
      // (approved, re-verified on later runs) is left as it is.
      const ownPage = options.supplementFor && state[fetched.itemKey]?.listingId === options.supplementFor && !state[fetched.itemKey]?.supplementOf;
      const doc = ownPage ? { ...fetched, itemKey: `${fetched.itemKey}${DETAILS_KEY_SUFFIX}` } : fetched;
      report.documents++;
      const textHash = hashText(doc.text);
      const prev = state[doc.itemKey];

      const forced = force && (prev?.outcome === "failed" || prev?.outcome === "rejected");
      if (forced) log(`↻ ${doc.itemKey}: re-extracting (previously ${prev!.outcome === "failed" ? "rejected by the checks" : "rejected in review"})`);
      if (prev && prev.textHash === textHash && !forced) {
        report.skippedUnchanged++;
        // A details page never re-verifies the listing: its dates come from the listing's own page.
        if (prev.outcome === "approved" && prev.listingId && !prev.supplementOf) {
          const verified = waterlooDate(doc.fetchedAt);
          nextListings = nextListings.map((l) => {
            if (l.id !== prev.listingId || l.lastVerified >= verified) return l;
            listingsChanged = true;
            report.reverified++;
            return { ...l, lastVerified: verified };
          });
        }
        if (prev.outcome === "auto" && prev.listingId) {
          const verified = waterlooDate(doc.fetchedAt);
          nextAuto = nextAuto.map((l) => {
            if (l.id !== prev.listingId || l.lastVerified >= verified) return l;
            autoChanged = true;
            report.autoReverified++;
            return { ...l, lastVerified: verified };
          });
        }
        state[doc.itemKey] = { ...prev, lastFetched: doc.fetchedAt };
        continue;
      }

      if (budget.remaining === 0) {
        report.deferred++;
        continue;
      }

      /** Records an extraction error; true when the whole run must stop. */
      const onExtractError = (err: unknown): boolean => {
        if (err instanceof BudgetExhaustedError) {
          if (err.lastError) {
            // The call was made and failed; say why rather than silently deferring.
            report.failed.push({ source: doc.itemKey, reason: err.message });
            log(`✗ ${doc.itemKey}: ${err.message}`);
          } else report.deferred++;
          return false;
        }
        // Provider or network trouble: leave state untouched so the next run tries again.
        report.failed.push({ source: doc.itemKey, reason: (err as Error).message });
        log(`✗ ${doc.itemKey}: ${(err as Error).message}`);
        if (err instanceof ProviderError && err.fatal) {
          report.stoppedEarly = err.message;
          return true;
        }
        return false;
      };

      const supplementOf = options.supplementFor ?? prev?.supplementOf;
      if (supplementOf) {
        const listing = nextListings.find((l) => l.id === supplementOf);
        if (!listing) {
          report.failed.push({ source: doc.itemKey, reason: `no reviewed listing with id ${supplementOf}` });
          log(`✗ ${doc.itemKey}: no reviewed listing with id ${supplementOf}`);
          continue;
        }
        let sup;
        try {
          sup = await extractSupplement(doc.text, doc.sourceUrl, listing, { provider, budget, fetchedAt: doc.fetchedAt, sleep });
        } catch (err) {
          if (onExtractError(err)) break run;
          continue;
        }
        if (!sup.opportunity || !sup.patch) {
          state[doc.itemKey] = { textHash, lastFetched: doc.fetchedAt, outcome: "failed", supplementOf };
          report.rejected.push({ itemKey: doc.itemKey, sourceUrl: doc.sourceUrl, reason: sup.rejectReason ?? "unknown", fields: sup.fields });
          log(`– ${doc.itemKey}: rejected (${sup.rejectReason})`);
          continue;
        }
        const record: PendingRecord = {
          opportunity: sup.opportunity,
          itemKey: doc.itemKey,
          textHash,
          fetchedAt: doc.fetchedAt,
          fields: sup.fields,
          updateOf: listing.id,
          supplement: sup.patch,
        };
        pending = [...pending.filter((p) => p.itemKey !== doc.itemKey), record];
        state[doc.itemKey] = { textHash, lastFetched: doc.fetchedAt, outcome: "pending", listingId: listing.id, supplementOf };
        report.pending++;
        log(`+ ${listing.name}: details page fills ${sup.patch.filled.join(", ")} (pending review)`);
        continue;
      }

      let result;
      try {
        result = await extractOpportunity(doc.text, doc.sourceUrl, { provider, budget, fetchedAt: doc.fetchedAt, sleep });
      } catch (err) {
        if (onExtractError(err)) break run;
        continue;
      }

      if (prev?.outcome === "auto" && prev.listingId) {
        // Its page changed, so the unreviewed listing no longer matches its source: take it down.
        // It's published again below if the new text still passes every check.
        const before = nextAuto.length;
        nextAuto = nextAuto.filter((l) => l.id !== prev.listingId);
        if (nextAuto.length !== before) {
          autoChanged = true;
          log(`− ${prev.listingId}: taken down (its page changed)`);
        }
      }

      // The reviewed listing this page was approved into, if the new read is still the same edition
      // (same local start date): an update to it even when the name is now written differently.
      const pageListing = (startDate: string) => {
        const l = prev?.listingId && prev.outcome !== "auto" ? nextListings.find((x) => x.id === prev.listingId) : undefined;
        return l && localStartDate(l) === startDate ? l : undefined;
      };

      if (result.needsReviewerTimezone && result.draft) {
        const draft = result.draft;
        const key = dedupeKeyFromDate(draft.name, draft.startLocal.slice(0, 10));
        const match = nextListings.find((l) => dedupeKey(l) === key) ?? pageListing(draft.startLocal.slice(0, 10));
        const record: PendingRecord = {
          opportunity: null,
          flag: NEEDS_REVIEWER_TIMEZONE,
          draft,
          itemKey: doc.itemKey,
          textHash,
          fetchedAt: doc.fetchedAt,
          fields: result.fields,
          updateOf: match?.id ?? null,
        };
        pending = [...pending.filter((p) => p.itemKey !== doc.itemKey), record];
        state[doc.itemKey] = { textHash, lastFetched: doc.fetchedAt, outcome: "pending", ...(prev?.listingId ? { listingId: prev.listingId } : {}) };
        report.pending++;
        report.needsReviewerTimezone++;
        log(`+ ${draft.name}: pending review, ${NEEDS_REVIEWER_TIMEZONE}${match ? ` (update to ${match.id})` : ""}`);
        continue;
      }

      if (!result.opportunity) {
        state[doc.itemKey] = { textHash, lastFetched: doc.fetchedAt, outcome: "failed" };
        report.rejected.push({ itemKey: doc.itemKey, sourceUrl: doc.sourceUrl, reason: result.rejectReason ?? "unknown", fields: result.fields });
        log(`– ${doc.itemKey}: rejected (${result.rejectReason})`);
        continue;
      }

      const match = nextListings.find((l) => dedupeKey(l) === dedupeKey(result.opportunity!)) ?? pageListing(localStartDate(result.opportunity));
      // An update keeps the listing's facts whose quotes are still on the page, even if the model skipped them this time.
      const carry = match ? carryForward(match, { ...result.opportunity, id: match.id }, prepareText(doc.text), doc.fetchedAt) : null;
      const opportunity = carry ? carry.opportunity : result.opportunity;
      if (carry?.carried.length) log(`  ${opportunity.name}: kept ${carry.carried.join(", ")} (quotes still on the page)`);
      try {
        parseOpportunities([opportunity], doc.itemKey, { real: true });
      } catch (err) {
        if (!(err instanceof InvalidOpportunityError)) throw err;
        state[doc.itemKey] = { textHash, lastFetched: doc.fetchedAt, outcome: "failed" };
        report.rejected.push({ itemKey: doc.itemKey, sourceUrl: doc.sourceUrl, reason: err.message, fields: result.fields });
        continue;
      }

      const estimatedZone = opportunity.timezoneConfirmation?.basis === "estimated by AI";
      // An AI-estimated timezone, or a site whose terms nobody has reviewed, always waits for a person.
      if (autoPublish && !adapter.noAutoPublish && !match && !estimatedZone) {
        // Not reviewed by a person: kept apart from listings.json and always labelled as such on the site.
        const upsert = upsertListing(nextAuto, { ...opportunity, id: opportunity.id.replace(/^real-/, AUTO_ID_PREFIX) });
        nextAuto = upsert.listings;
        autoChanged = true;
        pending = pending.filter((p) => p.itemKey !== doc.itemKey);
        state[doc.itemKey] = { textHash, lastFetched: doc.fetchedAt, outcome: "auto", listingId: upsert.id };
        report.autoPublished.push(opportunity.name);
        log(`★ ${opportunity.name}: published as NOT REVIEWED (${upsert.id})`);
        continue;
      }

      const record: PendingRecord = {
        opportunity,
        itemKey: doc.itemKey,
        textHash,
        fetchedAt: doc.fetchedAt,
        fields: result.fields,
        updateOf: match?.id ?? null,
      };
      pending = [...pending.filter((p) => p.itemKey !== doc.itemKey), record];
      state[doc.itemKey] = { textHash, lastFetched: doc.fetchedAt, outcome: "pending", ...(prev?.listingId ? { listingId: prev.listingId } : {}) };
      report.pending++;
      log(`+ ${opportunity.name}: pending review${estimatedZone ? ` (timezone estimated by AI: ${opportunity.timezone})` : ""}${match ? ` (update to ${match.id})` : ""}`);
    }
  }

  report.callsUsed = budget.used;
  if (!dryRun) {
    // State last: if a write fails, the next run redoes the work instead of skipping it.
    await store.writePending(pending);
    if (listingsChanged) await store.writeListings(nextListings);
    if (autoChanged) await store.writeAutoListings(nextAuto);
    await store.writeState(state);
  }
  return report;
}
