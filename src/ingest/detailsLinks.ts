/**
 * Details pages worth reading for a reviewed listing (`ingest --find-details`): links on the event's own
 * page, on the same site, whose path or link text names an FAQ, application, travel, rules or info page.
 * Taken from the "Links:" list htmlToText adds to a page. Sign-in, sponsor, judge, mentor, volunteer and
 * organizer-team pages, files and anchors on the same page are skipped. When the event page is one page of
 * a bigger site (a university's), only links below it count, not the university's own "about" pages.
 */

const WANTED = /\b(?:faq|faqs|apply|application|applications|register|registration|travel|reimbursement|info|about|eligibility|rules|policies|participants?|hackers?|attend|logistics)\b/i;
const UNWANTED =
  /\b(?:sign[- ]?in|log[- ]?in|signup|sign[- ]?up|sponsors?|sponsorship|judges?|judging|mentors?|volunteers?|partners?|careers?|jobs|press|privacy|terms|code[- ]of[- ]conduct|cookies?|exec|executives?|organi[sz]ers?|organi[sz]ing|our team|staff|faculty|donors?|experts?|media)\b/i;
const FILE = /\.(?:png|jpe?g|gif|svg|webp|ico|pdf|zip|css|js|mp4|mov)$/i;

const host = (u: URL) => u.hostname.toLowerCase().replace(/^www\./, "");

export function detailsLinks(pageText: string, pageUrl: string, max = 3): string[] {
  let page: URL;
  try {
    page = new URL(pageUrl);
  } catch {
    return [];
  }
  // The event page's folder: "/" for a site's home page, "/hacking-higher-ed/" for one page of a bigger site.
  const scope = page.pathname === "/" ? "/" : `${page.pathname.replace(/\/+$/, "")}/`;
  const lines = pageText.split("\n");
  const at = lines.lastIndexOf("Links:");
  if (at === -1) return [];
  const out: string[] = [];
  for (const line of lines.slice(at + 1)) {
    const m = /^- (?:(.*): )?(https?:\/\/\S+)$/.exec(line);
    if (!m) continue;
    let url: URL;
    try {
      url = new URL(m[2]);
    } catch {
      continue;
    }
    url.hash = "";
    // "ExecApplication.html" → "Exec Application html", so each word can match on its own.
    const path = decodeURIComponent(`${url.pathname}${url.search}`)
      .replace(/([a-z])([A-Z])/g, "$1 $2")
      .replace(/[-_/.]+/g, " ");
    const label = `${m[1] ?? ""} ${path}`;
    if (host(url) !== host(page) || url.href === page.href || FILE.test(url.pathname)) continue;
    // An event page inside a bigger site (uottawa.ca/…/uottahack-hackathon): only its own subpages.
    if (scope !== "/" && !`${url.pathname}/`.startsWith(scope)) continue;
    if (!WANTED.test(label) || UNWANTED.test(label)) continue;
    if (!out.includes(url.href)) out.push(url.href);
    if (out.length === max) break;
  }
  return out;
}
