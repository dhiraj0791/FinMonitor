import { Ionicons } from "@expo/vector-icons";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { colors, sizes, spacing, typography } from "@/constants/theme";
import type { Transaction } from "@/types/api";
import { formatMoney, paymentLabel } from "@/utils/format";

/** "+ ₹35,000.00" / "− ₹1,250.00". Direction comes from transaction_type only, never from the category. */
export const signedAmount = (t: Pick<Transaction, "amount" | "transaction_type">) =>
  `${t.transaction_type === "income" ? "+" : "−"} ${formatMoney(t.amount)}`;

/** One transaction. Long descriptions wrap; the amount never shrinks or truncates. */
export function TransactionRow({ t, showPayment = false, onPress }: { t: Transaction; showPayment?: boolean; onPress?: () => void }) {
  const income = t.transaction_type === "income";
  const meta = showPayment && t.payment_method ? `${t.category} · ${paymentLabel(t.payment_method)}` : t.category;
  const body = (
    <>
      <View style={styles.text}>
        <Text style={styles.title}>{t.description}</Text>
        <Text style={styles.meta}>{meta}</Text>
      </View>
      <Text style={[styles.amount, { color: income ? colors.income : colors.text }]}>{signedAmount(t)}</Text>
      {onPress && <Ionicons name="chevron-forward" size={18} color={colors.textMuted} />}
    </>
  );
  const label = `${t.description}, ${meta}, ${income ? "income" : "expense"} ${formatMoney(t.amount)}`;
  return onPress ? (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={label} testID={`txn-${t.id}`}
               style={({ pressed }) => [styles.row, pressed && styles.pressed]}>
      {body}
    </Pressable>
  ) : (
    <View style={styles.row} accessible accessibilityLabel={label} testID={`txn-${t.id}`}>{body}</View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", gap: spacing.md, minHeight: sizes.touchTarget + 8, paddingVertical: spacing.sm },
  pressed: { opacity: 0.6 },
  text: { flex: 1, minWidth: 0, gap: 2 },
  title: { ...typography.body, fontWeight: "600", color: colors.text },
  meta: { ...typography.caption, color: colors.textMuted },
  amount: { ...typography.body, fontWeight: "600", fontVariant: ["tabular-nums"], flexShrink: 0, textAlign: "right" },
});
