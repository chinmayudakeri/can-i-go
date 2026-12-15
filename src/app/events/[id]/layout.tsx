import type { Metadata } from "next";
import type { ReactNode } from "react";
import { opportunitySource } from "@/sources";

/** The event's name in the tab title; the page itself renders in the browser. */
export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  const opportunity = (await opportunitySource.getOpportunities()).find((o) => o.id === decodeURIComponent(id));
  if (!opportunity) return { title: "Event not found" };
  // A listing whose source gave no description says so; that isn't worth showing in a link preview.
  const stated = !/^No description stated/.test(opportunity.description);
  const description = stated ? clip(opportunity.description, 160) : `${opportunity.name}: dates, deadline, eligibility and cost, quoted from the source.`;
  return { title: opportunity.name, description, openGraph: { title: opportunity.name, description } };
}

/** Up to `max` characters, ending at a word with "…" when cut. */
function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max - 1);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(" "), max / 2)).replace(/[\s,.;:]+$/, "")}…`;
}

export default function Layout({ children }: { children: ReactNode }) {
  return children;
}
