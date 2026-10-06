import { Ionicons } from "@expo/vector-icons";
import { RefreshControl, StyleSheet, Text, View } from "react-native";

import { EmptyState, ErrorState, LoadingView } from "@/components/feedback/StateViews";
import { ScreenContainer } from "@/components/layout/ScreenContainer";
import { Card } from "@/components/ui/Card";
import { colors, radius, spacing, typography } from "@/constants/theme";
import { useBudgetStatus } from "@/hooks/useBudgetStatus";
import { formatMoney, monthLabel, thisMonth } from "@/utils/format";

/** Notifications: the categories whose spending this month is over their budget (the server's "exceeded" status). */
export default function Notifications() {
  const period = thisMonth();
  const s = useBudgetStatus(period);
  const exceeded = (s.data?.categories ?? []).filter((c) => c.status === "exceeded");

  return (
    <ScreenContainer edges={["bottom"]} refreshControl={
      <RefreshControl refreshing={s.refreshing} onRefresh={s.refresh} colors={[colors.primary]} tintColor={colors.primary} />}>
      <Text style={styles.caption}>Budgets for {monthLabel(period.year, period.month)}</Text>
      {s.loading && !s.data ? <LoadingView message="Checking your budgets..." />
      : s.error && !s.data ? <ErrorState message={s.error} onRetry={s.retry} />
      : exceeded.length === 0 ? (
        <Card><EmptyState icon="notifications-off-outline" title="No notifications"
          message="Every category is within its budget this month." /></Card>
      ) : (
        exceeded.map((c) => (
          <View key={c.budget_id} style={styles.item} testID={`notification-${c.category}`} accessibilityRole="alert">
            <Ionicons name="alert-circle" size={24} color={colors.danger} />
            <View style={styles.flex}>
              <Text style={styles.title}>{c.category} budget exceeded</Text>
              <Text style={styles.body}>
                Spent {formatMoney(c.spent)} of {formatMoney(c.budget)} ({Math.round(c.utilization_percentage)}% used), over by {formatMoney(c.variance)}.
              </Text>
            </View>
          </View>
        ))
      )}
    </ScreenContainer>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, minWidth: 0, gap: 2 },
  caption: { ...typography.caption, color: colors.textMuted },
  item: {
    flexDirection: "row", gap: spacing.md, padding: spacing.lg, borderRadius: radius.lg,
    backgroundColor: colors.dangerSoft, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.danger,
  },
  title: { ...typography.heading, color: colors.danger },
  body: { ...typography.body, color: colors.text },
});
