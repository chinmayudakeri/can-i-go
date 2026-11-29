import { parseOpportunities } from "@/lib/validate";
import type { Opportunity } from "@/lib/types";
import type { OpportunitySource } from "./types";

/**
 * Listings `npm run discover -- --ingest --auto-publish` published without a
 * person reviewing them (data/real/auto-listings.json). They pass the same
 * evidence checks as reviewed listings, but are always stamped "auto" so the
 * site labels them "not reviewed". Approving one in `npm run review -- --auto`
 * moves it to listings.json.
 */
export class AutoSource implements OpportunitySource {
  readonly name = "Auto-added listings";

  async getOpportunities(): Promise<Opportunity[]> {
    const mod = await import("@data/real/auto-listings.json");
    return parseOpportunities(mod.default, this.name, { real: true }).map((o) => ({ ...o, dataset: "auto" as const }));
  }
}
