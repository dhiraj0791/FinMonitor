import { Ionicons } from "@expo/vector-icons";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { colors, sizes, spacing, typography } from "@/constants/theme";

export const PAGE_SIZE = 10;

/** Total number of pages for `total` rows (always at least 1). */
export const pageCount = (total: number) => Math.max(1, Math.ceil(total / PAGE_SIZE));

/** The rows of one page of an in-memory list (1-based page, clamped to the last page). */
export function pageSlice<T>(items: T[], page: number): T[] {
  const p = Math.min(Math.max(1, page), pageCount(items.length));
  return items.slice((p - 1) * PAGE_SIZE, p * PAGE_SIZE);
}

function Circle({ children, on, disabled, onPress, label, testID }: {
  children: React.ReactNode; on?: boolean; disabled?: boolean; onPress: () => void; label: string; testID?: string;
}) {
  return (
    <Pressable onPress={onPress} disabled={disabled} accessibilityRole="button" accessibilityLabel={label} testID={testID}
      accessibilityState={{ disabled: !!disabled, selected: !!on }}
      style={({ pressed }) => [styles.circle, on && styles.on, disabled && styles.off, pressed && !on && styles.pressed]}>
      {children}
    </Pressable>
  );
}

/**
 * Previous / next arrows and round page numbers under a list. Hidden when everything fits on one page.
 * Pages are 1-based; `total` is the number of rows in all (the server's count for server paging).
 */
export function Pagination({ page, total, onChange }: { page: number; total: number; onChange: (page: number) => void }) {
  const pages = pageCount(total);
  if (pages <= 1) return null;
  const first = Math.max(1, Math.min(page - 1, pages - 2));   // at most 3 numbers: fits a 320dp phone
  const numbers = Array.from({ length: Math.min(3, pages) }, (_, i) => first + i);
  return (
    <View style={styles.wrap} testID="pagination">
      <Text style={styles.caption}>Showing {(page - 1) * PAGE_SIZE + 1}–{Math.min(page * PAGE_SIZE, total)} of {total}</Text>
      <View style={styles.row}>
        <Circle label="Previous page" disabled={page <= 1} onPress={() => onChange(page - 1)} testID="page-prev">
          <Ionicons name="chevron-back" size={20} color={colors.primary} />
        </Circle>
        {numbers.map((n) => (
          <Circle key={n} label={`Page ${n}`} on={n === page} onPress={() => onChange(n)} testID={`page-${n}`}>
            <Text style={[styles.num, n === page && styles.numOn]}>{n}</Text>
          </Circle>
        ))}
        <Circle label="Next page" disabled={page >= pages} onPress={() => onChange(page + 1)} testID="page-next">
          <Ionicons name="chevron-forward" size={20} color={colors.primary} />
        </Circle>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { alignItems: "center", gap: spacing.sm, paddingVertical: spacing.md },
  caption: { ...typography.caption, color: colors.textMuted },
  row: { flexDirection: "row", alignItems: "center", gap: spacing.sm },
  circle: {
    width: sizes.touchTarget - 4, height: sizes.touchTarget - 4, borderRadius: 999, alignItems: "center", justifyContent: "center",
    borderWidth: 1, borderColor: colors.borderStrong, backgroundColor: colors.surface,
  },
  on: { backgroundColor: colors.primary, borderColor: colors.primary },
  off: { opacity: 0.4 },
  pressed: { backgroundColor: colors.primarySoft },
  num: { ...typography.label, color: colors.text },
  numOn: { color: colors.onPrimary },
});
