/**
 * Re-runs today's evidence checks over the quotes stored with reviewed listings (no fetching, no AI).
 *
 *   npm run audit
 *
 * Exits non-zero if a stored value no longer passes, for example after a rule got stricter.
 */
import { auditListings } from "@/ingest/audit";
import { createStore } from "@/ingest/store";

const store = createStore();
const listings = await store.readListings();
const findings = auditListings(listings);
for (const f of findings) console.log(`✗ ${f.listingId} ${f.field}: ${f.reason}`);
console.log(findings.length ? `${findings.length} value(s) no longer pass. Set them to null (unknown) or re-read the page with --for.` : `All ${listings.length} reviewed listings pass today's evidence checks.`);
process.exit(findings.length ? 1 : 0);
