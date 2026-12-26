# Can I Go?

[![CI](https://github.com/chinmayudakeri/can-i-go/actions/workflows/ci.yml/badge.svg)](https://github.com/chinmayudakeri/can-i-go/actions/workflows/ci.yml)

A web app that tells Waterloo students whether they can actually go to a hackathon: whether they're eligible, what it costs, and whether it clashes with their classes and exams.

Live: **[can-i-go-blush.vercel.app](https://can-i-go-blush.vercel.app)**

Finding out whether you can go usually means reading each event's FAQ, checking the dates against your exams and working out the travel. This puts that in one place. It lists real events, each fact shown with the sentence it came from on the event's own website. Import your class calendar (`.ics`) and every event says whether you can make it and names each clash.

How it's built:

- **Event data.** A Node.js pipeline reads each event's official page and asks an LLM (Gemini's free tier) to pull out the dates, location, deadline, eligibility and costs, with a quote for each. Plain code then checks every quote against the page and drops any value it can't find word for word. I review every listing before it goes live. A weekly GitHub Action re-checks listings and finds new events, and opens a pull request with what changed.
- **Attendance check.** Eligibility, cost, timezones, travel time and calendar conflicts are pure TypeScript functions. No AI makes a decision, and a missing fact shows as "Unknown", never as free or eligible.
- **Privacy.** Your calendar and profile stay in your browser (localStorage). There are no accounts, and the attendance code never makes a network request; a test enforces that.
- **Stack.** Next.js, React, TypeScript, Tailwind, Vitest (750+ tests), Playwright and axe for UI and accessibility checks, GitHub Actions, Vercel.

The rest of this README covers running it, the data pipeline (Stage 2) and the calendar features (Stage 3) in detail.

<p>
  <img src="docs/discover.png" alt="Discover page: real hackathon listings with dates, place, eligibility badge, deadline and fee" width="49%">
  <img src="docs/event.png" alt="Event page: when and where with the quoted source, and the application deadline" width="49%">
</p>

## Deploying

The live site runs on Vercel, which redeploys on every push to `main`. Any Next.js host works (`npm run build`, then `npm start`). The site itself needs no environment variables. Once you know its address, put it in `data/site.json` (`"url": "https://…"`): that turns on `sitemap.xml` and absolute link-preview URLs, and `robots.txt` points to the sitemap. The weekly discovery workflow needs the `GEMINI_API_KEY` repository secret (Settings → Secrets and variables → Actions); without it, that workflow skips with a notice.

## Requirements

- [Node.js](https://nodejs.org/) 20.12 or newer (`node -v` to check)
- [VS Code](https://code.visualstudio.com/)

## Set up in VS Code

1. **File → Open Folder…** and choose this `can-i-go` folder.
2. When VS Code offers to install the recommended extension (**Vitest**), accept it. Or open the Extensions view and search `@recommended`.
3. Open a terminal with **Terminal → New Terminal** (`` Ctrl+` ``) and install dependencies:
   ```sh
   npm install
   ```
4. If VS Code asks whether to use the workspace TypeScript version, choose **Allow**.

## Run

```sh
npm run dev
```

Open http://localhost:3000. Start at **Profile**, fill in a few fields and save. Then go to **Discover** and the cards will show eligibility and reasons for your profile.

| Command             | What it does                          |
| ------------------- | ------------------------------------- |
| `npm run dev`       | Dev server with hot reload            |
| `npm test`          | Run all unit tests once (Vitest)      |
| `npm run test:watch`| Re-run tests on save                  |
| `npm run typecheck` | Type-check without building           |
| `npm run build`     | Production build (`npm start` serves it) |
| `npm run ingest`    | Fetch configured feeds and extract events into `data/real/pending.json` |
| `npm run ingest -- --url <link>` | Extract one event page you choose |
| `npm run review`    | Approve or reject pending events in the terminal |
| `npm run audit`     | Re-run today's evidence checks over the quotes stored with reviewed listings (no fetching, no AI) and flag the same event listed twice; a test runs the same audit, so a rule that gets stricter fails CI until the data is fixed |
| `npm run ui-check`  | After `npm run build`: drive the built app in headless Chrome at 1280px and 390px, with the switch off and on, checking layout, labels, keyboard focus, axe WCAG A/AA rules (including contrast) and the main flows; screenshots go to `.ui-check/` |

With the Vitest extension installed, you can also run or debug single tests from the **Testing** sidebar (the flask icon).

## How it's organized

```
data/demo.json          11 fictional events, including edge cases
data/real/              Real listings pipeline (see Stage 2)
  feeds.json            iCal/RSS feeds to ingest (you edit this)
  pending.json          Extracted events waiting for review
  listings.json         Approved events, shown in the app
  state.json            Page hashes and review decisions
src/lib/                Pure logic, no React. All tested.
  types.ts              Opportunity, StudentProfile
  eligibility.ts        Per-requirement checks → Matches / Does not match / Needs confirmation
  deadline.ts           Open / passed / unknown / uncertain (cutoff time unknown)
  costs.ts              Cost lines; a total only when nothing is missing
  relevance.ts          Plain-language reasons for/against (no hidden score)
  feed.ts               Search, filters, sorting
  feedParams.ts         Filters ⇄ URL query string
  profileStorage.ts     localStorage read/write/delete
  validate.ts           Runtime check of source data (stricter "real listing" mode)
  zonedTime.ts          Wall clock ⇄ UTC in any IANA zone (DST-aware)
  calendar/             .ics import and export, coverage, manual commitments, localStorage (Stage 3)
  feasibility/          Attendance check, assumptions from the profile, status labels (Stage 3)
  shortlist.ts          Saved events, application status, notes (localStorage)
  privacyData.ts        Every stored key; export and delete all
  calendarToggle.ts     The "Use my calendar" switch (off by default)
scripts/ui-check.ts     Headless Chrome check of the built app
src/sources/            Data source layer (DemoSource, RealSource)
src/ingest/             Stage 2 pipeline. Node-only, never imported by the app
scripts/                ingest and review CLIs
src/hooks/              React hooks for loading data and profile
src/components/         UI pieces (cards, badges, cost list…)
src/app/                Pages: / (Discover), /events/[id], /shortlist, /calendar, /profile, /privacy, /about (How it works); /events.ics (calendar feed)
```

### Rules the app follows

- **Unknown stays unknown.** `null` in the data means "not stated by the source". An unknown requirement is always *Needs confirmation*, never a match.
- **Eligibility:** any failed check means *Does not match*. Otherwise any unknown or uncheckable check means *Needs confirmation*. Otherwise *Matches*. Each check on the detail page shows the source requirement and quote, as do the start and end dates (with the separate time quote, when there is one).
- **Costs:** each line is listed separately (registration, travel, and lodging for multi-day in-person events). A **Total** appears only when every line is known. Otherwise the card shows "Known so far: $X. Not included: …".
- **Currency:** amounts are in CAD. Amounts in different currencies are never added together or compared with your budget, and any non-CAD amount is shown with its prefix (e.g. `US$25`).
- **Programs:** the profile uses a fixed dropdown (`PROGRAMS` in `src/lib/types.ts`), and event requirements must use the same values, so matching is exact. `Other` against a restricted list is *Needs confirmation*. Source data with an unknown program value is rejected by `validate.ts`.
- **Deadlines:** when only the date is known (`exactCutoffUnknown`), the deadline is stored as the end of that day. It shows as "may already be closed" during its last 24 hours. Discover hides closed and past events by default (a passed deadline, or an event that has ended even if it never published a deadline), and a **Closing soon** line names the shown real events whose applications close within a week. Sorted by start date, events sit under a heading for the month they start. The **Calendar feed (.ics)** link (`/events.ics`) is a subscribable calendar of every reviewed listing that hasn't ended, plus its application deadline while open, built from public listing data at deploy time and refreshed daily (`src/lib/eventFeed.ts`; entries are free time, and it imports none of the browser-only calendar code).
- **Relevance:** reasons for and against come from interests, beginner support, format preference, travel, and budget. Sorting by relevance uses *reasons for minus reasons against*, and both counts are shown on the card. Travel time between cities isn't estimated yet, and the app says so instead of guessing.

## Stage 2: real listings

### Set up

1. Get a free Gemini API key at https://aistudio.google.com/apikey.
2. Copy `.env.example` to `.env` and paste the key after `GEMINI_API_KEY=`. `.env` is gitignored; never commit it. The key is only read by `npm run ingest`; the web app never sees it.
3. Optional: set `GEMINI_MODEL` if the default (`gemini-3.8-flash`) is retired. Check the [model list](https://ai.google.dev/gemini-api/docs/models).

The free tier may use what you send to improve Google's products. Only public event page text is sent.

### Workflow

```sh
npm run ingest                         # every feed in data/real/feeds.json
npm run ingest -- --url https://…      # one event page
npm run ingest -- --url https://…/faq --for real-maple-hacks-2026-11-14   # a details page for a reviewed listing
npm run ingest -- --recheck            # re-read every page of every upcoming reviewed listing
npm run ingest -- --max-calls 5        # lower the AI call cap (default 20)
npm run ingest -- --dry-run            # show what would happen, write nothing
npm run ingest -- --show-rejected      # print every field of rejected records: value, quote, basis, why
npm run ingest -- --force              # re-extract pages recorded as rejected, even if unchanged (still capped)
npm run review                         # approve (a), reject (r), skip (s), quit (q)
```

**Session schedules.** If a page publishes a schedule with times ("Saturday, November 14: Opening ceremony 9:00 AM – 10:00 AM (mandatory)"), extraction can keep up to 12 blocks as `attendanceSessions`, so the attendance check uses those blocks instead of the whole start–end span. Each block is checked in code: its quote is one verbatim line (or a day line plus a separate times line), states the day and both times, and any label is in the quote; times are local in the event's derived timezone and inside the event's verified dates; the year may come from the event's date quotes. `mandatory` is true only with wording like "mandatory", "required" or "must attend", false only with "optional", otherwise unknown. A block that fails any check is dropped (`--show-rejected` and review list why, as `attendanceSessions[n]`); if none survive the field is simply absent. The event page lists them under **Schedule** (day and times in the event's timezone, the label or "Session", a Required/Optional tag only when the source says, and each session's quote), whatever the calendar switch says. Each session's quote is stored with the listing, so `npm run audit` re-checks it, and an update that doesn't re-propose the sessions keeps them while their quotes are still on the page.

`npm run review` shows each field next to the quote that supports it, plus everything that was discarded and why. For an update to a reviewed listing it also lists each change with the old and new value. For a record flagged *needs reviewer timezone*, approving asks for the IANA zone and how you verified it; a bad zone or empty note keeps you on that record. Approved events go to `data/real/listings.json` and appear in the app under **Real listings**, with their source and last-verified date. A listing not checked against its website for more than two weeks says so on its event page (run `npm run ingest -- --recheck` to refresh them). Demo events stay in their own **Demo (fictional)** section, labelled DEMO.

### Details pages

Many events put the deadline, fee or eligibility on a separate FAQ, registration or travel page. `--for <listing id>` reads such a page for a listing you already reviewed (the id is in `data/real/listings.json`). It goes through the same fetch checks and evidence rules, then **only fills fields the listing is missing**: deadline, fee, team size, eligibility, food, lodging and travel support, apply link, and an organizer or description that wasn't stated. It never changes the name, dates or a stated location, and an AI-estimated location is replaced only by a stated one in the same timezone. If the page states a start date, it must match. Then the page must be on the event's own site, name the event, or state that same start date under a name with the same first word (uOttaHack's own site for a listing from uOttawa's events page). The result waits in `npm run review` ("Details page for …: fills only …"). Approving applies it to the listing as it is then, skipping anything filled in the meantime. The page is remembered in `state.json`, so later runs read it as a details page again, and it never bumps the listing's last-verified date. `npm run ingest -- --find-details` does this for you: it reads each upcoming listing's own page, follows its links on the same site that name an FAQ, apply, travel, rules or info page (only below the event's own page when it's part of a bigger site, and never sign-in, sponsor, mentor or organizer-team pages), and reads up to three new ones per listing as details pages. Pointing `--for` at the listing's **own** page re-reads it the same way, which is how existing listings pick up fields that newer extraction rules can verify; that pass is tracked under its own `#details` key in `state.json`, so the page's main record isn't touched.

### Adding feeds

Edit `data/real/feeds.json`:

```json
[
  {
    "name": "Luma Toronto",
    "kind": "ics",
    "url": "https://api.lu.ma/ics/get?entity=discover&id=…",
    "timezone": "America/Toronto",
    "keywords": ["hackathon", "hack"]
  },
  { "name": "Club news", "kind": "rss", "url": "https://club.example/feed.xml" }
]
```

- `kind`: `ics` (iCalendar) or `rss` (RSS or Atom).
- `timezone` (optional): shows UTC feed times in this zone. Without it, times stay in UTC and only the date can be verified.
- `keywords` (optional): only items mentioning one of these words are extracted, which saves calls on busy feeds.
- For a Luma calendar or city page, click **Add iCal Subscription** and copy the URL it gives you.

### Which sources are allowed

Checked on 2026-10-18 unless noted. These rules are enforced in `src/ingest/policy.ts`, for feeds and `--url` alike.

| Source | robots.txt | Terms of service | What we do |
| --- | --- | --- | --- |
| Devpost | Allows general crawlers | §4 forbids automated access, scraping, crawling or spidering | **Blocked** |
| MLH | Allows most paths | Personal, non-commercial use only; no republishing without written consent | **Blocked** |
| Hackathon Radar | Allows `/discover/` and `/database/` | §4 forbids bots or scrapers and redistributing its data without permission (checked 2026-11-30) | **Blocked** |
| Luma | No rules for general crawlers | "must not access the Service by any means other than our publicly supported interfaces"; the official API needs paid Luma Plus | **iCal subscription feeds only**, no event pages |

For any other site, `robots.txt` is checked automatically before every request (an unreachable robots.txt means we stay out). Terms of service can't be checked automatically, so you're responsible for the sites you add. Prefer each hackathon's own website.

### Discovery and auto-added listings

`npm run discover` looks for new event pages for you. It reads every feed in `data/real/feeds.json` and every page in `data/real/seeds.json`, collects links that mention "hackathon", "hack" or "hacks" (or a seed's own `keywords`), and decides which ones may be fetched.

```sh
npm run discover                                # list candidates and what would happen to each; no AI calls
npm run discover -- --ingest                    # extract feed items and allowed candidates into pending.json
npm run discover -- --ingest --auto-publish     # publish fully verified records straight to the site, labelled NOT REVIEWED
npm run discover -- --max-candidates 10 --max-calls 5 --dry-run
npm run discover -- --search                    # also run Google searches for event pages (see below)
npm run discover -- --search --query "hackathon Montreal 2027" --ingest
npm run allow -- hack.example --note "terms allow it"    # you've read its terms
npm run block -- hack.example --note "terms forbid bots"  # never fetch it again
npm run review -- --auto                        # approve (→ reviewed) or reject (taken down) auto-added listings
```

Seeds look like this:

```json
[{ "name": "Club events", "url": "https://club.example/events", "keywords": ["hackathon"] }]
```

**Which domains it fetches** is set by `autoMode` in `data/real/config.json`:

- `"allowlist"` (default): only your own feeds and seed pages, plus domains you added with `npm run allow`.
- `"robots-only"`: any domain whose robots.txt allows it. Each new domain is logged in `data/real/domains-used.json` as *terms not reviewed* and printed at the end of the run, so you can read its terms and allow or block it. Only for runs you start yourself: unattended runs (`GITHUB_ACTIONS=true` or `CAN_I_GO_UNATTENDED=1`) always use the allowlist.

Either way, the site policy table (Devpost, MLH, Luma), your blocklist, URL safety and robots.txt are checked on every request and redirect, by `npm run ingest` too. Unattended runs make at most 10 calls by default and never more than 25.

**Google search.** With `--search`, the model runs Google searches through the API's built-in Google Search tool (never by scraping Google) for the phrases in `"searchQueries"` in `data/real/config.json` (three Ontario/Canada student hackathon searches by default; each is one call from the same cap). Only the URLs in its answer are used. Each one goes through the same checks as any other page: the policy table (Devpost, MLH, Hackathon Radar and Luma pages stay blocked), your blocklist, URL safety and robots.txt. Search results may be fetched on domains that aren't on your allowlist, even in unattended runs, and those domains are logged as *terms not reviewed*. Anything they produce always goes to pending, never straight to the site. Google only offers the search tool with billing enabled on your Gemini API key; on the free tier every search fails with "quota exceeded", which the run reports without retrying.

**Auto-publish is the one exception to "everything waits for review".** With `--auto-publish`, a record that passes every evidence check, needs no reviewer timezone and isn't an update to a reviewed listing goes to `data/real/auto-listings.json` (ids start with `auto-`) instead of pending. Nothing else changes: the same evidence rules, the same required facts, and it never writes `listings.json`. On the site these events sit in their own **Auto-added (not reviewed)** section with an "Auto-added · not reviewed" label, a notice on the detail page, and `[NOT REVIEWED]` in calendar exports. An auto listing is taken down when its page changes (it's republished if the new text still passes), when its domain is blocked, when you reject it in `npm run review -- --auto`, or when the same event becomes a reviewed listing.

**Scheduled runs.** `.github/workflows/discover.yml` runs `discover --ingest --auto-publish` every Monday (or on demand from the Actions tab), unattended, so only allowlisted domains are fetched. It then re-checks reviewed listings (`ingest --recheck`, at most 10 calls). It doesn't search, since Google search needs billing; add `--search` there once it's enabled. It opens a pull request with the changed `data/real` files instead of pushing to main. To turn it on, add `GEMINI_API_KEY` as an Actions secret and let Actions create pull requests (Settings → Actions → General).

### What the pipeline checks

- **Evidence rule, in code.** The model proposes each field with a quote and marks it *stated* or *inferred*. A value is kept only if its quote is **one contiguous fragment**, verbatim within a single line of the fetched text, and a deterministic check confirms the value matches the quote (day and month for dates, amount and an explicit currency for money, exact names for programs). A quote stitched across lines or elements is discarded. Dates, deadline, eligibility, cost and support must be *stated*; anything else becomes `null` ("Unknown"). An "open to all" claim needs explicit wording such as "open to all students", and only opens what it is about: "open to any major" says nothing about universities. A list (only these programs, years or levels) needs restricting wording ("only", "open to", "is for … students"), and a preference ("will be prioritized") is never a requirement. A bare `$` is not a currency. Two fallbacks for descriptive fields: a name the model proposes that is itself verbatim within one line of the page is its own quote, and with no format proposed, a verified venue or city on a page that never mentions online, virtual, hybrid or remote attendance makes the event *in person* (marked inferred). Team sizes may be written as words ("up to four people"). Food, lodging and travel support need a quote about that kind of support, and "not provided" needs negative wording. A travel policy's "meals and lodging are excluded" says what the reimbursement pays back, so it never marks food or lodging as not provided. "Students only" needs the quote to make it a condition ("open to all current students", "you must be enrolled"); "college students work in teams" only describes who comes.
- **Dates.** The day and month must be in the date's own quote. The time of day may come from a separate verified fragment (`timeQuote`), for pages that show the date and time in different elements; both quotes are kept as evidence. The start quote must state the year, unless the verified event name states exactly one ("IrvineHacks 2027" makes "January 23 – 25" January 2027; "Hack Season 2026–2027" gives no year). The end date may take its year from the verified start quote or the name, and the deadline from the verified start or end quote or the name. A deadline quote with no year ("Applications close December 14") takes the year that makes it the latest such day before the event ends, as long as the event dates state that year or the next, so a December deadline for a January event is the December before it. A time no quote states is dropped, keeping the date only. An exact instant in a quote ("2027-02-13T14:00:00.000Z" from structured data) is UTC, not wall-clock time: it's converted in code with the derived zone, and without a zone only an unambiguous date is kept. The same goes for an instant in the time quote: its time is converted, never read off as local digits. A one-day event with no end date ends on its start date only if one line of the page says it is "on" that date with its year ("a robotics hackathon in Toronto on January 30, 2027"), with no range after it and nothing about applications or a start; that line is the end's evidence.
- **Location.** The quote must contain the venue or the city verbatim. Region and country are kept only if that same quote states them. Country is never derived (not from the city, not from the province); when it's missing, review and the event page say "Country not stated" (cards just leave it out). Location isn't required: if an in-person or hybrid page never says where it is, the model estimates it in the same call as the timezone (below), from clues like the organizer ("McMaster" → McMaster University, Hamilton, ON). The estimate is stored with basis *estimated by AI* and its reason, and the app shows it as "McMaster University, Hamilton, ON (Estimated by AI) Check website →". If the model can't name a venue or city, the app shows "Location not stated" with the same link. A location the page states is never replaced.
- **Timezone, decided in code when the location allows.** It's derived from the verified location using a small explicit table in `src/ingest/timezones.ts` (Canadian provinces and major cities, plus US states → IANA zones), and review shows it as *derived from stated location*. A city counts only with its province or "Canada" stated, so "London" alone doesn't match and "Vancouver, WA" is Washington State. A province alone is enough only if it's all on one zone (AB, MB, NB, NS, NT, PE, YT). For ON, QC, BC, NL, NU and SK, the city must be in the table. A US state counts only if it's wholly on one zone, officially and by local custom (e.g. MA, NY, IL, CO, CA, WA); split states such as FL, IN, MI and TX, and AL, OK and AZ with their local exceptions, are left out. The bare code "CA" means California only when the country is stated as the US, since it also means Canada. Anything else leaves the timezone missing (see the next point).
- **AI-estimated timezone.** If the timezone is the *only* required fact missing (the page never says where it is, or names a city the table doesn't cover), the model is asked once more for an IANA zone (and the location, if the page doesn't state one) and a one-line reason, for example "Hack Western is hosted by Western University, which is located in London, Ontario." Only a real IANA name is kept ("EST" isn't). The listing stores it with basis *estimated by AI* and the reason; review shows **ESTIMATED BY AI**, and the event page says **Timezone estimated by AI**, so check it against the official page. These records are never auto-published. The extra call counts toward the call cap.
- **Reviewer-confirmed timezone (fallback).** If the model can't give a valid zone, or the call cap is used up, for example a page that says just "Toronto" or an online event, the record isn't rejected. It goes to pending flagged **needs reviewer timezone**, holding its verified local times and no zone. `npm run review` won't approve it until you type a real IANA zone (checked against the runtime's IANA list, so "EST" or "Toronto" are refused; current names the runtime lists under an older one, like Asia/Kolkata, are accepted) and a short note or URL saying how you verified it, such as the venue's official site. The listing stores the zone with basis *confirmed by reviewer*, your note and the date, and the detail page shows **Timezone confirmed by reviewer**. Nothing fills this in automatically: not the AI, not the page, not an earlier listing. If any other required fact is missing too, the record is rejected as before.
- **Official URL.** Always the fetched page's URL, set in code.
- **Required facts.** No name, type, format, timezone, start or end means no listing (a timezone can come from the reviewer, see above). An event that ended before its page was read (an old site, last year's page) is rejected too. `--show-rejected` prints why; `--force` retries after a page or the rules change.
- **Page summaries.** Sites that draw their content with JavaScript often state the dates and venue only in their `<meta name="description">` (or `og:description`) or in schema.org Event data (JSON-LD). Those are kept as their own lines of page text, values exactly as the page states them, and quotes from them go through the same checks. JSON-LD country codes "CA" and "CAN" count as Canada for the timezone table.
- **Stable page text.** Cloudflare's email protection rewrites its `/cdn-cgi/l/email-protection#…` links on every request. The fragment is dropped from the page text, so an unchanged page hashes the same and a re-check doesn't spend an AI call on it.
- **Untrusted text.** HTML is stripped (scripts, comments, invisible characters). The model has no tools, and its output is parsed into a fixed schema. Unknown keys are ignored, and ids, sources and dates are set by code. Page text can't change which URLs are fetched (discovery only follows links your allowlist or mode permits), the call cap, or where records go: always to pending, unless you ran `discover --auto-publish`, and then only to the separately labelled auto-added list.
- **Safe fetching.** Only public `http(s)` URLs, with no credentials or custom ports. Private, loopback, link-local and metadata addresses are refused, both before the request and at connect time (so DNS rebinding doesn't work), and every redirect is re-checked. Requests are capped at 15 s and 2 MB, with 1 request per second per site. An event page over 2 MB (usually inline images or scripts) is read up to the cap; feeds and robots.txt over the cap fail, since a cut-off file can't be trusted. TLS uses Node's bundled roots plus Let's Encrypt's official cross-signed Gen Y certificates (`src/ingest/trustedCa.ts`), so sites on its 2026 chains verify through ISRG roots Node already trusts; no new root is added. When robots.txt can't be read, the log says why (domain doesn't resolve, TLS, timeout, HTTP status).
- **Cost control.** Each page's text is hashed, so an unchanged page makes no AI call, and an unchanged approved page just gets its `lastVerified` date bumped. Each run makes at most 20 calls by default, retries included. Only network timeouts and HTTP 429, 503 and 504 are retried, with exponential backoff. Anything else (bad request, other network errors, unexpected response shape, unparseable output) fails at once with its underlying cause. Response-shape errors list the HTTP status and the response's keys, never its content. An invalid key or model stops the run on the first error.
- **Deduplication.** Same normalized name plus same local start date means the same event. Merging keeps every source URL and the latest verification date.
- **Re-checks and updates.** `--recheck` re-reads the pages of every reviewed listing that hasn't ended. An unchanged page makes no AI call and just moves *last verified* forward. A changed page is extracted again and waits in review as an update (still to the same listing if the event's name is now written differently, as long as the start date is the same). The model doesn't always propose every fact it found before, so an update keeps the listing's value for any field it leaves empty if that value's quote is still verbatim on the page just read, and keeps a deadline that had already passed even if the page took it down. A stated location is never swapped for an AI estimate (or dropped) while its quote is still on the page, as long as the timezone is the same, and a verified start or end time isn't lost when the new read only has the same day. Values a details page verified are kept too. Anything else the page no longer supports is dropped. The weekly workflow runs a re-check after discovery.
- **Validation.** Every record is checked against the `Opportunity` type (real dates, end after start, deadline before the end, IANA timezone, ISO currency) before anything is written. Writes are atomic.
- **Known limit.** A page that plainly *states* a false fact will pass the quote check, because it really is on the page. That's why reviewed listings need your approval, and why auto-added ones are always labelled as not reviewed.

### Adding a data source in code

The UI only talks to the `OpportunitySource` interface (`src/sources/types.ts`):

```ts
interface OpportunitySource {
  readonly name: string;
  getOpportunities(): Promise<Opportunity[]>;
}
```

To add one, implement the interface (pass results through `parseOpportunities` from `src/lib/validate.ts`, and stamp each record with `dataset: "demo"`, `"real"` or `"auto"`) and add it to the list in `src/sources/index.ts`. `CombinedSource` merges all sources, and later ones win on duplicate ids. `"auto"` records are labelled "Auto-added · not reviewed"; anything else not stamped `"real"` is labelled DEMO.

## Stage 3: calendar and attendance check

The logic lives in `src/lib/calendar` and `src/lib/feasibility` and is pure and tested. The pages use it in the browser.

### The "Use my calendar" switch

Calendar checks are optional. A switch in the header (**Use my calendar**, a keyboard-operable `role="switch"` that shows On/Off) turns them on or off. It's saved in localStorage (`can-i-go.use-calendar.v1`) and is **off for new visitors**.

- **Off.** The Calendar nav link, import prompts, the travel and buffer settings on the Profile page, and every attendance box (cards, event pages, shortlist, comparison, shortlist clashes) are hidden. Cards don't mention feasibility at all, and the feasibility engine doesn't run. A "What's this?" link next to the switch still reaches the Calendar page.
- **Turning it off deletes nothing.** Imported calendars, commitments and hidden profile values stay in the browser. The Calendar page then says "Your calendar data is still saved on this device. Delete it on the Privacy page." Turning the switch back on restores everything as it was.
- **On.** Everything below works, and events with no calendar imported say "Attendance feasibility has not been checked".
- **Privacy page.** It says whether the switch is on, and that calendar data stays local either way. **Delete my data** also resets the switch to off.

### Pages

- **Calendar** (`/calendar`). Import one or more `.ics` files, each with a name and an optional note about what it covers. After import you see the import report (problems, notes and counts) and each calendar's coverage dates. Reimport replaces a calendar's events; Disconnect removes one calendar; Delete all calendar data removes everything. Add commitments by hand: class, exam, work and personal have a start and an end, and an assignment has only a due time. With no calendar connected, every event says **Attendance feasibility has not been checked**.
- **Profile** (`/profile`). Under *Attendance assumptions*: your usual one-way travel time in minutes, how early you like to arrive, and how many days before an exam you keep free. There are no maps or travel lookups; these are your own estimates.
- **Discover cards and event pages.** The feasibility status comes before the reasons an event might fit you, so a conflict is never buried under a recommendation. Cards list every hard conflict and strong warning in full. The event page also lists every other warning, the missing information, the assumptions used (travel time and where it came from, buffers, timezone, how the event's hours were read) and which calendars were checked. Dates outside your imported coverage show **Calendar coverage incomplete**.
- **Shortlist** (`/shortlist`). Save or remove events (☆ Shortlist on any card or event page). The page shows:
  - a side-by-side comparison of dates, feasibility, deadline, eligibility and cost (a table on wide screens, one card per event on phones);
  - application status (considering, applied, accepted, waitlisted, rejected, attended), private notes, and a per-event travel time that overrides your profile default;
  - clashes between shortlisted events.

  **Download .ics** exports your shortlist. Attendance becomes timed events (one per session when a schedule is published, all-day when hours aren't published). Each application deadline is a separate entry: at its exact time, or all day when only the date is known. Demo events are prefixed `[DEMO]`. Each event page has its own **Download .ics** for just that event, with or without Use my calendar, and an **Add to Google Calendar** link (a plain link: nothing is sent until you click it).
- **Privacy** (`/privacy`). Lists exactly what is stored (each localStorage key and its current size), what is never sent anywhere, and what goes to the AI provider: only public event page text, during ingestion run by the developer, never a student's calendar. **Export my data** downloads everything as one JSON file, and **Delete my data** removes all of it.

### Accessibility and design

- **Palette.** A calm dark theme: graphite surfaces, warm off-white text and a single muted blue accent, with softened status colours. Every text color pair clears WCAG AAA (7:1); the lowest is coral on its tint at 7.3:1.
- **Status.** Shown by shape as well as color (✕ ! ✓ ?).
- **Keyboard.** A skip link and visible focus rings.
- **Touch and layout.** Touch targets of at least 44px, with no horizontal scrolling at phone width.
- **Labels.** Every control has a label. Results and errors are announced with `role="status"` and `role="alert"`.

`npm run ui-check` checks layout, labels, keyboard focus, axe WCAG A/AA rules and the main flows in a real browser.

### Privacy

Calendar files are parsed in the browser, and everything is stored only in its localStorage: `can-i-go.profile.v1`, `can-i-go.calendar.v1`, `can-i-go.commitments.v1`, `can-i-go.shortlist.v1` and `can-i-go.use-calendar.v1`. `ALL_STORAGE_KEYS` in `src/lib/privacyData.ts` lists them all, and a test fails if a new key isn't listed. Exports (`.ics`, JSON) are built in the browser and saved directly. None of this code makes network requests or imports `src/ingest`, and `src/lib/calendar/privacy.test.ts` enforces that.

### Reading .ics files

We use [ical.js](https://github.com/kewisch/ical.js) (2.2.1). It is maintained by the Mozilla Thunderbird calendar team, has no dependencies, runs in the browser, ships TypeScript types, and implements RFC 5545 recurrence (RRULE, RDATE, EXDATE, RECURRENCE-ID) and VTIMEZONE. Hand-rolling recurrence is where calendar bugs live, so we don't.

- **Times.** A TZID with a VTIMEZONE in the file uses that definition. A standard IANA TZID without one (common in exports) is converted with the browser's own timezone data. UTC stays UTC. Floating times (no zone) are read in your timezone, and the report says so. An unknown zone name is reported and the event is skipped.
- **Recurring events** are expanded from about a month ago to 400 days ahead. EXDATEs are removed, and moved occurrences (RECURRENCE-ID) appear at their new time. A repeat with no end date is included up to that limit, with a warning. EXRULE isn't supported, so those dates stay busy, with a warning.
- **Status.** Cancelled events and cancelled occurrences are skipped and counted. Tentative events still block time and are labelled tentative. `TRANSP:TRANSPARENT` ("show as free") events are kept but never block time.
- **All-day events** run from local midnight to midnight. A busy all-day event blocks the whole day, and the explanation says "marked busy all day".
- **Duplicates.** Each occurrence has a stable key, UID + RECURRENCE-ID + start. Importing the same file again, or the same event from two calendars, adds nothing new. Re-importing a calendar under the same id replaces its events.
- **Import report.** Every import returns errors (an event couldn't be read: bad date, unknown zone, no start, ends before it starts) and warnings (floating times, to-dos and journals ignored, missing UIDs, open-ended repeats, events outside the window). Nothing is dropped silently.
- **Limits.** Files over 2 MB, or calendars with more than 10,000 events in the window, are rejected with a message that suggests exporting less. Text that isn't iCalendar is rejected.

### Coverage

Each import records the dates it actually covers: from its earliest event to its latest, in your timezone, plus an optional note from you (e.g. "Fall term classes only"). An empty calendar covers nothing. If any date the event needs, including travel days, isn't inside some calendar's coverage, the result is **calendar coverage incomplete**, never "free". Manual commitments don't add coverage.

### Manual commitments

Kinds are `class`, `exam`, `work` and `personal` (each with a start and an end), and `assignment`, which has only a `due` time: it's a deadline, not a block of occupied time.

### The attendance check

`checkFeasibility` in `src/lib/feasibility` is a pure function. It takes the event, your commitments (imported and manual), coverage, your shortlist, and assumptions: the one-way travel minutes you entered, an arrival buffer, exam preparation days, an assignment warning window, how you'll attend a hybrid event, and your timezone. There are no maps or travel APIs. It returns:

- **Hard conflicts.** Only clashes with attendance or travel: overlap with a required session (or the whole event if no schedule is published), travel there or home, or an overlapping shortlisted event (its sessions or travel).
- **Soft warnings.** Assignments due within the warning window, optional sessions you'd miss, commitments in a break between sessions (breaks aren't required, but you may be away), and a same-day deadline with an unknown cutoff.
- **Strong soft warnings** (`strong: true`, shown as "Strong warning"). An exam inside your preparation buffer, a passed application deadline, or an event that has already ended. They aren't time clashes, but you should weigh them heavily.
- **Missing information**, flagged as blocking or not: travel time not entered, location unknown (travel is *Needs confirmation*, never zero), dates no calendar covers, event hours unknown, a session that doesn't say whether it's required, unreadable calendar events, and an unpublished deadline.

Each item names the exact commitment and times in plain language. The status is `conflicts`, `calendar coverage incomplete`, `needs confirmation` or `no conflicts found`, in that order of priority.

Rules it follows:

- Intervals are half-open, so a shift ending at 9:00 doesn't clash with a 9:00 start, but it does once travel or an arrival buffer is needed.
- **Sessions.** Opportunities may carry `attendanceSessions` (start, end, label, mandatory). `mandatory: null` is treated as required and listed as missing information. Outbound travel is timed to the first required session and the trip home to the last.
- **Unknown hours.** An event stored as 00:00:00 to 23:59:59 local (how ingestion stores a date with no stated time) gets a conservative all-day window, and the explanation says so.
- **Exam buffer.** An exam starting less than *N* × 24 hours after the event ends, or in a break during it, is a strong warning. Exactly *N* days after is fine. An exam that overlaps a session or your travel is a hard conflict.

### Profile privacy

The profile is stored only in your browser's localStorage under `can-i-go.profile.v1`. **Delete saved profile** on the Profile page removes it.
