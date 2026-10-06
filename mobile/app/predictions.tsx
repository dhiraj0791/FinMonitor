import { Stack } from "expo-router";
import { useRef, useState } from "react";
import { RefreshControl, StyleSheet, Text, View } from "react-native";

import { Banner, EmptyState, ErrorState, LoadingView } from "@/components/feedback/StateViews";
import { ScreenContainer } from "@/components/layout/ScreenContainer";
import { PrimaryButton } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { colors, spacing, typography } from "@/constants/theme";
import { useResource } from "@/hooks/useResource";
import { userMessage } from "@/services/api";
import { predictionsApi } from "@/services/finance";
import { TOTAL_CATEGORY, type PredictionGenerateResponse } from "@/types/api";
import { formatMoney, monthLabel } from "@/utils/format";
import { latestRun } from "@/utils/predictions";

const when = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

function Line({ label, value, strong, testID }: { label: string; value: string; strong?: boolean; testID?: string }) {
  return (
    <View style={[styles.line, strong && styles.totalLine]} testID={testID}>
      <Text style={[styles.lineLabel, strong && styles.strong]}>{label}</Text>
      <Text style={[styles.amount, strong && styles.strong]}>{value}</Text>
    </View>
  );
}

export default function Predictions() {
  const latest = useResource(async () => latestRun(await predictionsApi.list({ limit: 22 })), "predictions-latest");
  const history = useResource(() => predictionsApi.list({ category: TOTAL_CATEGORY, limit: 12 }), "predictions-history");
  const [result, setResult] = useState<PredictionGenerateResponse | null>(null);
  const [genError, setGenError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const generating = useRef(false); // synchronous guard: repeated taps send one request

  // Only on an explicit tap: opening the screen never generates a prediction.
  const generate = async () => {
    if (generating.current) return;
    generating.current = true;
    setBusy(true);
    setGenError(null);
    try {
      const res = await predictionsApi.generate();
      setResult(res);
      if (res.status === "completed") {
        // Show the stored run straight from the response; only the history list needs a refetch.
        const p = res.predictions[0];
        latest.setData({
          createdAt: p?.created_at ?? new Date().toISOString(), month: res.prediction_month, year: res.prediction_year,
          modelName: res.model_name ?? "", modelVersion: res.model_version ?? "",
          categories: res.predictions, total: res.total_predicted_amount,
        });
        void history.reload();
      }
    } catch (e) {
      setGenError(userMessage(e));
    } finally {
      generating.current = false;
      setBusy(false);
    }
  };

  const run = latest.data;
  const sorted = run ? [...run.categories].sort((a, b) => b.predicted_amount - a.predicted_amount) : [];
  const refresh = () => { void latest.reload(); void history.reload(); };

  return (
    <ScreenContainer edges={["bottom"]} refreshControl={<RefreshControl refreshing={!!run && latest.loading} onRefresh={refresh} colors={[colors.primary]} tintColor={colors.primary} />}>
      <Stack.Screen options={{ title: "Predictions" }} />

      <Card>
        <Text style={styles.body}>
          Predicts this month&apos;s spending per category from your own complete past months. An estimate, not a budget limit.
        </Text>
        <PrimaryButton title={busy ? "Generating prediction..." : "Generate Prediction"} onPress={generate} loading={busy} testID="generate" />
      </Card>

      {genError && (
        <Card testID="generate-error">
          <ErrorState message={`Unable to generate the prediction. ${genError}`} onRetry={generate} />
        </Card>
      )}
      {result?.status === "insufficient_history" && (
        <Card testID="insufficient">
          <Text style={styles.heading}>Prediction unavailable</Text>
          <Text style={styles.body}>{result.message}</Text>
          <Text style={styles.caption}>
            You have {result.history_months} month{result.history_months === 1 ? "" : "s"} of history; at least {result.min_history_months} complete
            {result.min_history_months === 1 ? " month is" : " months are"} needed before {monthLabel(result.prediction_year, result.prediction_month)}.
          </Text>
          <PrimaryButton title="Try Again" onPress={generate} disabled={busy} />
        </Card>
      )}
      {result?.status === "training" && (
        <Card testID="training">
          <Text style={styles.heading}>Preparing your prediction</Text>
          <Text style={styles.body}>{result.message}</Text>
          <PrimaryButton title="Try Again" onPress={generate} disabled={busy} />
        </Card>
      )}
      {result?.status === "completed" && <Banner tone="info" message={result.message} />}

      <Card testID="latest">
        {latest.loading && !run ? <LoadingView message="Loading predictions..." />
          : latest.error && !run ? <ErrorState message={latest.error} onRetry={latest.reload} />
          : !run ? (
            <EmptyState icon="analytics-outline" title="No prediction available yet." message="Tap Generate Prediction to create one." />
          ) : (
            <>
              <Text style={styles.heading} accessibilityRole="header" testID="prediction-period">
                Predicted spending · {monthLabel(run.year, run.month)}
              </Text>
              <Text style={styles.caption}>Generated {when(run.createdAt)}</Text>
              {sorted.map((p) => <Line key={p.id} label={p.category} value={formatMoney(p.predicted_amount)} testID={`pred-${p.category}`} />)}
              {run.total !== null && <Line label="Predicted total" value={formatMoney(run.total)} strong testID="pred-total" />}
            </>
          )}
      </Card>

      <Card testID="history">
        <Text style={styles.heading}>Prediction history</Text>
        {history.loading && !history.data ? <LoadingView />
          : history.error && !history.data ? <ErrorState message={history.error} onRetry={history.reload} />
          : !history.data?.length ? <Text style={styles.caption}>No predictions yet.</Text>
          : (
            <>
              {history.data.map((h) => (
                <View key={h.id} style={styles.historyRow} testID={`history-${h.id}`}>
                  <View style={styles.flex}>
                    <Text style={styles.lineLabel}>{monthLabel(h.prediction_year, h.prediction_month)}</Text>
                    <Text style={styles.caption}>{when(h.created_at)}</Text>
                  </View>
                  <Text style={styles.amount}>{formatMoney(h.predicted_amount)}</Text>
                </View>
              ))}
              <Text style={styles.caption}>Latest {history.data.length} runs (predicted totals).</Text>
            </>
          )}
      </Card>
    </ScreenContainer>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, minWidth: 0 },
  heading: { ...typography.heading, color: colors.text },
  body: { ...typography.body, color: colors.text },
  caption: { ...typography.caption, color: colors.textMuted },
  line: { flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", gap: spacing.sm, paddingVertical: spacing.xs },
  totalLine: { borderTopWidth: 1, borderTopColor: colors.borderStrong, paddingTop: spacing.sm },
  lineLabel: { ...typography.body, color: colors.text, flexShrink: 1 },
  amount: { ...typography.body, color: colors.text, fontVariant: ["tabular-nums"], flexShrink: 0 },
  strong: { fontWeight: "700" },
  historyRow: { flexDirection: "row", alignItems: "center", gap: spacing.md, paddingVertical: spacing.sm, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
});
