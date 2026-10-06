import { Ionicons } from "@expo/vector-icons";
import { useEffect, useState } from "react";
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { PrimaryButton, SecondaryButton } from "@/components/ui/Button";
import { ChipGroup } from "@/components/ui/Chips";
import { colors, radius, sizes, spacing, typography } from "@/constants/theme";
import type { ServerFilters } from "@/hooks/useTransactions";
import { CATEGORIES, PAYMENT_METHODS, type Category, type PaymentMethod, type TransactionType } from "@/types/api";
import { monthLabel, PAYMENT_LABELS, shiftMonth } from "@/utils/format";

/** "none" = transactions without a payment method. null = any. */
export type PaymentFilter = PaymentMethod | "none" | null;
export interface Filters extends ServerFilters { payment: PaymentFilter }
export const NO_FILTERS: Filters = { month: null, category: null, type: null, payment: null };

export const activeFilterCount = (f: Filters) =>
  [f.month, f.category, f.type, f.payment].filter((v) => v !== null).length;

/** Bottom sheet with every filter. Changes apply only on "Show results". */
export function FilterSheet({ open, value, onApply, onClose }: {
  open: boolean; value: Filters; onApply: (f: Filters) => void; onClose: () => void;
}) {
  const [draft, setDraft] = useState(value);
  const insets = useSafeAreaInsets();
  useEffect(() => { if (open) setDraft(value); }, [open, value]);
  const set = (patch: Partial<Filters>) => setDraft((d) => ({ ...d, ...patch }));
  const now = new Date();

  return (
    <Modal visible={open} transparent animationType="slide" onRequestClose={onClose}>
      <Pressable style={styles.backdrop} onPress={onClose} accessibilityLabel="Close filters" />
      <View style={[styles.sheet, { paddingBottom: insets.bottom + spacing.lg }]} accessibilityViewIsModal testID="filter-sheet">
        <View style={styles.head}>
          <Text style={styles.title} accessibilityRole="header">Filters</Text>
          <Pressable onPress={onClose} accessibilityRole="button" accessibilityLabel="Close filters" style={styles.close}>
            <Ionicons name="close" size={sizes.iconMd} color={colors.text} />
          </Pressable>
        </View>
        <ScrollView contentContainerStyle={styles.body}>
          <View style={styles.group}>
            <ChipGroup label="Period" value={draft.month ? "month" : "all"}
              options={[{ value: "all", label: "All time" }, { value: "month", label: "One month" }]}
              onChange={(v) => set({ month: v === "all" ? null : draft.month ?? { year: now.getFullYear(), month: now.getMonth() + 1 } })} />
            {draft.month && (
              <View style={styles.stepper}>
                <Pressable onPress={() => set({ month: shiftMonth(draft.month!, -1) })} accessibilityRole="button"
                           accessibilityLabel="Previous month" style={styles.step}>
                  <Ionicons name="chevron-back" size={sizes.iconMd} color={colors.primary} />
                </Pressable>
                <Text style={styles.month} testID="filter-month">{monthLabel(draft.month.year, draft.month.month)}</Text>
                <Pressable onPress={() => set({ month: shiftMonth(draft.month!, 1) })} accessibilityRole="button"
                           accessibilityLabel="Next month" style={styles.step}>
                  <Ionicons name="chevron-forward" size={sizes.iconMd} color={colors.primary} />
                </Pressable>
              </View>
            )}
          </View>
          <ChipGroup<TransactionType | null> label="Type" value={draft.type} onChange={(type) => set({ type })}
            options={[{ value: null, label: "All" }, { value: "expense", label: "Expense" }, { value: "income", label: "Income" }]} />
          <ChipGroup<Category | null> label="Category" value={draft.category} onChange={(category) => set({ category })}
            options={[{ value: null, label: "All" }, ...CATEGORIES.map((c) => ({ value: c, label: c }))]} />
          <ChipGroup<PaymentFilter> label="Payment method" value={draft.payment} onChange={(payment) => set({ payment })}
            options={[{ value: null, label: "All" }, ...PAYMENT_METHODS.map((p) => ({ value: p, label: PAYMENT_LABELS[p] })),
                      { value: "none", label: "Not set" }]} />
          <Text style={styles.note}>Payment method is matched on the transactions already loaded (the server has no filter for it).</Text>
        </ScrollView>
        <View style={styles.actions}>
          <View style={styles.action}><SecondaryButton title="Reset" onPress={() => setDraft(NO_FILTERS)} /></View>
          <View style={styles.action}><PrimaryButton title="Show results" onPress={() => onApply(draft)} testID="apply-filters" /></View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: "rgba(17, 24, 39, 0.5)" },
  sheet: {
    maxHeight: "85%", backgroundColor: colors.surface, borderTopLeftRadius: radius.xl, borderTopRightRadius: radius.xl,
    paddingTop: spacing.md, width: "100%", maxWidth: sizes.maxContentWidth, alignSelf: "center",
  },
  head: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: spacing.lg },
  title: { ...typography.heading, color: colors.text },
  close: { width: sizes.touchTarget, height: sizes.touchTarget, alignItems: "center", justifyContent: "center" },
  body: { padding: spacing.lg, gap: spacing.lg },
  group: { gap: spacing.sm },
  stepper: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  step: { width: sizes.touchTarget, height: sizes.touchTarget, alignItems: "center", justifyContent: "center" },
  month: { ...typography.body, fontWeight: "600", color: colors.text },
  note: { ...typography.caption, color: colors.textMuted },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: spacing.md, paddingHorizontal: spacing.lg, paddingTop: spacing.md },
  action: { flexGrow: 1, flexBasis: 120 },
});
