import { useState } from "react";
import {
  BudgetVsActualChart, CategorySpendingChart, ForecastVsActualChart, IncomeVsExpensesChart, MonthlyExpensesChart,
  SavingsChart,
} from "../components/charts";
import { Card, ErrorState, Input, LoadingState, Select, Table } from "../components/ui";
import { useApi } from "../hooks/useApi";
import { api } from "../services/api";
import { CATEGORIES, TOTAL_CATEGORY } from "../types";
import { formatMoney, formatSigned, MONTH_OPTIONS, monthLabel } from "../utils/format";

const pct = (x: number | null) => (x === null ? "—" : `${x > 0 ? "+" : ""}${x.toFixed(1)}%`);

export function Analytics() {
  const now = new Date();
  const [period, setPeriod] = useState({ month: now.getMonth() + 1, year: now.getFullYear() });
  const [category, setCategory] = useState("");
  const [ttype, setTtype] = useState("");
  const filters = { category: category || undefined, transaction_type: ttype || undefined };

  // Grouped by what each request depends on, so a filter change refetches only what it affects
  // (Phase 8: a Category change used to refetch all 8 endpoints, a Month change likewise).
  const history = useApi(() => Promise.all([
    api.analytics.monthly(filters),
    api.analytics.categories({ ...filters, transaction_type: ttype || "expense" }),
  ]), [category, ttype]);
  const current = useApi(() => Promise.all([
    api.analytics.overview(period), api.budgets.status(period), api.analytics.anomalies(period),
  ]), [period]);
  const fixed = useApi(() => Promise.all([
    api.analytics.trends(12), api.predictions.evaluation({ category: TOTAL_CATEGORY }), api.analytics.recurring(),
  ]));
  const loading = history.loading || current.loading || fixed.loading;
  const error = history.error ?? current.error ?? fixed.error;
  const reload = () => { history.reload(); current.reload(); fixed.reload(); };
  const data = history.data && current.data && fixed.data
    ? ([history.data[0], history.data[1], current.data[0], fixed.data[0], current.data[1], fixed.data[1], fixed.data[2],
      current.data[2]] as const)
    : null;

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-semibold">Analytics</h1>
      <Card>
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <Select label="Month" value={String(period.month)} options={MONTH_OPTIONS}
            onChange={(e) => setPeriod((p) => ({ ...p, month: Number(e.target.value) }))} />
          <Input label="Year" type="number" min={2000} max={2100} value={period.year}
            onChange={(e) => setPeriod((p) => ({ ...p, year: Number(e.target.value) }))} />
          <Select label="Category" value={category} onChange={(e) => setCategory(e.target.value)}
            options={[{ value: "", label: "All" }, ...CATEGORIES.map((c) => ({ value: c, label: c }))]} />
          <Select label="Transaction type" value={ttype} onChange={(e) => setTtype(e.target.value)}
            options={[{ value: "", label: "All" }, { value: "expense", label: "Expense" }, { value: "income", label: "Income" }]} />
        </div>
        <p className="mt-2 text-xs text-slate-500">
          Month and year drive the monthly summary, budgets and unusual spending. Category and type filter the history charts.
        </p>
      </Card>

      {loading ? <LoadingState /> : error || !data ? <ErrorState message={error ?? "Failed to load"} onRetry={reload} /> : (() => {
        const [monthly, categories, o, trend, budget, evaluation, recurring, anomalies] = data;
        const forecastPoints = [...evaluation.results]
          .filter((r, i, all) => all.findIndex((x) => x.prediction_year === r.prediction_year && x.prediction_month === r.prediction_month) === i)
          .reverse()
          .map((r) => ({ label: monthLabel(r.prediction_year, r.prediction_month), predicted: r.predicted_amount,
            actual: r.status === "evaluated" ? r.actual_amount : null }));
        return (
          <>
            <Card title={`${monthLabel(o.year, o.month)}${o.period_status === "in_progress" ? " (so far)" : ""}`}>
              <dl className="grid grid-cols-2 gap-x-6 gap-y-2 text-sm tabular-nums md:grid-cols-4">
                <div><dt className="text-slate-500">Income</dt><dd className="font-semibold">{formatMoney(o.income)}</dd></div>
                <div><dt className="text-slate-500">Expenses</dt><dd className="font-semibold">{formatMoney(o.expenses)}</dd></div>
                <div><dt className="text-slate-500">Savings</dt><dd className="font-semibold">{formatMoney(o.savings)}</dd></div>
                <div><dt className="text-slate-500">Savings rate</dt><dd className="font-semibold">{o.savings_rate_pct === null ? "— (no income)" : `${o.savings_rate_pct.toFixed(1)}%`}</dd></div>
                <div><dt className="text-slate-500">Average transaction</dt><dd>{o.average_transaction_amount === null ? "—" : formatMoney(o.average_transaction_amount)}</dd></div>
                <div><dt className="text-slate-500">Average daily spending</dt><dd>{o.average_daily_spending === null ? "—" : formatMoney(o.average_daily_spending)}</dd></div>
                <div><dt className="text-slate-500">Vs last month</dt><dd>{formatSigned(o.expenses_vs_previous_month.change)} ({pct(o.expenses_vs_previous_month.change_pct)})</dd></div>
                <div><dt className="text-slate-500">Monthly average</dt><dd>{o.monthly_average_expenses === null ? "—" : formatMoney(o.monthly_average_expenses)}</dd></div>
              </dl>
            </Card>

            <div className="grid gap-4 lg:grid-cols-2">
              <Card title="Monthly spending"><MonthlyExpensesChart data={monthly} /></Card>
              <Card title={`Category distribution (${ttype || "expense"})`}><CategorySpendingChart data={categories} /></Card>
              <Card title="Income vs expenses"><IncomeVsExpensesChart data={monthly} /></Card>
              <Card title="Savings by month"><SavingsChart data={trend} /></Card>
              <Card title={`Budget vs actual vs prediction · ${monthLabel(budget.year, budget.month)}`}>
                <BudgetVsActualChart data={budget.categories.map((c) => ({ category: c.category, budget: c.budget, spent: c.spent, predicted: c.predicted }))} />
              </Card>
              <Card title="Prediction vs actual (monthly totals)"><ForecastVsActualChart data={forecastPoints} /></Card>
            </div>

            <Card title="Category change vs previous month">
              <Table
                rows={o.category_changes.map((c) => ({ ...c, id: c.category }))}
                empty="No spending in either month."
                columns={[
                  { header: "Category", render: (c) => c.category },
                  { header: "Previous", align: "right", render: (c) => formatMoney(c.previous) },
                  { header: "This month", align: "right", render: (c) => formatMoney(c.current) },
                  { header: "Change", align: "right", render: (c) => formatSigned(c.change) },
                  { header: "Change %", align: "right", render: (c) => pct(c.change_pct) },
                ]}
              />
            </Card>

            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
              <Card title="Unusual spending">
                <p className="mb-2 text-sm">{anomalies.summary}</p>
                <Table
                  rows={anomalies.categories.map((c) => ({ ...c, id: c.category }))}
                  empty="No spending this month."
                  columns={[
                    { header: "Category", render: (c) => c.category },
                    { header: "This month", align: "right", render: (c) => formatMoney(c.current) },
                    { header: "Usual (mean ± std)", align: "right", render: (c) => c.typical_mean === null ? "—" : `${formatMoney(c.typical_mean)} ± ${formatMoney(c.typical_std ?? 0)}` },
                    { header: "Status", render: (c) => ({ unusually_high: "Unusually high", within_usual_range: "Within usual range", insufficient_history: "Not enough history" })[c.status] },
                  ]}
                />
                <p className="mt-2 text-xs text-slate-500">{anomalies.method} Your own history only; not fraud detection.</p>
              </Card>
              <Card title="Potential recurring expenses">
                <Table
                  rows={recurring.map((r) => ({ ...r, id: `${r.category}-${r.description}` }))}
                  empty="No repeating monthly expenses found yet (needs 3+ similar payments about a month apart)."
                  columns={[
                    { header: "Description", render: (r) => r.description },
                    { header: "Category", render: (r) => r.category },
                    { header: "Typical", align: "right", render: (r) => formatMoney(r.typical_amount) },
                    { header: "Seen", align: "right", render: (r) => `${r.occurrences}×` },
                    { header: "Next expected", render: (r) => r.next_expected },
                  ]}
                />
                <p className="mt-2 text-xs text-slate-500">A pattern in your history, not a confirmed obligation.</p>
              </Card>
            </div>
          </>
        );
      })()}
    </div>
  );
}
