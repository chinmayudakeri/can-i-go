import { formatMoney, type CostSummary } from "@/lib/costs";

/** Cards and the shortlist: just the registration fee. The full cost breakdown is on the event page. */
export function FeeLine({ costs }: { costs: CostSummary }) {
  const amount = costs.lines.find((l) => l.key === "registration")?.amount;
  return (
    <p className="fee-line">
      Fee:{" "}
      {amount ? (
        <strong>{amount.amount === 0 ? "Free" : formatMoney(amount)}</strong>
      ) : (
        <span className="cost-amount unknown">Unknown</span>
      )}
    </p>
  );
}
