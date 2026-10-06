import { useState } from "react";
import { api } from "../services/api";
import { useApi } from "../hooks/useApi";
import { TOTAL_CATEGORY, type ErrorMetrics, type ForecastComparison } from "../types";
import { formatMoney, formatSigned, monthLabel } from "../utils/format";
import { ForecastErrorChart, ForecastVsActualChart } from "./charts";
import { Card, EmptyState, ErrorState, LoadingState, Select, Table } from "./ui";

const monthKey = (r: ForecastComparison) => `${r.prediction_year}-${String(r.prediction_month).padStart(2, "0")}`;

function ActualCell({ r }: { r: ForecastComparison }) {
  if (r.status === "pending") return <span className="text-slate-500">Not available yet</span>;
  if (r.status === "no_data") return <span className="text-slate-500">No transactions logged</span>;
  return <>{formatMoney(r.actual_amount!)}</>;
}

const diff = (r: ForecastComparison) => (r.error === null ? "—" : formatSigned(r.error));
const pct = (r: ForecastComparison) => (r.percentage_error === null ? "—" : `${r.percentage_error.toFixed(1)}%`);

function Metrics({ title, m }: { title: string; m: ErrorMetrics | null }) {
  if (!m) return null;
  const bias = m.mean_error === 0 ? "no average bias" :
    `on average you spent ${formatMoney(Math.abs(m.mean_error))} ${m.mean_error > 0 ? "more" : "less"} than predicted`;
  return (
    <div className="text-sm">
      <p className="font-medium">{title} ({m.n} prediction{m.n === 1 ? "" : "s"})</p>
      <p className="tabular-nums text-slate-950">
        MAE {formatMoney(m.mae)} · RMSE {formatMoney(m.rmse)}{m.mape !== null && ` · MAPE ${m.mape.toFixed(1)}%`}
      </p>
      <p className="text-slate-500">{bias}</p>
    </div>
  );
}

/** Stored forecasts vs what the user actually spent. Unfinished months never show an actual. */
export function ForecastHistory({ refreshKey }: { refreshKey: number }) {
  const { data, error, loading, reload } = useApi(
    () => Promise.all([api.predictions.evaluation(), api.predictions.evaluationSummary()]), [refreshKey]);
  const [selected, setSelected] = useState<string | null>(null);

  if (loading) return <LoadingState />;
  if (error || !data) return <ErrorState message={error ?? "Failed to load prediction history"} onRetry={reload} />;
  const [evaluation, summary] = data;

  // Results are newest first, so the first Total row per month is that month's latest forecast run.
  const latestTotals = new Map<string, ForecastComparison>();
  for (const r of evaluation.results) if (r.category === TOTAL_CATEGORY && !latestTotals.has(monthKey(r))) latestTotals.set(monthKey(r), r);
  const months = [...latestTotals.values()].sort((a, b) => monthKey(b).localeCompare(monthKey(a)));
  if (!months.length) {
    return <Card title="Prediction History"><EmptyState message="No predictions yet. Generate one above." /></Card>;
  }

  const chronological = [...months].reverse();
  const label = (r: ForecastComparison) => monthLabel(r.prediction_year, r.prediction_month);
  const chart = chronological.map((r) => ({ label: label(r), predicted: r.predicted_amount, actual: r.status === "evaluated" ? r.actual_amount : null }));
  const errors = chronological.filter((r) => r.status === "evaluated").map((r) => ({ label: label(r), error: r.error! }));

  const current = months.find((r) => monthKey(r) === selected) ?? months[0];
  const breakdown = evaluation.results.filter((r) => r.created_at === current.created_at && r.category !== TOTAL_CATEGORY && monthKey(r) === monthKey(current));

  return (
    <Card title="Prediction History">
      <div className="space-y-6">
        <p className="text-xs text-slate-500">
          Difference = actual − predicted. Positive: you spent more than predicted; negative: you spent less.
          Months are compared only after they end.
        </p>

        <Table
          rows={months.map((r) => ({ ...r, id: r.prediction_id }))}
          empty=""
          columns={[
            { header: "Month", render: (r) => label(r) },
            { header: "Predicted", align: "right", render: (r) => formatMoney(r.predicted_amount) },
            { header: "Actual", align: "right", render: (r) => <ActualCell r={r} /> },
            { header: "Difference", align: "right", render: diff },
            { header: "Error", align: "right", render: pct },
          ]}
        />

        <div className="grid gap-4 lg:grid-cols-2">
          <div><h3 className="mb-2 text-sm font-semibold text-slate-500">Predicted vs actual monthly expenses</h3><ForecastVsActualChart data={chart} /></div>
          <div><h3 className="mb-2 text-sm font-semibold text-slate-500">Prediction error (actual − predicted)</h3><ForecastErrorChart data={errors} /></div>
        </div>

        <div>
          <div className="mb-2 flex flex-wrap items-end justify-between gap-2">
            <h3 className="text-sm font-semibold text-slate-500">By category</h3>
            <div className="w-48">
              <Select label="Month" value={monthKey(current)} onChange={(e) => setSelected(e.target.value)}
                options={months.map((r) => ({ value: monthKey(r), label: label(r) }))} />
            </div>
          </div>
          <Table
            rows={breakdown.map((r) => ({ ...r, id: r.prediction_id }))}
            empty="No category predictions for this month."
            columns={[
              { header: "Category", render: (r) => r.category },
              { header: "Predicted", align: "right", render: (r) => formatMoney(r.predicted_amount) },
              { header: "Actual", align: "right", render: (r) => <ActualCell r={r} /> },
              { header: "Difference", align: "right", render: diff },
            ]}
          />
        </div>

        {summary.forecasts_considered > 0 && (
        <div className="rounded-md border border-slate-200 bg-slate-50 p-3">
          <p className="mb-2 text-sm font-semibold">Your prediction accuracy so far</p>
          <div className="grid gap-3 md:grid-cols-2">
            <Metrics title="Monthly totals" m={summary.total_level} />
            <Metrics title="Categories" m={summary.category_level} />
          </div>
          {summary.by_category.length > 0 && (
            <table className="mt-3 text-xs" aria-label="Prediction accuracy by category">
              <thead><tr className="text-left text-slate-500"><th className="pr-4">Category</th><th className="pr-4 text-right">Predictions</th>
                <th className="pr-4 text-right">MAE</th><th className="pr-4 text-right">RMSE</th><th className="text-right">Bias</th></tr></thead>
              <tbody>
                {summary.by_category.map((g) => (
                  <tr key={g.key}><td className="pr-4">{g.key}</td><td className="pr-4 text-right">{g.n}</td>
                    <td className="pr-4 text-right">{formatMoney(g.mae)}</td><td className="pr-4 text-right">{formatMoney(g.rmse)}</td>
                    <td className="text-right">{formatSigned(g.mean_error)}</td></tr>
                ))}
              </tbody>
            </table>
          )}
          {summary.by_month.length > 0 && (
            <p className="mt-2 text-xs text-slate-950">
              Absolute error of the monthly total over time: {summary.by_month.map((g) => `${g.key}: ${formatMoney(g.mae)}`).join(" · ")}
            </p>
          )}
        </div>
        )}
      </div>
    </Card>
  );
}
