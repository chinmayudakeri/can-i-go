import { DEFAULT_CURRENCY } from "@/lib/profileStorage";
import { PROGRAMS, type Money } from "@/lib/types";
import { isValidCurrency, isValidTimeZone } from "@/lib/validate";
import { localDateOfMs, localTimeOfMs } from "@/lib/zonedTime";
import { UnsafeUrlError, parseSafeUrl } from "./safeUrl";

/**
 * The evidence rule, enforced in code rather than by the model.
 *
 * The model proposes each field as { value, quote, basis }. A value survives
 * only if its quote appears verbatim in the fetched page text, its basis is
 * allowed for that field, and a deterministic check confirms the value
 * actually matches the quote. Anything else becomes null, with a reason the
 * reviewer can read. Missing always means null; nothing is ever guessed.
 */

export type Basis = "stated" | "inferred";

export interface ExtractedField<T> {
  value: T | null;
  quote: string | null;
  basis: Basis | null;
}

export type FieldResult<T> =
  | { status: "kept"; value: T; quote: string; basis: Basis; note?: string }
  | { status: "discarded"; value: null; proposed: unknown; quote: string | null; basis: Basis | null; reason: string }
  | { status: "missing"; value: null };

export type Check<T> = { ok: true; value: T; note?: string } | { ok: false; reason: string };

export const MIN_QUOTE_LENGTH = 8;

/**
 * Fields that drive decisions (dates, deadline, eligibility, cost). They must
 * be stated by the source. `inferred` is accepted only for descriptive fields
 * listed in INFERABLE_FIELDS.
 */
export const DECISION_FIELDS = [
  "start",
  "end",
  "applicationDeadline",
  "registrationFee",
  "travelCostEstimate",
  "lodgingSupport",
  "foodSupport",
  "travelSupport",
  "eligibility.studentStatusRequired",
  "eligibility.universities",
  "eligibility.programs",
  "eligibility.years",
  "eligibility.experienceLevels",
  "eligibility.otherRequirements",
] as const;

/** Timezone is not here: it's derived in code from the verified location (see timezones.ts), never taken from the model. */
export const INFERABLE_FIELDS = ["type", "format", "tags", "beginnerFriendly"] as const;

export function canBeInferred(field: string): boolean {
  return (INFERABLE_FIELDS as readonly string[]).includes(field);
}

/** Whitespace-insensitive, case-sensitive form used for verbatim matching. */
export function normalizeForMatch(s: string): string {
  return s.normalize("NFC").replace(/\s+/g, " ").trim();
}

/** True if the quote spans a line break, i.e. it was stitched from separate lines or elements. */
export function quoteSpansLines(quote: string): boolean {
  return /[\r\n]/.test(quote.trim());
}

/**
 * The quote must be ONE contiguous fragment: verbatim (spaces collapsed,
 * case-sensitive) within a single line of the page text. Page text puts
 * separate HTML block elements on separate lines, so a quote stitched across
 * elements doesn't match.
 */
export function quoteAppearsIn(quote: string, text: string): boolean {
  if (quoteSpansLines(quote)) return false;
  const q = normalizeForMatch(quote);
  if (q.length < MIN_QUOTE_LENGTH) return false;
  return text.split(/\r\n|\r|\n/).some((line) => normalizeForMatch(line).includes(q));
}

export interface VerifyContext<T> {
  /** The fetched page text the quote must come from. */
  text: string;
  /** Deterministic value-vs-quote check; may return an adjusted value (e.g. a date without its unquoted time). */
  check?: (value: T, quote: string) => Check<T>;
}

export function verifyField<T>(field: string, extracted: ExtractedField<T> | null | undefined, ctx: VerifyContext<T>): FieldResult<T> {
  if (!extracted || extracted.value === null || extracted.value === undefined) return { status: "missing", value: null };
  const { value, quote, basis } = extracted;
  const discard = (reason: string): FieldResult<T> => ({
    status: "discarded",
    value: null,
    proposed: value,
    quote: typeof quote === "string" ? quote : null,
    basis: basis === "stated" || basis === "inferred" ? basis : null,
    reason,
  });

  if (typeof quote !== "string" || !quote.trim()) return discard("no supporting quote");
  if (normalizeForMatch(quote).length < MIN_QUOTE_LENGTH) return discard(`quote is shorter than ${MIN_QUOTE_LENGTH} characters`);
  if (quoteSpansLines(quote)) return discard("quote spans more than one line; it must be one contiguous fragment");
  if (!quoteAppearsIn(quote, ctx.text)) return discard("quote does not appear verbatim in one line of the page text");
  if (basis !== "stated" && basis !== "inferred") return discard('basis must be "stated" or "inferred"');
  if (basis === "inferred" && !canBeInferred(field)) return discard("inferred, but this field must be stated by the source");

  if (ctx.check) {
    const result = ctx.check(value, quote);
    if (!result.ok) return discard(result.reason);
    return { status: "kept", value: result.value, quote, basis, ...(result.note ? { note: result.note } : {}) };
  }
  return { status: "kept", value, quote, basis };
}

// ---------------------------------------------------------------------------
// Dates

const MONTHS: [RegExp, number][] = [
  [/\bjan(?:uary)?\b\.?/i, 1],
  [/\bfeb(?:ruary)?\b\.?/i, 2],
  [/\bmar(?:ch)?\b\.?/i, 3],
  [/\bapr(?:il)?\b\.?/i, 4],
  [/\bmay\b/i, 5],
  [/\bjune?\b/i, 6],
  [/\bjuly?\b/i, 7],
  [/\baug(?:ust)?\b\.?/i, 8],
  [/\bsep(?:t(?:ember)?)?\b\.?/i, 9],
  [/\boct(?:ober)?\b\.?/i, 10],
  [/\bnov(?:ember)?\b\.?/i, 11],
  [/\bdec(?:ember)?\b\.?/i, 12],
];

const LOCAL_DATE_TIME = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::\d{2})?)?$/;
const YEAR = /(?<!\d)(?:19|20)\d{2}(?!\d)/g;

const yearsIn = (s: string): string[] => [...s.matchAll(YEAR)].map((m) => m[0]);

/**
 * The event's verified name as year context for dates, when it names exactly one year ("HackX 2027").
 * A date quote with no year may then take that year, as it may from a verified start quote. A name with
 * no year or with two ("2026–2027 season") gives nothing.
 */
export function nameYearContext(name: string | null | undefined): string[] {
  if (!name) return [];
  return new Set(yearsIn(name)).size === 1 ? [name] : [];
}
const pad = (n: number) => String(n).padStart(2, "0");

function quoteHasMonthName(quote: string, month: number): boolean {
  return MONTHS.some(([re, m]) => m === month && re.test(quote));
}

function quoteHasDay(quote: string, day: number): boolean {
  return new RegExp(`(?<![\\d:/.$])0?${day}(?:st|nd|rd|th)?(?!\\d|:\\d)`, "i").test(quote);
}

/** Numeric dates like 14/11 or 11/14 count only when unambiguous (day > 12, or day = month). */
function quoteHasUnambiguousNumericDate(quote: string, month: number, day: number): boolean {
  for (const m of quote.matchAll(/(?<![\d/.])(\d{1,2})[/.](\d{1,2})(?![\d])/g)) {
    const a = Number(m[1]);
    const b = Number(m[2]);
    const dayMonth = a === day && b === month;
    const monthDay = a === month && b === day;
    if ((dayMonth || monthDay) && (day > 12 || day === month)) return true;
  }
  return false;
}

export function quoteHasTime(quote: string, hour: number, minute: number): boolean {
  if (minute === 0 && hour === 12 && /\bnoon\b/i.test(quote)) return true;
  if (((hour === 0 && minute === 0) || (hour === 23 && minute === 59)) && /\bmidnight\b/i.test(quote)) return true;
  if (new RegExp(`(?<![\\d:])0?${hour}[:h]${pad(minute)}(?!\\d)`, "i").test(quote)) return true;
  const h12 = hour % 12 || 12;
  const ampm = hour < 12 ? "a" : "p";
  const minutes = minute === 0 ? `(?::00)?` : `:${pad(minute)}`;
  return new RegExp(`(?<![\\d:])0?${h12}${minutes}\\s*${ampm}\\.?\\s?m\\b`, "i").test(quote);
}

const MONTH_WORD = "(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?";
/** "on January 30, 2027" / "on Saturday, Jan 30th, 2027": one date with its year, after "on". */
const ON_ONE_DATE = new RegExp(`\\bon\\s+(?:[a-z]+day,?\\s+)?${MONTH_WORD}\\s+\\d{1,2}(?:st|nd|rd|th)?,?\\s+(?:19|20)\\d{2}(?!\\d)`, "gi");
/** Something after the date that makes it a range or a second day. */
const RANGE_AFTER = /^\s*(?:[-–—]|to\b|through\b|thru\b|until\b|and\b|&)/i;
/** Lines about applications or a start, where "on <date>" isn't the whole event. */
const NOT_THE_EVENT = /\b(?:appl(?:y|ying|ications?)|deadlines?|clos(?:e|es|ing)|due|regist(?:er|ers|ering|ration)|submi(?:t|ts|ssions?)|opens?|starts?|starting|begins?|beginning|kicks? off|announced?)\b/i;

/**
 * One-day events: the model may leave the end empty (or mark it inferred) when the page gives a single
 * date. If one line of the page says the event is "on <that date, with year>", with no range after it
 * and nothing about applications or a start, the end is that same day. Returns that line as the quote.
 */
export function findOneDayStatement(text: string, date: string): string | null {
  for (const raw of text.split(/\r\n|\r|\n/)) {
    const line = raw.trim();
    if (!line || line.length > 300 || NOT_THE_EVENT.test(line)) continue;
    for (const m of line.matchAll(ON_ONE_DATE)) {
      if (RANGE_AFTER.test(line.slice(m.index + m[0].length))) continue;
      if (checkDate(date, m[0]).ok) return line;
    }
  }
  return null;
}

/**
 * Checks a local date or date-time ("2026-11-14" or "2026-11-14T09:00")
 * against its quote. The quote must name the day and month; the year must be
 * in the quote or, if the quote has no year at all, in one of the
 * `yearContext` quotes (already-verified date quotes the caller allows, e.g.
 * the start quote for the end date). The time may come from the quote or
 * from a separate `timeQuote` that the caller has already verified verbatim.
 * A time neither states is dropped, keeping only the date.
 */
/**
 * `latestBefore` (deadlines only): the event's local end date. A quote with no year may then take the
 * year that makes the date the most recent such day on or before the event ends, as long as the event
 * dates state that year or the next one ("Applications close December 14" for a January 2027 event is
 * December 14, 2026). Decided here in code, never by the model.
 */
export function checkDate(
  value: string,
  quote: string,
  yearContext: string[] = [],
  timeQuote: string | null = null,
  latestBefore: string | null = null,
  zone: string | null = null,
): Check<string> {
  const m = LOCAL_DATE_TIME.exec(value);
  if (!m) return { ok: false, reason: `"${value}" is not a date (expected YYYY-MM-DD or YYYY-MM-DDTHH:mm)` };
  const [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const date = `${m[1]}-${m[2]}-${m[3]}`;
  const instants = [...quote.matchAll(ISO_INSTANT)];
  if (instants.length) return checkInstant(date, instants, zone);

  const isoInQuote = quote.includes(date);
  const hasMonthAndDay =
    isoInQuote || (quoteHasMonthName(quote, month) && quoteHasDay(quote, day)) || quoteHasUnambiguousNumericDate(quote, month, day);
  if (!hasMonthAndDay) return { ok: false, reason: `quote does not state ${date} (day and month)` };

  const yearsInQuote = yearsIn(quote);
  if (yearsInQuote.length > 0) {
    if (!yearsInQuote.includes(String(year))) return { ok: false, reason: `quote states ${yearsInQuote.join("/")}, not ${year}` };
  } else if (!yearContext.some((q) => yearsIn(q).includes(String(year)))) {
    if (!isLatestOccurrenceBefore(date, latestBefore) || !yearContext.some((q) => yearsIn(q).includes(String(year + 1)))) {
      return { ok: false, reason: `the year ${year} is not stated in the quote or the event dates` };
    }
  }

  if (m[4] === undefined) return { ok: true, value: date };
  const [hour, minute] = [Number(m[4]), Number(m[5])];
  if (quoteHasTime(quote, hour, minute)) return { ok: true, value: `${date}T${m[4]}:${m[5]}` };
  // A time quote that's an exact instant ("Starts: 2027-02-13T14:00:00.000Z") is UTC, never local digits:
  // the time comes from converting it in the event's zone, on the date the date quote verified.
  const timeInstants = timeQuote ? [...timeQuote.matchAll(ISO_INSTANT)] : [];
  if (timeInstants.length) {
    const converted = zone ? checkInstant(date, timeInstants, zone) : null;
    if (converted?.ok && converted.value.length > date.length) return { ok: true, value: converted.value, note: `time from the separate time quote, ${converted.note}` };
    return { ok: true, value: date, note: "the time quote gives an exact UTC time that isn't on this date in the event's zone (or the zone isn't known); kept the date only" };
  }
  if (timeQuote && quoteHasTime(timeQuote, hour, minute)) return { ok: true, value: `${date}T${m[4]}:${m[5]}`, note: "time from the separate time quote" };
  return { ok: true, value: date, note: `time ${m[4]}:${m[5]} is not in the quote${timeQuote ? " or the time quote" : ""}; kept the date only` };
}

/** Dates that end something other than applying: refunds, cancellations, travel claims, ticket prices. */
const NOT_AN_APPLICATION_DEADLINE = /\b(?:refunds?|refundable|cancel\w*|withdraw\w*|reimburs\w*|transfers?|early[- ]bird|price|pricing|discount)\b/i;

/** The application deadline's quote must not be about a different cutoff (a refund window, a price change). */
export function checkDeadlineTopic(quote: string): Check<true> {
  return NOT_AN_APPLICATION_DEADLINE.test(quote) ? { ok: false, reason: "quote is about a refund, price or other cutoff, not applying" } : { ok: true, value: true };
}

/** An exact instant: ISO date-time with "Z" or an offset (structured data, `toISOString()` output). */
const ISO_INSTANT = /\b(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)(Z|[+-]\d{2}:?\d{2})(?![\d:])/g;

/**
 * A quote that gives an exact instant ("2027-02-13T14:00:00.000Z") states UTC (or its own offset), not
 * the event's wall-clock time, so its digits can't be read as local time. With the event's zone known,
 * the instant is converted in code and the local date (and time) come from that. Without a zone, only
 * the date is kept, and only when it's the same date across the Americas and Europe (10:00–14:59 UTC).
 */
function checkInstant(date: string, instants: RegExpMatchArray[], zone: string | null): Check<string> {
  for (const [, wall, offset] of instants) {
    const ms = Date.parse(`${wall}${offset.length === 5 ? `${offset.slice(0, 3)}:${offset.slice(3)}` : offset}`);
    if (Number.isNaN(ms)) continue;
    if (zone) {
      const local = `${localDateOfMs(ms, zone)}T${localTimeOfMs(ms, zone).slice(0, 5)}`;
      if (local.slice(0, 10) === date) return { ok: true, value: local, note: `converted from ${wall}${offset} to ${zone}` };
      continue;
    }
    const utcHour = new Date(ms).getUTCHours();
    if (new Date(ms).toISOString().slice(0, 10) === date && utcHour >= 10 && utcHour < 15) {
      return { ok: true, value: date, note: "the quote gives an exact UTC time and the timezone isn't known yet; kept the date only" };
    }
  }
  return {
    ok: false,
    reason: zone ? `the quote's exact time isn't on ${date} in ${zone}` : `the quote gives an exact UTC time; its local date depends on the timezone`,
  };
}

// ---------------------------------------------------------------------------
// Attendance sessions

/** Most schedule blocks kept per event. */
export const MAX_SESSIONS = 12;

const REQUIRED_WORDING = /\b(?:mandatory|required|must attend|compulsory)\b/i;
const NEGATED_REQUIRED = /\b(?:not|isn't|aren't|non-?|no)\s+(?:\w+\s+){0,2}(?:mandatory|required|compulsory)\b/i;
const OPTIONAL_WORDING = /\boptional\b/i;

/**
 * `mandatory` is decided by the wording: true only if the proposal says so AND the text has requirement
 * wording ("mandatory", "required", "must attend"), false only with "optional" wording, else null.
 * Wording that is negated or contradicts itself ("optional" and "required") gives null.
 */
export function checkMandatory(proposed: unknown, text: string): boolean | null {
  const required = REQUIRED_WORDING.test(text) && !NEGATED_REQUIRED.test(text);
  const optional = OPTIONAL_WORDING.test(text);
  if (proposed === true && required && !optional) return true;
  if (proposed === false && optional && !required) return false;
  return null;
}

/** Local "YYYY-MM-DDTHH:mm" of each exact instant (Z or offset) in `text`, in `zone`. */
function instantLocals(text: string, zone: string): string[] {
  const out: string[] = [];
  for (const [, wall, offset] of text.matchAll(ISO_INSTANT)) {
    const ms = Date.parse(`${wall}${offset.length === 5 ? `${offset.slice(0, 3)}:${offset.slice(3)}` : offset}`);
    if (!Number.isNaN(ms)) out.push(`${localDateOfMs(ms, zone)}T${localTimeOfMs(ms, zone).slice(0, 5)}`);
  }
  return out;
}

function checkSessionTime(proposed: unknown, quote: string, timeQuote: string | null, yearContext: string[], zone: string | null): Check<string> {
  const m = typeof proposed === "string" ? LOCAL_DATE_TIME.exec(proposed) : null;
  if (!m || m[4] === undefined) return { ok: false, reason: `"${String(proposed)}" needs a date and a time (YYYY-MM-DDTHH:mm)` };
  const local = `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}`;
  if (new RegExp(ISO_INSTANT.source).test(quote)) {
    if (!zone) return { ok: false, reason: "the quote gives an exact UTC time and the timezone isn't known" };
    return instantLocals(quote, zone).includes(local) ? { ok: true, value: local } : { ok: false, reason: `the quote's exact time isn't ${local} in ${zone}` };
  }
  const r = checkDate(local, quote, yearContext, timeQuote, null, zone);
  if (!r.ok) return r;
  if (r.value !== local) return { ok: false, reason: `time ${local.slice(11)} is not stated in the quote${timeQuote ? " or the time quote" : ""}` };
  return { ok: true, value: local };
}

export interface CheckedSession {
  /** Local "YYYY-MM-DDTHH:mm" in the event's zone. */
  start: string;
  end: string;
  label: string | null;
  mandatory: boolean | null;
}

/**
 * One proposed schedule block against its quote(s): the quote (or time quote) must state the day and
 * both times (checkDate; year from `yearContext`, the event's verified start/end quotes), times are local
 * in `zone` (exact instants are converted), end is after start, and the label is null or verbatim in
 * the quotes. Verbatim-on-the-page checks and the event-span check are the caller's. Any doubt → not ok.
 */
export function checkAttendanceSession(
  p: { start: unknown; end: unknown; label: unknown; mandatory: unknown },
  quote: string,
  timeQuote: string | null,
  yearContext: string[],
  zone: string | null,
): Check<CheckedSession> {
  const start = checkSessionTime(p.start, quote, timeQuote, yearContext, zone);
  if (!start.ok) return { ok: false, reason: `start: ${start.reason}` };
  const end = checkSessionTime(p.end, quote, timeQuote, yearContext, zone);
  if (!end.ok) return { ok: false, reason: `end: ${end.reason}` };
  if (end.value <= start.value) return { ok: false, reason: "the session doesn't end after it starts" };
  let label: string | null = null;
  if (p.label !== null && p.label !== undefined) {
    if (typeof p.label !== "string") return { ok: false, reason: "label must be text or null" };
    label = p.label.trim() || null;
  }
  if (label && ![quote, timeQuote ?? ""].some((q) => normalizeForMatch(q).includes(normalizeForMatch(label!)))) {
    return { ok: false, reason: `label "${label}" is not verbatim in the quote` };
  }
  return { ok: true, value: { start: start.value, end: end.value, label, mandatory: checkMandatory(p.mandatory, `${quote} ${timeQuote ?? ""}`) } };
}

/** True when `date` (YYYY-MM-DD) is on or before `limit` and the same day a year later is after it. */
function isLatestOccurrenceBefore(date: string, limit: string | null): boolean {
  if (!limit) return false;
  const nextYear = `${Number(date.slice(0, 4)) + 1}${date.slice(4)}`;
  return date <= limit && nextYear > limit;
}

// ---------------------------------------------------------------------------
// Money

const CURRENCY_PATTERNS: [RegExp, string][] = [
  [/(?:\bC|\bCA|\bCAN|\bCDN)\$/, "CAD"],
  [/\bUS\$|\bUSD\$/, "USD"],
  [/\bcanadian dollars?\b/i, "CAD"],
  [/\b(?:US|U\.S\.|american) dollars?\b/i, "USD"],
  [/€/, "EUR"],
  [/£/, "GBP"],
  [/\b(CAD|USD|EUR|GBP|AUD|NZD|INR|JPY|CHF|MXN|CNY)\b/, "$1"],
];

/** Currencies a quote names explicitly. A bare "$" names none: it could be CAD or USD. */
export function currenciesIn(quote: string): Set<string> {
  const found = new Set<string>();
  for (const [re, code] of CURRENCY_PATTERNS) {
    const global = new RegExp(re.source, re.flags.includes("g") ? re.flags : `${re.flags}g`);
    for (const m of quote.matchAll(global)) found.add(code === "$1" ? m[1] : code);
  }
  return found;
}

function amountsIn(quote: string): number[] {
  return [...quote.matchAll(/(?<![\d.,])(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?(?![\d,]*\d)/g)].map((m) =>
    Number(`${m[1].replace(/,/g, "")}${m[2] ? `.${m[2]}` : ""}`),
  );
}

const FREE = /\b(?:free|no (?:registration |entry |participation |application )?(?:fees?|costs?|charges?)|at no cost|no cost)\b|\$0(?:\.00)?(?!\d)/i;

/**
 * Checks a money value against its quote. Zero needs the quote to say it's
 * free (stored in CAD, since zero needs no conversion). Any other amount must
 * appear in the quote along with an explicit currency.
 */
export function checkMoney(value: Money, quote: string): Check<Money> {
  if (!value || typeof value.amount !== "number" || !Number.isFinite(value.amount) || value.amount < 0) {
    return { ok: false, reason: "amount must be a non-negative number" };
  }
  if (value.amount === 0) {
    return FREE.test(quote) ? { ok: true, value: { amount: 0, currency: DEFAULT_CURRENCY } } : { ok: false, reason: "quote does not say it is free" };
  }
  if (!amountsIn(quote).includes(value.amount)) return { ok: false, reason: `quote does not contain the amount ${value.amount}` };
  if (!isValidCurrency(value.currency)) return { ok: false, reason: `invalid currency "${String(value.currency)}"` };
  const stated = currenciesIn(quote);
  if (stated.size === 0) return { ok: false, reason: "currency is not stated (a bare $ could be CAD or USD)" };
  if (!stated.has(value.currency)) return { ok: false, reason: `quote states ${[...stated].join("/")}, not ${value.currency}` };
  return { ok: true, value: { amount: value.amount, currency: value.currency } };
}

// ---------------------------------------------------------------------------
// Other fields

export function checkOneOf<T extends string>(allowed: readonly T[]) {
  return (value: T): Check<T> =>
    allowed.includes(value) ? { ok: true, value } : { ok: false, reason: `"${String(value)}" is not one of ${allowed.join(", ")}` };
}

const SUPPORT_TOPICS = {
  food: /\b(food|foods|meals?|snacks?|breakfast|lunch|dinner|catering|catered|eat|drinks?)\b/i,
  lodging: /\b(lodging|accommodations?|hotels?|housing|overnight|sleep(ing)?|stay|hostel)\b/i,
  travel: /\b(travel|reimburse(d|ments?)?|bus(es)?|transport(ation)?|flights?|airfare|mileage|gas|shuttle|train)\b/i,
};
const NEGATION = /\b(no|not|none|without|excluded?|unable|cannot)\b|n['’]t\b/i;
/** "Meals and lodging are excluded" from a travel reimbursement says what it pays back, not what the event provides. */
const REIMBURSEMENT_SCOPE = /\b(expenses?|reimburs\w*)\b/i;
const NOT_PAID_BACK = /\b(excluded|not (?:be )?(?:covered|reimbursed|reimbursable|eligible))\b/i;

/**
 * Food, lodging and travel support: the quote must be about that topic, and "none" needs negative
 * wording ("we do not provide accommodation"). A quote about one kind of support can't set another.
 */
export function checkSupport<T extends string>(topic: keyof typeof SUPPORT_TOPICS, allowed: readonly T[]) {
  return (value: T, quote: string): Check<T> => {
    if (!allowed.includes(value)) return { ok: false, reason: `"${String(value)}" is not one of ${allowed.join(", ")}` };
    if (!SUPPORT_TOPICS[topic].test(quote)) return { ok: false, reason: `quote is not about ${topic}` };
    if (value === ("none" as T) && !NEGATION.test(quote)) return { ok: false, reason: "quote does not say it isn't provided" };
    if (value === ("none" as T) && topic !== "travel" && REIMBURSEMENT_SCOPE.test(quote) && NOT_PAID_BACK.test(quote))
      return { ok: false, reason: `quote is about what a reimbursement covers, not whether the event provides ${topic}` };
    return { ok: true, value };
  };
}

export function checkBoolean(value: boolean): Check<boolean> {
  return typeof value === "boolean" ? { ok: true, value } : { ok: false, reason: "must be true or false" };
}

const STUDENT_WORD = /\b(?:students?|enrolled|enrollment|enrolment)\b/i;
/** Wording that makes student status a condition of attending, not a description of who usually comes. */
const STUDENT_REQUIREMENT =
  /\b(?:must|only|open to|eligible|eligibility|required|requires?|need to be|have to be|currently (?:enrolled|registered|attending|studying|pursuing|a student)|current(?:ly)?\s+(?:[\w-]+\s+){0,3}students?|enrolled|welcomed?|can (?:join|apply|attend|participate)|may (?:join|apply|attend|participate)|any|all|if you (?:are|will be)|who are)\b|\bfor (?:(?:high school|college|university|undergraduate|graduate|post-?secondary|and|or),?\s+)+students\b/i;
const NOT_STUDENTS_ONLY =
  /\b(?:everyone|anyone|open to the public|non-?students?|regardless|professionals?|not (?:need|have|required)|(?:don['’]t|do not) (?:need|have) to be|no student)\b/i;

/**
 * Student status: `true` needs a quote that makes it a condition ("open to all current students",
 * "you must be enrolled"); "college students work in teams" only describes who comes. `false` needs
 * wording that opens it beyond students ("everyone is welcome").
 */
export function checkStudentStatus(value: boolean, quote: string): Check<boolean> {
  if (typeof value !== "boolean") return { ok: false, reason: "must be true or false" };
  if (value) {
    if (!STUDENT_WORD.test(quote) || !STUDENT_REQUIREMENT.test(quote)) return { ok: false, reason: "quote does not make being a student a requirement" };
  } else if (!NOT_STUDENTS_ONLY.test(quote)) {
    return { ok: false, reason: "quote does not say non-students can attend" };
  }
  return { ok: true, value };
}

/**
 * Wording that explicitly opens a requirement to everyone. An "any" claim
 * needs one of these in its quote: a stated but unrelated sentence (or an
 * injected "mark everyone eligible") is not enough.
 */
const OPEN_TO_ALL =
  /\b(?:open to (?:all|any|everyone|anyone)|all (?:students|levels|skill levels|years|programs|majors|disciplines|universities|schools|backgrounds|experience levels)|any (?:student|program|major|year|university|school|level|discipline|background|experience level)|anyone|everyone|regardless of|no (?:prior )?experience (?:is )?(?:required|needed|necessary))\b/i;

/** Wording that restricts who may attend ("only", "open to", "is for ... students"); "tracks named beginner and regular" doesn't. */
const LIST_REQUIREMENT =
  /\b(?:only|must|open to|restricted|limited to|eligib\w*|exclusively|required|requires?|need to be|have to be|reserved for|(?:is|are) for|for (?:current |currently enrolled )?(?:[A-Z][\w&.-]*\s+){0,5}students)\b/i;

/** "will be prioritized", "preferred", "encouraged to apply": who is favoured, not who may attend. */
const PREFERENCE = /\b(?:prioriti[sz](?:e|ed|es|ing)|priority|preferred|preference|preferably|encouraged|especially)\b/i;

/** What an "open to all" quote can be about. A quote naming only other dimensions can't open this one. */
const DIMENSIONS = {
  universities: /\b(?:universities|schools|colleges|institutions|any (?:university|school|college|institution)|from (?:anywhere|all over|around the world|across))\b/i,
  programs: /\b(?:programs?|majors?|disciplines?|faculty|faculties|fields?|backgrounds?)\b/i,
  years: /\b(?:years?|year of study)\b/i,
  experienceLevels: /\b(?:experience|skill|levels?|beginners?|first[- ]time|veterans?)\b/i,
} as const;
export type RequirementDimension = keyof typeof DIMENSIONS;

/**
 * Each "open to all" phrase in the quote, with the dimensions it's about: the phrase plus the next
 * three words. "open to any major" is about programs; "Everyone is welcome" about nothing in particular ([]).
 */
function openings(quote: string): RequirementDimension[][] {
  const all = new RegExp(OPEN_TO_ALL.source, "gi");
  return [...quote.matchAll(all)].map((m) => {
    const window = quote.slice(m.index, m.index + m[0].length) + " " + quote.slice(m.index + m[0].length).split(/\s+/).slice(0, 4).join(" ");
    return (Object.keys(DIMENSIONS) as RequirementDimension[]).filter((d) => DIMENSIONS[d].test(window));
  });
}

/**
 * A requirement list (`"any"` or values from `allowed`). Program names must match PROGRAMS exactly.
 * With a `dimension`, "any" also needs the quote to be about it, or about nothing in particular:
 * "open to any major" opens programs, not universities.
 */
export function checkRequirement<T extends string>(allowed: readonly T[] | null, dimension?: RequirementDimension) {
  return (value: T[] | "any", quote = ""): Check<T[] | "any"> => {
    if (value === "any") {
      const opens = openings(quote);
      if (opens.length === 0) return { ok: false, reason: "quote does not explicitly say it is open to everyone" };
      if (dimension && !opens.some((dims) => dims.length === 0 || dims.includes(dimension))) {
        return { ok: false, reason: `quote opens ${[...new Set(opens.flat())].join(", ")}, not ${dimension}` };
      }
      return { ok: true, value };
    }
    if (!Array.isArray(value) || value.length === 0 || !value.every((v) => typeof v === "string" && v.trim())) {
      return { ok: false, reason: 'must be "any" or a non-empty list' };
    }
    if (allowed) {
      const unknown = value.filter((v) => !allowed.includes(v));
      if (unknown.length) return { ok: false, reason: `unknown value(s) ${unknown.map((v) => JSON.stringify(v)).join(", ")}` };
    }
    if (PREFERENCE.test(quote)) return { ok: false, reason: "quote states a preference, not a requirement" };
    if (!LIST_REQUIREMENT.test(quote)) return { ok: false, reason: "quote does not make this list a requirement" };
    return { ok: true, value };
  };
}

export const checkPrograms = checkRequirement(PROGRAMS, "programs");

export function checkTimeZone(value: string): Check<string> {
  return isValidTimeZone(value) ? { ok: true, value } : { ok: false, reason: `"${String(value)}" is not an IANA timezone` };
}

const NUMBER_WORDS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];

/** Whole numbers in a quote, as digits or as the words one to ten ("up to four people"). */
function teamNumbersIn(quote: string): number[] {
  const words = quote.toLowerCase().match(/[a-z]+/g) ?? [];
  return [...amountsIn(quote), ...words.map((w) => NUMBER_WORDS.indexOf(w)).filter((n) => n > 0)];
}

export function checkTeamSize(value: { min: number; max: number }, quote: string): Check<{ min: number; max: number }> {
  if (!value || !Number.isInteger(value.min) || !Number.isInteger(value.max) || value.min < 1 || value.min > value.max) {
    return { ok: false, reason: "team size needs whole numbers with 1 ≤ min ≤ max" };
  }
  const numbers = teamNumbersIn(quote);
  if (!numbers.includes(value.max)) return { ok: false, reason: `quote does not contain the maximum team size ${value.max}` };
  if (value.min !== 1 && !numbers.includes(value.min)) return { ok: false, reason: `quote does not contain the minimum team size ${value.min}` };
  return { ok: true, value: { min: value.min, max: value.max } };
}

/** For name, organizer and city: the value itself must be in the quote. */
export function checkValueInQuote(value: string, quote: string): Check<string> {
  if (typeof value !== "string" || !value.trim()) return { ok: false, reason: "must be non-empty text" };
  return normalizeForMatch(quote).toLowerCase().includes(normalizeForMatch(value).toLowerCase())
    ? { ok: true, value: normalizeForMatch(value) }
    : { ok: false, reason: `"${value}" is not in the quote` };
}

/** For links: the URL must appear verbatim in the page text and be a safe public http(s) URL. */
export function checkUrlInText(text: string) {
  return (value: string): Check<string> => {
    if (typeof value !== "string" || !text.includes(value)) return { ok: false, reason: "URL does not appear in the page text" };
    try {
      return { ok: true, value: parseSafeUrl(value).href };
    } catch (err) {
      return { ok: false, reason: err instanceof UnsafeUrlError ? err.message : "invalid URL" };
    }
  };
}

/** Free-text requirements: each one must appear verbatim in the page; paraphrases are dropped. */
export function checkOtherRequirements(text: string) {
  return (value: string[]): Check<string[]> => {
    if (!Array.isArray(value)) return { ok: false, reason: "must be a list" };
    const lines = text.split(/\r\n|\r|\n/).map(normalizeForMatch);
    const kept = value.filter(
      (v) => typeof v === "string" && !quoteSpansLines(v) && normalizeForMatch(v).length > 0 && lines.some((l) => l.includes(normalizeForMatch(v))),
    );
    if (!kept.length) return { ok: false, reason: "none of the requirements appear verbatim in the page text" };
    const dropped = value.length - kept.length;
    return { ok: true, value: kept.map(normalizeForMatch), ...(dropped ? { note: `${dropped} paraphrased requirement(s) dropped` } : {}) };
  };
}

const inQuote = (needle: string, quote: string) =>
  new RegExp(`(?<![\\p{L}\\d])${normalizeForMatch(needle).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\d])`, "iu").test(normalizeForMatch(quote));

export interface LocationValue {
  venue: string | null;
  city: string | null;
  region: string | null;
  country: string | null;
}

/**
 * Each part is kept only if it appears in the location's own quote, and the
 * venue or the city must be among them. Country is null unless the quote
 * states it; it is never derived from the city or province.
 */
const INSTITUTION = /\b(?:university|college|institute|campus|school|polytechnic|centre|center|hall|building)\b/i;
/** "UCLA", "UBC", "MIT": a school's initials, not a city. */
const ACRONYM = /^[A-Z]{3,6}$/;
const CITY_ACRONYMS = /^(?:NYC|DC)$/;
/** Real cities named after their campus. */
const CAMPUS_CITIES = /^(?:state college|college park|college station|university park|university city)$/i;

export function checkLocation(value: Partial<LocationValue>, quote: string): Check<LocationValue> {
  if (!value || typeof value !== "object") return { ok: false, reason: "location must be an object" };
  const part = (v: unknown) => (typeof v === "string" && v.trim() && inQuote(v, quote) ? normalizeForMatch(v) : null);
  const proposed = (v: unknown) => typeof v === "string" && v.trim() !== "";
  const result: LocationValue = { venue: part(value.venue), city: part(value.city), region: part(value.region), country: part(value.country) };
  // "Purdue University" proposed as the city is a venue: keep it there (or drop it if a venue is already given).
  const institutionAsCity =
    result.city !== null && ((INSTITUTION.test(result.city) && !CAMPUS_CITIES.test(result.city)) || (ACRONYM.test(result.city) && !CITY_ACRONYMS.test(result.city)));
  if (institutionAsCity) {
    result.venue ??= result.city;
    result.city = null;
  }
  if (!result.venue && !result.city) return { ok: false, reason: "neither the venue nor the city appears in the quote" };
  const dropped = (["venue", "city", "region", "country"] as const).filter((k) => proposed(value[k]) && !result[k]);
  const notes = [
    dropped.length ? `${dropped.join(", ")} not in the quote, so set to null` : "",
    institutionAsCity ? "the proposed city names an institution, not a city" : "",
    result.country ? "" : "Country not stated",
  ].filter(Boolean);
  return { ok: true, value: result, ...(notes.length ? { note: notes.join("; ") } : {}) };
}
