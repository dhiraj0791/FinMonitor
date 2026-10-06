// Instant feedback only. Limits mirror backend/app/schemas/transaction.py (TransactionIn):
// description 1-255 (trimmed), amount > 0 with at most 12 digits / 2 decimals (PositiveMoney),
// a real calendar date, type income|expense, a known category. The server still validates all of it.
import type { Category, TransactionType } from "@/types/api";

export type TxnField = "description" | "amount" | "date" | "transaction_type" | "category" | "payment_method";
export type TxnErrors = Partial<Record<TxnField, string>>;

/** "1,250.5" -> 1250.5. null when not a positive amount with <= 10 integer digits and <= 2 decimals. */
export function parseAmount(raw: string): number | null {
  const s = raw.replace(/[,\s]/g, "");
  if (!/^\d{1,10}(\.\d{0,2})?$/.test(s)) return null;
  const n = Number(s);
  return n > 0 ? n : null;
}

export function isRealDate(s: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split("-").map(Number);
  const dt = new Date(y, m - 1, d);
  return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d;
}

export function validateTransaction(f: {
  description: string; amount: string; date: string; type: TransactionType | null; category: Category | null;
  lowConfidence: boolean; // a low-confidence suggestion is showing and no category was picked since
}): TxnErrors {
  const e: TxnErrors = {};
  const desc = f.description.trim();
  if (!desc) e.description = "Enter a description.";
  else if (desc.length > 255) e.description = "Description must be at most 255 characters.";
  if (!f.amount.trim()) e.amount = "Enter an amount.";
  else if (parseAmount(f.amount) === null) e.amount = "Enter an amount above 0 with up to 2 decimal places.";
  if (!isRealDate(f.date)) e.date = "Enter a valid date (YYYY-MM-DD).";
  if (!f.type) e.transaction_type = "Choose income or expense.";
  if (!f.category) e.category = "Choose a category.";
  else if (f.lowConfidence) e.category = "The suggestion has low confidence. Please confirm a category before saving.";
  return e;
}
