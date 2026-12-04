import type { ExtractionInput, ExtractionProvider, PlaceEstimateInput } from "./types";

/**
 * Scripted provider for tests: returns whatever `respond` returns (or
 * throws), and records every call so tests can count them.
 */
export class MockProvider implements ExtractionProvider {
  readonly name = "mock";
  readonly calls: ExtractionInput[] = [];

  readonly placeCalls: PlaceEstimateInput[] = [];

  constructor(
    private readonly respond: (input: ExtractionInput, callIndex: number) => unknown | Promise<unknown>,
    /** Answers estimatePlace; without it the mock has no estimate (null). */
    private readonly respondPlace?: (input: PlaceEstimateInput) => unknown | Promise<unknown>,
    /** Answers searchEventPages; without it searches find nothing. */
    private readonly respondSearch?: (query: string) => string | Promise<string>,
  ) {}

  readonly searches: string[] = [];

  async searchEventPages(query: string): Promise<string> {
    this.searches.push(query);
    return this.respondSearch ? this.respondSearch(query) : "";
  }

  async extract(input: ExtractionInput): Promise<unknown> {
    this.calls.push(input);
    return this.respond(input, this.calls.length - 1);
  }

  async estimatePlace(input: PlaceEstimateInput): Promise<unknown> {
    this.placeCalls.push(input);
    return this.respondPlace ? this.respondPlace(input) : { timezone: null, reason: "no estimate" };
  }
}
