import { Ionicons } from "@expo/vector-icons";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { colors, sizes, spacing, typography } from "@/constants/theme";
import { monthLabel, shiftMonth, thisMonth, type YearMonth } from "@/utils/format";

/** ‹ October 2026 › with a "This month" shortcut when another month is shown. */
export function MonthStepper({ value, onChange, disabled, testID }: {
  value: YearMonth; onChange: (v: YearMonth) => void; disabled?: boolean; testID?: string;
}) {
  const now = thisMonth();
  const current = value.year === now.year && value.month === now.month;
  const label = monthLabel(value.year, value.month);
  return (
    <View style={styles.wrap}>
      <View style={styles.row}>
        <Pressable onPress={() => onChange(shiftMonth(value, -1))} disabled={disabled} hitSlop={4}
                   accessibilityRole="button" accessibilityLabel="Previous month" style={styles.step}>
          <Ionicons name="chevron-back" size={sizes.iconMd} color={colors.primary} />
        </Pressable>
        <Text style={styles.label} testID={testID} accessibilityRole="header" accessibilityLiveRegion="polite">{label}</Text>
        <Pressable onPress={() => onChange(shiftMonth(value, 1))} disabled={disabled} hitSlop={4}
                   accessibilityRole="button" accessibilityLabel="Next month" style={styles.step}>
          <Ionicons name="chevron-forward" size={sizes.iconMd} color={colors.primary} />
        </Pressable>
      </View>
      {!current && (
        <Pressable onPress={() => onChange(now)} disabled={disabled} accessibilityRole="button" style={styles.today}>
          <Text style={styles.todayText}>This month</Text>
        </Pressable>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { alignItems: "center", gap: spacing.xs },
  row: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", alignSelf: "stretch" },
  step: { width: sizes.touchTarget, height: sizes.touchTarget, alignItems: "center", justifyContent: "center" },
  label: { ...typography.heading, color: colors.text, flexShrink: 1, textAlign: "center" },
  today: { minHeight: 36, justifyContent: "center", paddingHorizontal: spacing.md },
  todayText: { ...typography.label, color: colors.primary },
});
