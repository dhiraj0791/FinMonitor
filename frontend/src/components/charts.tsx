import { Bar, BarChart, CartesianGrid, Cell, Legend, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import type { CategoryPoint, MonthlyPoint, TrendPoint } from "../types";
import { formatMoney, monthLabel } from "../utils/format";
import { EmptyState } from "./ui";

const INCOME = "#059669";
const EXPENSE = "#dc2626";
const NEUTRAL = "#6366f1";
const money = (v: unknown) => formatMoney(Number(v));

function withLabels(points: MonthlyPoint[]) {
  return points.map((p) => ({ ...p, label: monthLabel(p.year, p.month) }));
}

export function MonthlyExpensesChart({ data }: { data: MonthlyPoint[] }) {
  if (!data.length) return <EmptyState message="No expenses recorded yet." />;
  return (
    <ResponsiveContainer width="100%" height={240}>
      <BarChart data={withLabels(data)}>
        <CartesianGrid strokeDasharray="3 3" vertical={false} />
        <XAxis dataKey="label" fontSize={12} />
        <YAxis fontSize={12} width={70} />
        <Tooltip formatter={money} />
        <Bar dataKey="expenses" name="Expenses" fill={EXPENSE} />
      </BarChart>
    </ResponsiveContainer>
  );
}

export function IncomeVsExpensesChart({ data }: { data: MonthlyPoint[] }) {
  if (!data.length) return <EmptyState message="No transactions recorded yet." />;
  return (
    <ResponsiveContainer width="100%" height={240}>
      <BarChart data={withLabels(data)}>
        <CartesianGrid strokeDasharray="3 3" vertical={false} />
        <XAxis dataKey="label" fontSize={12} />
        <YAxis fontSize={12} width={70} />
        <Tooltip formatter={money} />
        <Legend />
        <Bar dataKey="income" name="Income" fill={INCOME} />
        <Bar dataKey="expenses" name="Expenses" fill={EXPENSE} />
      </BarChart>
    </ResponsiveContainer>
  );
}

export function CategorySpendingChart({ data }: { data: CategoryPoint[] }) {
  if (!data.length) return <EmptyState message="No expenses recorded yet." />;
  return (
    <ResponsiveContainer width="100%" height={Math.max(160, data.length * 32)}>
      <BarChart data={data} layout="vertical" margin={{ left: 20 }}>
        <CartesianGrid strokeDasharray="3 3" horizontal={false} />
        <XAxis type="number" fontSize={12} />
        <YAxis type="category" dataKey="category" fontSize={12} width={100} />
        <Tooltip formatter={money} />
        <Bar dataKey="total" name="Spent" fill={NEUTRAL} />
      </BarChart>
    </ResponsiveContainer>
  );
}

export interface ForecastPoint {
  label: string;
  predicted: number;
  actual: number | null; // null = month not complete (or nothing logged): no bar, never a fake value
}

export function ForecastVsActualChart({ data }: { data: ForecastPoint[] }) {
  if (!data.length) return <EmptyState message="No predictions yet." />;
  return (
    <ResponsiveContainer width="100%" height={240}>
      <BarChart data={data}>
        <CartesianGrid strokeDasharray="3 3" vertical={false} />
        <XAxis dataKey="label" fontSize={12} />
        <YAxis fontSize={12} width={70} />
        <Tooltip formatter={(v) => (v == null ? "Not available yet" : money(v))} />
        <Legend />
        <Bar dataKey="predicted" name="Predicted" fill={NEUTRAL} />
        <Bar dataKey="actual" name="Actual" fill="#0f766e" />
      </BarChart>
    </ResponsiveContainer>
  );
}

/** Actual − predicted per completed month. Above zero: spent more than forecast. */
export function ForecastErrorChart({ data }: { data: { label: string; error: number }[] }) {
  if (!data.length) return <EmptyState message="No completed months to compare yet." />;
  return (
    <ResponsiveContainer width="100%" height={200}>
      <BarChart data={data}>
        <CartesianGrid strokeDasharray="3 3" vertical={false} />
        <XAxis dataKey="label" fontSize={12} />
        <YAxis fontSize={12} width={70} />
        <ReferenceLine y={0} stroke="#64748b" />
        <Tooltip formatter={(v) => money(v)} />
        <Bar dataKey="error" name="Actual − predicted">
          {data.map((d) => <Cell key={d.label} fill={d.error >= 0 ? "#b45309" : "#2563eb"} />)}
        </Bar>
      </BarChart>
    </ResponsiveContainer>
  );
}

// --- Phase 6 ---------------------------------------------------------------------------------

const trendLabel = (p: TrendPoint) => monthLabel(p.year, p.month) + (p.complete ? "" : " (so far)");

/** Expenses per month with the monthly average over every logged month. Unlogged months have no value. */
export function SpendingTrendChart({ data }: { data: TrendPoint[] }) {
  const rows = data.map((p) => ({ label: trendLabel(p), expenses: p.logged ? p.expenses : null,
    average: p.monthly_average_expenses }));
  if (!data.some((p) => p.logged)) return <EmptyState message="No transactions recorded yet." />;
  return (
    <ResponsiveContainer width="100%" height={240}>
      <LineChart data={rows}>
        <CartesianGrid strokeDasharray="3 3" vertical={false} />
        <XAxis dataKey="label" fontSize={11} />
        <YAxis fontSize={12} width={70} />
        <Tooltip formatter={(v) => (v == null ? "Not logged" : money(v))} />
        <Legend />
        <Line dataKey="expenses" name="Expenses" stroke={EXPENSE} connectNulls={false} />
        <Line dataKey="average" name="Monthly average" stroke={NEUTRAL} strokeDasharray="4 3" dot={false} />
      </LineChart>
    </ResponsiveContainer>
  );
}

export function SavingsChart({ data }: { data: TrendPoint[] }) {
  const rows = data.filter((p) => p.logged).map((p) => ({ label: trendLabel(p), savings: p.savings }));
  if (!rows.length) return <EmptyState message="No transactions recorded yet." />;
  return (
    <ResponsiveContainer width="100%" height={220}>
      <BarChart data={rows}>
        <CartesianGrid strokeDasharray="3 3" vertical={false} />
        <XAxis dataKey="label" fontSize={11} />
        <YAxis fontSize={12} width={70} />
        <ReferenceLine y={0} stroke="#64748b" />
        <Tooltip formatter={money} />
        <Bar dataKey="savings" name="Savings (income − expenses)">
          {rows.map((r) => <Cell key={r.label} fill={r.savings >= 0 ? INCOME : EXPENSE} />)}
        </Bar>
      </BarChart>
    </ResponsiveContainer>
  );
}

export function BudgetVsActualChart({ data }: { data: { category: string; budget: number; spent: number; predicted: number | null }[] }) {
  if (!data.length) return <EmptyState message="No budgets set for this month." />;
  return (
    <ResponsiveContainer width="100%" height={240}>
      <BarChart data={data}>
        <CartesianGrid strokeDasharray="3 3" vertical={false} />
        <XAxis dataKey="category" fontSize={11} />
        <YAxis fontSize={12} width={70} />
        <Tooltip formatter={(v) => (v == null ? "No prediction" : money(v))} />
        <Legend />
        <Bar dataKey="budget" name="Budget" fill="#94a3b8" />
        <Bar dataKey="spent" name="Actual" fill={EXPENSE} />
        <Bar dataKey="predicted" name="Prediction" fill={NEUTRAL} />
      </BarChart>
    </ResponsiveContainer>
  );
}
