import { useLocalSearchParams } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";

import { BudgetForm } from "@/components/budgets/BudgetForm";
import { ConfirmDialog } from "@/components/feedback/ConfirmDialog";
import { ErrorState, LoadingView } from "@/components/feedback/StateViews";
import { ScreenContainer } from "@/components/layout/ScreenContainer";
import { DangerButton } from "@/components/ui/Button";
import { markFinanceChanged } from "@/hooks/financeVersion";
import { ApiError, userMessage } from "@/services/api";
import { budgetsApi } from "@/services/finance";
import type { Budget } from "@/types/api";
import { formatMoney, monthLabel, thisMonth } from "@/utils/format";
import { leaveTo } from "@/utils/navigation";

export default function EditBudget() {
  const { id: raw } = useLocalSearchParams<{ id: string }>();
  const id = /^\d+$/.test(raw ?? "") ? Number(raw) : null;
  const [budget, setBudget] = useState<Budget | null>(null);
  const [error, setError] = useState<string | null>(id === null ? "Budget not found" : null);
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
      await budgetsApi.remove(id); // DELETE /api/budgets/{id} -> 204
      markFinanceChanged();
      setConfirming(false);
      leaveTo("/budgets");
    } catch (e) {
      // Already gone (deleted elsewhere meanwhile): the outcome the user wanted.
      if (e instanceof ApiError && e.status === 404) { markFinanceChanged(); setConfirming(false); leaveTo("/budgets"); return; }
      setDeleteError(userMessage(e));
      removing.current = false;
      setDeleting(false);
    }
  };

  const load = useCallback(async () => {
    if (id === null) return;
    setError(null);
    try {
      setBudget(await budgetsApi.get(id)); // the server answers 404 for another user's budget
    } catch (e) {
      setError(e instanceof ApiError && e.status === 404 ? "Budget not found" : userMessage(e));
    }
  }, [id]);
  useEffect(() => { void load(); }, [load]);

  return (
    <ScreenContainer edges={["bottom"]}>
      {error ? <ErrorState message={error} onRetry={error === "Budget not found" ? undefined : load} />
        : !budget ? <LoadingView />
        : (
          <>
            <BudgetForm key={budget.id} initial={budget} defaultPeriod={thisMonth()} onSaved={() => leaveTo("/budgets")} />
            <DangerButton title="Delete" onPress={() => { setDeleteError(null); setConfirming(true); }} testID="delete-budget" />
            <ConfirmDialog open={confirming} title="Delete this budget?" confirmLabel="Delete" busy={deleting} error={deleteError}
              message={`The ${budget.category} budget of ${formatMoney(budget.budget_amount)} for ${monthLabel(budget.year, budget.month)} will be permanently deleted.`}
              onConfirm={remove} onCancel={() => setConfirming(false)} />
          </>
        )}
    </ScreenContainer>
  );
}

