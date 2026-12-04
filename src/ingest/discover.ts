/**
 * Discovery: find candidate event pages in your feeds and seed pages, decide
 * which may be fetched, and keep the record of domains used. Pure functions;
 * scripts/discover.ts does the I/O. Node-only (never imported by the app).
 */
import { isValidIsoDate } from "@/lib/validate";
import type { Opportunity } from "@/lib/types";
import { DEFAULT_MAX_CALLS } from "./budget";
import { checkSitePolicy, hostMatches, type FetchPurpose } from "./policy";
import { parseSafeUrl } from "./safeUrl";

export const AUTO_MODES = ["allowlist", "robots-only"] as const;
export type AutoMode = (typeof AUTO_MODES)[number];

/** Hard ceiling on extraction calls for a run nobody is watching (the scheduled workflow). */
export const UNATTENDED_MAX_CALLS = 25;
export const UNATTENDED_DEFAULT_CALLS = 10;
export const DEFAULT_MAX_CANDIDATES = 30;
export const DEFAULT_DISCOVER_KEYWORDS = ["hackathon", "hack", "hacks"];
export const TERMS_NOT_REVIEWED = "terms not reviewed";
/** Used when config.json has no "searchQueries". One search call each. */
export const DEFAULT_SEARCH_QUERIES = [
  "upcoming student hackathon Ontario 2027",
  "university hackathon Canada 2027 apply",
  "student hackathon Toronto Waterloo 2027",
];
export const MAX_SEARCH_RESULTS = 15;
/** Ids in auto-listings.json; reviewed listings use "real-". */
export const AUTO_ID_PREFIX = "auto-";

export interface DomainRule {
  domain: string;
  note: string;
  /** YYYY-MM-DD. */
  date: string;
}

export interface DiscoverConfig {
  autoMode: AutoMode;
  allowedDomains: DomainRule[];
  blockedDomains: DomainRule[];
  /** Google searches `discover --search` runs. Defaults to DEFAULT_SEARCH_QUERIES. */
  searchQueries?: string[];
}

export const DEFAULT_CONFIG: DiscoverConfig = { autoMode: "allowlist", allowedDomains: [], blockedDomains: [] };

export interface SeedConfig {
  name: string;
  url: string;
  /** Only links whose text or URL contains one of these are candidates. Defaults to DEFAULT_DISCOVER_KEYWORDS. */
  keywords?: string[];
}

/** domains-used.json: every domain fetched without an allowlist entry, and what you decided about its terms. */
export type DomainsUsed = Record<string, { firstUsed: string; terms: string }>;

export class InvalidConfigError extends Error {}

const DOMAIN = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,62}$/;

/** "WWW.Example.org." → "example.org". Throws on anything that isn't a plain hostname. */
export function normalizeDomain(raw: string): string {
  let host = raw.trim().toLowerCase().replace(/\.$/, "");
  if (/^[a-z][a-z0-9+.-]*:\/\//.test(host)) {
    try {
      host = new URL(host).hostname;
    } catch {
      // fall through to the check below
    }
  }
  host = host.replace(/^www\./, "");
  if (!DOMAIN.test(host)) throw new InvalidConfigError(`"${raw}" isn't a domain name like example.org`);
  return host;
}

/** The domain a URL counts under in the allowlist, blocklist and log. */
export function domainOf(url: string | URL): string {
  return normalizeDomain(typeof url === "string" ? new URL(url).hostname : url.hostname);
}

function parseRules(raw: unknown, key: "allowedDomains" | "blockedDomains", dateKey: "addedOn" | "blockedOn"): DomainRule[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) throw new InvalidConfigError(`config.json: "${key}" must be a list`);
  return raw.map((r: Record<string, unknown>, i) => {
    const where = `config.json ${key}[${i}]`;
    if (!r || typeof r !== "object" || typeof r.domain !== "string") throw new InvalidConfigError(`${where}: missing "domain"`);
    const note = r.note === undefined ? "" : r.note;
    if (typeof note !== "string") throw new InvalidConfigError(`${where}: "note" must be text`);
    if (!isValidIsoDate(r[dateKey])) throw new InvalidConfigError(`${where}: "${dateKey}" must be YYYY-MM-DD`);
    try {
      return { domain: normalizeDomain(r.domain), note, date: r[dateKey] as string };
    } catch (e) {
      throw new InvalidConfigError(`${where}: ${(e as Error).message}`);
    }
  });
}

/** data/real/config.json. A missing file or key means the default: allowlist mode, empty lists. */
export function parseConfig(raw: unknown): DiscoverConfig {
  if (raw === undefined || raw === null) return DEFAULT_CONFIG;
  if (typeof raw !== "object" || Array.isArray(raw)) throw new InvalidConfigError("config.json must be an object");
  const r = raw as Record<string, unknown>;
  const autoMode = r.autoMode ?? "allowlist";
  if (!AUTO_MODES.includes(autoMode as AutoMode)) {
    throw new InvalidConfigError(`config.json: "autoMode" must be "allowlist" or "robots-only", not ${JSON.stringify(autoMode)}`);
  }
  if (r.searchQueries !== undefined && (!Array.isArray(r.searchQueries) || !r.searchQueries.every((q) => typeof q === "string" && q.trim()))) {
    throw new InvalidConfigError('config.json: "searchQueries" must be a list of search phrases');
  }
  return {
    autoMode: autoMode as AutoMode,
    allowedDomains: parseRules(r.allowedDomains, "allowedDomains", "addedOn"),
    blockedDomains: parseRules(r.blockedDomains, "blockedDomains", "blockedOn"),
    ...(r.searchQueries ? { searchQueries: (r.searchQueries as string[]).map((q) => q.trim()) } : {}),
  };
}

/** The file form of a config (dates under their own names). */
export function serializeConfig(c: DiscoverConfig): unknown {
  return {
    autoMode: c.autoMode,
    allowedDomains: c.allowedDomains.map((r) => ({ domain: r.domain, note: r.note, addedOn: r.date })),
    blockedDomains: c.blockedDomains.map((r) => ({ domain: r.domain, note: r.note, blockedOn: r.date })),
    ...(c.searchQueries ? { searchQueries: c.searchQueries } : {}),
  };
}

export function parseSeeds(raw: unknown): SeedConfig[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) throw new InvalidConfigError("seeds.json must be a list");
  return raw.map((s: Record<string, unknown>, i) => {
    const where = `seeds.json[${i}]`;
    if (!s || typeof s.name !== "string" || !s.name.trim()) throw new InvalidConfigError(`${where}: missing "name"`);
    const url = parseSafeUrl(s.url);
    const policy = checkSitePolicy(url, "page");
    if (!policy.allowed) throw new InvalidConfigError(`${where}: ${policy.reason}`);
    if (s.keywords !== undefined && (!Array.isArray(s.keywords) || !s.keywords.every((k) => typeof k === "string" && k.trim()))) {
      throw new InvalidConfigError(`${where}: "keywords" must be a list of words`);
    }
    return { name: s.name, url: url.href, keywords: s.keywords as string[] | undefined };
  });
}

export function parseDomainsUsed(raw: unknown): DomainsUsed {
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== "object" || Array.isArray(raw)) throw new InvalidConfigError("domains-used.json must be an object");
  for (const [domain, entry] of Object.entries(raw as Record<string, { firstUsed?: unknown; terms?: unknown }>)) {
    if (!isValidIsoDate(entry?.firstUsed) || typeof entry.terms !== "string") {
      throw new InvalidConfigError(`domains-used.json: invalid entry for ${JSON.stringify(domain)}`);
    }
  }
  return raw as DomainsUsed;
}

/** Robots-only is for runs you start yourself; a run nobody is watching always uses the allowlist. */
export function effectiveAutoMode(config: DiscoverConfig, opts: { unattended: boolean }): { mode: AutoMode; warning: string | null } {
  if (opts.unattended && config.autoMode === "robots-only") {
    return { mode: "allowlist", warning: 'config.json says "robots-only", but unattended runs always use the allowlist.' };
  }
  return { mode: config.autoMode, warning: null };
}

/** Calls allowed this run. Unattended runs default lower and can never exceed UNATTENDED_MAX_CALLS. */
export function resolveCallCap(requested: number | undefined, opts: { unattended: boolean }): number {
  if (requested !== undefined && (!Number.isInteger(requested) || requested < 0)) throw new InvalidConfigError("--max-calls must be a whole number ≥ 0");
  if (!opts.unattended) return requested ?? DEFAULT_MAX_CALLS;
  return Math.min(requested ?? UNATTENDED_DEFAULT_CALLS, UNATTENDED_MAX_CALLS);
}

export function isUnattended(env: Record<string, string | undefined>): boolean {
  return env.CAN_I_GO_UNATTENDED === "1" || env.GITHUB_ACTIONS === "true";
}

const matchesRule = (host: string, rules: DomainRule[]) => rules.find((r) => hostMatches(host, r.domain)) ?? null;

/**
 * Blocked by the policy table (site terms) or by your blocklist. Returns the reason, or null.
 * `anyUse`: the policy table counts only if it refuses every kind of access (so a listing
 * from an allowed Luma iCal feed isn't treated as coming from a blocked page).
 */
export function blockedReason(url: URL, config: DiscoverConfig, purposes: FetchPurpose[] = ["page"]): string | null {
  const refusals = purposes.map((p) => checkSitePolicy(url, p));
  const refused = refusals.every((d) => !d.allowed) ? refusals[0] : null;
  if (refused && !refused.allowed) return refused.reason;
  return userBlockedReason(url, config);
}

/** Only your blocklist (config.json); the policy table is applied separately by the guarded fetch. */
export function userBlockedReason(url: URL, config: Pick<DiscoverConfig, "blockedDomains">): string | null {
  const rule = matchesRule(url.hostname.toLowerCase().replace(/\.$/, ""), config.blockedDomains);
  return rule ? `${rule.domain} is on your blocklist${rule.note ? ` (${rule.note})` : ""}` : null;
}

export interface Candidate {
  url: string;
  /** Where it was found: a seed page, a feed item, or "search: <query>". */
  foundOn: string;
  label: string;
  /** Found by a web search: may be fetched on any domain robots.txt allows, but never auto-published. */
  fromSearch?: boolean;
}

/**
 * The URLs in a search answer ("URL | name" per line, untrusted). Only http(s) URLs
 * are kept, fragments dropped, duplicates removed; anything else in the text is ignored.
 */
export function parseSearchResults(answer: string, query: string, max = MAX_SEARCH_RESULTS): Candidate[] {
  const out: Candidate[] = [];
  const seen = new Set<string>();
  for (const line of answer.split("\n")) {
    const m = /(https?:\/\/[^\s|<>"')\]]+)/.exec(line);
    if (!m) continue;
    let url: URL;
    try {
      url = new URL(m[1].replace(/[.,;]+$/, ""));
    } catch {
      continue;
    }
    url.hash = "";
    if (seen.has(url.href)) continue;
    seen.add(url.href);
    const label = line.includes("|") ? line.slice(line.indexOf("|") + 1).trim().slice(0, 120) : "";
    out.push({ url: url.href, foundOn: `search: ${query}`, label, fromSearch: true });
    if (out.length >= max) break;
  }
  return out;
}

/**
 * Candidate event pages from already-fetched text:
 * - "URL: …" / "Link: …" lines of feed items (from the ICS and RSS adapters), kept when the item mentions a keyword;
 * - the "Links:" list htmlToText adds to a page, kept when the link text or URL mentions a keyword.
 */
export function harvestCandidates(docs: { sourceUrl: string; text: string }[], keywords: string[] = DEFAULT_DISCOVER_KEYWORDS, max = DEFAULT_MAX_CANDIDATES): Candidate[] {
  const words = keywords.map((k) => k.toLowerCase());
  const mentions = (s: string) => words.some((w) => s.toLowerCase().includes(w));
  const out: Candidate[] = [];
  const seen = new Set<string>();
  const add = (raw: string, foundOn: string, label: string) => {
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      return;
    }
    if (url.protocol !== "https:" && url.protocol !== "http:") return;
    url.hash = "";
    if (seen.has(url.href) || url.href === foundOn) return;
    seen.add(url.href);
    out.push({ url: url.href, foundOn, label });
  };

  for (const doc of docs) {
    const lines = doc.text.split("\n");
    const title = lines.find((l) => /^(?:Event|Title): /.test(l))?.replace(/^(?:Event|Title): /, "") ?? "";
    for (const line of lines) {
      const item = /^(?:URL|Link): (\S+)$/.exec(line);
      if (item && mentions(doc.text)) add(item[1], doc.sourceUrl, title);
    }
    const linksAt = lines.lastIndexOf("Links:");
    if (linksAt === -1) continue;
    for (const line of lines.slice(linksAt + 1)) {
      const m = /^- (?:(.*): )?(https?:\/\/\S+)$/.exec(line);
      if (m && mentions(`${m[1] ?? ""} ${pathOf(m[2])}`)) add(m[2], doc.sourceUrl, m[1] ?? "");
    }
  }
  return out.slice(0, max);
}

/** Path and query only, so a keyword in the site's own domain (hackathonradar.com) doesn't match every link. */
function pathOf(raw: string): string {
  try {
    const url = new URL(raw);
    return decodeURIComponent(`${url.pathname}${url.search}`);
  } catch {
    return "";
  }
}

export type CandidateDecision =
  | { fetch: true; reason: string; domain: string; logDomain: boolean }
  | { fetch: false; reason: string; domain: string | null };

/**
 * Whether discovery may fetch a candidate. robots.txt and URL safety are
 * checked again at fetch time by the guarded fetch; this decides the rest.
 */
export function decideCandidate(rawUrl: string, opts: { mode: AutoMode; config: DiscoverConfig; ownHosts: string[]; fromSearch?: boolean }): CandidateDecision {
  let url: URL;
  let domain: string;
  try {
    url = parseSafeUrl(rawUrl);
    domain = domainOf(url);
  } catch (e) {
    return { fetch: false, reason: `unsafe or invalid URL (${(e as Error).message})`, domain: null };
  }
  const blocked = blockedReason(url, opts.config);
  if (blocked) return { fetch: false, reason: blocked, domain };
  const host = url.hostname.toLowerCase();
  if (opts.ownHosts.some((h) => hostMatches(host, h))) return { fetch: true, reason: "one of your own feeds or seed pages", domain, logDomain: false };
  const allowed = matchesRule(host, opts.config.allowedDomains);
  if (allowed) return { fetch: true, reason: `${allowed.domain} is on your allowlist`, domain, logDomain: false };
  // Search results may be fetched in any mode (robots.txt still decides); what they produce always waits for review.
  if (opts.fromSearch) return { fetch: true, reason: `found by search (${TERMS_NOT_REVIEWED}; always reviewed)`, domain, logDomain: true };
  if (opts.mode === "allowlist") return { fetch: false, reason: `not on the allowlist (npm run allow -- ${domain})`, domain };
  return { fetch: true, reason: `robots-only mode (${TERMS_NOT_REVIEWED})`, domain, logDomain: true };
}

/** Adds domains to the log with today's date; returns the domains seen for the first time. */
export function recordDomains(log: DomainsUsed, domains: string[], today: string): { log: DomainsUsed; newDomains: string[] } {
  const next = { ...log };
  const newDomains: string[] = [];
  for (const d of new Set(domains)) {
    if (next[d]) continue;
    next[d] = { firstUsed: today, terms: TERMS_NOT_REVIEWED };
    newDomains.push(d);
  }
  return { log: next, newDomains };
}

export function allowDomain(config: DiscoverConfig, log: DomainsUsed, rawDomain: string, note: string, today: string) {
  const domain = normalizeDomain(rawDomain);
  if (matchesRule(domain, config.blockedDomains)) throw new InvalidConfigError(`${domain} is on your blocklist; remove it from config.json first`);
  const allowedDomains = [...config.allowedDomains.filter((r) => r.domain !== domain), { domain, note, date: today }];
  const terms = `allowed on ${today}${note ? `: ${note}` : ""}`;
  return { domain, config: { ...config, allowedDomains }, log: log[domain] ? { ...log, [domain]: { ...log[domain], terms } } : log };
}

export function blockDomain(config: DiscoverConfig, log: DomainsUsed, rawDomain: string, note: string, today: string) {
  const domain = normalizeDomain(rawDomain);
  if (!note.trim()) throw new InvalidConfigError('blocking needs a note saying why, e.g. --note "terms forbid scraping"');
  const blockedDomains = [...config.blockedDomains.filter((r) => r.domain !== domain), { domain, note: note.trim(), date: today }];
  const allowedDomains = config.allowedDomains.filter((r) => !hostMatches(r.domain, domain));
  const entry = { firstUsed: log[domain]?.firstUsed ?? today, terms: `blocked on ${today}: ${note.trim()}` };
  return { domain, config: { ...config, allowedDomains, blockedDomains }, log: { ...log, [domain]: entry } };
}

/** Auto listings with any source on a blocked domain are dropped; the rest are kept as they are. */
export function removeBlocked(listings: Opportunity[], config: DiscoverConfig): { kept: Opportunity[]; removed: { id: string; name: string; reason: string }[] } {
  const kept: Opportunity[] = [];
  const removed: { id: string; name: string; reason: string }[] = [];
  for (const o of listings) {
    const urls = [o.sourceUrl, o.officialUrl, ...(o.sourceUrls ?? [])];
    let reason: string | null = null;
    for (const u of urls) {
      try {
        reason = blockedReason(new URL(u), config, ["page", "ics-feed", "rss-feed"]);
      } catch {
        reason = `unreadable source URL ${u}`;
      }
      if (reason) break;
    }
    if (reason) removed.push({ id: o.id, name: o.name, reason });
    else kept.push(o);
  }
  return { kept, removed };
}
