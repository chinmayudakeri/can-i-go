import { buildEventFeed } from "@/lib/eventFeed";
import { opportunitySource } from "@/sources";

// Public listing data only, built at deploy time and refreshed daily: subscribe to it in a calendar app.
export const dynamic = "force-static";
export const revalidate = 86400;

export async function GET(): Promise<Response> {
  const text = buildEventFeed(await opportunitySource.getOpportunities(), new Date());
  return new Response(text, {
    headers: {
      "Content-Type": "text/calendar; charset=utf-8",
      "Content-Disposition": 'inline; filename="can-i-go-events.ics"',
    },
  });
}
