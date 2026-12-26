import { TOPICS } from "@/lib/format";
import type { AttendanceSession, EligibilityRequirements, EventFormat, Evidence, EvidenceField, Money, Opportunity, OpportunityType, SupportLevel } from "@/lib/types";
import { InvalidOpportunityError, parseOpportunities } from "@/lib/validate";
import { withBackoff } from "../backoff";
import type { CallBudget } from "../budget";
import { listingId } from "../dedupe";
import {
  checkBoolean,
  checkDeadlineTopic,
  checkStudentStatus,
  findOneDayStatement,
  checkAttendanceSession,
  checkDate,
  nameYearContext,
  MAX_SESSIONS,
  checkLocation,
  checkMoney,
  checkOneOf,
  checkOtherRequirements,
  checkPrograms,
  checkRequirement,
  checkSupport,
  checkTeamSize,
  checkUrlInText,
  checkValueInQuote,
  quoteAppearsIn,
  verifyField,
  type Check,
  type ExtractedField,
  type FieldResult,
  type LocationValue,
} from "../evidence";
import { localToIso, waterlooDate } from "../time";
import { ESTIMATED_BY_AI, finalizeDraft, localFull, parsePlaceEstimate, validateDraft, type TimezoneDraft } from "../timezoneDraft";
import { deriveTimeZone, type TimeZoneDerivation } from "../timezones";
import { DERIVED_FROM_LOCATION, type FieldReport } from "../types";
import { prepareText } from "./prompt";
import { EVENT_FORMATS, EXPERIENCE_LEVELS, OPPORTUNITY_TYPES, STUDY_YEARS, SUPPORT_LEVELS } from "./schema";
import type { ExtractionProvider } from "./types";

export interface ExtractionResult {
  /** A validated real listing, or null if required facts were missing or invalid (or it needs a reviewer timezone). */
  opportunity: Opportunity | null;
  /** Set when everything verified except the timezone: the record waits for a reviewer to type it. */
  draft?: TimezoneDraft;
  needsReviewerTimezone?: true;
  /** Every field's outcome, for review. */
  fields: FieldReport[];
  rejectReason: string | null;
}

export interface ExtractOptions {
  provider: ExtractionProvider;
  budget: CallBudget;
  /** When the page was fetched (ISO); sets lastVerified. */
  fetchedAt: string;
  sleep?: (ms: number) => Promise<void>;
}

/**
 * Asks the provider for field values, then keeps only what the page itself
 * supports. The provider call is the only AI involvement; every decision
 * after it is deterministic code.
 */
export async function extractOpportunity(text: string, sourceUrl: string, options: ExtractOptions): Promise<ExtractionResult> {
  const prepared = prepareText(text);
  const raw = await withBackoff(() => options.provider.extract({ text: prepared, sourceUrl }), {
    budget: options.budget,
    sleep: options.sleep,
  });
  const result = buildOpportunity(raw, prepared, sourceUrl, options.fetchedAt);
  if (!result.needsReviewerTimezone || !result.draft) return result;
  return (await withEstimatedTimezone(result, result.draft, prepared, sourceUrl, options)) ?? result;
}

/**
 * Every fact verified except the timezone: ask the model to estimate it, and the
 * location too if the page doesn't state one (one extra call). Only a real IANA
 * zone is kept; both are labelled "estimated by AI". Any failure (no budget left,
 * provider error, no or invalid zone) leaves the draft for a reviewer.
 */
async function withEstimatedTimezone(
  result: ExtractionResult,
  draft: TimezoneDraft,
  prepared: string,
  sourceUrl: string,
  options: ExtractOptions,
): Promise<ExtractionResult | null> {
  const estimate = options.provider.estimatePlace?.bind(options.provider);
  if (!estimate || options.budget.remaining === 0) return null;
  const loc = draft.location;
  const location = loc ? [loc.venue, loc.city, loc.region, loc.country].filter(Boolean).join(", ") : null;
  let parsed;
  try {
    const raw = await withBackoff(() => estimate({ text: prepared, sourceUrl, name: draft.name, organizer: draft.organizer === "Unknown" ? null : draft.organizer, location }), { budget: options.budget, sleep: options.sleep });
    parsed = parsePlaceEstimate(raw);
  } catch {
    return null;
  }
  if (!parsed) return null;
  try {
    // A location the page states always wins; an estimate only fills a missing one.
    const place = !draft.location && draft.format !== "online" && parsed.location ? { location: parsed.location, locationEstimate: { basis: "estimated by AI" as const, note: parsed.note } } : {};
    const opportunity = finalizeDraft({ ...draft, ...place }, parsed.timezone, { basis: ESTIMATED_BY_AI, note: parsed.note, confirmedOn: waterlooDate(options.fetchedAt) });
    parseOpportunities([opportunity], "extraction", { real: true });
    const fields = result.fields.map((f) =>
      f.field === "timezone" ? { field: "timezone", status: "kept" as const, value: parsed.timezone, quote: null, basis: "estimated by AI" as const, reason: parsed.note }
      : f.field === "location" && "locationEstimate" in place ? { field: "location", status: "kept" as const, value: parsed.location, quote: null, basis: "estimated by AI" as const, reason: parsed.note }
      : f,
    );
    return { opportunity, fields, rejectReason: null };
  } catch (err) {
    if (err instanceof InvalidOpportunityError) return null;
    throw err;
  }
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Reads one { value, quote, basis } field; anything else counts as missing. Unknown keys are ignored. */
function readField(v: unknown): ExtractedField<unknown> | undefined {
  if (!isObject(v) || !("value" in v)) return undefined;
  return {
    value: v.value ?? null,
    quote: typeof v.quote === "string" ? v.quote : null,
    basis: v.basis === "stated" || v.basis === "inferred" ? v.basis : null,
  };
}

/** A date field, plus its optional separate time-of-day fragment. */
function readDateField(v: unknown): (ExtractedField<unknown> & { timeQuote: string | null }) | undefined {
  const f = readField(v);
  if (!f) return undefined;
  const timeQuote = isObject(v) && typeof v.timeQuote === "string" && v.timeQuote.trim() ? v.timeQuote : null;
  return { ...f, timeQuote };
}

/** { openToAll, list } → "any" | list. */
function readRequirement(v: unknown): ExtractedField<unknown> | undefined {
  const f = readField(v);
  if (!f || f.value === null) return f;
  const value = isObject(f.value) ? (f.value.openToAll === true ? "any" : f.value.list) : f.value;
  return { ...f, value };
}

function toReport(field: string, r: FieldResult<unknown>): FieldReport {
  if (r.status === "kept") return { field, status: "kept", value: r.value, quote: r.quote, basis: r.basis, ...(r.note ? { reason: r.note } : {}) };
  if (r.status === "discarded") return { field, status: "discarded", value: r.proposed, quote: r.quote, basis: r.basis, reason: r.reason };
  return { field, status: "missing", value: null, quote: null, basis: null };
}

/** Pure: raw model output + the exact text it saw → verified record. Exported for tests. */
export interface BuildOptions {
  /**
   * Extra verified quotes the deadline may borrow its year from. A details page (supplement.ts)
   * passes the listing's own verified start and end quotes, since the page itself may not repeat them.
   */
  deadlineYearQuotes?: string[];
  /** The listing's local end date, for a deadline quote with no year (see checkDate). */
  deadlineLatestBefore?: string;
}

/** Any hint that people might attend remotely. */
const ONLINE_WORDS = /\b(?:online|virtual(?:ly)?|hybrid|remote(?:ly)?|zoom|discord|livestream(?:ed)?|from anywhere|in-person or)\b/i;

interface SessionContext {
  text: string;
  /** The derived zone; without one no session is kept (its local times can't become instants). */
  zone: string | null;
  yearContext: string[];
  /** The event's verified local span, "YYYY-MM-DDTHH:mm:ss". */
  eventStart: string;
  eventEnd: string;
  fields: FieldReport[];
}

interface VerifiedSession {
  start: string;
  end: string;
  label: string | null;
  mandatory: boolean | null;
  quote: string;
  timeQuote: string | null;
}

/** The model's proposed schedule blocks → the ones that verify, sorted by start, each reported in `fields`. */
function verifySessions(raw: unknown, ctx: SessionContext): VerifiedSession[] {
  if (!Array.isArray(raw) || raw.length === 0) return [];
  const kept: VerifiedSession[] = [];
  if (raw.length > MAX_SESSIONS) {
    ctx.fields.push({ field: "attendanceSessions", status: "discarded", value: raw.length, quote: null, basis: null, reason: `${raw.length} blocks proposed; only the first ${MAX_SESSIONS} are checked` });
  }
  raw.slice(0, MAX_SESSIONS).forEach((item, i) => {
    const field = `attendanceSessions[${i}]`;
    const p = isObject(item) ? item : {};
    const quote = typeof p.quote === "string" ? p.quote : null;
    const timeQuoteRaw = typeof p.timeQuote === "string" && p.timeQuote.trim() ? p.timeQuote : null;
    const proposed = { start: p.start ?? null, end: p.end ?? null, label: typeof p.label === "string" ? p.label : null, mandatory: typeof p.mandatory === "boolean" ? p.mandatory : null };
    const discard = (reason: string) => ctx.fields.push({ field, status: "discarded", value: proposed, quote, timeQuote: timeQuoteRaw, basis: null, reason });
    if (!quote) return discard("no supporting quote");
    if (!quoteAppearsIn(quote, ctx.text)) return discard("quote does not appear verbatim in one line of the page text");
    const timeQuote = timeQuoteRaw && quoteAppearsIn(timeQuoteRaw, ctx.text) ? timeQuoteRaw : null;
    if (!ctx.zone) return discard("timezone not derived from a stated location, so local times can't be placed");
    const r = checkAttendanceSession(p as { start: unknown; end: unknown; label: unknown; mandatory: unknown }, quote, timeQuote, ctx.yearContext, ctx.zone);
    if (!r.ok) return discard(r.reason);
    const v = r.value;
    if (`${v.start}:00` < ctx.eventStart || `${v.end}:00` > ctx.eventEnd) return discard("the session is outside the event's verified start and end");
    if (kept.some((k) => k.start === v.start && k.end === v.end && k.label === v.label)) return discard("duplicate of an earlier session");
    kept.push({ ...v, quote, timeQuote });
    ctx.fields.push({
      field, status: "kept", value: v, quote, ...(timeQuote ? { timeQuote } : {}), basis: "stated",
      reason: timeQuoteRaw && !timeQuote ? "time quote is not verbatim in one line of the page text (ignored)" : v.mandatory === null ? "mandatory not stated (treated as required when checking feasibility)" : undefined,
    });
  });
  return kept.sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : a.end < b.end ? -1 : a.end > b.end ? 1 : 0));
}

export function buildOpportunity(raw: unknown, text: string, sourceUrl: string, fetchedAt: string, buildOptions: BuildOptions = {}): ExtractionResult {
  const fields: FieldReport[] = [];
  const reject = (reason: string): ExtractionResult => ({ opportunity: null, fields, rejectReason: reason });

  let out = raw;
  if (typeof out === "string") {
    try {
      out = JSON.parse(out);
    } catch {
      return reject("model output is not valid JSON");
    }
  }
  if (!isObject(out)) return reject("model output is not a JSON object");
  if (out.isEvent === false) return reject("the page is not about one specific event");
  const eligibilityRaw = isObject(out.eligibility) ? out.eligibility : {};

  const evidence: Partial<Record<EvidenceField, Evidence>> = {};
  const results = new Map<string, FieldResult<unknown>>();
  function verify<T>(field: string, extracted: ExtractedField<unknown> | undefined, check?: (value: T, quote: string) => Check<T>): T | null {
    const r = verifyField<unknown>(field, extracted, { text, check: check as ((v: unknown, q: string) => Check<unknown>) | undefined });
    results.set(field, r);
    fields.push(toReport(field, r));
    return r.status === "kept" ? (r.value as T) : null;
  }
  const timeQuotesUsed = new Map<string, string>();
  /** The derived zone, once known: an exact UTC instant in a date quote is converted with it. */
  let zoneForDates: string | null = null;
  const keepEvidence = (field: EvidenceField) => {
    const r = results.get(field);
    if (r?.status !== "kept") return;
    const timeQuote = timeQuotesUsed.get(field);
    evidence[field] = { quote: r.quote, sourceUrl, basis: r.basis, ...(timeQuote ? { timeQuote } : {}) };
  };
  const keptQuote = (field: string) => {
    const r = results.get(field);
    return r?.status === "kept" ? [r.quote] : [];
  };
  /** A date, whose time of day may come from a separate verified fragment and whose year may come from `yearFrom` fields. */
  function verifyDate(field: "start" | "end" | "applicationDeadline", raw: ReturnType<typeof readDateField>, yearFrom: string[], latestBefore: string | null = null): string | null {
    const timeQuote = raw?.timeQuote ?? null;
    const verifiedTimeQuote = timeQuote && quoteAppearsIn(timeQuote, text) ? timeQuote : null;
    const yearContext = [
      ...yearFrom.flatMap(keptQuote),
      ...nameYearContext(name),
      ...(field === "applicationDeadline" ? (buildOptions.deadlineYearQuotes ?? []) : []),
    ];
    const local = verify<string>(field, raw, (v, q) => {
      const topic = field === "applicationDeadline" ? checkDeadlineTopic(q) : null;
      return topic && !topic.ok ? topic : checkDate(v, q, yearContext, verifiedTimeQuote, latestBefore, zoneForDates);
    });
    const report = fields[fields.length - 1];
    if (timeQuote) {
      report.timeQuote = timeQuote;
      if (!verifiedTimeQuote) report.reason = [report.reason, "time quote is not verbatim in one line of the page text"].filter(Boolean).join("; ");
    }
    if (report.status === "kept" && report.reason?.startsWith("time from the separate time quote") && verifiedTimeQuote) timeQuotesUsed.set(field, verifiedTimeQuote);
    return local;
  }

  // Descriptive fields
  let name = verify<string>("name", readField(out.name), checkValueInQuote);
  // The name is its own evidence: if the model's quote failed (say, it spans two lines) but the proposed
  // name is verbatim within one line of the page, that fragment is the quote. Only for the name, which
  // decides nothing; dates, deadline, eligibility and cost keep the strict rule.
  const proposedName = readField(out.name)?.value;
  if (name === null && typeof proposedName === "string" && proposedName.trim() && quoteAppearsIn(proposedName, text)) {
    const kept: FieldResult<unknown> = { status: "kept", value: proposedName.trim(), quote: proposedName.trim(), basis: "stated", note: "the name itself is on the page; the model's quote wasn't" };
    results.set("name", kept);
    fields[fields.findIndex((f) => f.field === "name")] = toReport("name", kept);
    name = proposedName.trim();
  }
  const organizer = verify<string>("organizer", readField(out.organizer), checkValueInQuote);
  const description = verify<string>("description", readField(out.description), (_v, quote) => ({ ok: true, value: quote.trim().slice(0, 600) }));
  const type = verify<OpportunityType>("type", readField(out.type), checkOneOf(OPPORTUNITY_TYPES));
  let format = verify<EventFormat>("format", readField(out.format), checkOneOf(EVENT_FORMATS));
  const applyUrl = verify<string>("applyUrl", readField(out.applyUrl), checkUrlInText(text));
  const tags = verify<string[]>("tags", readField(out.tags), (v) => {
    const valid = Array.isArray(v) ? v.filter((t): t is string => (TOPICS as readonly string[]).includes(t)) : [];
    return valid.length ? { ok: true, value: [...new Set(valid)] } : { ok: false, reason: "no tags from the allowed list" };
  });
  const beginnerFriendly = verify<boolean>("beginnerFriendly", readField(out.beginnerFriendly), checkBoolean);
  const teamSize = verify<{ min: number; max: number }>("teamSize", readField(out.teamSize), checkTeamSize);
  const locationValue = format === "online" ? null : verify<LocationValue>("location", readField(out.location), checkLocation);
  // No format from the model, but a verified venue or city and not a word about online, virtual, hybrid
  // or remote anywhere on the page: in person, marked inferred (format may be inferred; see INFERABLE_FIELDS).
  if (format === null && locationValue && !ONLINE_WORDS.test(text)) {
    const kept: FieldResult<unknown> = { status: "kept", value: "in-person", quote: results.get("location")!.status === "kept" ? (results.get("location") as { quote: string }).quote : "", basis: "inferred", note: "a stated place and no mention of online attendance" };
    results.set("format", kept);
    fields[fields.findIndex((f) => f.field === "format")] = toReport("format", kept);
    format = "in-person";
  }
  if (locationValue) keepEvidence("location");

  // Timezone: derived in code from the verified location via a lookup table. The model is never asked.
  const derivation: TimeZoneDerivation =
    format === "online"
      ? { timezone: null, reason: "online event: no stated location to derive it from" }
      : locationValue
        ? deriveTimeZone(locationValue)
        : { timezone: null, reason: "the location was not verified" };
  const timezone = derivation.timezone;
  zoneForDates = timezone;
  fields.push(
    derivation.timezone !== null
      ? { field: "timezone", status: "kept", value: derivation.timezone, quote: keptQuote("location")[0] ?? null, basis: DERIVED_FROM_LOCATION, reason: derivation.via }
      : { field: "timezone", status: "missing", value: null, quote: null, basis: null, reason: derivation.reason },
  );
  if (teamSize) keepEvidence("teamSize");
  if (beginnerFriendly !== null) keepEvidence("beginnerFriendly");

  // Dates. Start must state its own year or take it from the verified name ("HackX 2027"); the end may
  // borrow it from the verified start quote or the name; the deadline from the start or end quote or the name.
  const startLocal = verifyDate("start", readDateField(out.start), []);
  let endLocal = verifyDate("end", readDateField(out.end), ["start"]);
  // A one-day event: a page line states the event is "on" the start date, so it also ends that day.
  const oneDay = !endLocal && startLocal ? findOneDayStatement(text, startLocal.slice(0, 10)) : null;
  if (oneDay) {
    endLocal = startLocal!.slice(0, 10);
    const kept: FieldResult<unknown> = { status: "kept", value: endLocal, quote: oneDay, basis: "stated", note: "one-day event: this line gives the single date" };
    results.set("end", kept);
    fields[fields.findIndex((f) => f.field === "end")] = toReport("end", kept);
  }
  const deadlineLocal = verifyDate("applicationDeadline", readDateField(out.applicationDeadline), ["start", "end"], buildOptions.deadlineLatestBefore ?? endLocal?.slice(0, 10) ?? null);

  // Eligibility
  const eligibility: EligibilityRequirements = {
    studentStatusRequired: verify<boolean>("eligibility.studentStatusRequired", readField(eligibilityRaw.studentStatusRequired), checkStudentStatus),
    universities: verify<string[] | "any">("eligibility.universities", readRequirement(eligibilityRaw.universities), checkRequirement(null, "universities")),
    programs: verify("eligibility.programs", readRequirement(eligibilityRaw.programs), checkPrograms),
    years: verify("eligibility.years", readRequirement(eligibilityRaw.years), checkRequirement(STUDY_YEARS, "years")),
    experienceLevels: verify("eligibility.experienceLevels", readRequirement(eligibilityRaw.experienceLevels), checkRequirement(EXPERIENCE_LEVELS, "experienceLevels")),
    otherRequirements: verify<string[]>("eligibility.otherRequirements", readField(eligibilityRaw.otherRequirements), checkOtherRequirements(text)),
  };
  for (const key of Object.keys(eligibility) as (keyof EligibilityRequirements)[]) keepEvidence(`eligibility.${key}`);

  // Costs and support
  const registrationFee = verify<Money>("registrationFee", readField(out.registrationFee), checkMoney);
  const travelCostEstimate = verify<Money>("travelCostEstimate", readField(out.travelCostEstimate), checkMoney);
  const lodgingSupport = verify<SupportLevel>("lodgingSupport", readField(out.lodgingSupport), checkSupport("lodging", SUPPORT_LEVELS));
  const foodSupport = verify<SupportLevel>("foodSupport", readField(out.foodSupport), checkSupport("food", SUPPORT_LEVELS));
  const travelSupport = verify<SupportLevel>("travelSupport", readField(out.travelSupport), checkSupport("travel", SUPPORT_LEVELS));
  for (const key of ["registrationFee", "travelCostEstimate", "lodgingSupport", "foodSupport", "travelSupport"] as const) keepEvidence(key);

  // Required facts: without these there is no listing. Location isn't one: an unstated venue stays null
  // ("Location not stated"), but then the timezone can't be derived, so a reviewer must type it.
  const missing = [
    !name && "name",
    !type && "type",
    !format && "format",
    !timezone && "timezone",
    !startLocal && "start",
    !endLocal && "end",
  ].filter((m): m is string => Boolean(m));
  // The one exception: if the timezone is the ONLY missing fact, the record waits for a reviewer to
  // type the zone (see timezoneDraft.ts). Every other gap still rejects.
  const onlyTimezoneMissing = missing.length === 1 && missing[0] === "timezone";
  if (missing.length && !onlyTimezoneMissing) return reject(`required fields missing or unverified: ${missing.join(", ")}`);

  // Order checks in local time: start and end share the event's zone, so no zone is needed.
  if (localFull(endLocal!, "23:59:59") < localFull(startLocal!, "00:00:00")) return reject(`end (${endLocal}) is before start (${startLocal})`);
  // A page for a past edition (an old site, last year's FAQ) isn't a listing. A day of slack covers timezones.
  const readOn = waterlooDate(fetchedAt);
  const dayBefore = new Date(Date.parse(`${readOn}T12:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
  if (endLocal!.slice(0, 10) < dayBefore) return reject(`the event already ended (${endLocal!.slice(0, 10)}) before this page was read (${readOn})`);
  keepEvidence("start");
  keepEvidence("end");
  let keptDeadline: string | null = null;
  if (deadlineLocal) {
    if (localFull(deadlineLocal, "23:59:59") > localFull(endLocal!, "23:59:59")) {
      const report = fields.find((f) => f.field === "applicationDeadline")!;
      Object.assign(report, { status: "discarded", reason: "deadline is after the event ends" });
    } else {
      keptDeadline = deadlineLocal;
      keepEvidence("applicationDeadline");
    }
  }

  // Attendance sessions: each block must verify on its own (see checkAttendanceSession); any doubt drops it.
  const sessions = verifySessions(out.attendanceSessions, {
    text,
    zone: timezone,
    yearContext: [...keptQuote("start"), ...keptQuote("end"), ...nameYearContext(name)],
    eventStart: localFull(startLocal!, "00:00:00"),
    eventEnd: localFull(endLocal!, "23:59:59"),
    fields,
  });
  if (sessions.length) {
    evidence.attendanceSessions = {
      quote: sessions[0].quote,
      sourceUrl,
      basis: "stated",
      sessionQuotes: sessions.map((x) => ({ quote: x.quote, ...(x.timeQuote ? { timeQuote: x.timeQuote } : {}) })),
    };
  }

  const draft: TimezoneDraft = {
    name: name!,
    organizer: organizer ?? "Unknown",
    type: type!,
    description: description ?? "No description stated by the source.",
    // Always the fetched page, set here rather than proposed by the model.
    officialUrl: sourceUrl,
    applyUrl,
    format: format!,
    location: locationValue,
    startLocal: startLocal!,
    endLocal: endLocal!,
    deadlineLocal: keptDeadline,
    eligibility,
    teamSize,
    registrationFee,
    travelCostEstimate,
    lodgingSupport,
    foodSupport,
    travelSupport,
    tags: tags ?? [],
    beginnerFriendly,
    ...(sessions.length && timezone ? { attendanceSessions: sessions.map((x): AttendanceSession => ({ start: localToIso(x.start.slice(0, 10), x.start.slice(11), timezone), end: localToIso(x.end.slice(0, 10), x.end.slice(11), timezone), label: x.label, mandatory: x.mandatory })) } : {}),
    sourceUrl,
    sourceUrls: [sourceUrl],
    lastVerified: waterlooDate(fetchedAt),
    evidence,
  };

  try {
    if (onlyTimezoneMissing) {
      validateDraft(draft, "extraction");
      return { opportunity: null, draft, needsReviewerTimezone: true, fields, rejectReason: null };
    }
    const opportunity = finalizeDraft(draft, timezone!);
    parseOpportunities([opportunity], "extraction", { real: true });
    return { opportunity, fields, rejectReason: null };
  } catch (err) {
    if (err instanceof InvalidOpportunityError) return reject(err.message);
    throw err;
  }
}
