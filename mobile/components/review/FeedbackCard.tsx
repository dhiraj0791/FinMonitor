import { Ionicons } from "@expo/vector-icons";
import type { ComponentProps } from "react";
import { StyleSheet, Text, View } from "react-native";

import { colors, radius, spacing, typography } from "@/constants/theme";
import type { Feedback, FeedbackStatus, FeedbackType } from "@/types/api";

// Server states shown as text + icon (never colour alone). Wording never claims that a review changes
// the classifier: approved feedback is only data for the controlled, separately-run improvement workflow.
const STATUS: Record<FeedbackStatus, { label: string; icon: ComponentProps<typeof Ionicons>["name"]; color: string; bg: string }> = {
  pending: { label: "Pending review", icon: "time-outline", color: colors.warning, bg: colors.warningSoft },
  approved: { label: "Approved by a reviewer", icon: "checkmark-circle", color: colors.income, bg: colors.incomeSoft },
  rejected: { label: "Rejected by a reviewer", icon: "close-circle", color: colors.danger, bg: colors.dangerSoft },
};
export const TYPE_LABEL: Record<FeedbackType, string> = {
  accepted: "Kept the suggestion", overridden: "Changed the suggestion", manual: "Chosen without a suggestion",
};

export function StatusBadge({ status, testID }: { status: FeedbackStatus; testID?: string }) {
  const s = STATUS[status];
  return (
    <View style={[styles.badge, { backgroundColor: s.bg }]} testID={testID} accessible accessibilityLabel={`Status: ${s.label}`}>
      <Ionicons name={s.icon} size={16} color={s.color} />
      <Text style={[styles.badgeText, { color: s.color }]}>{s.label}</Text>
    </View>
  );
}

const when = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

function Row({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.row}>
      <Text style={styles.rowLabel}>{label}</Text>
      <Text style={styles.rowValue}>{value}</Text>
    </View>
  );
}

/** One feedback record exactly as the server returned it. `you` switches the wording for the submitter. */
export function FeedbackCard({ f, you, compact }: { f: Feedback; you: boolean; compact?: boolean }) {
  const chooser = you ? "You selected" : "User selected";
  return (
    <View style={styles.card} testID={`feedback-${f.id}`}>
      <Text style={styles.description}>{f.description}</Text>
      <StatusBadge status={f.status} />
      <Row label="Suggested" value={f.predicted_category ?? "No suggestion available"} />
      <Row label={chooser} value={f.final_category} />
      <Row label="Decision" value={TYPE_LABEL[f.feedback_type]} />
      {!compact && f.confidence !== null && <Row label="Model confidence" value={`${Math.round(f.confidence * 100)}%`} />}
      {!compact && <Row label="Model" value={f.model_version ? `${f.model_name ?? "classifier"} ${f.model_version}` : "Not available"} />}
      <Row label="Submitted" value={when(f.created_at)} />
      {f.reviewed_at && <Row label="Reviewed" value={when(f.reviewed_at)} />}
      {f.review_notes && <Row label="Reviewer note" value={f.review_notes} />}
    </View>
  );
}

const styles = StyleSheet.create({
  card: { gap: spacing.xs, paddingVertical: spacing.md, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
  description: { ...typography.body, fontWeight: "600", color: colors.text },
  badge: { flexDirection: "row", alignItems: "center", gap: 4, alignSelf: "flex-start", paddingHorizontal: spacing.sm, paddingVertical: 2, borderRadius: radius.pill },
  badgeText: { ...typography.caption, fontWeight: "600" },
  row: { flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", gap: spacing.sm },
  rowLabel: { ...typography.caption, color: colors.textMuted },
  rowValue: { ...typography.caption, color: colors.text, fontWeight: "600", flexShrink: 1, textAlign: "right" },
});
