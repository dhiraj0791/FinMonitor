import { router } from "expo-router";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { EmptyState, ErrorState } from "@/components/feedback/StateViews";
import { TransactionRow } from "@/components/transactions/TransactionRow";
import { Card } from "@/components/ui/Card";
import { colors, radius, sizes, spacing, typography } from "@/constants/theme";
import type { Section } from "@/hooks/useDashboard";
import type { BudgetCategoryStatus, BudgetState, BudgetStatus, Overview, Transaction } from "@/types/api";
import { formatMoney, formatSigned, groupByDay, monthLabel } from "@/utils/format";

// Every number below is a server field rendered as-is. The only client-side work is ordering,
// formatting and clamping bar widths to 100% (as the web does).

export const BUDGET_PREVIEW = 4;

/** Section heading with an optional "View all" link (touch-target sized). */
function Heading({ title, subtitle, link }: { title: string; subtitle?: string; link?: { label: string; href: "/transactions" | "/budgets" } }) {
  return (
    <View style={styles.heading}>
      <View style={styles.flex}>
        <Text style={styles.headingText} accessibilityRole="header">{title}</Text>
        {!!subtitle && <Text style={styles.caption}>{subtitle}</Text>}
      </View>
      {link && (
        <Pressable accessibilityRole="link" onPress={() => router.navigate(link.href)} hitSlop={8} style={styles.link}>
          <Text style={styles.linkText}>{link.label} →</Text>
        </Pressable>
      )}
    </View>
  );
}

/** Shows a section's first-load error, or nothing. */
function Failed({ section, onRetry }: { section: Section<unknown>; onRetry: () => void }) {
  return section.data === null && section.error ? <ErrorState message={section.error} onRetry={onRetry} /> : null;
}

function Bar({ pct, tone, label }: { pct: number; tone: "primary" | "danger" | "muted"; label: string }) {
  const width = `${Math.max(0, Math.min(100, pct))}%` as const;
  return (
    <View style={styles.track} accessibilityRole="progressbar" accessibilityLabel={label}
          accessibilityValue={{ min: 0, max: 100, now: Math.round(Math.min(100, pct)) }}>
      <View style={[styles.fill, { width, backgroundColor: tone === "danger" ? colors.danger : tone === "muted" ? colors.textMuted : colors.primary }]} />
    </View>
  );
}

// ---------------------------------------------------------------- Summary

function Stat({ label, value, tone, note, testID, wide }: { label: string; value: string; tone?: string; note?: string; testID: string; wide: boolean }) {
  return (
    <Card style={[styles.stat, wide && styles.statWide]} testID={testID}>
      <Text style={styles.caption}>{label}</Text>
      {/* Never truncated: a cut-off amount would be misleading. */}
      <Text style={[styles.statValue, tone ? { color: tone } : null]}>{value}</Text>
      {!!note && <Text style={styles.caption}>{note}</Text>}
    </Card>
  );
}

export function SummaryCards({ section, onRetry }: { section: Section<Overview>; onRetry: () => void }) {
  const o = section.data;
  if (!o) return <Card><Failed section={section} onRetry={onRetry} /></Card>;
  const c = o.expenses_vs_previous_month;
  const change = c.previous || c.current
    ? `${formatSigned(c.change)}${c.change_pct !== null ? ` (${c.change_pct > 0 ? "+" : ""}${c.change_pct.toFixed(1)}%)` : ""} vs last month`
    : undefined;
  const income = formatMoney(o.income), expenses = formatMoney(o.expenses), savings = formatMoney(o.savings);
  // ponytail: character-count layout switch. Up to 10 chars ("₹52,000.00") fits two columns at 320dp;
  // longer amounts get a full row each (fits the backend's 12-digit maximum). Measure with onLayout if
  // a font or locale change ever breaks this.
  const wide = [income, expenses, savings].some((v) => v.length > 10);
  return (
    <View style={styles.grid} accessibilityLabel="Financial summary">
      <Stat testID="stat-income" wide={wide} label="Income" value={income} tone={colors.income} />
      <Stat testID="stat-expenses" wide={wide} label="Expenses" value={expenses} tone={colors.expense} note={change} />
      <Stat testID="stat-savings" wide={wide} label="Savings" value={savings} tone={o.savings < 0 ? colors.expense : undefined} />
      <Stat testID="stat-rate" wide={wide} label="Savings rate"
            value={o.savings_rate_pct === null ? "—" : `${o.savings_rate_pct.toFixed(1)}%`}
            note={o.savings_rate_pct === null ? "No income recorded this month" : undefined} />
    </View>
  );
}

// ---------------------------------------------------------------- Budgets

// Same two labels as the web (components/budget.tsx): the server's warning / near-limit levels
// are still within budget.
const statusLabel = (s: BudgetState) => (s === "exceeded" ? "Exceeded" : "Within budget");

function BudgetRow({ c }: { c: BudgetCategoryStatus }) {
  const over = c.status === "exceeded";
  return (
    <View style={styles.row} testID={`budget-${c.category}`}>
      <View style={styles.rowTop}>
        <Text style={styles.rowTitle} numberOfLines={1}>{c.category}</Text>
        <Text style={[styles.pct, over && { color: colors.danger }]}>{Math.round(c.utilization_percentage)}%</Text>
      </View>
      <Bar pct={c.utilization_percentage} tone={over ? "danger" : "primary"}
           label={`${c.category}: ${Math.round(c.utilization_percentage)}% of budget used, ${statusLabel(c.status)}`} />
      <Text style={styles.caption}>
        {formatMoney(c.spent)} of {formatMoney(c.budget)}{over ? " · Exceeded" : ""}
      </Text>
    </View>
  );
}

export function BudgetOverview({ section, onRetry }: { section: Section<BudgetStatus>; onRetry: () => void }) {
  const b = section.data;
  return (
    <Card>
      <Heading title="Budget status" subtitle={b ? `${monthLabel(b.year, b.month)} · budgeted categories` : undefined}
               link={b?.totals ? { label: "View all", href: "/budgets" } : undefined} />
      <Failed section={section} onRetry={onRetry} />
      {b && !b.totals && (
        <EmptyState icon="wallet-outline" title="No budgets for this period."
                    message="Create a budget to start monitoring spending." />
      )}
      {b?.totals && (
        <>
          <View style={styles.row} testID="budget-totals">
            <View style={styles.rowTop}>
              <Text style={styles.rowTitle}>{formatMoney(b.totals.spent)} spent</Text>
              <Text style={styles.caption}>of {formatMoney(b.totals.budget)}</Text>
            </View>
            <Bar pct={b.totals.utilization_percentage} tone={b.totals.status === "exceeded" ? "danger" : "primary"}
                 label={`${Math.round(b.totals.utilization_percentage)}% of total budget used`} />
            <Text style={styles.caption}>
              {Math.round(b.totals.utilization_percentage)}% used · {statusLabel(b.totals.status)} · {formatMoney(b.totals.remaining)} remaining
            </Text>
          </View>
          {/* Most-used first, so anything exceeded or close to its limit is visible without scrolling. */}
          {[...b.categories]
            .sort((x, y) => y.utilization_percentage - x.utilization_percentage)
            .slice(0, BUDGET_PREVIEW)
            .map((c) => <BudgetRow key={c.budget_id} c={c} />)}
          {b.categories.length > BUDGET_PREVIEW && (
            <Text style={styles.caption}>+{b.categories.length - BUDGET_PREVIEW} more budgeted categories</Text>
          )}
        </>
      )}
    </Card>
  );
}

// ---------------------------------------------------------------- Category spending

export function CategorySpending({ section, onRetry }: { section: Section<Overview>; onRetry: () => void }) {
  const o = section.data;
  // category_changes uses the server's "actual spending" definition (as budget monitoring does).
  const rows = (o?.category_changes ?? []).filter((c) => c.current > 0).sort((a, b) => b.current - a.current);
  const max = rows[0]?.current ?? 0;
  return (
    <Card>
      <Heading title="Spending by category"
               subtitle={o ? `${monthLabel(o.year, o.month)}${o.period_status === "in_progress" ? " · so far" : ""}` : undefined} />
      <Failed section={section} onRetry={onRetry} />
      {o && !rows.length && (
        <EmptyState icon="pie-chart-outline" title="No spending recorded for this period." />
      )}
      {rows.map((c) => (
        <View key={c.category} style={styles.row} testID={`category-${c.category}`}>
          <View style={styles.rowTop}>
            <Text style={styles.rowTitle} numberOfLines={1}>{c.category}</Text>
            <Text style={styles.amount}>{formatMoney(c.current)}</Text>
          </View>
          {/* Bar length is relative to the largest category: a visual aid, not a reported figure. */}
          <Bar pct={max ? (c.current / max) * 100 : 0} tone="muted" label={`${c.category}: ${formatMoney(c.current)}`} />
        </View>
      ))}
    </Card>
  );
}

// ---------------------------------------------------------------- Recent transactions

export function RecentTransactions({ section, onRetry }: { section: Section<Transaction[]>; onRetry: () => void }) {
  const list = section.data;
  const groups = groupByDay(list ?? []);
  return (
    <Card>
      <Heading title="Recent transactions" link={list?.length ? { label: "View all", href: "/transactions" } : undefined} />
      <Failed section={section} onRetry={onRetry} />
      {list && !list.length && (
        <EmptyState icon="receipt-outline" title="No transactions yet."
                    message="Add your first transaction to start tracking your finances." />
      )}
      {groups.map((g) => (
        <View key={g.day} style={styles.group}>
          <Text style={styles.day}>{g.day}</Text>
          {g.items.map((t) => <TransactionRow key={t.id} t={t} onPress={() => router.push(`/transaction/${t.id}`)} />)}
        </View>
      ))}
    </Card>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, minWidth: 0 },
  heading: { flexDirection: "row", alignItems: "center", gap: spacing.sm },
  headingText: { ...typography.heading, color: colors.text },
  link: { minHeight: sizes.touchTarget, justifyContent: "center", paddingLeft: spacing.sm },
  linkText: { ...typography.label, color: colors.primary },
  caption: { ...typography.caption, color: colors.textMuted },
  grid: { flexDirection: "row", flexWrap: "wrap", gap: spacing.md },
  stat: { flexGrow: 1, flexBasis: "40%", minWidth: 0, gap: spacing.xs, padding: spacing.md },
  statWide: { flexBasis: "100%" },
  statValue: { ...typography.heading, fontSize: 20, color: colors.text, fontVariant: ["tabular-nums"] },
  row: { gap: spacing.xs },
  rowTop: { flexDirection: "row", alignItems: "baseline", justifyContent: "space-between", gap: spacing.sm },
  rowTitle: { ...typography.body, fontWeight: "600", color: colors.text, flexShrink: 1 },
  pct: { ...typography.label, color: colors.text, fontVariant: ["tabular-nums"] },
  amount: { ...typography.body, fontWeight: "600", color: colors.text, fontVariant: ["tabular-nums"], flexShrink: 0 },
  track: { height: 8, borderRadius: radius.pill, backgroundColor: colors.border, overflow: "hidden" },
  fill: { height: "100%", borderRadius: radius.pill },
  group: { gap: spacing.xs },
  day: { ...typography.caption, fontWeight: "600", color: colors.textMuted, textTransform: "uppercase", marginTop: spacing.xs },
});
