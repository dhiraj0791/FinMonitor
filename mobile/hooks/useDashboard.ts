import { useFocusEffect } from "expo-router";
import { useCallback, useRef, useState } from "react";

import { financeVersion } from "@/hooks/financeVersion";
import { userMessage } from "@/services/api";
import { analyticsApi, budgetsApi, transactionsApi } from "@/services/finance";
import type { BudgetStatus, Overview, Transaction } from "@/types/api";

export const RECENT_LIMIT = 5;
/** Returning to Home refetches only if the data is older than this; pull-to-refresh always refetches. */
export const STALE_MS = 60_000;

/** One dashboard resource. On a failed refresh the previous data is kept and `error` is set. */
export interface Section<T> { data: T | null; error: string | null }
const empty = { data: null, error: null };

interface State { overview: Section<Overview>; budgets: Section<BudgetStatus>; recent: Section<Transaction[]> }

// ponytail: plain component state. Nothing is persisted (financial data never touches disk), and the
// 60s staleness check is the whole cache. Add a shared query cache when other screens reuse this data.
export function useDashboard() {
  const [state, setState] = useState<State>({ overview: empty, budgets: empty, recent: empty });
  const [loaded, setLoaded] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const seq = useRef(0);
  const loadedAt = useRef(0);
  const inFlight = useRef(false);
  const loadedVersion = useRef(-1);

  const load = useCallback(async (pull: boolean) => {
    const id = ++seq.current;
    inFlight.current = true;
    loadedVersion.current = financeVersion(); // a mutation during this load triggers another on next focus
    if (pull) setRefreshing(true);
    // Independent resources, fetched concurrently: 3 requests per load.
    const [o, b, r] = await Promise.allSettled([
      analyticsApi.overview(), budgetsApi.status(), transactionsApi.recent(RECENT_LIMIT),
    ]);
    if (id !== seq.current) return; // a newer load started: never let an older response overwrite it
    const merge = <T,>(prev: Section<T>, res: PromiseSettledResult<T>): Section<T> =>
      res.status === "fulfilled" ? { data: res.value, error: null } : { data: prev.data, error: userMessage(res.reason) };
    setState((s) => ({ overview: merge(s.overview, o), budgets: merge(s.budgets, b), recent: merge(s.recent, r) }));
    loadedAt.current = Date.now();
    inFlight.current = false;
    setLoaded(true);
    setRefreshing(false);
  }, []);

  // Mount + every return to Home (tab switch, back navigation): only when stale or after a transaction
  // was created / edited / deleted (financeVersion), and not already loading.
  useFocusEffect(useCallback(() => {
    const changed = loadedVersion.current !== financeVersion();
    if (!inFlight.current && (changed || Date.now() - loadedAt.current > STALE_MS)) void load(false);
  }, [load]));

  return { ...state, loaded, refreshing, refresh: useCallback(() => load(true), [load]) };
}
