import { ErrorState, LoadingView } from "@/components/feedback/StateViews";
import { ScreenContainer } from "@/components/layout/ScreenContainer";
import { TransactionForm } from "@/components/transactions/TransactionForm";
import { useTransaction } from "@/hooks/useTransaction";
import { leave } from "@/utils/navigation";

export default function EditTransaction() {
  // Pre-filled from a fresh GET of this transaction; PUT replaces all TransactionIn fields.
  const { data, error, reload } = useTransaction();
  return (
    <ScreenContainer edges={["bottom"]}>
      {error ? <ErrorState message={error} onRetry={error === "Transaction not found" ? undefined : reload} />
        : !data ? <LoadingView /> : <TransactionForm key={data.id} initial={data} onSaved={leave} />}
    </ScreenContainer>
  );
}
