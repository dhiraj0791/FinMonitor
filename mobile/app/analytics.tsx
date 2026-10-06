import { Stack } from "expo-router";
import { useState, type ReactNode } from "react";
import { RefreshControl, StyleSheet, Text, View } from "react-native";

import { EmptyState, ErrorState, LoadingView } from "@/components/feedback/StateViews";
import { ScreenContainer } from "@/components/layout/ScreenContainer";
import { Card } from "@/components/ui/Card";
import { ChipGroup } from "@/components/ui/Chips";
import { MonthStepper } from "@/components/ui/MonthStepper";
import { colors, radius, spacing, typography } from "@/constants/theme";
import { useResource } from "@/hooks/useResource";
import { analyticsApi } from "@/services/finance";
import type { AnomalySummary, TrendPoint } from "@/types/api";
import { formatMoney, formatSigned, longDate, monthLabel, signedPct, thisMonth } from "@/utils/format";

// Every number on this screen is a field of a server response. The client only orders rows and
// scales bars (length relative to the largest value shown) for display.

type Metric = "expenses" | "income" | "savings";
const short = (y: number, m: number) => new Intl.DateTimeFormat(undefined, { month: "short", year: "numeric" }).format(new Date(y, m - 1, 1));
const ANOMALY_LABEL: Record<AnomalySummary["categories"][number]["status"], string> = {
  unusually_high: "Unusually high", within_usual_range: "Within usual range", insufficient_history: "Not enough history",
};

/** A section that loads, fails and retries on its own. */
function Section({ title, subtitle, res, children, testID }: {
  title: string; subtitle?: string; testID: string;
  res: { data: unknown; error: string | null; loading: boolean; reload: () => void }; children: ReactNode;
}) {
  return (
    <Card testID={testID}>
      <Text style={styles.heading} accessibilityRole="header">{title}</Text>
      {!!subtitle && <Text style={styles.caption}>{subtitle}</Text>}
      {res.data === null && res.loading ? <LoadingView />
        : res.data === null && res.error ? <ErrorState message={res.error} onRetry={res.reload} />
        : res.data !== null && children}
    </Card>
  );
}

/** Label, value as text, and a bar scaled to `max`. Negative values are labelled, not hidden. */
function BarRow({ label, value, max, note, tone = "primary", testID }: {
  label: string; value: number; max: number; note?: string; tone?: "primary" | "muted" | "danger"; testID?: string;
}) {
  const pct = max > 0 ? Math.min(100, (Math.abs(value) / max) * 100) : 0;
  const color = tone === "danger" || value < 0 ? colors.expense : tone === "muted" ? colors.textMuted : colors.primary;
  return (
    <View style={styles.barRow} testID={testID} accessible accessibilityLabel={`${label}: ${formatMoney(value)}${note ? `, ${note}` : ""}`}>
      <View style={styles.rowTop}>
        <Text style={styles.rowLabel}>{label}</Text>
        <Text style={[styles.amount, value < 0 && { color: colors.expense }]}>{formatMoney(value)}</Text>
      </View>
      <View style={styles.track}><View style={[styles.fill, { width: `${pct}%`, backgroundColor: color }]} /></View>
      {!!note && <Text style={styles.caption}>{note}</Text>}
    </View>
  );
}

function Stat({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <View style={styles.stat}>
      <Text style={styles.caption}>{label}</Text>
      <Text style={styles.statValue}>{value}</Text>
      {!!note && <Text style={styles.caption}>{note}</Text>}
    </View>
  );
}

export default function Analytics() {
  const [period, setPeriod] = useState(thisMonth);
  const [trendMonths, setTrendMonths] = useState<"6" | "12">("6");
  const [metric, setMetric] = useState<Metric>("expenses");
  const [historyMonths, setHistoryMonths] = useState<"6" | "12">("6");
  const pkey = `${period.year}-${period.month}`;

  // Five independent requests, sent concurrently on first open; each refetches only on its own key.
  const overview = useResource(() => analyticsApi.overview(period), `analytics-overview-${pkey}`);
  const anomalies = useResource(() => analyticsApi.anomalies(period), `analytics-anomalies-${pkey}`);
  const trends = useResource(() => analyticsApi.trends(Number(trendMonths)), `analytics-trends-${trendMonths}`);
  const history = useResource(() => analyticsApi.budgetHistory(Number(historyMonths)), `analytics-budget-history-${historyMonths}`);
  const recurring = useResource(() => analyticsApi.recurring(), "analytics-recurring");
  const all = [overview, anomalies, trends, history, recurring];
  const refresh = () => all.forEach((r) => void r.reload());

  const o = overview.data;
  const cats = (o?.category_changes ?? []).filter((c) => c.current > 0 || c.previous > 0).sort((a, b) => b.current - a.current);
  const catMax = Math.max(0, ...cats.map((c) => c.current));
  const points: TrendPoint[] = [...(trends.data ?? [])].reverse(); // newest first reads best on a phone
  const trendMax = Math.max(0, ...points.map((p) => Math.abs(p[metric])));
  const flagged = [...(anomalies.data?.categories ?? [])].sort((a, b) =>
    Number(b.status === "unusually_high") - Number(a.status === "unusually_high") || b.current - a.current);
  const hist = [...(history.data ?? [])].reverse();
  const histMax = Math.max(0, ...hist.map((h) => Math.max(h.actual, h.budget)));

  return (
    <ScreenContainer edges={["bottom"]} refreshControl={
      <RefreshControl refreshing={all.some((r) => r.loading && r.data !== null)} onRefresh={refresh} colors={[colors.primary]} tintColor={colors.primary} />}>
      <Stack.Screen options={{ title: "Analytics" }} />

      <Card>
        <Text style={styles.label}>Month</Text>
        <MonthStepper value={period} onChange={setPeriod} testID="analytics-month" />
        <Text style={styles.caption}>The month sets the overview, category breakdown and unusual spending.</Text>
      </Card>

      <Section testID="overview" res={overview} title="Overview"
        subtitle={o ? `${monthLabel(o.year, o.month)}${o.period_status === "in_progress" ? " · so far" : o.period_status === "future" ? " · not started" : ""}` : undefined}>
        {o && (
          <View style={styles.stats}>
            <Stat label="Income" value={formatMoney(o.income)} />
            <Stat label="Expenses" value={formatMoney(o.expenses)}
              note={`${formatSigned(o.expenses_vs_previous_month.change)} (${signedPct(o.expenses_vs_previous_month.change_pct)}) vs last month`} />
            <Stat label="Savings" value={formatMoney(o.savings)} />
            <Stat label="Savings rate" value={o.savings_rate_pct === null ? "—" : `${o.savings_rate_pct.toFixed(1)}%`}
              note={o.savings_rate_pct === null ? "No income recorded this month" : undefined} />
            <Stat label="Average daily spending" value={o.average_daily_spending === null ? "—" : formatMoney(o.average_daily_spending)} />
            <Stat label="Monthly average" value={o.monthly_average_expenses === null ? "—" : formatMoney(o.monthly_average_expenses)}
              note="All months with transactions" />
          </View>
        )}
      </Section>

      <Section testID="categories" res={overview} title="Category spending" subtitle="Actual spending, with the change from the previous month">
        {o && (cats.length ? cats.map((c) => (
          <BarRow key={c.category} testID={`cat-${c.category}`} label={c.category} value={c.current} max={catMax}
            note={`${formatSigned(c.change)} (${signedPct(c.change_pct)}) vs ${formatMoney(c.previous)}`} />
        )) : <EmptyState icon="pie-chart-outline" title="No spending this month or last month." />)}
      </Section>

      <Section testID="trends" res={trends} title="Spending trends" subtitle="Month by month, newest first">
        <ChipGroup label="Range" value={trendMonths} onChange={setTrendMonths}
          options={[{ value: "6", label: "6 months" }, { value: "12", label: "12 months" }]} />
        <ChipGroup label="Show" value={metric} onChange={setMetric}
          options={[{ value: "expenses", label: "Expenses" }, { value: "income", label: "Income" }, { value: "savings", label: "Savings" }]} />
        {points.map((p) => (
          <BarRow key={`${p.year}-${p.month}`} testID={`trend-${p.year}-${p.month}`} label={short(p.year, p.month)} value={p[metric]} max={trendMax}
            tone={metric === "expenses" ? "muted" : "primary"}
            note={!p.logged ? "No transactions" : !p.complete ? "So far this month" : metric === "expenses" && p.expenses_change_pct !== null ? `${signedPct(p.expenses_change_pct)} vs previous month` : undefined} />
        ))}
        {points[0]?.monthly_average_expenses != null && (
          <Text style={styles.caption}>Monthly average expenses {formatMoney(points[0].monthly_average_expenses)} (all months with transactions).</Text>
        )}
      </Section>

      <Section testID="recurring" res={recurring} title="Potential recurring expenses"
        subtitle="Repeating payments found in your history: a pattern, not a confirmed obligation">
        {recurring.data && (recurring.data.length ? recurring.data.map((r) => (
          <View key={`${r.category}-${r.description}`} style={styles.item} testID="recurring-item">
            <View style={styles.rowTop}>
              <Text style={styles.rowLabel}>{r.description}</Text>
              <Text style={styles.amount}>{formatMoney(r.typical_amount)}</Text>
            </View>
            <Text style={styles.caption}>{r.category} · seen {r.occurrences}× about every {r.typical_interval_days} days · next expected {longDate(r.next_expected)}</Text>
          </View>
        )) : <EmptyState icon="repeat-outline" title="No recurring expenses detected." message="Needs 3+ similar payments about a month apart." />)}
      </Section>

      <Section testID="anomalies" res={anomalies} title="Unusual spending"
        subtitle={anomalies.data ? monthLabel(anomalies.data.year, anomalies.data.month) : undefined}>
        {anomalies.data && (
          <>
            <Text style={styles.body}>{anomalies.data.summary}</Text>
            {flagged.map((c) => (
              <View key={c.category} style={styles.item} testID={`anomaly-${c.category}`}>
                <View style={styles.rowTop}>
                  <Text style={styles.rowLabel}>{c.category}</Text>
                  <Text style={styles.amount}>{formatMoney(c.current)}</Text>
                </View>
                <View style={[styles.badge, c.status === "unusually_high" && styles.badgeHigh]}>
                  <Text style={[styles.badgeText, c.status === "unusually_high" && { color: colors.danger }]}>{ANOMALY_LABEL[c.status]}</Text>
                </View>
                {c.typical_mean !== null && (
                  <Text style={styles.caption}>Usual {formatMoney(c.typical_mean)} ± {formatMoney(c.typical_std ?? 0)} over {c.history_months} months</Text>
                )}
              </View>
            ))}
            <Text style={styles.caption}>{anomalies.data.method} Compared with your own recent months only; this is not fraud detection.</Text>
          </>
        )}
      </Section>

      <Section testID="budget-history" res={history} title="Budget history" subtitle="Months with budgets, newest first">
        <ChipGroup label="Range" value={historyMonths} onChange={setHistoryMonths}
          options={[{ value: "6", label: "6 months" }, { value: "12", label: "12 months" }]} />
        {history.data && (hist.length ? hist.map((h) => (
          <View key={`${h.year}-${h.month}`} style={styles.item} testID={`bh-${h.year}-${h.month}`}>
            <BarRow label={`${monthLabel(h.year, h.month)}${h.period_status === "in_progress" ? " (so far)" : ""}`} value={h.actual} max={histMax}
              tone={h.categories_exceeded > 0 ? "danger" : "primary"}
              note={`of ${formatMoney(h.budget)} budget · ${Math.round(h.utilization_percentage)}% used · ${h.variance > 0 ? `over by ${formatMoney(h.variance)}` : `${formatMoney(-h.variance)} under`}`} />
            <Text style={[styles.caption, h.categories_exceeded > 0 && styles.over]}>
              {h.categories_exceeded} of {h.categories_budgeted} budgeted categor{h.categories_budgeted === 1 ? "y" : "ies"} exceeded
            </Text>
          </View>
        )) : <EmptyState icon="wallet-outline" title="No budgets in this period." />)}
      </Section>
    </ScreenContainer>
  );
}

const styles = StyleSheet.create({
  heading: { ...typography.heading, color: colors.text },
  label: { ...typography.label, color: colors.text },
  body: { ...typography.body, color: colors.text },
  caption: { ...typography.caption, color: colors.textMuted },
  stats: { flexDirection: "row", flexWrap: "wrap", gap: spacing.md },
  stat: { flexGrow: 1, flexBasis: "45%", minWidth: 0, gap: 2 },
  statValue: { ...typography.heading, color: colors.text, fontVariant: ["tabular-nums"] },
  barRow: { gap: spacing.xs, paddingVertical: spacing.xs },
  rowTop: { flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", alignItems: "baseline", gap: spacing.sm },
  rowLabel: { ...typography.body, fontWeight: "600", color: colors.text, flexShrink: 1 },
  amount: { ...typography.body, fontWeight: "600", color: colors.text, fontVariant: ["tabular-nums"], flexShrink: 0 },
  track: { height: 8, borderRadius: radius.pill, backgroundColor: colors.border, overflow: "hidden" },
  fill: { height: "100%", borderRadius: radius.pill },
  item: { gap: spacing.xs, paddingVertical: spacing.sm, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
  badge: { alignSelf: "flex-start", paddingHorizontal: spacing.sm, paddingVertical: 2, borderRadius: radius.pill, backgroundColor: colors.background },
  badgeHigh: { backgroundColor: colors.dangerSoft },
  badgeText: { ...typography.caption, fontWeight: "600", color: colors.textMuted },
  over: { color: colors.danger, fontWeight: "600" },
});
