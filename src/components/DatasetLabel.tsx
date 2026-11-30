import { sourceHost, trustOf } from "@/lib/format";
import type { Opportunity } from "@/lib/types";

/**
 * Trust label: "DEMO" for fictional events; source site and last-verified
 * date for reviewed listings; "Auto-added · not reviewed" plus the source and
 * last-checked date for auto-published ones.
 */
export function DatasetLabel({ opportunity: o }: { opportunity: Opportunity }) {
  const trust = trustOf(o);
  const checked = new Date(`${o.lastVerified}T12:00:00Z`).toLocaleDateString("en-CA", { month: "short", day: "numeric", timeZone: "UTC" });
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
          {sourceHost(o.sourceUrl)} · checked {checked}
        </span>
      </>
    );
  }
  return (
    <span className="chip chip-source">
      {sourceHost(o.sourceUrl)} · verified {checked}
    </span>
  );
}
