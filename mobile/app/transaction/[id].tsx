import { router } from "expo-router";
import { useRef, useState } from "react";
import { StyleSheet, Text, View } from "react-native";

import { ConfirmDialog } from "@/components/feedback/ConfirmDialog";
import { ErrorState, LoadingView } from "@/components/feedback/StateViews";
import { ScreenContainer } from "@/components/layout/ScreenContainer";
import { signedAmount } from "@/components/transactions/TransactionRow";
import { DangerButton, PrimaryButton } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { colors, spacing, typography } from "@/constants/theme";
import { markFinanceChanged } from "@/hooks/financeVersion";
import { useTransaction } from "@/hooks/useTransaction";
import { ApiError, userMessage } from "@/services/api";
import { transactionsApi } from "@/services/finance";
import { longDate, paymentLabel } from "@/utils/format";
import { leave } from "@/utils/navigation";

function Field({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.field}>
      <Text style={styles.label}>{label}</Text>
      <Text style={styles.value}>{value}</Text>
    </View>
  );
}

export default function TransactionDetails() {
  const { id, data: t, error, reload } = useTransaction();
  const [confirming, setConfirming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const removing = useRef(false); // synchronous: a double tap sends one DELETE and leaves once

  const remove = async () => {
    if (removing.current || id === null) return;
    removing.current = true;
    setDeleting(true);
    setDeleteError(null);
    try {
      await transactionsApi.remove(id); // DELETE /api/transactions/{id} -> 204
      markFinanceChanged();
      setConfirming(false);
      leave();
    } catch (e) {
      // Already gone (e.g. deleted on the web meanwhile): the outcome the user wanted.
      if (e instanceof ApiError && e.status === 404) { markFinanceChanged(); setConfirming(false); leave(); return; }
      setDeleteError(userMessage(e));
      removing.current = false;
      setDeleting(false);
    }
  };

  if (error) {
    return (
      <ScreenContainer edges={["bottom"]}>
        <ErrorState message={error} onRetry={error === "Transaction not found" ? undefined : reload} />
      </ScreenContainer>
    );
  }
  if (!t) return <ScreenContainer edges={["bottom"]}><LoadingView /></ScreenContainer>;

  const income = t.transaction_type === "income";
  return (
    <ScreenContainer edges={["bottom"]}>
      <Card testID="transaction-details">
        <Text style={styles.description} accessibilityRole="header">{t.description}</Text>
        <Text style={[styles.amount, { color: income ? colors.income : colors.text }]}>{signedAmount(t)}</Text>
        <Field label="Category" value={t.category} />
        <Field label="Payment method" value={paymentLabel(t.payment_method)} />
        <Field label="Type" value={income ? "Income" : "Expense"} />
        <Field label="Date" value={longDate(t.date)} />
      </Card>
      <PrimaryButton title="Edit" onPress={() => router.push(`/transaction/edit/${t.id}`)} />
      <DangerButton title="Delete" onPress={() => { setDeleteError(null); setConfirming(true); }} />
      <ConfirmDialog open={confirming} title="Delete transaction?" message="This action cannot be undone."
        confirmLabel="Delete" busy={deleting} error={deleteError} onConfirm={remove} onCancel={() => setConfirming(false)}>
        {/* The description may be clamped here; the amount never is. */}
        <Text style={styles.value} numberOfLines={2}>{t.description}</Text>
        <Text style={[styles.value, styles.strong]} testID="confirm-amount">{signedAmount(t)} · {longDate(t.date)}</Text>
      </ConfirmDialog>
    </ScreenContainer>
  );
}

const styles = StyleSheet.create({
  description: { ...typography.title, color: colors.text },
  amount: { ...typography.display, fontVariant: ["tabular-nums"] },
  field: { gap: 2, paddingTop: spacing.sm, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
  label: { ...typography.caption, color: colors.textMuted },
  value: { ...typography.body, color: colors.text },
  strong: { fontWeight: "600", fontVariant: ["tabular-nums"] },
});
