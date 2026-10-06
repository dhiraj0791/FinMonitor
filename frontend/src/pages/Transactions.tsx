import { useEffect, useState, type FormEvent } from "react";
import { CsvImportModal } from "../components/CsvImportModal";
import { Button, Card, DeleteButton, EditButton, ErrorState, Input, LoadingState, Modal, PAGE_SIZE, Pagination, Select, Table, type Column } from "../components/ui";
import { useApi } from "../hooks/useApi";
import { api } from "../services/api";
import {
  CATEGORIES, PAYMENT_METHODS, type Category, type CategorySuggestion, type FeedbackType, type PaymentMethod, type Transaction, type TransactionFilters,
  type TransactionInput, type TransactionType,
} from "../types";
import { formatMoney, titleCase, todayISO } from "../utils/format";

const TYPE_OPTIONS = [{ value: "expense", label: "Expense" }, { value: "income", label: "Income" }];
const ALL = { value: "", label: "All" };

export function Transactions() {
  const [filters, setFilters] = useState<TransactionFilters>({});
  const [page, setPage] = useState(1);
  const { data, error, loading, reload } = useApi(
    () => api.transactions.page({ ...filters, limit: PAGE_SIZE, offset: (page - 1) * PAGE_SIZE }), [filters, page]);
  // Deleting the last row of the last page leaves that page empty: step back one page.
  useEffect(() => { if (data && data.items.length === 0 && page > 1) setPage(page - 1); }, [data, page]);
  const [editing, setEditing] = useState<Transaction | "new" | null>(null);
  const [importing, setImporting] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const setFilter = (k: keyof TransactionFilters) => (e: { target: { value: string } }) =>
    { setPage(1); setFilters((f) => ({ ...f, [k]: e.target.value || undefined })); };

  const [deleting, setDeleting] = useState<Transaction | null>(null);   // transaction awaiting delete confirmation
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const closeDelete = () => { setDeleting(null); setDeleteError(null); };
  const confirmDelete = async () => {
    if (!deleting) return;
    setDeleteBusy(true); setDeleteError(null);
    try {
      await api.transactions.remove(deleting.id);
      closeDelete();
      reload();
    } catch (e) {
      setDeleteError((e as Error).message);
    } finally {
      setDeleteBusy(false);
    }
  };

  const columns: Column<Transaction>[] = [
    { header: "Date", render: (t) => t.date },
    { header: "Description", render: (t) => t.description },
    { header: "Category", render: (t) => t.category },
    { header: "Payment", render: (t) => (t.payment_method ? titleCase(t.payment_method) : "—") },
    {
      header: "Amount", align: "right",
      render: (t) => (
        <span className={t.transaction_type === "income" ? "text-emerald-600" : "text-red-600"}>
          {t.transaction_type === "income" ? "+" : "−"}{formatMoney(t.amount)}
        </span>
      ),
    },
    {
      header: "Actions", align: "right",
      render: (t) => (
        <span className="inline-flex items-center gap-1">
          <EditButton onClick={() => setEditing(t)} />
          <DeleteButton onClick={() => setDeleting(t)} />
        </span>
      ),
    },
  ];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-2xl font-semibold">Transactions</h1>
        <div className="flex gap-2">
          <Button variant="secondary" onClick={() => { setNotice(null); setImporting(true); }}>Import CSV</Button>
          <Button onClick={() => setEditing("new")}>Add transaction</Button>
        </div>
      </div>
      {notice && <p role="status" className="rounded-md border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800">{notice}</p>}
      <Card>
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <Input label="From" type="date" value={filters.start_date ?? ""} onChange={setFilter("start_date")} />
          <Input label="To" type="date" value={filters.end_date ?? ""} onChange={setFilter("end_date")} />
          <Select label="Type" value={filters.transaction_type ?? ""} onChange={setFilter("transaction_type")} options={[ALL, ...TYPE_OPTIONS]} />
          <Select label="Category" value={filters.category ?? ""} onChange={setFilter("category")}
            options={[ALL, ...CATEGORIES.map((c) => ({ value: c, label: c }))]} />
        </div>
      </Card>
      <Card>
        {loading ? <LoadingState /> : error ? <ErrorState message={error} onRetry={reload} /> : (
          <>
            <Table columns={columns} rows={data?.items ?? []} empty="No transactions found." />
            <Pagination page={page} total={data?.total ?? 0} onChange={setPage} />
          </>
        )}
      </Card>
      {editing && (
        <TransactionForm
          initial={editing === "new" ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={() => { setEditing(null); reload(); }}
        />
      )}
      <Modal open={deleting !== null} title="Delete this transaction?" onClose={closeDelete}>
        {deleting && (
          <p className="mb-4 text-sm break-words">
            <strong>{deleting.description}</strong> ({deleting.date}, {formatMoney(deleting.amount)}) will be permanently deleted.
          </p>
        )}
        {deleteError && <div className="mb-4"><ErrorState message={deleteError} /></div>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={closeDelete} disabled={deleteBusy}>Cancel</Button>
          <Button type="button" variant="danger" onClick={confirmDelete} disabled={deleteBusy}>{deleteBusy ? "Deleting…" : "Delete"}</Button>
        </div>
      </Modal>
      {importing && (
        <CsvImportModal<TransactionInput>
          title="Import transactions from CSV"
          noun="transactions"
          importer={api.transactions.import}
          templateName="transactions_template.csv"
          onClose={() => setImporting(false)}
          onImported={(n) => { setImporting(false); setNotice(`Successfully imported ${n} transaction${n === 1 ? "" : "s"}.`); reload(); }}
        />
      )}
    </div>
  );
}

type SuggestionState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "done"; result: CategorySuggestion }
  | { status: "error"; message: string };

const pct = (p: number) => `${Math.round(p * 100)}%`;

/** Shows the classifier's suggestion. Only ever *offers* a category: the user accepts, picks
 *  another, or ignores it. A failure here never blocks saving the transaction. */
function CategorySuggestionPanel({ state, current, onPick }: {
  state: SuggestionState; current: Category; onPick: (c: Category) => void;
}) {
  if (state.status === "idle") return null;
  if (state.status === "loading") return <p role="status" className="text-sm text-slate-500">Suggesting a category…</p>;
  if (state.status === "error")
    return <p role="alert" className="text-sm text-slate-500">{state.message} You can still choose a category yourself.</p>;

  const s = state.result;
  const accepted = current === s.category;
  return (
    <div className={`rounded-md border p-3 text-sm ${s.requires_confirmation ? "border-amber-300 bg-amber-50" : "border-emerald-200 bg-emerald-50"}`}>
      <p>
        Suggested category: <strong>{s.category}</strong>
      </p>
      {s.requires_confirmation && (
        <p className="mt-1 text-amber-800">Low confidence: please check this before accepting.</p>
      )}
      <div className="mt-2 flex flex-wrap items-center gap-2">
        {accepted ? (
          <span className="text-emerald-700">✓ Accepted. You can still change the category below.</span>
        ) : (
          <Button type="button" onClick={() => onPick(s.category)} className="px-2 py-1">Accept {s.category}</Button>
        )}
        {s.alternatives.slice(1).map((a) => (
          <button key={a.category} type="button" onClick={() => onPick(a.category)}
            className="rounded border border-slate-300 bg-white px-2 py-1 text-xs hover:bg-slate-50">
            {a.category} ({pct(a.probability)})
          </button>
        ))}
      </div>
    </div>
  );
}

function TransactionForm({ initial, onClose, onSaved }: {
  initial: Transaction | null; onClose: () => void; onSaved: () => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [description, setDescription] = useState(initial?.description ?? "");
  const [category, setCategory] = useState<Category>(initial?.category ?? "Other");
  const [suggestion, setSuggestion] = useState<SuggestionState>({ status: "idle" });

  const suggest = async () => {
    setSuggestion({ status: "loading" });
    try {
      setSuggestion({ status: "done", result: await api.transactions.classify(description) });
    } catch (err) {
      setSuggestion({ status: "error", message: (err as Error).message });
    }
  };

  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const body: TransactionInput = {
      date: String(f.get("date")),
      description,
      amount: Number(f.get("amount")),
      transaction_type: f.get("transaction_type") as TransactionType,
      category, // always the user's final choice, never silently the model's
      payment_method: (f.get("payment_method") || null) as PaymentMethod | null,
    };
    setBusy(true);
    try {
      const saved = await (initial ? api.transactions.update(initial.id, body) : api.transactions.create(body));
      // Classification feedback is a side effect of saving, never a separate form. It is stored as
      // pending (untrusted) on the server, and a failure here never blocks the transaction.
      const type: FeedbackType | null = suggestion.status === "done"
        ? (category === suggestion.result.category ? "accepted" : "overridden")
        : initial ? null : "manual";
      if (type) await api.feedback.create({ transaction_id: saved.id, final_category: category, feedback_type: type }).catch(() => undefined);
      onSaved();
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };

  return (
    <Modal open title={initial ? "Edit transaction" : "Add transaction"} onClose={onClose}>
      <form onSubmit={submit} className="space-y-3">
        {error && <ErrorState message={error} />}
        <Input label="Date" name="date" type="date" required defaultValue={initial?.date ?? todayISO()} />
        <Input label="Description" name="description" required maxLength={255} value={description}
          onChange={(e) => { setDescription(e.target.value); setSuggestion({ status: "idle" }); }} />
        <Button type="button" variant="secondary" onClick={suggest}
          disabled={!description.trim() || suggestion.status === "loading"}>
          {suggestion.status === "loading" ? "Suggesting…" : "Suggest category"}
        </Button>
        <CategorySuggestionPanel state={suggestion} current={category} onPick={setCategory} />
        <Input label="Amount" name="amount" type="number" required min="0" step="any" defaultValue={initial?.amount} />
        <Select label="Type" name="transaction_type" defaultValue={initial?.transaction_type ?? "expense"} options={TYPE_OPTIONS} />
        <Select label="Category" name="category" value={category} options={CATEGORIES}
          onChange={(e) => setCategory(e.target.value as Category)} />
        <Select label="Payment method" name="payment_method" defaultValue={initial?.payment_method ?? ""}
          options={[{ value: "", label: "—" }, ...PAYMENT_METHODS.map((p) => ({ value: p, label: titleCase(p) }))]} />
        <div className="flex flex-wrap items-center justify-end gap-2 pt-2">
          <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={busy}>{busy ? "Saving…" : "Save"}</Button>
        </div>
      </form>
    </Modal>
  );
}
