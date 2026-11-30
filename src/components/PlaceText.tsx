import { LOCATION_ESTIMATED_LABEL, formatPlace, locationUnknown } from "@/lib/format";
import type { Opportunity } from "@/lib/types";

/**
 * The event's place. When the source doesn't state one, it says so (or shows
 * the model's estimate, labelled), with a link to check the official page.
 */
export function PlaceText({ opportunity: o }: { opportunity: Opportunity }) {
  const estimated = !!o.locationEstimate;
  if (!estimated && !locationUnknown(o)) return <>{formatPlace(o)}</>;
  return (
    <>
      {formatPlace(o)}
      {estimated && <span className="place-estimated"> ({LOCATION_ESTIMATED_LABEL})</span>}{" "}
      <a href={o.officialUrl} className="check-website" target="_blank" rel="noopener noreferrer">
        Check website<span aria-hidden="true"> →</span>
        <span className="visually-hidden"> (opens the official page in a new tab)</span>
      </a>
    </>
  );
}
