import { describe, expect, it } from "vitest";
import { detailsLinks } from "./detailsLinks";

const page = (links: string[]) => `Maple Hacks 2027\nSome text.\n\nLinks:\n${links.join("\n")}`;

describe("detailsLinks", () => {
  it("keeps same-site FAQ, apply, travel and rules pages", () => {
    const text = page([
      "- FAQ: https://maple.example/faq",
      "- https://www.maple.example/travel-reimbursement",
      "- Apply now: https://apply.example/maple",
      "- Rules: https://maple.example/policies/participant",
    ]);
    expect(detailsLinks(text, "https://maple.example/", 5)).toEqual([
      "https://maple.example/faq",
      "https://www.maple.example/travel-reimbursement",
      "https://maple.example/policies/participant",
    ]);
  });

  it("skips sign-in, sponsor and volunteer pages, files, anchors and the page itself", () => {
    const text = page([
      "- Sign in: https://maple.example/sign-in?next=/apply",
      "- Sponsor us: https://maple.example/sponsors",
      "- https://maple.example/apply/volunteer",
      "- https://maple.example/about/banner.webp",
      "- FAQ: https://maple.example/#faq",
      "- https://maple.example/",
    ]);
    expect(detailsLinks(text, "https://maple.example/")).toEqual([]);
  });

  it("on a bigger site, only follows the event page's own subpages", () => {
    const text = page([
      "- https://www.uottawa.ca/about-us/",
      "- FAQ: https://www.uottawa.ca/events/uottahack/faq",
      "- https://sric.example/our-community-members/rules-and-regulations/",
    ]);
    expect(detailsLinks(text, "https://www.uottawa.ca/events/uottahack")).toEqual(["https://www.uottawa.ca/events/uottahack/faq"]);
  });

  it("skips applications to join the organizing team", () => {
    const text = page(["- https://maple.example/ExecApplication.html", "- Apply to organize: https://maple.example/apply-organizer", "- https://maple.example/HackerApplication"]);
    expect(detailsLinks(text, "https://maple.example/")).toEqual(["https://maple.example/HackerApplication"]);
  });

  it("stops at the limit and ignores pages without a link list", () => {
    const text = page(["- https://maple.example/faq", "- https://maple.example/apply", "- https://maple.example/travel"]);
    expect(detailsLinks(text, "https://maple.example/", 2)).toHaveLength(2);
    expect(detailsLinks("No links here", "https://maple.example/")).toEqual([]);
  });
});
