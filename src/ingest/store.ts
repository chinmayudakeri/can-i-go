import { randomBytes } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import type { Opportunity } from "@/lib/types";
import { parseOpportunities } from "@/lib/validate";
import { parseFeedConfigs, type FeedConfig } from "./adapters";
import {
  AUTO_ID_PREFIX,
  parseConfig,
  parseDomainsUsed,
  parseSeeds,
  serializeConfig,
  type DiscoverConfig,
  type DomainsUsed,
  type SeedConfig,
} from "./discover";
import { NEEDS_REVIEWER_TIMEZONE, validateDraft } from "./timezoneDraft";
import type { IngestState, ItemState, PendingRecord } from "./types";

/**
 * Reads and writes data/real/*.json. Every write is validated first and is
 * atomic (temp file + rename), so a failed or interrupted run never leaves a
 * half-written or invalid file behind.
 */

export const DEFAULT_DATA_DIR = path.join(process.cwd(), "data", "real");

export class StoreError extends Error {}

export { hashText } from "./hash";

async function readJson<T>(file: string, fallback: T): Promise<T> {
  let raw: string;
  try {
    raw = await fs.readFile(file, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return fallback;
    throw err;
  }
  try {
    return JSON.parse(raw) as T;
  } catch {
    throw new StoreError(`${file} is not valid JSON; fix or delete it`);
  }
}

export async function writeJsonAtomic(file: string, data: unknown): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  try {
    await fs.writeFile(tmp, `${JSON.stringify(data, null, 2)}\n`, "utf8");
    await fs.rename(tmp, file);
  } catch (err) {
    await fs.rm(tmp, { force: true });
    throw err;
  }
}

const OUTCOMES = ["pending", "approved", "rejected", "failed", "auto"];

function validateState(raw: unknown, file: string): IngestState {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new StoreError(`${file}: expected an object`);
  for (const [key, entry] of Object.entries(raw as Record<string, Partial<ItemState>>)) {
    const ok =
      entry &&
      typeof entry.textHash === "string" &&
      /^[0-9a-f]{64}$/.test(entry.textHash) &&
      typeof entry.lastFetched === "string" &&
      OUTCOMES.includes(entry.outcome as string) &&
      (entry.listingId === undefined || typeof entry.listingId === "string");
    if (!ok) throw new StoreError(`${file}: invalid entry for ${JSON.stringify(key)}`);
  }
  return raw as IngestState;
}

const isPlainObject = (v: unknown) => typeof v === "object" && v !== null && !Array.isArray(v);

/** Shape only: approving re-validates the patched listing as a real listing. */
function isSupplementPatch(p: unknown): boolean {
  const s = p as Record<string, unknown>;
  return (
    isPlainObject(p) &&
    typeof s.listingId === "string" &&
    typeof s.sourceUrl === "string" &&
    Array.isArray(s.filled) &&
    s.filled.every((x) => typeof x === "string") &&
    isPlainObject(s.fill) &&
    isPlainObject(s.eligibility) &&
    isPlainObject(s.evidence)
  );
}

function validatePending(raw: unknown, file: string): PendingRecord[] {
  if (!Array.isArray(raw)) throw new StoreError(`${file}: expected an array`);
  for (const [i, r] of raw.entries()) {
    const rec = r as Partial<PendingRecord>;
    const ok =
      rec &&
      typeof rec.itemKey === "string" &&
      typeof rec.textHash === "string" &&
      typeof rec.fetchedAt === "string" &&
      Array.isArray(rec.fields) &&
      (rec.updateOf === null || typeof rec.updateOf === "string") &&
      (rec.supplement === undefined || isSupplementPatch(rec.supplement));
    if (!ok) throw new StoreError(`${file}[${i}]: malformed pending record`);
  }
  // Validated one by one: two sources may propose the same event (same id) until review merges them.
  raw.forEach((r: PendingRecord, i) => {
    if (r.flag === undefined) parseOpportunities([r.opportunity], `${file}[${i}]`, { real: true });
    else if (r.flag === NEEDS_REVIEWER_TIMEZONE && r.opportunity === null) validateDraft(r.draft, `${file}[${i}]`);
    else throw new StoreError(`${file}[${i}]: unknown flag ${JSON.stringify((r as { flag?: unknown }).flag)}`);
  });
  return raw as PendingRecord[];
}

function validateAuto(raw: unknown, file: string): Opportunity[] {
  const list = parseOpportunities(raw, file, { real: true });
  const bad = list.find((o) => !o.id.startsWith(AUTO_ID_PREFIX));
  if (bad) throw new StoreError(`${file}: id ${JSON.stringify(bad.id)} must start with "${AUTO_ID_PREFIX}"`);
  return list;
}

export function createStore(dir: string = DEFAULT_DATA_DIR) {
  const files = {
    pending: path.join(dir, "pending.json"),
    listings: path.join(dir, "listings.json"),
    state: path.join(dir, "state.json"),
    feeds: path.join(dir, "feeds.json"),
    seeds: path.join(dir, "seeds.json"),
    config: path.join(dir, "config.json"),
    autoListings: path.join(dir, "auto-listings.json"),
    domainsUsed: path.join(dir, "domains-used.json"),
  };

  return {
    dir,
    files,

    async readListings(): Promise<Opportunity[]> {
      return parseOpportunities(await readJson<unknown>(files.listings, []), files.listings, { real: true });
    },
    async writeListings(listings: Opportunity[]): Promise<void> {
      parseOpportunities(listings, "listings.json", { real: true });
      await writeJsonAtomic(files.listings, listings);
    },

    async readPending(): Promise<PendingRecord[]> {
      return validatePending(await readJson<unknown>(files.pending, []), files.pending);
    },
    async writePending(records: PendingRecord[]): Promise<void> {
      validatePending(records, "pending.json");
      await writeJsonAtomic(files.pending, records);
    },

    async readFeeds(): Promise<FeedConfig[]> {
      return parseFeedConfigs(await readJson<unknown>(files.feeds, []));
    },

    /** Published unreviewed by `discover --auto-publish`. Same evidence rules as reviewed listings; ids start with "auto-". */
    async readAutoListings(): Promise<Opportunity[]> {
      return validateAuto(await readJson<unknown>(files.autoListings, []), files.autoListings);
    },
    async writeAutoListings(listings: Opportunity[]): Promise<void> {
      validateAuto(listings, "auto-listings.json");
      await writeJsonAtomic(files.autoListings, listings);
    },

    async readConfig(): Promise<DiscoverConfig> {
      return parseConfig(await readJson<unknown>(files.config, undefined));
    },
    async writeConfig(config: DiscoverConfig): Promise<void> {
      const data = serializeConfig(config);
      parseConfig(data);
      await writeJsonAtomic(files.config, data);
    },

    async readSeeds(): Promise<SeedConfig[]> {
      return parseSeeds(await readJson<unknown>(files.seeds, []));
    },

    async readDomainsUsed(): Promise<DomainsUsed> {
      return parseDomainsUsed(await readJson<unknown>(files.domainsUsed, {}));
    },
    async writeDomainsUsed(log: DomainsUsed): Promise<void> {
      parseDomainsUsed(log);
      await writeJsonAtomic(files.domainsUsed, log);
    },

    async readState(): Promise<IngestState> {
      return validateState(await readJson<unknown>(files.state, {}), files.state);
    },
    async writeState(state: IngestState): Promise<void> {
      validateState(state, "state.json");
      await writeJsonAtomic(files.state, state);
    },
  };
}

export type Store = ReturnType<typeof createStore>;
