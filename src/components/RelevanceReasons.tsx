import type { Relevance, ReasonTone } from "@/lib/relevance";

const ICONS: Record<ReasonTone, string> = { positive: "+", negative: "−", neutral: "·" };

/** `compact` (cards): only reasons for or against, at most two, and nothing when there are none. */
export function RelevanceReasons({ relevance, compact }: { relevance: Relevance; compact?: boolean }) {
  const { reasons, forCount, againstCount } = relevance;
  if (compact) {
    const strong = reasons.filter((r) => r.tone !== "neutral").slice(0, 2);
    if (!strong.length) return null;
    return (
      <ul className="relevance relevance-compact">
        {strong.map((r) => (
          <li key={r.text} className={`reason reason-${r.tone}`}>
            <span className="reason-icon" aria-label={r.tone}>
              {ICONS[r.tone]}
            </span>
            {r.text}
          </li>
        ))}
      </ul>
    );
  }
  return (
    <div className="relevance">
      <p className="relevance-summary">
        Why it might fit you
        {reasons.some((r) => r.kind !== "profile") && `: ${forCount} for, ${againstCount} against`}
      </p>
      <ul>
        {reasons.map((r) => (
          <li key={r.text} className={`reason reason-${r.tone}`}>
            <span className="reason-icon" aria-label={r.tone}>
              {ICONS[r.tone]}
            </span>
            {r.text}
          </li>
        ))}
      </ul>
    </div>
  );
}
