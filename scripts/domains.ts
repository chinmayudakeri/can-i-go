/**
 * npm run allow -- <domain> [--note "…"]   → add to the allowlist (you've read its terms)
 * npm run block -- <domain> --note "…"     → add to your blocklist; its auto listings are removed on the next discover run
 *
 * Both write data/real/config.json and mark the domain in data/real/domains-used.json.
 */
import { parseArgs } from "node:util";
import { allowDomain, blockDomain } from "@/ingest/discover";
import { createStore } from "@/ingest/store";
import { waterlooDate } from "@/ingest/time";

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  const { values, positionals } = parseArgs({ args: rest, allowPositionals: true, options: { note: { type: "string", default: "" } } });
  if ((command !== "allow" && command !== "block") || positionals.length !== 1) {
    console.error('Usage: npm run allow -- <domain> [--note "…"]   |   npm run block -- <domain> --note "…"');
    process.exit(1);
  }
  const store = createStore();
  const [config, log] = await Promise.all([store.readConfig(), store.readDomainsUsed()]);
  const today = waterlooDate(new Date().toISOString());
  const result = command === "allow" ? allowDomain(config, log, positionals[0], values.note, today) : blockDomain(config, log, positionals[0], values.note, today);
  await store.writeConfig(result.config);
  await store.writeDomainsUsed(result.log);
  if (command === "allow") {
    console.log(`✓ ${result.domain} is on the allowlist. Discovery may fetch it in either mode.`);
  } else {
    console.log(`✓ ${result.domain} is blocked: nothing on it will be fetched again.`);
    console.log("  Its auto-published listings are removed on the next `npm run discover`.");
  }
}

main().catch((err: Error) => {
  console.error(`✗ ${err.message}`);
  process.exit(1);
});
