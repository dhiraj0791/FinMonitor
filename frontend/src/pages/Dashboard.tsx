import { BudgetAlerts, StatusBadge } from "../components/budget";
import { SavingsChart, SpendingTrendChart } from "../components/charts";
import { Card, EmptyState, ErrorState, LoadingState } from "../components/ui";
import { useApi } from "../hooks/useApi";
import { api } from "../services/api";
import { TOTAL_CATEGORY, type Change } from "../types";
import { formatMoney, formatSigned, monthLabel } from "../utils/format";

function ChangeText({ c, label }: { c: Change; label: string }) {
  if (!c.previous && !c.current) return null;
  return (
    <p className="text-xs text-slate-500">
      {formatSigned(c.change)}{c.change_pct !== null && ` (${c.change_pct > 0 ? "+" : ""}${c.change_pct.toFixed(1)}%)`} {label}
    </p>
  );
}

function Stat({ label, value, children }: { label: string; value: string; children?: React.ReactNode }) {
  return (
    <Card>
      <p className="text-xs text-slate-500">{label}</p>
      <p className="mt-1 text-lg font-semibold tabular-nums">{value}</p>
      {children}
    </Card>
  );
}

export function Dashboard() {
  const { data, error, loading, reload } = useApi(() =>
    Promise.all([api.analytics.overview(), api.analytics.trends(6), api.budgets.status(),
      api.predictions.list({ category: TOTAL_CATEGORY }), api.analytics.anomalies()]),
  );
  if (loading) return <LoadingState />;
  if (error || !data) return <ErrorState message={error ?? "Failed to load"} onRetry={reload} />;
  const [o, trend, budgetStatus, predictions, anomalies] = data;
  const t = budgetStatus.totals;
  const latestTotal = predictions.find((p) => p.category === TOTAL_CATEGORY); // newest first
  const period = monthLabel(o.year, o.month) + (o.period_status === "in_progress" ? " (so far)" : "");
  const flagged = anomalies.categories.filter((c) => c.status === "unusually_high");

  return (
    <div className="space-y-8">
      <h1 className="text-2xl font-semibold">Dashboard</h1>

      <section aria-labelledby="overview-h" className="space-y-3">
        <h2 id="overview-h" className="text-sm font-semibold uppercase text-slate-500">Financial overview · {period}</h2>
        <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
          <Stat label="Income" value={formatMoney(o.income)} />
          <Stat label="Expenses" value={formatMoney(o.expenses)}>
            <ChangeText c={o.expenses_vs_previous_month} label="vs last month" />
          </Stat>
          <Stat label="Savings" value={formatMoney(o.savings)} />
          <Stat label="Savings rate" value={o.savings_rate_pct === null ? "—" : `${o.savings_rate_pct.toFixed(1)}%`}>
            {o.savings_rate_pct === null && <p className="text-xs text-slate-500">No income recorded this month</p>}
          </Stat>
        </div>
        {o.top_categories.length > 0 && (
          <p className="text-sm text-slate-950">
            Top spending: {o.top_categories.map((c) => `${c.category} ${formatMoney(c.amount)} (${c.share_pct.toFixed(0)}%)`).join(" · ")}
          </p>
        )}
      </section>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Spending trends (last 6 months)">
          <SpendingTrendChart data={trend} />
          <p className="mt-2 text-xs text-slate-500">
            Monthly average {o.monthly_average_expenses === null ? "—" : formatMoney(o.monthly_average_expenses)}
            {" "}(all months with transactions)
          </p>
        </Card>
        <Card title="Savings">
          <dl className="mb-2 grid grid-cols-2 gap-x-4 gap-y-1 text-sm tabular-nums">
            <dt className="text-slate-500">This month</dt><dd className="text-right">{formatMoney(o.savings_summary.current)}</dd>
            <dt className="text-slate-500">Last month</dt><dd className="text-right">{formatMoney(o.savings_summary.previous)}</dd>
            <dt className="text-slate-500">Monthly average</dt>
            <dd className="text-right">{o.savings_summary.average === null ? "—" : formatMoney(o.savings_summary.average)}</dd>
            <dt className="text-slate-500">Total savings</dt><dd className="text-right">{formatMoney(o.savings_summary.total)}</dd>
          </dl>
          <SavingsChart data={trend} />
        </Card>

        <Card title={`Budget monitoring · ${monthLabel(budgetStatus.year, budgetStatus.month)} (budgeted categories)`}>
          {t ? (
            <div className="space-y-3 text-sm">
              <dl className="grid grid-cols-2 gap-x-4 gap-y-1 tabular-nums">
                <dt className="text-slate-500">Budget</dt><dd className="text-right">{formatMoney(t.budget)}</dd>
                <dt className="text-slate-500">Spent so far (actual)</dt><dd className="text-right">{formatMoney(t.spent)}</dd>
                <dt className="text-slate-500">Remaining</dt><dd className="text-right">{formatMoney(t.remaining)}</dd>
                <dt className="text-slate-500">Used</dt><dd className="text-right">{t.utilization_percentage.toFixed(0)}% <StatusBadge status={t.status} /></dd>
                <dt className="text-slate-500">Predicted month-end</dt>
                <dd className="text-right">{t.predicted === null ? "No prediction for all budgeted categories" : formatMoney(t.predicted)}</dd>
              </dl>
              <div className="h-2 overflow-hidden rounded bg-slate-200" role="img" aria-label={`${t.utilization_percentage.toFixed(0)}% of budget used`}>
                <div className="h-full bg-emerald-500" style={{ width: `${Math.min(100, t.utilization_percentage)}%` }} />
              </div>
              {t.forecast_status === "forecast_above_budget" && (
                <p className="text-emerald-700">Predicted above current budget by {formatMoney(t.forecast_variance ?? 0)}. This is an estimate, not a certainty.</p>
              )}
            </div>
          ) : (
            <EmptyState message="No budgets set for this month." />
          )}
        </Card>
        <Card title="Budget alerts"><BudgetAlerts categories={budgetStatus.categories} /></Card>

        <Card title="Prediction">
          {latestTotal ? (
            <div>
              <p className="text-xs text-slate-500">Predicted total for {monthLabel(latestTotal.prediction_year, latestTotal.prediction_month)}</p>
              <p className="mt-1 text-2xl font-semibold tabular-nums">{formatMoney(latestTotal.predicted_amount)}</p>
              <p className="mt-1 text-xs text-slate-500">Predicted by Budget Predictor {latestTotal.model_version} · breakdown on the Predictions page</p>
            </div>
          ) : (
            <EmptyState message="No prediction available yet." />
          )}
        </Card>
        <Card title="Unusual spending">
          <p className="text-sm">{anomalies.summary}</p>
          {flagged.length > 0 && (
            <ul className="mt-2 space-y-1 text-sm" aria-label="Unusual spending categories">
              {flagged.map((c) => (
                <li key={c.category} className="flex justify-between gap-2">
                  <span>{c.category}</span>
                  <span className="tabular-nums text-slate-950">{formatMoney(c.current)} vs usual {formatMoney(c.typical_mean ?? 0)} ± {formatMoney(c.typical_std ?? 0)}</span>
                </li>
              ))}
            </ul>
          )}
          <p className="mt-2 text-xs text-slate-500">Compared with your own recent months only. Not fraud detection. Details on the Analytics page.</p>
        </Card>
      </div>
    </div>
  );
}
