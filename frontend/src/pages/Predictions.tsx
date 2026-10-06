import { useState } from "react";
import { ForecastHistory } from "../components/ForecastHistory";
import { Button, Card, EmptyState, ErrorState, LoadingState, Table } from "../components/ui";
import { useApi } from "../hooks/useApi";
import { api } from "../services/api";
import { TOTAL_CATEGORY, type Prediction, type PredictionGenerateResponse } from "../types";
import { formatMoney, monthLabel } from "../utils/format";

interface Run {
  createdAt: string;
  month: number;
  year: number;
  version: string;
  categories: Prediction[];
  total: number | null;
}

/** Stored rows -> runs (rows of one generate call share created_at), newest first. */
function groupRuns(rows: Prediction[]): Run[] {
  const runs = new Map<string, Run>();
  for (const r of rows) {
    const run = runs.get(r.created_at) ?? {
      createdAt: r.created_at, month: r.prediction_month, year: r.prediction_year,
      version: r.model_version, categories: [], total: null,
    };
    if (r.category === TOTAL_CATEGORY) run.total = r.predicted_amount;
    else run.categories.push(r);
    runs.set(r.created_at, run);
  }
  return [...runs.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

function ForecastTable({ categories, total }: { categories: Prediction[]; total: number | null }) {
  const sorted = [...categories].sort((a, b) => b.predicted_amount - a.predicted_amount);
  return (
    <table className="w-full text-sm">
      <tbody>
        {sorted.map((p) => (
          <tr key={p.id} className="border-b border-slate-100">
            <td className="py-2">{p.category}</td>
            <td className="py-2 text-right tabular-nums">{formatMoney(p.predicted_amount)}</td>
          </tr>
        ))}
        {total !== null && (
          <tr className="border-t-2 border-slate-300 font-semibold">
            <td className="py-2">Predicted total</td>
            <td className="py-2 text-right tabular-nums">{formatMoney(total)}</td>
          </tr>
        )}
      </tbody>
    </table>
  );
}

export function Predictions() {
  const { data, error, loading, reload } = useApi(() => api.predictions.list());
  const [result, setResult] = useState<PredictionGenerateResponse | null>(null);
  const [genError, setGenError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);

  const generate = async () => {
    setBusy(true);
    setGenError(null);
    try {
      const res = await api.predictions.generate();
      setResult(res);
      if (res.status === "completed") { reload(); setRefreshKey((k) => k + 1); }
    } catch (e) {
      setGenError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const runs = groupRuns(data ?? []);
  const latest = runs[0];
  const fresh = result?.status === "completed" ? result : null;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold">Budget Predictions</h1>
        <Button onClick={generate} disabled={busy}>{busy ? "Generating…" : "Generate prediction"}</Button>
      </div>


      {genError && <ErrorState message={`Could not generate a prediction: ${genError}`} onRetry={generate} />}

      {result?.status === "training" && (
        <div role="status" className="rounded-md border border-slate-300 bg-slate-50 p-4 text-sm">
          <p className="font-medium">Preparing your prediction…</p>
          <p className="mt-1">{result.message}</p>
        </div>
      )}

      {result?.status === "insufficient_history" && (
        <div role="status" className="rounded-md border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900">
          <p className="font-medium">Not enough historical data to generate a reliable prediction.</p>
          <p className="mt-1">
            Add transactions for the {result.min_history_months === 1 ? "complete month" : `${result.min_history_months} consecutive complete months`} right before{" "}
            {monthLabel(result.prediction_year, result.prediction_month)}. You currently have {result.history_months}{" "}
            month{result.history_months === 1 ? "" : "s"} of history.
          </p>
        </div>
      )}

      {loading ? <LoadingState /> : error ? <ErrorState message={error} onRetry={reload} /> : (
        <>
          <Card title={latest ? `Predicted expenses for ${monthLabel(latest.year, latest.month)}` : "Next month predicted expenses"}>
            {latest ? (
              <div className="grid gap-6 md:grid-cols-[1fr_16rem]">
                <ForecastTable categories={latest.categories} total={latest.total} />
                <dl className="space-y-2 text-sm">
                  {fresh && (
                    <>
                      <div><dt className="text-slate-500">Historical data</dt><dd className="font-medium">{fresh.history_months} month{fresh.history_months === 1 ? "" : "s"}</dd></div>
                    </>
                  )}
                  <div><dt className="text-slate-500">Generated</dt><dd className="font-medium">{new Date(latest.createdAt).toLocaleString()}</dd></div>
                  <p className="pt-2 text-xs text-slate-500">
                    Predicted from your complete past months only. It is an estimate, not a budget limit.
                  </p>
                </dl>
              </div>
            ) : (
              <EmptyState message="No prediction available yet. Click “Generate prediction”." />
            )}
          </Card>

          <ForecastHistory refreshKey={refreshKey} />

          {runs.length > 1 && (
            <Card title="All prediction runs">
              <Table
                rows={runs.slice(1).map((r) => ({ ...r, id: r.createdAt }))}
                empty=""
                columns={[
                  { header: "For month", render: (r) => monthLabel(r.year, r.month) },
                  { header: "Predicted total", align: "right", render: (r) => (r.total === null ? "—" : formatMoney(r.total)) },
                  { header: "Generated", render: (r) => new Date(r.createdAt).toLocaleString() },
                ]}
              />
            </Card>
          )}
        </>
      )}
    </div>
  );
}
