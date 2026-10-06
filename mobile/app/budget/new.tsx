import { useLocalSearchParams } from "expo-router";

import { BudgetForm } from "@/components/budgets/BudgetForm";
import { ScreenContainer } from "@/components/layout/ScreenContainer";
import { thisMonth } from "@/utils/format";
import { leaveTo } from "@/utils/navigation";

export default function NewBudget() {
  // Opened from the Budgets screen with its selected month.
  const p = useLocalSearchParams<{ year?: string; month?: string }>();
  const year = Number(p.year), month = Number(p.month);
  const period = year && month >= 1 && month <= 12 ? { year, month } : thisMonth();
  return (
    <ScreenContainer edges={["bottom"]}>
      <BudgetForm initial={null} defaultPeriod={period} onSaved={() => leaveTo("/budgets")} />
    </ScreenContainer>
  );
}
