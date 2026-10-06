import { useFocusEffect } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";

import { PAGE_SIZE, pageCount } from "@/components/ui/Pagination";
import { financeVersion } from "@/hooks/financeVersion";
import { userMessage } from "@/services/api";
import { transactionsApi } from "@/services/finance";
import type { Category, Transaction, TransactionFilters, TransactionType } from "@/types/api";

export { PAGE_SIZE };

/** Filters the server supports (GET /api/transactions). Search and payment method are applied
 *  on the device to the page being shown, because the API has no parameters for them. */
export interface ServerFilters {
  month: { year: number; month: number } | null;
  category: Category | null;
  type: TransactionType | null;
}

const pad = (n: number) => String(n).padStart(2, "0");
/** Inclusive first/last calendar day of a month, as the API's start_date / end_date. */
export function monthRange(year: number, month: number) {
  const last = new Date(year, month, 0).getDate();
  return { start_date: `${year}-${pad(month)}-01`, end_date: `${year}-${pad(month)}-${pad(last)}` };
}

function toQuery(f: ServerFilters, page: number): TransactionFilters {
  return {
    ...(f.month && monthRange(f.month.year, f.month.month)),
    ...(f.category && { category: f.category }),
    ...(f.type && { transaction_type: f.type }),
    limit: PAGE_SIZE,
    offset: (page - 1) * PAGE_SIZE,
  };
}

/** One page (10 rows) of transactions at a time; `total` is how many match the filters in all. */
export function useTransactions(filters: ServerFilters) {
  const [items, setItems] = useState<Transaction[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPageState] = useState(1);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const gen = useRef(0);             // bumps on every load; stale responses are dropped
  const loadedVersion = useRef(-1);
  const filtersRef = useRef(filters);
  filtersRef.current = filters;
  const pageRef = useRef(1);

  const load = useCallback(async (target: number, pull = false) => {
    const id = ++gen.current;
    loadedVersion.current = financeVersion();
    if (pull) setRefreshing(true);
    try {
      const res = await transactionsApi.page(toQuery(filtersRef.current, target));
      if (id !== gen.current) return;
      // Deleting the last row of the last page leaves it empty: step back one page.
      if (res.items.length === 0 && target > 1 && res.total > 0) {
        void load(Math.min(target - 1, pageCount(res.total)), pull);
        return;
      }
      pageRef.current = target;
      setPageState(target);
      setItems(res.items);
      setTotal(res.total);
      setError(null);
    } catch (e) {
      if (id !== gen.current) return;
      setError(userMessage(e)); // earlier rows stay visible on a failed refresh
    }
    setLoaded(true);
    setRefreshing(false);
  }, []);

  const setPage = useCallback((p: number) => { void load(p); }, [load]);

  // Server-side filters changed: back to the first page.
  const key = JSON.stringify(filters);
  const first = useRef(true);
  useEffect(() => {
    if (first.current) { first.current = false; return; } // the focus effect does the first load
    setLoaded(false);
    void load(1);
  }, [key, load]);

  // First visit, and returning after a create / edit / delete anywhere in the app: same page again.
  useFocusEffect(useCallback(() => {
    if (loadedVersion.current !== financeVersion()) void load(pageRef.current);
  }, [load]));

  return {
    items, total, page, loaded, error, refreshing,
    setPage, refresh: () => load(pageRef.current, true), retry: () => load(pageRef.current),
  };
}
