import { Ionicons } from "@expo/vector-icons";
import { useRef, useState } from "react";
import { Modal, Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { Banner, EmptyState, ErrorState, LoadingView } from "@/components/feedback/StateViews";
import { ScreenContainer } from "@/components/layout/ScreenContainer";
import { FeedbackCard } from "@/components/review/FeedbackCard";
import { DangerButton, PrimaryButton, SecondaryButton } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { ChipGroup } from "@/components/ui/Chips";
import { TextInput } from "@/components/ui/TextInput";
import { colors, radius, sizes, spacing, typography } from "@/constants/theme";
import { useAuth } from "@/hooks/useAuth";
import { useResource } from "@/hooks/useResource";
import { ApiError, fieldErrors, userMessage } from "@/services/api";
import { reviewApi } from "@/services/finance";
import type { FeedbackStatus, ReviewedFeedback } from "@/types/api";

const LIMIT = 50;
const NOTE_MAX = 500; // ReviewIn.note max_length
type Decision = "approved" | "rejected";

/** Approve / reject one pending item. Irreversible on the server, so each decision is confirmed first. */
function ReviewSheet({ item, onClose, onDone }: {
  item: ReviewedFeedback; onClose: () => void; onDone: (r: { ok: ReviewedFeedback } | { conflict: string }) => void;
}) {
  const insets = useSafeAreaInsets();
  const [note, setNote] = useState("");
  const [confirm, setConfirm] = useState<Decision | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [noteError, setNoteError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);

  const submit = async (decision: Decision) => {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setError(null);
    try {
      // Only the decision and note are sent: the reviewer is the token's user, decided by the server.
      onDone({ ok: await reviewApi.decide(item.id, { decision, note: note.trim() || undefined }) });
    } catch (e) {
      if (e instanceof ApiError && (e.status === 409 || e.status === 404)) {
        onDone({ conflict: userMessage(e) }); // decided elsewhere meanwhile: the queue reloads from the server
        return;
      }
      // 403 (self-review / not a reviewer), 422, 429, 5xx: shown here, the item stays as the server has it.
      setNoteError(fieldErrors(e)?.note ?? null);
      setError(userMessage(e));
      setConfirm(null);
    } finally {
      sending.current = false;
      setBusy(false);
    }
  };

  return (
    <Modal visible transparent animationType="slide" onRequestClose={() => !busy && onClose()}>
      <Pressable style={styles.backdrop} onPress={() => !busy && onClose()} accessibilityLabel="Close review" />
      <View style={[styles.sheet, { paddingBottom: insets.bottom + spacing.lg }]} accessibilityViewIsModal testID="review-sheet">
        <ScrollView contentContainerStyle={styles.sheetBody} keyboardShouldPersistTaps="handled">
          <View style={styles.sheetHead}>
            <Text style={styles.heading} accessibilityRole="header">Review feedback #{item.id}</Text>
            <Pressable onPress={onClose} disabled={busy} accessibilityRole="button" accessibilityLabel="Close review" style={styles.close}>
              <Ionicons name="close" size={sizes.iconMd} color={colors.text} />
            </Pressable>
          </View>
          <FeedbackCard f={item} you={false} />
          <Text style={styles.caption}>Transaction #{item.transaction_id}. Long numbers in the description are masked by the server.</Text>
          <TextInput label="Reviewer note (optional)" value={note} onChangeText={(v) => { setNote(v); setNoteError(null); }}
            maxLength={NOTE_MAX} multiline placeholder="Why approve or reject?" editable={!busy} error={noteError}
            style={styles.note} testID="review-note" />
          <Text style={styles.caption}>{note.length} / {NOTE_MAX}</Text>
          {error && <Banner tone="error" message={error} />}
          {confirm ? (
            <View style={styles.confirm} testID="review-confirm">
              <Text style={styles.body}>
                {confirm === "approved" ? "Approve" : "Reject"} this feedback? A review decision can&apos;t be changed afterwards.
              </Text>
              {confirm === "approved"
                ? <PrimaryButton title="Confirm approve" onPress={() => submit("approved")} loading={busy} testID="confirm-decision" />
                : <DangerButton title="Confirm reject" onPress={() => submit("rejected")} loading={busy} testID="confirm-decision" />}
              <SecondaryButton title="Back" onPress={() => setConfirm(null)} disabled={busy} />
            </View>
          ) : (
            <View style={styles.actions}>
              <View style={styles.action}>
                <PrimaryButton title="Approve" onPress={() => setConfirm("approved")} testID="approve"
                  accessibilityLabel={`Approve feedback ${item.id}`} />
              </View>
              <View style={styles.action}>
                <DangerButton title="Reject" onPress={() => setConfirm("rejected")} testID="reject"
                  accessibilityLabel={`Reject feedback ${item.id}`} />
              </View>
            </View>
          )}
          <Text style={styles.caption}>Approved feedback becomes data for the controlled model-improvement workflow. Nothing here retrains or activates a model.</Text>
        </ScrollView>
      </View>
    </Modal>
  );
}

export default function Review() {
  const { user } = useAuth();
  // UI visibility only. Every call below is authorised by the server from the token's user (403 otherwise).
  const isReviewer = user?.role === "reviewer";
  if (!isReviewer) {
    return (
      <ScreenContainer edges={["bottom"]}>
        <Card><EmptyState icon="lock-closed-outline" title="Reviewer access required." message="This area is only available to reviewer accounts." /></Card>
      </ScreenContainer>
    );
  }
  return <ReviewerQueue />;
}

function ReviewerQueue() {
  const [status, setStatus] = useState<FeedbackStatus>("pending");
  const [open, setOpen] = useState<ReviewedFeedback | null>(null);
  const [notice, setNotice] = useState<{ tone: "info" | "error"; text: string } | null>(null);
  // Two independent requests, sent concurrently; counts come from the server, never from the loaded page.
  const evidence = useResource(() => reviewApi.evidence(), "review-evidence");
  const queue = useResource(() => reviewApi.queue({ status, limit: LIMIT }), `review-queue-${status}`);
  const refresh = () => { void queue.reload(); void evidence.reload(); };
  const ev = evidence.data;
  const counts = ev?.classification.feedback_by_status;

  return (
    <ScreenContainer edges={["bottom"]} refreshControl={
      <RefreshControl refreshing={!!queue.data && queue.loading} onRefresh={refresh} colors={[colors.primary]} tintColor={colors.primary} />}>
      {notice && <Banner tone={notice.tone} message={notice.text} />}

      <Card testID="review-evidence">
        <Text style={styles.heading}>Evidence</Text>
        {evidence.loading && !ev ? <LoadingView />
          : evidence.error && !ev ? <ErrorState message={evidence.error} onRetry={evidence.reload} />
          : ev && counts && (
            <>
              <View style={styles.counts}>
                {(["pending", "approved", "rejected"] as const).map((k) => (
                  <View key={k} style={styles.count} testID={`count-${k}`}>
                    <Text style={styles.caption}>{k[0].toUpperCase() + k.slice(1)}</Text>
                    <Text style={styles.countValue}>{counts[k].toLocaleString()}</Text>
                  </View>
                ))}
              </View>
              <Text style={styles.body}>Approved feedback for the benchmark: {ev.approved_feedback_progress} ({ev.classification.status}).</Text>
              {ev.classification.message && <Text style={styles.caption}>{ev.classification.message}</Text>}
              {ev.classification.override_rate !== null && (
                <Text style={styles.caption}>Override rate {Math.round(ev.classification.override_rate * 100)}%. {ev.classification.override_rate_note}</Text>
              )}
              <Text style={styles.caption}>{ev.classification.selection_bias_note}</Text>
              <Text style={styles.caption}>
                Models in production: {Object.entries(ev.models).map(([name, m]) => `${name} ${m.production ?? "none"}`).join(" · ")}. {ev.decision_rule}
              </Text>
              <Text style={styles.caption}>{ev.label} Counts cover all users.</Text>
            </>
          )}
      </Card>

      <Card testID="review-queue">
        <ChipGroup<FeedbackStatus> label="Queue" value={status} onChange={setStatus} testID="queue-filter"
          options={[{ value: "pending", label: "Pending" }, { value: "approved", label: "Approved" }, { value: "rejected", label: "Rejected" }]} />
        {queue.loading && !queue.data ? <LoadingView message="Loading queue..." />
          : queue.error && !queue.data ? <ErrorState message={queue.error} onRetry={queue.reload} />
          : !queue.data?.length ? <EmptyState icon="checkmark-done-outline" title={status === "pending" ? "Nothing waiting for review." : `No ${status} feedback.`} />
          : (
            <>
              {queue.data.map((f) => (
                <View key={f.id}>
                  <FeedbackCard f={f} you={false} compact={status !== "pending"} />
                  {f.status === "pending" && (
                    <SecondaryButton title="Review" onPress={() => { setNotice(null); setOpen(f); }} testID={`review-${f.id}`}
                      accessibilityLabel={`Review feedback ${f.id}: ${f.description}`} />
                  )}
                </View>
              ))}
              <Text style={styles.caption}>
                Oldest first. Showing up to {LIMIT}.
              </Text>
            </>
          )}
      </Card>

      {open && (
        <ReviewSheet item={open} onClose={() => setOpen(null)} onDone={(r) => {
          setOpen(null);
          setNotice("ok" in r
            ? { tone: "info", text: `Feedback #${r.ok.id} ${r.ok.status}.` }
            : { tone: "error", text: `${r.conflict} The queue was refreshed from the server.` });
          refresh(); // the server's queue and counts, never a locally adjusted copy
        }} />
      )}
    </ScreenContainer>
  );
}

const styles = StyleSheet.create({
  heading: { ...typography.heading, color: colors.text, flexShrink: 1 },
  body: { ...typography.body, color: colors.text },
  caption: { ...typography.caption, color: colors.textMuted },
  counts: { flexDirection: "row", flexWrap: "wrap", gap: spacing.sm },
  count: { flexGrow: 1, flexBasis: 80, padding: spacing.sm, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border, alignItems: "center" },
  countValue: { ...typography.heading, color: colors.text, fontVariant: ["tabular-nums"] },
  backdrop: { flex: 1, backgroundColor: "rgba(17, 24, 39, 0.5)" },
  sheet: {
    maxHeight: "90%", backgroundColor: colors.surface, borderTopLeftRadius: radius.xl, borderTopRightRadius: radius.xl,
    width: "100%", maxWidth: sizes.maxContentWidth, alignSelf: "center",
  },
  sheetBody: { padding: spacing.lg, gap: spacing.md },
  sheetHead: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: spacing.sm },
  close: { width: sizes.touchTarget, height: sizes.touchTarget, alignItems: "center", justifyContent: "center" },
  note: { minHeight: 96, textAlignVertical: "top", paddingTop: spacing.sm },
  confirm: { gap: spacing.sm },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: spacing.md },
  action: { flexGrow: 1, flexBasis: 120 },
});
