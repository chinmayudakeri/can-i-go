import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = { title: "How it works" };

export default function AboutPage() {
  return (
    <article className="detail">
      <div className="page-head">
        <h1>How it works</h1>
        <p className="muted">What each label means, and what the app does and doesn&apos;t decide for you.</p>
      </div>

      <section className="panel" aria-labelledby="sources-heading">
        <h2 id="sources-heading">Where listings come from</h2>
        <p>
          <strong>Real listings</strong> are read from each event&apos;s own website, never from a listing site. A fact is kept only
          if the page states it word for word: every date, deadline, eligibility rule, fee and support level on an event page
          shows the sentence it came from, with a link to the source. A person reviews each listing before it appears.
        </p>
        <p>
          <strong>Auto-added</strong> events passed the same checks but haven&apos;t been reviewed yet, so they&apos;re labelled and kept
          in their own section. <strong>Demo</strong> events are made up, for trying the app.
        </p>
      </section>

      <section className="panel" aria-labelledby="unknown-heading">
        <h2 id="unknown-heading">When a page doesn&apos;t say</h2>
        <p>
          If a page doesn&apos;t say something, the app says <em>Unknown</em> or <em>Needs confirmation</em>. An unknown fee isn&apos;t
          free, an unknown rule isn&apos;t a match, and an unstated location isn&apos;t online. A rule counts only when the page
          states it as a requirement: who usually comes, or who gets priority, isn&apos;t a rule. &quot;Verified&quot; shows the last day the
          listing was checked against its website; after two weeks the event page says it may have changed.
        </p>
      </section>

      <section className="panel" aria-labelledby="ai-heading">
        <h2 id="ai-heading">What the AI does</h2>
        <p>
          An AI model reads each event page and suggests values, each with a quote. Plain code then looks for every quote on
          the page and throws out any value whose quote isn&apos;t there. When a page never says where or in which timezone an event is, the model may
          estimate it, and the app shows <em>Estimated by AI</em> next to it.
        </p>
        <p>
          Everything that decides something for you is plain code, not AI: eligibility, deadlines, costs, and whether an event
          clashes with your calendar.
        </p>
      </section>

      <section className="panel" aria-labelledby="feed-heading">
        <h2 id="feed-heading">Calendar feed</h2>
        <p>
          The <a href="/events.ics">calendar feed (.ics)</a> lists every real listing that hasn&apos;t ended, with its
          application deadline while it&apos;s open. Subscribe to its link in your calendar app (in Google Calendar: Other
          calendars, then From URL) and new listings appear by themselves. Its entries are marked as free time, since
          following an event isn&apos;t a plan to go.
        </p>
      </section>
      <section className="panel" aria-labelledby="data-heading">
        <h2 id="data-heading">Your data</h2>
        <p>
          Your profile, shortlist and calendars stay in this browser. Nothing is uploaded, and there are no accounts. See{" "}
          <Link href="/privacy">Privacy</Link> to export or delete it.
        </p>
      </section>
    </article>
  );
}
