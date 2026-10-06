import { useState, type FormEvent } from "react";
import { api } from "../services/api";
import { CURRENCIES, getCurrency, MONTH_OPTIONS, setCurrency } from "../utils/format";
import { Button, ErrorState, Input, Modal, Select } from "./ui";

/**
 * Add income for a chosen month. It is saved as an ordinary income (Salary) transaction dated the 1st of
 * that month, so that month's income, savings and savings rate all use it everywhere in the app.
 */
export function IncomeModal({ month, year, onClose, onSaved }: {
  month: number; year: number; onClose: () => void; onSaved: (monthLabel: string) => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const month = Number(f.get("month")), year = Number(f.get("year"));
    setBusy(true);
    setError(null);
    try {
      await api.transactions.create({
        date: `${year}-${String(month).padStart(2, "0")}-01`,
        description: String(f.get("description")).trim() || "Monthly income",
        amount: Number(f.get("amount")),
        transaction_type: "income",
        category: "Salary",
        payment_method: null,
      });
      const currency = String(f.get("currency"));
      if (currency !== getCurrency()) { setCurrency(currency); window.location.reload(); return; }   // symbols are formatted at load
      onSaved(`${MONTH_OPTIONS[month - 1].label} ${year}`);
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };

  return (
    <Modal open title="Add income" onClose={onClose}>
      <form onSubmit={submit} className="space-y-3">
        {error && <ErrorState message={error} />}
        <div className="grid grid-cols-2 gap-3">
          <Select label="Month" name="month" defaultValue={String(month)} options={MONTH_OPTIONS} />
          <Input label="Year" name="year" type="number" required min={2000} max={2100} defaultValue={year} />
        </div>
        <Input label="Income amount" name="amount" type="number" required min="0" step="any" />
        <Select label="Currency" name="currency" defaultValue={getCurrency()} options={CURRENCIES.map((c) => ({ value: c.code, label: c.label }))} />
        <p className="-mt-1 text-xs text-slate-500">Sets the currency symbol shown across the app. Amounts are not converted.</p>
        <Input label="Note (optional)" name="description" maxLength={255} placeholder="Monthly income" />
        <div className="flex justify-end gap-2 pt-2">
          <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={busy}>{busy ? "Saving…" : "Save income"}</Button>
        </div>
      </form>
    </Modal>
  );
}
