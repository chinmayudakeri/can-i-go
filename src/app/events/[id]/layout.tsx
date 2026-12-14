import type { Metadata } from "next";
import type { ReactNode } from "react";
import { opportunitySource } from "@/sources";

/** The event's name in the tab title; the page itself renders in the browser. */
export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  const opportunity = (await opportunitySource.getOpportunities()).find((o) => o.id === decodeURIComponent(id));
  return opportunity ? { title: opportunity.name, description: opportunity.description.slice(0, 160) } : { title: "Event not found" };
}

export default function Layout({ children }: { children: ReactNode }) {
  return children;
}
