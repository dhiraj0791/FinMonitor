import { useState } from "react";
import type { BudgetCategoryStatus, BudgetState } from "../types";
import { formatMoney } from "../utils/format";
import { EmptyState } from "./ui";

// Two states only: over the budget, or still within it. (The server also reports warning / near-limit
// levels; they are shown as "Within budget" because nothing has been exceeded yet.)
const WITHIN = { label: "Within budget", cls: "bg-emerald-100 text-emerald-800" };
const EXCEEDED = { label: "Exceeded", cls: "bg-red-100 text-red-800" };

export function StatusBadge({ status }: { status: BudgetState }) {
  const s = status === "exceeded" ? EXCEEDED : WITHIN;
  return <span className={`inline-block rounded px-2 py-0.5 text-xs font-medium ${s.cls}`}>{s.label}</span>;
}

/** Forecast vs budget: deliberately a separate, neutral badge, not an actual-spending status. */
export function ForecastBadge({ above }: { above: boolean }) {
  return above ? (
    <span className="inline-block rounded border border-emerald-300 px-2 py-0.5 text-xs text-emerald-700">Predicted above budget</span>
  ) : null;
}

/** Budget alerts: categories over their budget, then predicted-above-budget notes. "Show all" reveals every budget. */
export function BudgetAlerts({ categories }: { categories: BudgetCategoryStatus[] }) {
  const [showAll, setShowAll] = useState(false);
  if (!categories.length) return <EmptyState message="No budgets set for this month." />;
  const alerts = categories.filter((c) => c.status === "exceeded");
  const forecastOnly = categories.filter((c) => c.status !== "exceeded" && c.forecast_status === "forecast_above_budget");
  const shown = showAll ? categories : alerts;

  return (
    <div className="space-y-3 text-sm">
      {shown.length === 0 && !forecastOnly.length && (
        <p className="text-slate-500">No budget alerts: every budgeted category is within its budget.</p>
      )}
      <ul className="space-y-2" aria-label="Budget alerts">
        {shown.map((c) => (
          <li key={c.category} className="flex flex-wrap items-center justify-between gap-2 rounded border border-slate-200 p-2">
            <span className="font-medium">{c.category}</span>
            <span className="tabular-nums text-slate-950">
              {formatMoney(c.spent)} / {formatMoney(c.budget)} · {Math.round(c.utilization_percentage)}% used
            </span>
            <span className="flex gap-1">
              <StatusBadge status={c.status} />
              <ForecastBadge above={c.forecast_status === "forecast_above_budget"} />
            </span>
          </li>
        ))}
      </ul>
      {!showAll && forecastOnly.length > 0 && (
        <div>
          <p className="mb-1 text-xs font-semibold uppercase text-slate-500">Predicted above budget</p>
          <ul className="space-y-1" aria-label="Predicted above budget">
            {forecastOnly.map((c) => (
              <li key={c.category} className="flex justify-between gap-2 text-slate-950">
                <span>{c.category}</span>
                <span className="tabular-nums">
                  predicted {formatMoney(c.predicted ?? 0)} vs budget {formatMoney(c.budget)} · spent so far {formatMoney(c.spent)}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
      <button className="text-xs text-emerald-600 underline" onClick={() => setShowAll((v) => !v)}>
        {showAll ? "Show alerts only" : `Show all ${categories.length} budgeted categories`}
      </button>
    </div>
  );
}
