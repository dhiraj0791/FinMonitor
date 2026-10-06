import { useRef, useState } from "react";
import { StyleSheet, Text, View } from "react-native";

import { Banner } from "@/components/feedback/StateViews";
import { PrimaryButton } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { ChipGroup } from "@/components/ui/Chips";
import { MonthStepper } from "@/components/ui/MonthStepper";
import { TextInput } from "@/components/ui/TextInput";
import { colors, spacing, typography } from "@/constants/theme";
import { markFinanceChanged } from "@/hooks/financeVersion";
import { ApiError, fieldErrors, userMessage } from "@/services/api";
import { budgetsApi } from "@/services/finance";
import { BUDGET_CATEGORIES, type Budget, type Category } from "@/types/api";
import type { YearMonth } from "@/utils/format";
import { parseAmount } from "@/utils/transactionValidation";

type Field = "category" | "month" | "budget_amount";
type Errors = Partial<Record<Field, string>>;

/** Add / edit one budget (BudgetIn: category, month, year, budget_amount). The server enforces one
 *  budget per category and month (409) and rejects Salary (422); its messages are shown as-is. */
export function BudgetForm({ initial, defaultPeriod, onSaved }: {
  initial: Budget | null; defaultPeriod: YearMonth; onSaved: (b: Budget) => void;
}) {
  const [category, setCategory] = useState<Category | null>(initial?.category ?? null);
  const [period, setPeriod] = useState<YearMonth>(initial ? { year: initial.year, month: initial.month } : defaultPeriod);
  const [amount, setAmount] = useState(initial ? String(initial.budget_amount) : "");
  const [errors, setErrors] = useState<Errors>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);

  const submit = async () => {
    if (submitting.current) return;
    const e: Errors = {};
    if (!category) e.category = "Choose a category.";
    if (!amount.trim()) e.budget_amount = "Enter a budget amount.";
    else if (parseAmount(amount) === null) e.budget_amount = "Enter an amount above 0 with up to 2 decimal places.";
    if (period.year < 2000 || period.year > 2100) e.month = "Choose a month between 2000 and 2100.";
    setErrors(e);
    setServerError(null);
    if (Object.keys(e).length) return;

    submitting.current = true;
    setBusy(true);
    const body = { category: category!, month: period.month, year: period.year, budget_amount: parseAmount(amount)! };
    try {
      const saved = initial ? await budgetsApi.update(initial.id, body) : await budgetsApi.create(body);
      markFinanceChanged(); // Budgets and Home refetch on their next focus
      onSaved(saved);
    } catch (err) {
      const fe = (fieldErrors(err) ?? {}) as Errors & { year?: string };
      if (fe.year) fe.month = fe.year;
      // 409: the one-budget-per-category-and-month rule; point at the fields that clash.
      if (err instanceof ApiError && err.status === 409) fe.category = userMessage(err);
      setErrors(fe);
      setServerError(userMessage(err));
      submitting.current = false;
      setBusy(false);
    }
  };

  return (
    <>
      {!!serverError && <Banner tone="error" message={serverError} />}
      <Card>
        <ChipGroup label="Category" testID="budget-category" value={category} error={errors.category}
          options={BUDGET_CATEGORIES.map((c) => ({ value: c, label: c }))}
          onChange={(c) => { setCategory(c); setErrors(({ category: _, ...r }) => r); }} />
        <View style={styles.field}>
          <Text style={styles.label}>Month</Text>
          <MonthStepper value={period} onChange={(p) => { setPeriod(p); setErrors(({ month: _, ...r }) => r); }} disabled={busy} testID="budget-form-month" />
          {!!errors.month && <Text style={styles.error}>{errors.month}</Text>}
        </View>
        <TextInput label="Budget amount" value={amount} error={errors.budget_amount} keyboardType="decimal-pad"
          placeholder="0.00" editable={!busy} onChangeText={(v) => { setAmount(v); setErrors(({ budget_amount: _, ...r }) => r); }} />
        <PrimaryButton title={initial ? "Save changes" : "Save budget"} onPress={submit} loading={busy} testID="save-budget" />
      </Card>
    </>
  );
}

const styles = StyleSheet.create({
  field: { gap: spacing.xs },
  label: { ...typography.label, color: colors.text },
  error: { ...typography.caption, color: colors.danger },
});
