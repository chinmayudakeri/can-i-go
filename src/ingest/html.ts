/**
 * Turns fetched HTML into plain text for extraction and quote checking.
 * The output is untrusted data: it is shown to the model only as page text,
 * and nothing in it can change what the pipeline does.
 */

const DROPPED_ELEMENTS = ["title", "script", "style", "noscript", "template", "svg", "iframe", "object", "embed", "head", "canvas", "math"];
const BLOCK_TAGS =
  "address|article|aside|blockquote|br|dd|details|div|dl|dt|figcaption|figure|footer|form|h[1-6]|header|hr|main|nav|ol|p|pre|section|summary|table|tbody|td|tfoot|th|thead|tr|ul";

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  ndash: "–",
  mdash: "—",
  lsquo: "‘",
  rsquo: "’",
  ldquo: "“",
  rdquo: "”",
  hellip: "…",
  middot: "·",
  bull: "•",
  copy: "©",
  reg: "®",
  trade: "™",
  euro: "€",
  pound: "£",
  cent: "¢",
  eacute: "é",
  egrave: "è",
  agrave: "à",
  ccedil: "ç",
  ocirc: "ô",
};

/** Zero-width, bidi-override and other invisible characters that could hide text or break quote matching. */
const INVISIBLE = /[­​-‏‪-‮⁠-⁤⁦-⁩﻿]/g;

/** Decodes HTML entities in one pass (so "&amp;lt;" becomes "&lt;", not "<"). */
export function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, body: string) => {
    if (body[0] === "#") {
      const code = body[1] === "x" || body[1] === "X" ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      const valid = Number.isInteger(code) && code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff);
      return valid ? String.fromCodePoint(code) : "";
    }
    return NAMED_ENTITIES[body.toLowerCase()] ?? match;
  });
}

/** Collapses runs of spaces within lines and blank lines between them. */
export function tidyWhitespace(text: string): string {
  return text
    .replace(INVISIBLE, "")
    .replace(/[^\S\n]+/g, " ")
    .split("\n")
    .map((line) => line.trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function stripTags(html: string): string {
  return html.replace(/<[^>]*>/g, "");
}

function attr(tag: string, name: string): string | null {
  const m = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i").exec(tag);
  return m ? (m[1] ?? m[2]) : null;
}

/**
 * The page's own summary from <meta name="description"> and og:description. Sites that draw their
 * content with JavaScript often state the dates and venue only here.
 */
function metaDescriptions(html: string): string[] {
  const out: string[] = [];
  for (const [tag] of html.matchAll(/<meta\b[^>]*>/gi)) {
    const key = (attr(tag, "name") ?? attr(tag, "property") ?? "").toLowerCase();
    if (key !== "description" && key !== "og:description") continue;
    const text = tidyWhitespace(decodeEntities(attr(tag, "content") ?? "")).replace(/\n/g, " ").slice(0, 600);
    if (text && !out.includes(text)) out.push(text);
  }
  return out;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const plain = (v: unknown): string | null => (typeof v === "string" && v.trim() ? tidyWhitespace(decodeEntities(v)).replace(/\n/g, " ").slice(0, 300) : null);

/** schema.org Event objects in JSON-LD blocks (top level, arrays and @graph). */
function jsonLdEvents(html: string): Record<string, unknown>[] {
  const events: Record<string, unknown>[] = [];
  const visit = (node: unknown, depth: number) => {
    if (depth > 3 || events.length >= 5) return;
    if (Array.isArray(node)) return node.forEach((n) => visit(n, depth + 1));
    if (!isRecord(node)) return;
    const types = ([] as unknown[]).concat(node["@type"] ?? []);
    if (types.some((t) => typeof t === "string" && /Event$/.test(t))) events.push(node);
    if (node["@graph"]) visit(node["@graph"], depth + 1);
  };
  for (const [, body] of html.matchAll(/<script\b[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script\s*>/gi)) {
    try {
      visit(JSON.parse(body.slice(0, 100_000)), 0);
    } catch {
      // Malformed JSON-LD: ignore it.
    }
  }
  return events;
}

/** One line per fact, values exactly as the page's structured data states them. */
function eventLines(e: Record<string, unknown>): string[] {
  const lines: string[] = [];
  const add = (label: string, v: unknown) => {
    const t = plain(v);
    if (t) lines.push(`${label}: ${t}`);
  };
  add("Event", e.name);
  add("Starts", e.startDate);
  add("Ends", e.endDate);
  const locations = ([] as unknown[]).concat(e.location ?? []).filter(isRecord);
  for (const loc of locations.slice(0, 2)) {
    const address = isRecord(loc.address) ? loc.address : {};
    const parts = [loc.name, address.streetAddress, address.addressLocality, address.addressRegion, address.addressCountry, typeof loc.address === "string" ? loc.address : null]
      .map(plain)
      .filter((x): x is string => Boolean(x));
    if (parts.length) lines.push(`Location: ${parts.join(", ")}`);
  }
  add("Description", e.description);
  return lines;
}

/**
 * HTML → text. The page title comes first, then the body text with block
 * elements on their own lines, then a "Links:" list of the page's http(s)
 * links (resolved against `baseUrl`) so an apply link can be quoted verbatim.
 */
export function htmlToText(html: string, baseUrl?: string): string {
  let s = html.replace(/<!--[\s\S]*?(?:-->|$)/g, "");

  const title = tidyWhitespace(decodeEntities(stripTags(/<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(s)?.[1] ?? "")));
  // Read before <head> and <script> are dropped: each becomes its own line, so quotes stay within one line.
  const summary = [...metaDescriptions(s), ...jsonLdEvents(s).flatMap(eventLines)].join("\n");

  for (const tag of DROPPED_ELEMENTS) {
    s = s.replace(new RegExp(`<${tag}\\b[\\s\\S]*?(?:<\\/${tag}\\s*>|$)`, "gi"), " ");
  }

  const links: string[] = [];
  const seen = new Set<string>();
  s = s.replace(/<a\b([^>]*)>([\s\S]*?)<\/a\s*>/gi, (_m, attrs: string, inner: string) => {
    const label = tidyWhitespace(decodeEntities(stripTags(inner))).replace(/\n/g, " ");
    const href = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(attrs);
    const raw = href ? decodeEntities(href[1] ?? href[2] ?? href[3] ?? "").trim() : "";
    try {
      const url = new URL(raw, baseUrl);
      // Cloudflare's email protection re-scrambles this fragment on every request: without dropping it,
      // the page text (and its hash) would change each time and every re-read would cost an AI call.
      if (url.pathname === "/cdn-cgi/l/email-protection") url.hash = "";
      if ((url.protocol === "http:" || url.protocol === "https:") && !seen.has(url.href)) {
        seen.add(url.href);
        links.push(label ? `- ${label}: ${url.href}` : `- ${url.href}`);
      }
    } catch {
      // Unresolvable or relative without a base: ignore the link, keep its text.
    }
    return ` ${inner} `;
  });

  // Source whitespace is insignificant in HTML; line breaks come only from block elements.
  s = s.replace(/\s+/g, " ");
  s = s.replace(/<li\b[^>]*>/gi, "\n- ");
  s = s.replace(new RegExp(`<\\/?(?:${BLOCK_TAGS})\\b[^>]*>`, "gi"), "\n");
  const body = tidyWhitespace(decodeEntities(stripTags(s)));

  return [title, summary, body, links.length ? `Links:\n${links.join("\n")}` : ""].filter(Boolean).join("\n\n");
}
