import { ScreenContainer } from "@/components/layout/ScreenContainer";
import { TransactionForm } from "@/components/transactions/TransactionForm";
import { leave } from "@/utils/navigation";

export default function NewTransaction() {
  // After saving, the list (and Home) refetch on focus because the form called markFinanceChanged().
  return (
    <ScreenContainer edges={["bottom"]}>
      <TransactionForm initial={null} onSaved={leave} />
    </ScreenContainer>
  );
}
