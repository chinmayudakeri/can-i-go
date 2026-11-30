import type { ExtractionInput, ExtractionProvider, TimezoneEstimateInput } from "./types";

/**
 * Scripted provider for tests: returns whatever `respond` returns (or
 * throws), and records every call so tests can count them.
 */
export class MockProvider implements ExtractionProvider {
  readonly name = "mock";
  readonly calls: ExtractionInput[] = [];

  readonly timezoneCalls: TimezoneEstimateInput[] = [];

  constructor(
    private readonly respond: (input: ExtractionInput, callIndex: number) => unknown | Promise<unknown>,
    /** Answers estimateTimezone; without it the mock has no estimate (null). */
    private readonly respondTimezone?: (input: TimezoneEstimateInput) => unknown | Promise<unknown>,
  ) {}

  async extract(input: ExtractionInput): Promise<unknown> {
    this.calls.push(input);
    return this.respond(input, this.calls.length - 1);
  }

  async estimateTimezone(input: TimezoneEstimateInput): Promise<unknown> {
    this.timezoneCalls.push(input);
    return this.respondTimezone ? this.respondTimezone(input) : { timezone: null, reason: "no estimate" };
  }
}
