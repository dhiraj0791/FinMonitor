import { Ionicons } from "@expo/vector-icons";
import { Pressable, RefreshControl, StyleSheet, Text, View } from "react-native";

import { BudgetOverview, CategorySpending, RecentTransactions, SummaryCards } from "@/components/dashboard/sections";
import { Banner, ErrorState, LoadingView } from "@/components/feedback/StateViews";
import { ScreenContainer } from "@/components/layout/ScreenContainer";
import { Logo } from "@/components/ui/Logo";
import { colors, sizes, spacing, typography } from "@/constants/theme";
import { useAuth } from "@/hooks/useAuth";
import { useDashboard } from "@/hooks/useDashboard";
import { greeting, monthLabel } from "@/utils/format";

export default function Home() {
  const { user } = useAuth();
  const d = useDashboard();
  const sections = [d.overview, d.budgets, d.recent];
  const firstName = user?.name.trim().split(/\s+/)[0];
  // The period is the server's (overview defaults to the server's current month), not the device clock.
  const o = d.overview.data;
  const period = o ? `${monthLabel(o.year, o.month)}${o.period_status === "in_progress" ? " · so far" : ""}` : null;

  return (
    <ScreenContainer edges={["top"]}
      refreshControl={<RefreshControl refreshing={d.refreshing} onRefresh={d.refresh} colors={[colors.primary]} tintColor={colors.primary} />}>
      <View style={styles.header}>
        <Logo size={44} />
        <View style={styles.flex}>
          <Text style={styles.greeting} accessibilityRole="header" numberOfLines={2}>
            {firstName ? `${greeting()}, ${firstName}` : greeting()}
          </Text>
          {!!period && <Text style={styles.period} testID="period">{period}</Text>}
        </View>
        <Pressable accessibilityRole="button" accessibilityLabel="Refresh dashboard" onPress={d.refresh}
                   disabled={d.refreshing || !d.loaded} style={styles.refresh} hitSlop={4}>
          <Ionicons name="refresh" size={sizes.iconMd} color={colors.primary} />
        </Pressable>
      </View>

      {!d.loaded ? (
        <LoadingView message="Loading financial summary..." />
      ) : sections.every((s) => s.data === null && s.error) ? (
        // Nothing loaded at all: one error, not three.
        <ErrorState message={d.overview.error ?? undefined} onRetry={d.refresh} />
      ) : (
        <>
          {sections.some((s) => s.data !== null && s.error) && (
            <Banner tone="error" message="Couldn't refresh everything. Some sections show earlier data. Pull down to try again." />
          )}
          <SummaryCards section={d.overview} onRetry={d.refresh} />
          <BudgetOverview section={d.budgets} onRetry={d.refresh} />
          <CategorySpending section={d.overview} onRetry={d.refresh} />
          <RecentTransactions section={d.recent} onRetry={d.refresh} />
        </>
      )}
    </ScreenContainer>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, minWidth: 0 },
  header: { flexDirection: "row", alignItems: "flex-start", gap: spacing.sm },
  greeting: { ...typography.title, color: colors.text },
  period: { ...typography.body, color: colors.textMuted },
  refresh: { width: sizes.touchTarget, height: sizes.touchTarget, alignItems: "center", justifyContent: "center" },
});
