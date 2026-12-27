"use client";

import { useState } from "react";

/** Toggle with aria-pressed; reports a storage failure instead of failing silently. */
export function ShortlistButton({
  name,
  saved,
  onToggle,
  iconOnly = false,
}: {
  name: string;
  saved: boolean;
  onToggle: () => string | null;
  /** List rows: just the star (the button's accessible name still says what it does). */
  iconOnly?: boolean;
}) {
  const [error, setError] = useState<string | null>(null);
  return (
    <span className={`shortlist-toggle${iconOnly ? " shortlist-icon" : ""}`}>
      <button
        type="button"
        className={saved ? "secondary is-saved" : "secondary"}
        aria-pressed={saved}
        aria-label={saved ? `Remove ${name} from shortlist` : `Save ${name} to shortlist`}
        onClick={() => setError(onToggle())}
      >
        {iconOnly ? <span aria-hidden="true">{saved ? "★" : "☆"}</span> : saved ? "★ Shortlisted" : "☆ Shortlist"}
      </button>
      {error && (
        <span role="alert" className="error-text small">
          {error}
        </span>
      )}
    </span>
  );
}
