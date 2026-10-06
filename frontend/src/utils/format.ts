// Display currency only: amounts are shown with this currency's symbol; nothing is converted.
export const CURRENCIES = [
  { code: "INR", label: "Indian Rupee (₹)" },
  { code: "USD", label: "US Dollar ($)" },
  { code: "EUR", label: "Euro (€)" },
  { code: "GBP", label: "British Pound (£)" },
  { code: "JPY", label: "Japanese Yen (¥)" },
  { code: "AED", label: "UAE Dirham (د.إ)" },
  { code: "AUD", label: "Australian Dollar (A$)" },
  { code: "CAD", label: "Canadian Dollar (C$)" },
  { code: "SGD", label: "Singapore Dollar (S$)" },
] as const;

const DEFAULT_CURRENCY = import.meta.env.VITE_CURRENCY ?? "INR";
export const getCurrency = () => {
  try {
    const saved = localStorage.getItem("currency");
    return CURRENCIES.some((c) => c.code === saved) ? (saved as string) : DEFAULT_CURRENCY;
  } catch {
    return DEFAULT_CURRENCY;   // storage blocked: use the default
  }
};
export const setCurrency = (code: string) => {
  try { localStorage.setItem("currency", code); } catch { /* ignore: keeps the default */ }
};

const currency = new Intl.NumberFormat(undefined, { style: "currency", currency: getCurrency() });

export const formatMoney = (n: number) => currency.format(n);

export const monthLabel = (year: number, month: number) =>
  new Date(year, month - 1).toLocaleString(undefined, { month: "short", year: "numeric" });

export const MONTH_OPTIONS = Array.from({ length: 12 }, (_, i) => ({
  value: String(i + 1),
  label: new Date(2000, i).toLocaleString(undefined, { month: "long" }),
}));

export const titleCase = (s: string) => s.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());

export const todayISO = () => new Date().toLocaleDateString("en-CA"); // local YYYY-MM-DD

const MODEL_NAMES: Record<string, string> = {
  last_month: "Last-month baseline",
  moving_average_3: "3-month moving average",
  linear_regression: "Linear Regression",
  random_forest: "Random Forest",
  random_forest_per_category: "Random Forest (one per category)",
};
export const modelLabel = (type: string) => MODEL_NAMES[type] ?? titleCase(type);

export const totalMethodLabel = (method: string) =>
  method === "sum_of_categories" ? "sum of category predictions" : `direct ${modelLabel(method.replace("direct:", ""))} prediction`;

/** Signed difference with an explicit +/−, e.g. "+₹400.00" or "−₹200.00". */
export const formatSigned = (n: number) => (n > 0 ? "+" : n < 0 ? "−" : "") + formatMoney(Math.abs(n));
