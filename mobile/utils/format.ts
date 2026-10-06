import { config } from "@/services/config";
import type { PaymentMethod } from "@/types/api";

// Presentation only: these format numbers and dates the server returned. No financial math here.

// Display currency only: amounts are shown with this currency's symbol and are never converted.
export const CURRENCIES = [
  { code: "INR", label: "Indian Rupee (₹)" },
  { code: "USD", label: "US Dollar ($)" },
  { code: "EUR", label: "Euro (€)" },
  { code: "GBP", label: "British Pound (£)" },
  { code: "JPY", label: "Japanese Yen (¥)" },
  { code: "AED", label: "UAE Dirham" },
  { code: "AUD", label: "Australian Dollar (A$)" },
  { code: "CAD", label: "Canadian Dollar (C$)" },
  { code: "SGD", label: "Singapore Dollar (S$)" },
] as const;

let displayCurrency: string = config.currency;
let currency = new Intl.NumberFormat(undefined, { style: "currency", currency: displayCurrency });

export const getDisplayCurrency = () => displayCurrency;
/** Switch the symbol used by formatMoney. Ignores codes that are not in CURRENCIES. */
export function setDisplayCurrency(code: string) {
  if (!CURRENCIES.some((c) => c.code === code)) return;
  displayCurrency = code;
  currency = new Intl.NumberFormat(undefined, { style: "currency", currency: code });
}

export const formatMoney = (n: number) => currency.format(n);

/** "+₹400.00" / "−₹200.00" (same convention as the web's formatSigned). */
export const formatSigned = (n: number) => (n > 0 ? "+" : n < 0 ? "−" : "") + formatMoney(Math.abs(n));

/** "October 2026". */
export const monthLabel = (year: number, month: number) =>
  new Intl.DateTimeFormat(undefined, { month: "long", year: "numeric" }).format(new Date(year, month - 1, 1));

const iso = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/** A transaction's "YYYY-MM-DD" as "Today", "Yesterday", "30 Sep" or "30 Sep 2025" (device-local calendar). */
export function dayLabel(date: string, now = new Date()) {
  if (date === iso(now)) return "Today";
  const y = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  if (date === iso(y)) return "Yesterday";
  const [yy, mm, dd] = date.split("-").map(Number);
  const d = new Date(yy, mm - 1, dd);
  return new Intl.DateTimeFormat(undefined, {
    day: "numeric", month: "short", ...(yy !== now.getFullYear() && { year: "numeric" }),
  }).format(d);
}

/** Consecutive items with the same dayLabel, in the order given (the server's date-desc order). */
export function groupByDay<T extends { date: string }>(items: T[], now = new Date()) {
  const groups: { day: string; items: T[] }[] = [];
  for (const t of items) {
    const day = dayLabel(t.date, now);
    if (groups.at(-1)?.day === day) groups.at(-1)!.items.push(t);
    else groups.push({ day, items: [t] });
  }
  return groups;
}

/** "2 Oct 2026" for a "YYYY-MM-DD" date (always with the year: used on details/forms). */
export function longDate(date: string) {
  const [y, m, d] = date.split("-").map(Number);
  return new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", year: "numeric" }).format(new Date(y, m - 1, d));
}

export type YearMonth = { year: number; month: number };
/** The month `by` months away (handles year boundaries). */
export function shiftMonth({ year, month }: YearMonth, by: number): YearMonth {
  const d = new Date(year, month - 1 + by, 1);
  return { year: d.getFullYear(), month: d.getMonth() + 1 };
}
export const thisMonth = (now = new Date()): YearMonth => ({ year: now.getFullYear(), month: now.getMonth() + 1 });

/** Today on the device's calendar as "YYYY-MM-DD" (the web's todayISO). */
export const todayISO = (now = new Date()) => iso(now);

// The backend's PaymentMethod values, with readable labels. (The web title-cases the raw value,
// giving "Upi"; the stored values are identical.)
export const PAYMENT_LABELS: Record<PaymentMethod, string> = {
  cash: "Cash", debit_card: "Debit Card", credit_card: "Credit Card",
  bank_transfer: "Bank Transfer", upi: "UPI", other: "Other",
};
export const paymentLabel = (p: PaymentMethod | null) => (p ? PAYMENT_LABELS[p] ?? p : "—");

// Same labels as the web (frontend/src/utils/format.ts); the values come from the server.
const MODEL_NAMES: Record<string, string> = {
  last_month: "Last-month baseline",
  moving_average_3: "3-month moving average",
  linear_regression: "Linear Regression",
  random_forest: "Random Forest",
  random_forest_per_category: "Random Forest (one per category)",
};
const titleCase = (s: string) => s.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
export const modelLabel = (type: string) => MODEL_NAMES[type] ?? titleCase(type);
export const totalMethodLabel = (method: string) =>
  method === "sum_of_categories" ? "sum of category predictions" : `direct ${modelLabel(method.replace("direct:", ""))} prediction`;

/** "+12.5%" / "−3.0%" for a server-provided percentage change; "—" when the server sent null. */
export const signedPct = (x: number | null) => (x === null ? "—" : `${x > 0 ? "+" : x < 0 ? "−" : ""}${Math.abs(x).toFixed(1)}%`);

export function greeting(now = new Date()) {
  const h = now.getHours();
  return h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening";
}
