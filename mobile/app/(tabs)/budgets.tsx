import { Ionicons } from "@expo/vector-icons";
import { router } from "expo-router";
import { useRef, useState } from "react";
import { Pressable, RefreshControl, StyleSheet, Text, View } from "react-native";

import { ConfirmDialog } from "@/components/feedback/ConfirmDialog";
import { EmptyState, ErrorState, LoadingView, Banner } from "@/components/feedback/StateViews";
import { ScreenContainer } from "@/components/layout/ScreenContainer";
import { PrimaryButton, SecondaryButton } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { MonthStepper } from "@/components/ui/MonthStepper";
import { Pagination, pageSlice } from "@/components/ui/Pagination";
import { colors, radius, sizes, spacing, typography } from "@/constants/theme";
import { markFinanceChanged } from "@/hooks/financeVersion";
import { useBudgetStatus } from "@/hooks/useBudgetStatus";
import { ApiError, userMessage } from "@/services/api";
import { budgetsApi } from "@/services/finance";
import type { BudgetCategoryStatus, BudgetState } from "@/types/api";
import { formatMoney, monthLabel, thisMonth } from "@/utils/format";

// Same two labels as the web (components/budget.tsx). The server decides `status` from its own
// thresholds; warning / near-limit are still within budget. Text + icon, never colour alone.
function StatusLabel({ status }: { status: BudgetState }) {
  const over = status === "exceeded";
  return (
    <View style={[styles.badge, over ? styles.badgeOver : styles.badgeOk]}>
      <Ionicons name={over ? "alert-circle" : "checkmark-circle"} size={16} color={over ? colors.danger : colors.income} />
      <Text style={[styles.badgeText, { color: over ? colors.danger : colors.income }]}>{over ? "Exceeded" : "Within budget"}</Text>
    </View>
  );
}

function Bar({ pct, over }: { pct: number; over: boolean }) {
  return (
    <View style={styles.track}>
      <View style={[styles.fill, { width: `${Math.max(0, Math.min(100, pct))}%`, backgroundColor: over ? colors.danger : colors.primary }]} />
    </View>
  );
}

/** Everything shown is a server field: spent, budget, remaining, variance, utilization_percentage, status. */
function BudgetCard({ b, onDelete }: { b: BudgetCategoryStatus; onDelete: (b: BudgetCategoryStatus) => void }) {
  const over = b.status === "exceeded";
  const used = Math.round(b.utilization_percentage);
  return (
    // The delete icon sits ON TOP of the card as a sibling (never nested inside the tappable card).
    <View style={styles.cardWrap}>
      <Pressable onPress={() => router.push(`/budget/edit/${b.budget_id}`)} testID={`budget-${b.category}`}
        accessibilityRole="button" accessibilityHint="Edit this budget"
        accessibilityLabel={`${b.category}: ${formatMoney(b.spent)} of ${formatMoney(b.budget)}, ${used}% used, ${over ? "exceeded" : "within budget"}`}
        style={({ pressed }) => [styles.card, pressed && styles.pressed]}>
        <View style={[styles.cardTop, styles.reserveTrash]}>
          <Text style={styles.category}>{b.category}</Text>
          <StatusLabel status={b.status} />
        </View>
        <Text style={styles.amounts}>{formatMoney(b.spent)} <Text style={styles.muted}>of {formatMoney(b.budget)}</Text></Text>
        <View accessibilityRole="progressbar" accessibilityValue={{ min: 0, max: 100, now: Math.min(100, used) }}>
          <Bar pct={b.utilization_percentage} over={over} />
        </View>
        <View style={styles.cardBottom}>
          <Text style={[styles.muted, over && styles.overText]}>
            {over ? `Over by ${formatMoney(b.variance)}` : `${formatMoney(b.remaining)} remaining`}
          </Text>
          <Text style={[styles.pct, over && styles.overText]}>{used}% used</Text>
        </View>
      </Pressable>
      <Pressable onPress={() => onDelete(b)} hitSlop={8} accessibilityRole="button" testID={`delete-budget-${b.category}`}
        accessibilityLabel={`Delete ${b.category} budget`} style={styles.trash}>
        <Ionicons name="trash-outline" size={20} color={colors.textMuted} />
      </Pressable>
    </View>
  );
}

export default function Budgets() {
  const [period, setPeriod] = useState(thisMonth);
  const s = useBudgetStatus(period);
  const [page, setPage] = useState(1);
  const [toDelete, setToDelete] = useState<BudgetCategoryStatus | null>(null);   // awaiting confirmation
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const removing = useRef(false);   // synchronous: a double tap sends one DELETE

  const closeDelete = () => { setToDelete(null); setDeleteError(null); };
  const remove = async () => {
    if (removing.current || !toDelete) return;
    removing.current = true;
    setDeleting(true);
    setDeleteError(null);
    try {
      await budgetsApi.remove(toDelete.budget_id); // DELETE /api/budgets/{id} -> 204
      markFinanceChanged();
      closeDelete();
      await s.retry();
    } catch (e) {
      // Already gone (deleted elsewhere meanwhile): the outcome the user wanted.
      if (e instanceof ApiError && e.status === 404) { markFinanceChanged(); closeDelete(); await s.retry(); }
      else setDeleteError(userMessage(e));
    } finally {
      removing.current = false;
      setDeleting(false);
    }
  };
  const add = () => router.push({ pathname: "/budget/new", params: { year: period.year, month: period.month } });
  const d = s.data;
  const sorted = d ? [...d.categories].sort((a, b) => b.utilization_percentage - a.utilization_percentage) : [];
  const shown = pageSlice(sorted, page);
  const lastPage = Math.max(1, Math.ceil(sorted.length / 10));

  return (
    <ScreenContainer edges={["top"]} refreshControl={
      <RefreshControl refreshing={s.refreshing} onRefresh={s.refresh} colors={[colors.primary]} tintColor={colors.primary} />}>
      <View style={styles.titleRow}>
        <Text style={styles.title} accessibilityRole="header">Budgets</Text>
        <Pressable onPress={add} accessibilityRole="button" accessibilityLabel="Add budget" style={styles.addButton} testID="add-budget">
          <Ionicons name="add" size={22} color={colors.onPrimary} />
          <Text style={styles.addText}>Add</Text>
        </Pressable>
      </View>
      <MonthStepper value={period} onChange={(p) => { setPage(1); setPeriod(p); }} testID="budget-month" />

      {s.loading && !d ? <LoadingView message="Loading budgets..." />
      : s.error && !d ? <ErrorState message={s.error} onRetry={s.retry} />
      : d && (
        <>
          {s.error && <Banner tone="error" message={`Couldn't refresh: ${s.error}`} />}
          {d.totals ? (
            <Card testID="budget-totals">
              <View style={styles.cardTop}>
                <Text style={styles.heading}>All budgeted categories</Text>
                <StatusLabel status={d.totals.status} />
              </View>
              <Text style={styles.amounts}>{formatMoney(d.totals.spent)} <Text style={styles.muted}>of {formatMoney(d.totals.budget)}</Text></Text>
              <Bar pct={d.totals.utilization_percentage} over={d.totals.status === "exceeded"} />
              <View style={styles.cardBottom}>
                <Text style={styles.muted}>
                  {d.totals.status === "exceeded" ? `Over by ${formatMoney(d.totals.variance)}` : `${formatMoney(d.totals.remaining)} remaining`}
                </Text>
                <Text style={styles.pct}>{Math.round(d.totals.utilization_percentage)}% used</Text>
              </View>
              <Text style={styles.caption}>
                {d.period_status === "in_progress" ? "Actual spending so far this month." : d.period_status === "future" ? "This month has not started yet." : "Actual spending for the whole month."}
              </Text>
            </Card>
          ) : (
            <Card>
              <EmptyState icon="wallet-outline" title="No budgets for this period."
                          message="Create a budget to start monitoring your spending." />
              <PrimaryButton title="Add Budget" onPress={add} />
            </Card>
          )}
          {shown.map((b) => <BudgetCard key={b.budget_id} b={b} onDelete={(x) => { setDeleteError(null); setToDelete(x); }} />)}
          <Pagination page={Math.min(page, lastPage)} total={sorted.length} onChange={setPage} />
        </>
      )}
      {/* Same order as the website's buttons: Import CSV, Add income, then Add budget (the + button above). */}
      <SecondaryButton title="Import budgets from CSV" onPress={() => router.push("/import/budgets")} testID="import-budgets" />
      <SecondaryButton title="Add income" testID="add-income"
        onPress={() => router.push({ pathname: "/income", params: { year: period.year, month: period.month } })} />
      <ConfirmDialog open={toDelete !== null} title="Delete this budget?" confirmLabel="Delete" busy={deleting} error={deleteError}
        message={toDelete ? `The ${toDelete.category} budget of ${formatMoney(toDelete.budget)} for ${monthLabel(period.year, period.month)} will be permanently deleted.` : ""}
        onConfirm={remove} onCancel={closeDelete} />
    </ScreenContainer>
  );
}

const styles = StyleSheet.create({
  titleRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: spacing.sm },
  title: { ...typography.title, color: colors.text, flexShrink: 1 },
  addButton: {
    flexDirection: "row", alignItems: "center", gap: spacing.xs, minHeight: sizes.touchTarget, paddingHorizontal: spacing.lg,
    borderRadius: radius.pill, backgroundColor: colors.primary,
  },
  addText: { ...typography.label, color: colors.onPrimary, fontSize: 16 },
  heading: { ...typography.heading, color: colors.text, flexShrink: 1 },
  card: {
    backgroundColor: colors.surface, borderRadius: radius.lg, padding: spacing.lg, gap: spacing.sm,
    borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border,
  },
  pressed: { opacity: 0.7 },
  cardTop: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: spacing.sm },
  cardWrap: { position: "relative" },
  reserveTrash: { paddingRight: 40 },   // room for the delete icon in the card's corner
  trash: { position: "absolute", top: spacing.md, right: spacing.md, width: 36, height: 36, alignItems: "center", justifyContent: "center" },
  cardBottom: { flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", gap: spacing.sm },
  category: { ...typography.heading, color: colors.text, flexShrink: 1 },
  amounts: { ...typography.body, fontWeight: "600", color: colors.text, fontVariant: ["tabular-nums"] },
  muted: { ...typography.body, fontWeight: "400", color: colors.textMuted },
  caption: { ...typography.caption, color: colors.textMuted },
  pct: { ...typography.label, color: colors.text, fontVariant: ["tabular-nums"] },
  overText: { color: colors.danger, fontWeight: "600" },
  badge: { flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: spacing.sm, paddingVertical: 2, borderRadius: radius.pill },
  badgeOk: { backgroundColor: colors.incomeSoft },
  badgeOver: { backgroundColor: colors.dangerSoft },
  badgeText: { ...typography.caption, fontWeight: "600" },
  track: { height: 8, borderRadius: radius.pill, backgroundColor: colors.border, overflow: "hidden" },
  fill: { height: "100%", borderRadius: radius.pill },
});
