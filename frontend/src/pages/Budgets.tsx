import { useState, type FormEvent } from "react";
import { Button, Card, DeleteButton, EditButton, PAGE_SIZE, Pagination, ErrorState, Input, LoadingState, Modal, Select, Table, type Column } from "../components/ui";
import { useApi } from "../hooks/useApi";
import { api } from "../services/api";
import { ForecastBadge, StatusBadge } from "../components/budget";
import { CsvImportModal } from "../components/CsvImportModal";
import { IncomeModal } from "../components/IncomeModal";
import { CATEGORIES, type BudgetCategoryStatus, type BudgetInput, type Category } from "../types";
import { formatMoney, formatSigned, MONTH_OPTIONS } from "../utils/format";

type Row = BudgetCategoryStatus & { id: number };
// Budgets limit spending; Salary is income, so it is not offered (the API rejects it too).
const EXPENSE_CATEGORIES = CATEGORIES.filter((c) => c !== "Salary");

export function Budgets() {
  const now = new Date();
  const [period, setPeriod] = useState({ month: now.getMonth() + 1, year: now.getFullYear() });
  // Status = budgets for the month + actual spending + latest forecast, from one endpoint.
  const { data, error, loading, reload } = useApi(() => api.budgets.status(period), [period]);
  const [editing, setEditing] = useState<Row | "new" | null>(null);
  const [importing, setImporting] = useState(false);
  const [addingIncome, setAddingIncome] = useState(false);
  const [deleting, setDeleting] = useState<Row | null>(null);   // budget awaiting delete confirmation
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const closeDelete = () => { setDeleting(null); setDeleteError(null); };
  const confirmDelete = async () => {
    if (!deleting) return;
    setDeleteBusy(true); setDeleteError(null);
    try {
      await api.budgets.remove(deleting.budget_id);
      closeDelete();
      reload();
    } catch (e) {
      setDeleteError((e as Error).message);
    } finally {
      setDeleteBusy(false);
    }
  };
  const [notice, setNotice] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const rows: Row[] = (data?.categories ?? []).map((c) => ({ ...c, id: c.budget_id }));
  const lastPage = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  const shown = rows.slice((Math.min(page, lastPage) - 1) * PAGE_SIZE, Math.min(page, lastPage) * PAGE_SIZE);

  const columns: Column<Row>[] = [
    { header: "Category", render: (b) => b.category },
    { header: "Budget", align: "right", render: (b) => formatMoney(b.budget) },
    { header: "Spent", align: "right", render: (b) => formatMoney(b.spent) },
    { header: "Remaining", align: "right", render: (b) => formatMoney(b.remaining) },
    { header: "Variance", align: "right", render: (b) => formatSigned(b.variance) },
    { header: "Used", align: "right", render: (b) => `${b.utilization_percentage.toFixed(0)}%` },
    { header: "Status", render: (b) => <StatusBadge status={b.status} /> },
    { header: "Prediction", align: "right", render: (b) => b.predicted === null ? <span className="text-slate-400">—</span> : (
        <span className="space-x-1">{formatMoney(b.predicted)} <ForecastBadge above={b.forecast_status === "forecast_above_budget"} /></span>) },
    { header: "Prediction variance", align: "right", render: (b) => (b.forecast_variance === null ? "—" : formatSigned(b.forecast_variance)) },
    { header: "Actions", align: "right", render: (b) => (
        <span className="inline-flex items-center gap-1">
          <EditButton onClick={() => setEditing(b)} />
          <DeleteButton onClick={() => setDeleting(b)} />
        </span>
      ) },
  ];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-2xl font-semibold">Budgets</h1>
        <div className="flex gap-2">
          <Button variant="secondary" onClick={() => { setNotice(null); setImporting(true); }}>Import CSV</Button>
          <Button variant="secondary" onClick={() => { setNotice(null); setAddingIncome(true); }}>Add income</Button>
          <Button onClick={() => setEditing("new")}>Add budget</Button>
        </div>
      </div>
      {notice && <p role="status" className="rounded-md border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800">{notice}</p>}
      <Card>
        <div className="grid max-w-md grid-cols-2 gap-3">
          <Select label="Month" value={String(period.month)} options={MONTH_OPTIONS}
            onChange={(e) => { setPage(1); setPeriod((p) => ({ ...p, month: Number(e.target.value) })); }} />
          <Input label="Year" type="number" min={2000} max={2100} value={period.year}
            onChange={(e) => { setPage(1); setPeriod((p) => ({ ...p, year: Number(e.target.value) })); }} />
        </div>
      </Card>
      <Card>
        {loading ? <LoadingState /> : error ? <ErrorState message={error} onRetry={reload} /> : (
          <>
            <Table columns={columns} rows={shown} empty="No budgets set for this month." />
            <Pagination page={Math.min(page, lastPage)} total={rows.length} onChange={setPage} />
            {data && data.period_status !== "complete" && rows.length > 0 && (
              <p className="mt-2 text-xs text-slate-500">
                {data.period_status === "in_progress" ? "Spent so far this month" : "This month has not started yet"}. Variance = actual − budget (positive = over budget). Prediction variance = prediction − budget. Predictions are estimates, separate from the actual budget status.
              </p>
            )}
          </>
        )}
      </Card>
      {editing && (
        <BudgetForm
          initial={editing === "new" ? { ...period, category: "Food", budget_amount: 0 }
            : { ...period, category: editing.category, budget_amount: editing.budget }}
          id={editing === "new" ? null : editing.budget_id}
          onClose={() => setEditing(null)}
          onSaved={() => { setEditing(null); reload(); }}
        />
      )}
      <Modal open={deleting !== null} title="Delete this budget?" onClose={closeDelete}>
        {deleting && (
          <p className="mb-4 text-sm break-words">
            The <strong>{deleting.category}</strong> budget of {formatMoney(deleting.budget)} for {MONTH_OPTIONS[period.month - 1].label} {period.year} will be permanently deleted.
          </p>
        )}
        {deleteError && <div className="mb-4"><ErrorState message={deleteError} /></div>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={closeDelete} disabled={deleteBusy}>Cancel</Button>
          <Button type="button" variant="danger" onClick={confirmDelete} disabled={deleteBusy}>{deleteBusy ? "Deleting…" : "Delete"}</Button>
        </div>
      </Modal>
      {addingIncome && (
        <IncomeModal
          month={period.month}
          year={period.year}
          onClose={() => setAddingIncome(false)}
          onSaved={(label) => { setAddingIncome(false); setNotice(`Income added for ${label}.`); reload(); }}
        />
      )}
      {importing && (
        <CsvImportModal<BudgetInput>
          title="Import budgets from CSV"
          noun="budgets"
          importer={api.budgets.import}
          templateName="budgets_template.csv"
          onClose={() => setImporting(false)}
          onImported={(n) => { setImporting(false); setNotice(`Successfully imported ${n} budget${n === 1 ? "" : "s"}.`); reload(); }}
        />
      )}
    </div>
  );
}

function BudgetForm({ initial, id, onClose, onSaved }: {
  initial: BudgetInput; id: number | null; onClose: () => void; onSaved: () => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const body: BudgetInput = {
      category: f.get("category") as Category,
      month: Number(f.get("month")),
      year: Number(f.get("year")),
      budget_amount: Number(f.get("budget_amount")),
    };
    setBusy(true);
    try {
      await (id ? api.budgets.update(id, body) : api.budgets.create(body));
      onSaved();
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };

  return (
    <Modal open title={id ? "Edit budget" : "Add budget"} onClose={onClose}>
      <form onSubmit={submit} className="space-y-3">
        {error && <ErrorState message={error} />}
        <Select label="Category" name="category" defaultValue={initial.category} options={EXPENSE_CATEGORIES} />
        <div className="grid grid-cols-2 gap-3">
          <Select label="Month" name="month" defaultValue={String(initial.month)} options={MONTH_OPTIONS} />
          <Input label="Year" name="year" type="number" required min={2000} max={2100} defaultValue={initial.year} />
        </div>
        <Input label="Budget amount" name="budget_amount" type="number" required min="0" step="any"
          defaultValue={initial.budget_amount || undefined} />
        <div className="flex flex-wrap items-center justify-end gap-2 pt-2">
          <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={busy}>{busy ? "Saving…" : "Save"}</Button>
        </div>
      </form>
    </Modal>
  );
}
