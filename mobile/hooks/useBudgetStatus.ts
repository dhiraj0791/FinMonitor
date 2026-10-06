import { useFocusEffect } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";

import { financeVersion } from "@/hooks/financeVersion";
import { userMessage } from "@/services/api";
import { budgetsApi } from "@/services/finance";
import type { BudgetStatus } from "@/types/api";
import type { YearMonth } from "@/utils/format";

/**
 * GET /api/budgets/status for ONE month: one request per month change (no history is loaded).
 * Refetches on focus after any mutation (budget / transaction / import), newest request wins.
 */
export function useBudgetStatus(period: YearMonth) {
  const [data, setData] = useState<BudgetStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const seq = useRef(0);
  const loadedVersion = useRef(-1);
  const periodRef = useRef(period);
  periodRef.current = period;

  const load = useCallback(async (pull = false) => {
    const id = ++seq.current;
    loadedVersion.current = financeVersion();
    if (pull) setRefreshing(true);
    else setLoading(true);
    try {
      const res = await budgetsApi.status(periodRef.current);
      if (id !== seq.current) return; // an older month's answer must not replace the selected month
      setData(res);
      setError(null);
    } catch (e) {
      if (id !== seq.current) return;
      setError(userMessage(e));
    }
    setLoading(false);
    setRefreshing(false);
  }, []);

  const key = `${period.year}-${period.month}`;
  const first = useRef(true);
  useEffect(() => {
    if (first.current) { first.current = false; return; } // the focus effect does the first load
    setData(null); // never show another month's figures under the new month's title
    void load();
  }, [key, load]);

  useFocusEffect(useCallback(() => {
    if (loadedVersion.current !== financeVersion()) void load();
  }, [load]));

  return { data, error, loading, refreshing, refresh: () => load(true), retry: () => load() };
}
