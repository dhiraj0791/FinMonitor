import { useRef, useState, type ChangeEvent } from "react";
import { useApi } from "../hooks/useApi";
import type { CsvImporter } from "../services/api";
import type { ImportPreview } from "../types";
import { Button, ErrorState, LoadingState, Modal, Table } from "./ui";

const MAX_FILES = 10;                             // per import, keeps one upload within the server rate limits

/** One selected file and what the server said about it. */
interface Item<T> {
  id: number;
  file: File;
  status: "checking" | "ready" | "blocked" | "error" | "imported";
  preview?: ImportPreview<T>;
  message?: string;
}

/**
 * One CSV importer for transactions and budgets, for one or many files at a time:
 * choose files -> each is validated by the server automatically (nothing is saved) -> Import saves every
 * valid file (each file is all-or-nothing). The columns, limits and template come from the backend.
 */
export function CsvImportModal<T>({ title, noun, importer, templateName, onClose, onImported }: {
  title: string;
  noun: string;                                   // "transactions" / "budgets"
  importer: CsvImporter<T>;
  templateName: string;
  onClose: () => void;
  onImported: (count: number) => void;
}) {
  const format = useApi(importer.format);
  const [items, setItems] = useState<Item<T>[]>([]);
  const [importing, setImporting] = useState(false);
  const [importedRows, setImportedRows] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [toRemove, setToRemove] = useState<Item<T> | null>(null);   // file awaiting delete confirmation
  const nextId = useRef(0);
  const maxBytes = format.data?.max_file_bytes ?? 0;

  const update = (id: number, patch: Partial<Item<T>>) =>
    setItems((cur) => cur.map((it) => (it.id === id ? { ...it, ...patch } : it)));
  const remove = (id: number) => setItems((cur) => cur.filter((it) => it.id !== id));

  // Each pick ADDS to the list (so files can be chosen across several opens of the file dialog).
  const choose = async (e: ChangeEvent<HTMLInputElement>) => {
    const same = (a: File, b: File) => a.name === b.name && a.size === b.size && a.lastModified === b.lastModified;
    const fresh = Array.from(e.target.files ?? []).filter((f) => !items.some((it) => same(it.file, f)));
    e.target.value = "";                          // lets the same file be picked again after removing it
    const room = Math.max(0, MAX_FILES - items.length);
    const picked = fresh.slice(0, room);
    setError(fresh.length > room
      ? `You can import at most ${MAX_FILES} files at a time. ${picked.length ? `Only the first ${picked.length} of the files you chose ${picked.length === 1 ? "was" : "were"} added.` : "No more files were added."} Remove a file or import these first.`
      : null);
    const added = picked.map((file): Item<T> => (maxBytes && file.size > maxBytes
      ? { id: nextId.current++, file, status: "error", message: `This file is ${formatSize(file.size)}; the maximum is ${formatSize(maxBytes)}.` }
      : { id: nextId.current++, file, status: "checking" }));
    setItems((cur) => [...cur, ...added]);
    for (const it of added) {
      if (it.status === "error") continue;
      try {
        const preview = await importer.preview(it.file);
        update(it.id, { status: preview.can_import ? "ready" : "blocked", preview });
      } catch (err) {
        update(it.id, { status: "error", message: (err as Error).message });
      }
    }
  };

  const runImport = async () => {
    setImporting(true); setError(null);
    let rows = importedRows;
    let allDone = true;
    for (const it of items) {
      if (it.status !== "ready" || !it.preview) { allDone &&= it.status === "imported"; continue; }
      try {
        const done = await importer.confirm(it.file, it.preview.file_sha256);
        rows += done.imported;
        update(it.id, { status: "imported", message: `${done.imported} ${noun} imported` });
      } catch (err) {
        allDone = false;
        update(it.id, { status: "error", message: (err as Error).message });
      }
    }
    setImportedRows(rows);
    setImporting(false);
    if (allDone) onImported(rows);
    else setError("Some files were not imported. See the list above.");
  };

  const close = () => (importedRows > 0 ? onImported(importedRows) : onClose());

  const downloadTemplate = () => {
    if (!format.data) return;
    const url = URL.createObjectURL(new Blob([format.data.template_csv], { type: "text/csv" }));
    const a = Object.assign(document.createElement("a"), { href: url, download: templateName });
    a.click();
    URL.revokeObjectURL(url);
  };

  const ready = items.filter((it) => it.status === "ready");
  const readyRows = ready.reduce((n, it) => n + (it.preview?.total_rows ?? 0), 0);
  const checking = items.some((it) => it.status === "checking");
  return (
    <Modal open wide title={title} onClose={close}>
      <div className="space-y-4 text-sm">
        {format.loading ? <LoadingState /> : format.error ? <ErrorState message={format.error} onRetry={format.reload} /> : format.data && (
          <div className="space-y-2 rounded-md bg-slate-50 p-3 text-slate-950">
            <p>
              Supported format: CSV (UTF-8) · Maximum file size: {formatSize(format.data.max_file_bytes)} ·
              Maximum rows: {format.data.max_rows.toLocaleString()} per file
            </p>
            <p className="break-words">
              Columns: {format.data.columns.map((c) => c.required ? c.name : `${c.name} (optional)`).join(", ")}
            </p>
            <Button type="button" variant="secondary" onClick={downloadTemplate}>Download CSV template</Button>
          </div>
        )}

        <label className="block">
          <span className="mb-1 block font-medium text-slate-950">CSV files (you can add more than one, in several steps)</span>
          <input type="file" multiple accept=".csv,text/csv" onChange={choose} disabled={importing}
            className="block w-full text-sm file:mr-3 file:rounded-md file:border file:border-slate-300 file:bg-white file:px-3 file:py-2 file:text-sm file:font-medium" />
        </label>

        <ul className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          {items.map((it) => (
            <li key={it.id} className={`min-w-0 space-y-2 rounded-md border border-slate-200 p-3 ${it.status === "blocked" ? "sm:col-span-3" : ""}`}>
              <div className="flex items-center justify-between gap-3">
                <p className="break-all font-medium">
                  {it.file.name} <span className="font-normal text-slate-500">· {formatSize(it.file.size)}</span>
                </p>
                {it.status !== "imported" && (
                  <button type="button" onClick={() => setToRemove(it)} disabled={importing} aria-label={`Remove ${it.file.name}`}
                    className="shrink-0 rounded-md p-2 text-slate-500 hover:bg-red-50 hover:text-red-600 disabled:opacity-50">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className="h-5 w-5">
                      <path d="M4 7h16M10 11v6M14 11v6M6 7l1 12h10l1-12M9 7V4h6v3" />
                    </svg>
                  </button>
                )}
              </div>
              {it.status === "checking" && <LoadingState label="Checking every row…" />}
              {it.status === "error" && <ErrorState message={it.message ?? "Could not check this file."} />}
              {it.status === "imported" && <p className="text-emerald-700">✓ {it.message}</p>}
              {it.status === "ready" && it.preview && (
                <p className="text-emerald-700">✓ {it.preview.total_rows.toLocaleString()} row{it.preview.total_rows === 1 ? "" : "s"}, all valid</p>
              )}
              {it.status === "blocked" && it.preview && <FilePreview preview={it.preview} />}
            </li>
          ))}
        </ul>

        {error && <ErrorState message={error} />}
        {importing && <LoadingState label={`Importing ${noun}…`} />}

        <div className="flex flex-wrap justify-end gap-2 pt-2">
          <Button type="button" variant="secondary" onClick={close} disabled={importing}>
            {importedRows > 0 ? "Done" : "Cancel"}
          </Button>
          <Button type="button" onClick={runImport} disabled={ready.length === 0 || checking || importing}>
            {ready.length > 0
              ? `Import ${ready.length} file${ready.length === 1 ? "" : "s"} (${readyRows.toLocaleString()} ${noun})`
              : `Import ${noun}`}
          </Button>
        </div>
      </div>

      <Modal open={toRemove !== null} title="Remove this file?" onClose={() => setToRemove(null)}>
        <p className="mb-4 text-sm break-all">
          <strong>{toRemove?.file.name}</strong> will be removed from the list and will not be imported.
        </p>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={() => setToRemove(null)}>Cancel</Button>
          <Button type="button" variant="danger" onClick={() => { if (toRemove) remove(toRemove.id); setToRemove(null); }}>Remove</Button>
        </div>
      </Modal>
    </Modal>
  );
}

/** Why a file will not be imported: invalid rows, already imported, or empty. */
function FilePreview<T>({ preview: p }: { preview: ImportPreview<T> }) {
  return (
    <div className="space-y-3">
      <dl className="grid grid-cols-3 gap-2 text-center">
        <Stat label="Total rows" value={p.total_rows} />
        <Stat label="Valid rows" value={p.valid_rows} />
        <Stat label="Invalid rows" value={p.invalid_rows} bad={p.invalid_rows > 0} />
      </dl>
      {p.already_imported && (
        <div role="alert" className="rounded-md border border-amber-200 bg-amber-50 p-3 text-amber-800">
          This exact file was already imported on {new Date(p.already_imported.imported_at).toLocaleDateString()}
          {" "}({p.already_imported.row_count} rows). It will be skipped.
        </div>
      )}
      {p.total_rows === 0 && <ErrorState message="The file has no data rows." />}
      {p.invalid_rows > 0 && (
        <>
          <div role="alert" className="rounded-md border border-red-200 bg-red-50 p-3 text-red-700">
            <strong>This file will be skipped.</strong> {p.invalid_rows} row{p.invalid_rows === 1 ? " contains" : "s contain"} errors.
            {" "}Fix the CSV and upload it again; a file is only imported when every row is valid.
          </div>
          <Table
            rows={p.errors.map((e, i) => ({ ...e, id: i }))}
            empty=""
            columns={[
              { header: "Row", align: "right", render: (e) => e.row },
              { header: "Column", render: (e) => e.field },
              { header: "Problem", render: (e) => <span className="break-words">{e.message}</span> },
            ]}
          />
          {p.errors_truncated && <p className="text-xs text-slate-500">Only the first {p.errors.length} problems are listed.</p>}
        </>
      )}
    </div>
  );
}

function Stat({ label, value, bad = false }: { label: string; value: number; bad?: boolean }) {
  return (
    <div className="rounded-md border border-slate-200 p-2">
      <dt className="text-xs text-slate-500">{label}</dt>
      <dd className={`text-lg font-semibold tabular-nums ${bad ? "text-red-600" : ""}`}>{value.toLocaleString()}</dd>
    </div>
  );
}

function formatSize(bytes: number) {
  return bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}
