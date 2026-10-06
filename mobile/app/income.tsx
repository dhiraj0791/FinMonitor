import { useLocalSearchParams } from "expo-router";
import { useRef, useState } from "react";
import { StyleSheet, Text, View } from "react-native";

import { Banner } from "@/components/feedback/StateViews";
import { ScreenContainer } from "@/components/layout/ScreenContainer";
import { PrimaryButton } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { ChipGroup } from "@/components/ui/Chips";
import { MonthStepper } from "@/components/ui/MonthStepper";
import { TextInput } from "@/components/ui/TextInput";
import { colors, spacing, typography } from "@/constants/theme";
import { markFinanceChanged } from "@/hooks/financeVersion";
import { useCurrency } from "@/hooks/useCurrency";
import { fieldErrors, userMessage } from "@/services/api";
import { transactionsApi } from "@/services/finance";
import { CURRENCIES, thisMonth, type YearMonth } from "@/utils/format";
import { leaveTo } from "@/utils/navigation";
import { parseAmount } from "@/utils/transactionValidation";

const pad = (n: number) => String(n).padStart(2, "0");

/**
 * Add income for a chosen month. It is saved as an ordinary income (Salary) transaction dated the 1st
 * of that month, so that month's income, savings and savings rate all use it everywhere in the app.
 * The currency choice only changes the symbol shown for every amount; nothing is converted.
 */
export default function AddIncome() {
  const p = useLocalSearchParams<{ year?: string; month?: string }>();
  const year = Number(p.year), month = Number(p.month);
  const [period, setPeriod] = useState<YearMonth>(year && month >= 1 && month <= 12 ? { year, month } : thisMonth());
  const { code, setCode } = useCurrency();
  const [currency, setCurrency] = useState(code);
  const [amount, setAmount] = useState("");
  const [note, setNote] = useState("");
  const [errors, setErrors] = useState<{ amount?: string; month?: string }>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false); // synchronous guard: a double tap can't add the income twice

  const save = async () => {
    if (submitting.current) return;
    const e: typeof errors = {};
    if (!amount.trim()) e.amount = "Enter the income amount.";
    else if (parseAmount(amount) === null) e.amount = "Enter an amount above 0 with up to 2 decimal places.";
    if (period.year < 2000 || period.year > 2100) e.month = "Choose a month between 2000 and 2100.";
    setErrors(e);
    setServerError(null);
    if (Object.keys(e).length) return;

    submitting.current = true;
    setBusy(true);
    try {
      await transactionsApi.create({
        date: `${period.year}-${pad(period.month)}-01`,
        description: note.trim() || "Monthly income",
        amount: parseAmount(amount)!,
        transaction_type: "income",
        category: "Salary",
        payment_method: null,
      });
      markFinanceChanged(); // Budgets, Home and the lists refetch on their next focus
      leaveTo("/budgets");
      if (currency !== code) setCode(currency); // remounts the screens so every amount shows the new symbol
    } catch (err) {
      setErrors({ ...(fieldErrors(err) ?? {}) });
      setServerError(userMessage(err));
      submitting.current = false;
      setBusy(false);
    }
  };

  return (
    <ScreenContainer edges={["bottom"]}>
      {!!serverError && <Banner tone="error" message={serverError} />}
      <Card>
        <View style={styles.field}>
          <Text style={styles.label}>Month</Text>
          <MonthStepper value={period} onChange={(v) => { setPeriod(v); setErrors(({ month: _, ...r }) => r); }} disabled={busy} testID="income-month" />
          {!!errors.month && <Text style={styles.error}>{errors.month}</Text>}
        </View>
        <TextInput label="Income amount" value={amount} error={errors.amount} keyboardType="decimal-pad" placeholder="0.00"
          editable={!busy} onChangeText={(v) => { setAmount(v); setErrors(({ amount: _, ...r }) => r); }} />
        <ChipGroup label="Currency" testID="income-currency" value={currency}
          options={CURRENCIES.map((c) => ({ value: c.code as string, label: c.code }))} onChange={setCurrency} />
        <Text style={styles.caption}>Sets the currency symbol shown across the app. Amounts are not converted.</Text>
        <TextInput label="Note (optional)" value={note} onChangeText={setNote} maxLength={255} placeholder="Monthly income" editable={!busy} />
        <PrimaryButton title="Save income" onPress={save} loading={busy} testID="save-income" />
      </Card>
    </ScreenContainer>
  );
}

const styles = StyleSheet.create({
  field: { gap: spacing.xs },
  label: { ...typography.label, color: colors.text },
  error: { ...typography.caption, color: colors.danger },
  caption: { ...typography.caption, color: colors.textMuted },
});
