import { useEffect, useRef, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes } from "react";

// Common UI primitives. Deliberately plain Tailwind; visual polish comes later.

type Variant = "primary" | "secondary" | "danger";
const variants: Record<Variant, string> = {
  primary: "bg-slate-950 text-white hover:bg-slate-800",
  secondary: "bg-white text-slate-950 border border-slate-300 hover:bg-slate-50",
  danger: "bg-red-600 text-white hover:bg-red-700",
};

export function Button({ variant = "primary", className = "", ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant }) {
  return (
    <button
      className={`rounded-md px-3 py-2 text-sm font-medium disabled:opacity-50 ${variants[variant]} ${className}`}
      {...props}
    />
  );
}

const fieldClass = "w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-slate-900 focus:outline-none";

export function Input({ label, ...props }: InputHTMLAttributes<HTMLInputElement> & { label: string }) {
  return (
    <label className="block text-sm">
      <span className="mb-1 block font-medium text-slate-950">{label}</span>
      <input className={fieldClass} {...props} />
    </label>
  );
}

export function Select({ label, options, ...props }: SelectHTMLAttributes<HTMLSelectElement> & {
  label: string;
  options: readonly { value: string; label: string }[] | readonly string[];
}) {
  return (
    <label className="block text-sm">
      <span className="mb-1 block font-medium text-slate-950">{label}</span>
      <span className="relative block">
        {/* Own arrow, inset from the right edge (the browser's is flush against it). */}
        <select className={`${fieldClass} appearance-none pr-9`} {...props}>
          {options.map((o) => {
            const { value, label } = typeof o === "string" ? { value: o, label: o } : o;
            return <option key={value} value={value}>{label}</option>;
          })}
        </select>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"
          aria-hidden className="pointer-events-none absolute top-1/2 right-3 h-4 w-4 -translate-y-1/2 text-slate-600"><path d="m6 9 6 6 6-6" /></svg>
      </span>
    </label>
  );
}

export function Card({ title, children, className = "" }: { title?: string; children: ReactNode; className?: string }) {
  return (
    <section className={`rounded-lg border border-slate-200 bg-white p-4 shadow-sm ${className}`}>
      {title && <h2 className="mb-3 text-sm font-semibold text-slate-500">{title}</h2>}
      {children}
    </section>
  );
}

/** Native <dialog>: focus trapping, Esc-to-close and backdrop come for free. */
export function Modal({ open, title, onClose, children, wide = false }: {
  open: boolean; title: string; onClose: () => void; children: ReactNode; wide?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (open && !d?.open) d?.showModal();
    if (!open && d?.open) d.close();
  }, [open]);
  // A nested popup's close event bubbles through React; only react to this dialog's own.
  return (
    <dialog ref={ref} onClose={(e) => { if (e.target === e.currentTarget) onClose(); }}
      className={`m-auto w-[calc(100%-2rem)] ${wide ? "max-w-3xl" : "max-w-md"} rounded-lg p-0 backdrop:bg-black/40`}>
      <div className="p-5">
        <div className="mb-4 flex items-start justify-between gap-4">
          <h2 className="text-lg font-semibold">{title}</h2>
          <button type="button" onClick={onClose} aria-label="Close"
            className="-mt-1 -mr-1 rounded-md p-1 text-slate-500 hover:bg-slate-100 hover:text-slate-950">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" className="h-5 w-5"><path d="M6 6l12 12M18 6 6 18" /></svg>
          </button>
        </div>
        {children}
      </div>
    </dialog>
  );
}

export interface Column<T> {
  header: string;
  render: (row: T) => ReactNode;
  align?: "right";
}

export function Table<T extends { id: number | string }>({ columns, rows, empty }: { columns: Column<T>[]; rows: T[]; empty: string }) {
  if (rows.length === 0) return <EmptyState message={empty} />;
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b border-slate-200 text-left text-slate-500">
            {columns.map((c) => <th key={c.header} className={`px-3 py-2 font-medium ${c.align === "right" ? "text-right" : ""}`}>{c.header}</th>)}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id} className="border-b border-slate-100 last:border-0">
              {columns.map((c) => <td key={c.header} className={`px-3 py-2 ${c.align === "right" ? "text-right tabular-nums" : ""}`}>{c.render(r)}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function LoadingState({ label = "Loading…" }: { label?: string }) {
  return <p role="status" className="py-6 text-center text-sm text-slate-500">{label}</p>;
}

export function ErrorState({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div role="alert" className="rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-700">
      {message}
      {onRetry && <button onClick={onRetry} className="ml-2 underline">Retry</button>}
    </div>
  );
}

export function EmptyState({ message }: { message: string }) {
  return <p className="py-6 text-center text-sm text-slate-400">{message}</p>;
}

/** Small icon-only action buttons for table rows. */
function IconButton({ label, danger = false, onClick, path }: { label: string; danger?: boolean; onClick: () => void; path: string }) {
  return (
    <button type="button" onClick={onClick} aria-label={label} title={label}
      className={`rounded-md p-1.5 text-slate-500 hover:bg-slate-100 ${danger ? "hover:text-red-600" : "hover:text-emerald-600"}`}>
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className="h-5 w-5"><path d={path} /></svg>
    </button>
  );
}
export const EditButton = ({ onClick }: { onClick: () => void }) => (
  <IconButton label="Edit" onClick={onClick} path="M4 20h4L19 9l-4-4L4 16v4ZM13.5 6.5l4 4" />
);
export const DeleteButton = ({ onClick }: { onClick: () => void }) => (
  <IconButton label="Delete" danger onClick={onClick} path="M4 7h16M10 11v6M14 11v6M6 7l1 12h10l1-12M9 7V4h6v3" />
);

export const PAGE_SIZE = 10;

/** Previous / next and page numbers under a table. Shown only when there is more than one page. */
export function Pagination({ page, total, onChange }: { page: number; total: number; onChange: (page: number) => void }) {
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  if (pages <= 1) return null;
  const first = Math.max(1, Math.min(page - 2, pages - 4));
  const numbers = Array.from({ length: Math.min(5, pages) }, (_, i) => first + i);
  const btn = "flex h-9 w-9 items-center justify-center rounded-full border text-sm disabled:opacity-40";
  const arrow = (d: string) => (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="h-4 w-4"><path d={d} /></svg>
  );
  return (
    <nav aria-label="Pages" className="mt-4 flex flex-wrap items-center justify-between gap-2 text-sm">
      <p className="text-slate-500">
        Showing {(page - 1) * PAGE_SIZE + 1}–{Math.min(page * PAGE_SIZE, total)} of {total}
      </p>
      <div className="flex items-center gap-1">
        <button className={`${btn} border-slate-300 hover:bg-slate-50`} disabled={page <= 1} aria-label="Previous page" onClick={() => onChange(page - 1)}>{arrow("m15 18-6-6 6-6")}</button>
        {numbers.map((n) => (
          <button key={n} aria-current={n === page ? "page" : undefined} aria-label={`Page ${n}`} onClick={() => onChange(n)}
            className={`${btn} ${n === page ? "border-slate-950 bg-slate-950 text-white" : "border-slate-300 hover:bg-slate-50"}`}>{n}</button>
        ))}
        <button className={`${btn} border-slate-300 hover:bg-slate-50`} disabled={page >= pages} aria-label="Next page" onClick={() => onChange(page + 1)}>{arrow("m9 18 6-6-6-6")}</button>
      </div>
    </nav>
  );
}
