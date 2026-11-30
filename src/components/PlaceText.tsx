import { formatPlace, locationUnknown } from "@/lib/format";
import type { Opportunity } from "@/lib/types";

/** The event's place; when the source doesn't state one, a link to check the official page. */
export function PlaceText({ opportunity: o }: { opportunity: Opportunity }) {
  if (!locationUnknown(o)) return <>{formatPlace(o)}</>;
  return (
    <>
      {formatPlace(o)}{" "}
      <a href={o.officialUrl} className="check-website" target="_blank" rel="noopener noreferrer">
        Check website<span aria-hidden="true"> →</span>
        <span className="visually-hidden"> (opens the official page in a new tab)</span>
      </a>
    </>
  );
}
