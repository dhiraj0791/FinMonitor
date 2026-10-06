import DateTimePicker, { DateTimePickerAndroid } from "@react-native-community/datetimepicker";
import { useRef, useState } from "react";
import { Platform, Pressable, StyleSheet, Text, View, type TextInput as RNTextInput } from "react-native";

import { Banner } from "@/components/feedback/StateViews";
import { PrimaryButton, SecondaryButton } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { ChipGroup } from "@/components/ui/Chips";
import { TextInput } from "@/components/ui/TextInput";
import { colors, radius, sizes, spacing, typography } from "@/constants/theme";
import { markFinanceChanged } from "@/hooks/financeVersion";
import { fieldErrors, userMessage } from "@/services/api";
import { feedbackApi, transactionsApi } from "@/services/finance";
import {
  CATEGORIES, PAYMENT_METHODS, type Category, type CategorySuggestion, type FeedbackType, type PaymentMethod,
  type Transaction, type TransactionInput, type TransactionType,
} from "@/types/api";
import { longDate, PAYMENT_LABELS, todayISO } from "@/utils/format";
import { parseAmount, validateTransaction, type TxnErrors } from "@/utils/transactionValidation";

type Suggestion =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "done"; result: CategorySuggestion }
  | { status: "error"; message: string };

const pct = (p: number) => `${Math.round(p * 100)}%`;
const TYPES = [{ value: "expense" as const, label: "Expense" }, { value: "income" as const, label: "Income" }];

/**
 * Add / edit form. The classifier only ever OFFERS a category: nothing is applied until the user
 * picks it, a low-confidence suggestion must be confirmed explicitly, and the saved category is
 * always the user's choice. A classifier failure never blocks saving.
 */
export function TransactionForm({ initial, onSaved }: { initial: Transaction | null; onSaved: (t: Transaction) => void }) {
  const [description, setDescription] = useState(initial?.description ?? "");
  const [amount, setAmount] = useState(initial ? String(initial.amount) : "");
  const [date, setDate] = useState(initial?.date ?? todayISO());
  const [type, setType] = useState<TransactionType>(initial?.transaction_type ?? "expense");
  const [category, setCategory] = useState<Category | null>(initial?.category ?? null);
  const [payment, setPayment] = useState<PaymentMethod | null>(initial?.payment_method ?? null);
  const [suggestion, setSuggestion] = useState<Suggestion>({ status: "idle" });
  const [confirmed, setConfirmed] = useState(false); // user picked a category after the latest suggestion
  const [errors, setErrors] = useState<TxnErrors>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false); // synchronous guard: a double tap can't send two POSTs
  const amountRef = useRef<RNTextInput>(null);
  const [iosPicker, setIosPicker] = useState(false);

  const clear = (k: keyof TxnErrors) => errors[k] && setErrors(({ [k]: _, ...rest }) => rest);
  const pick = (c: Category) => { setCategory(c); setConfirmed(true); clear("category"); };

  const suggest = async () => {
    setSuggestion({ status: "loading" });
    try {
      // POST /api/transactions/classify: TF-IDF + Logistic Regression runs on the server.
      const result = await transactionsApi.classify(description);
      setSuggestion({ status: "done", result });
      setConfirmed(false);
    } catch (e) {
      setSuggestion({ status: "error", message: userMessage(e) });
    }
  };

  const submit = async () => {
    if (submitting.current) return;
    const lowConfidence = suggestion.status === "done" && suggestion.result.requires_confirmation && !confirmed;
    const invalid = validateTransaction({ description, amount, date, type, category, lowConfidence });
    setErrors(invalid);
    setServerError(null);
    if (Object.keys(invalid).length) return;

    submitting.current = true;
    setBusy(true);
    const body: TransactionInput = {
      date, description: description.trim(), amount: parseAmount(amount)!, transaction_type: type,
      category: category!, // always the user's final choice, never silently the model's
      payment_method: payment,
    };
    try {
      const saved = initial ? await transactionsApi.update(initial.id, body) : await transactionsApi.create(body);
      markFinanceChanged();
      // Same rule as the web: feedback is a side effect of saving, stored as pending on the server,
      // and a failure here never blocks the transaction.
      const fb: FeedbackType | null = suggestion.status === "done"
        ? (category === suggestion.result.category ? "accepted" : "overridden")
        : initial ? null : "manual";
      if (fb) await feedbackApi.record({ transaction_id: saved.id, final_category: category!, feedback_type: fb }).catch(() => {});
      onSaved(saved);
    } catch (e) {
      setErrors((fieldErrors(e) ?? {}) as TxnErrors);
      setServerError(userMessage(e));
      submitting.current = false;
      setBusy(false);
    }
  };

  const openDate = () => {
    const [y, m, d] = date.split("-").map(Number);
    const value = Number.isFinite(y) ? new Date(y, m - 1, d) : new Date();
    if (Platform.OS === "android") {
      DateTimePickerAndroid.open({ value, mode: "date", onChange: (e, picked) => {
        if (e.type === "set" && picked) { setDate(todayISO(picked)); clear("date"); }
      } });
    } else setIosPicker((v) => !v);
  };

  const s = suggestion.status === "done" ? suggestion.result : null;
  return (
    <>
      {!!serverError && <Banner tone="error" message={serverError} />}
      <Card>
        {Platform.OS === "web" ? (
          <TextInput label="Date" value={date} error={errors.date} placeholder="YYYY-MM-DD" maxLength={10}
            onChangeText={(v) => { setDate(v); clear("date"); }} editable={!busy} />
        ) : (
          <View style={styles.field}>
            <Text style={styles.label}>Date</Text>
            <Pressable onPress={openDate} disabled={busy} accessibilityRole="button" accessibilityLabel={`Date, ${longDate(date)}. Change`}
                       style={[styles.dateField, !!errors.date && styles.invalid]}>
              <Text style={styles.dateText}>{longDate(date)}</Text>
              <Text style={styles.change}>Change</Text>
            </Pressable>
            {iosPicker && <DateTimePicker mode="date" display="inline" value={new Date(`${date}T00:00:00`)}
              onChange={(_, d) => d && setDate(todayISO(d))} />}
            {!!errors.date && <Text style={styles.error}>{errors.date}</Text>}
          </View>
        )}

        <TextInput label="Description" value={description} error={errors.description} maxLength={255}
          onChangeText={(v) => { setDescription(v); clear("description"); setSuggestion({ status: "idle" }); }}
          returnKeyType="next" submitBehavior="submit" onSubmitEditing={() => amountRef.current?.focus()} editable={!busy} />

        {/* Explicit trigger: one classifier request per press, never per keystroke. */}
        <SecondaryButton title={suggestion.status === "loading" ? "Suggesting a category…" : "Suggest category"}
          onPress={suggest} disabled={!description.trim() || suggestion.status === "loading" || !!s || busy}
          testID="suggest" />
        {suggestion.status === "error" && (
          <Text style={styles.muted} accessibilityLiveRegion="polite">{suggestion.message} You can still choose a category yourself.</Text>
        )}
        {s && (
          <View style={[styles.suggestion, s.requires_confirmation ? styles.low : styles.high]} testID="suggestion">
            <Text style={styles.muted}>Suggested category</Text>
            <View style={styles.suggestRow}>
              <Text style={styles.suggested}>{s.category}</Text>
              <Text style={styles.confidence} testID="confidence">Confidence {pct(s.confidence)}</Text>
            </View>
            {s.requires_confirmation && (
              <Text style={styles.warn} testID="low-confidence">
                Low confidence (below {pct(s.confidence_threshold)}). Please confirm a category before saving.
              </Text>
            )}
            {category === s.category && confirmed ? (
              <Text style={styles.ok}>✓ Using {s.category}. You can still change it below.</Text>
            ) : (
              <PrimaryButton title={`Use ${s.category}`} onPress={() => pick(s.category)} disabled={busy} />
            )}
            {s.alternatives.length > 1 && (
              <ChipGroup label="Other suggestions" value={null as Category | null}
                options={s.alternatives.slice(1).map((a) => ({ value: a.category, label: `${a.category} ${pct(a.probability)}` }))}
                onChange={(c) => c && pick(c)} />
            )}
            <Text style={styles.caption}>Suggestion only, from {s.model_name} {s.model_version}. The category you choose is what gets saved.</Text>
          </View>
        )}

        <TextInput ref={amountRef} label="Amount" value={amount} error={errors.amount} keyboardType="decimal-pad"
          placeholder="0.00" onChangeText={(v) => { setAmount(v); clear("amount"); }} editable={!busy} />

        <ChipGroup label="Type" testID="type" options={TYPES} value={type} error={errors.transaction_type}
          onChange={(v) => { setType(v); clear("transaction_type"); }} />
        <ChipGroup label="Category" testID="category" value={category} error={errors.category}
          options={CATEGORIES.map((c) => ({ value: c, label: c }))} onChange={(c) => c && pick(c)} />
        <ChipGroup label="Payment method" testID="payment" value={payment} error={errors.payment_method}
          options={[{ value: null, label: "None" }, ...PAYMENT_METHODS.map((p) => ({ value: p, label: PAYMENT_LABELS[p] }))]}
          onChange={(p) => { setPayment(p); clear("payment_method"); }} />

        <PrimaryButton title={initial ? "Save changes" : "Save transaction"} onPress={submit} loading={busy} testID="save" />
      </Card>
    </>
  );
}

const styles = StyleSheet.create({
  muted: { ...typography.body, color: colors.textMuted },
  caption: { ...typography.caption, color: colors.textMuted },
  suggestion: { gap: spacing.sm, padding: spacing.md, borderRadius: radius.md, borderWidth: 1 },
  high: { backgroundColor: colors.primarySoft, borderColor: colors.primary },
  low: { backgroundColor: colors.warningSoft, borderColor: colors.warning },
  suggestRow: { flexDirection: "row", flexWrap: "wrap", alignItems: "baseline", justifyContent: "space-between", gap: spacing.sm },
  suggested: { ...typography.title, color: colors.text },
  confidence: { ...typography.label, color: colors.text },
  warn: { ...typography.body, color: "#92400E", fontWeight: "600" },
  ok: { ...typography.body, color: colors.income, fontWeight: "600" },
  field: { gap: spacing.xs },
  label: { ...typography.label, color: colors.text },
  dateField: {
    minHeight: sizes.inputHeight, paddingHorizontal: spacing.md, borderWidth: 1, borderColor: colors.borderStrong,
    borderRadius: radius.md, backgroundColor: colors.surface, flexDirection: "row", alignItems: "center", justifyContent: "space-between",
  },
  invalid: { borderColor: colors.danger },
  dateText: { ...typography.body, color: colors.text },
  change: { ...typography.label, color: colors.primary },
  error: { ...typography.caption, color: colors.danger },
});
