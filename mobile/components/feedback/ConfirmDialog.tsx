import type { ReactNode } from "react";
import { Modal, StyleSheet, Text, View } from "react-native";

import { Banner } from "@/components/feedback/StateViews";
import { DangerButton, PrimaryButton, SecondaryButton } from "@/components/ui/Button";
import { colors, radius, sizes, spacing, typography } from "@/constants/theme";

/** Blocking confirmation (e.g. delete). Android back / backdrop = Cancel while not busy. */
export function ConfirmDialog({ open, title, message, children, confirmLabel, busy, error, tone = "danger", onConfirm, onCancel }: {
  open: boolean; title: string; message: string; children?: ReactNode; confirmLabel: string;
  busy?: boolean; error?: string | null; tone?: "danger" | "primary"; onConfirm: () => void; onCancel: () => void;
}) {
  const Confirm = tone === "danger" ? DangerButton : PrimaryButton;
  return (
    <Modal visible={open} transparent animationType="fade" onRequestClose={() => !busy && onCancel()}>
      <View style={styles.backdrop}>
        <View style={styles.card} accessibilityViewIsModal accessibilityRole="alert" testID="confirm-dialog">
          <Text style={styles.title} accessibilityRole="header">{title}</Text>
          <Text style={styles.message}>{message}</Text>
          {children}
          {!!error && <Banner tone="error" message={error} />}
          <View style={styles.actions}>
            <View style={styles.action}><SecondaryButton title="Cancel" onPress={onCancel} disabled={busy} /></View>
            <View style={styles.action}><Confirm title={confirmLabel} onPress={onConfirm} loading={busy} testID="confirm-action" /></View>
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: "rgba(17, 24, 39, 0.5)", justifyContent: "center", padding: spacing.lg },
  card: {
    width: "100%", maxWidth: sizes.maxContentWidth, alignSelf: "center",
    backgroundColor: colors.surface, borderRadius: radius.xl, padding: spacing.xl, gap: spacing.md,
  },
  title: { ...typography.heading, color: colors.text },
  message: { ...typography.body, color: colors.textMuted },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: spacing.md, marginTop: spacing.sm },
  action: { flexGrow: 1, flexBasis: 120 },
});
