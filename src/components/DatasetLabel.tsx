import { formatDate, sourceHost, trustOf } from "@/lib/format";
import type { Opportunity } from "@/lib/types";

/**
 * Trust label: "DEMO" for fictional events; source site and last-verified
 * date for reviewed listings; "Auto-added · not reviewed" plus the source and
 * last-checked date for auto-published ones.
 */
export function DatasetLabel({ opportunity: o }: { opportunity: Opportunity }) {
  const trust = trustOf(o);
  const checked = formatDate(`${o.lastVerified}T12:00:00Z`, "UTC");
  if (trust.kind === "demo") {
    return (
      <span className="chip chip-demo" title="Fictional demo event">
        DEMO
      </span>
    );
  }
  if (trust.kind === "auto") {
    return (
      <>
        <span className="chip chip-auto" title="Added automatically. A person hasn't reviewed it yet.">
          {trust.label}
        </span>
        <span className="chip chip-source">
          Source: {sourceHost(o.sourceUrl)} · Last checked {checked}
        </span>
      </>
    );
  }
  return (
    <span className="chip chip-source">
      Source: {sourceHost(o.sourceUrl)} · Verified {checked}
    </span>
  );
}
