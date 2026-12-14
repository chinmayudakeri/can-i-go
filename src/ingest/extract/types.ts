export interface ExtractionInput {
  /** Prepared page text (see prepareText). Untrusted. */
  text: string;
  sourceUrl: string;
  /** A details page for this reviewed listing (its name, from listings.json; trusted). */
  detailsFor?: string;
}

/**
 * Anything that can propose field values from page text. The return value is
 * untrusted: extractOpportunity parses it into a fixed shape and verifies
 * every value against the page before anything is kept.
 */
export interface ExtractionProvider {
  readonly name: string;
  extract(input: ExtractionInput): Promise<unknown>;
  /** Optional: proposes { location, timezone, reason } when the verified facts don't determine the timezone. Untrusted like extract(). */
  estimatePlace?(input: PlaceEstimateInput): Promise<unknown>;
  /** Optional: a web search for event pages; returns untrusted text with one "URL | name" per line. */
  searchEventPages?(query: string): Promise<string>;
}

export interface PlaceEstimateInput extends ExtractionInput {
  /** Verified facts only: the event's name, organizer and stated location, if any. */
  name: string;
  organizer: string | null;
  location: string | null;
}

/** A provider failure that retrying won't fix (bad key, bad model, malformed response). */
export class ProviderError extends Error {
  constructor(
    message: string,
    /** Configuration problems (bad key or model) that will fail for every page, so the run should stop. */
    readonly fatal = false,
  ) {
    super(message);
  }
}
