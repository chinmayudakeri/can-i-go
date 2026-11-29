import type { Opportunity } from "@/lib/types";
import { AutoSource } from "./autoSource";
import { DemoSource } from "./demoSource";
import { RealSource } from "./realSource";
import type { OpportunitySource } from "./types";

export type { OpportunitySource } from "./types";

/** Merges several sources into one. Later sources win on duplicate ids. */
export class CombinedSource implements OpportunitySource {
  readonly name = "All sources";

  constructor(private readonly sources: OpportunitySource[]) {}

  async getOpportunities(): Promise<Opportunity[]> {
    const lists = await Promise.all(this.sources.map((s) => s.getOpportunities()));
    const byId = new Map<string, Opportunity>();
    for (const opp of lists.flat()) byId.set(opp.id, opp);
    return [...byId.values()];
  }
}

/** Register new sources here. Reviewed listings come after auto-added ones, so a reviewed record wins on a shared id. */
export const opportunitySource: OpportunitySource = new CombinedSource([new AutoSource(), new RealSource(), new DemoSource()]);
