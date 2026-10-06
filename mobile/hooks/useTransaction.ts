import { useFocusEffect, useLocalSearchParams } from "expo-router";
import { useCallback, useRef, useState } from "react";

import { financeVersion } from "@/hooks/financeVersion";
import { ApiError, userMessage } from "@/services/api";
import { transactionsApi } from "@/services/finance";
import type { Transaction } from "@/types/api";

/** The route's transaction, fetched fresh from GET /api/transactions/{id} (the server decides ownership:
 *  another user's id is a 404). Refetches on focus after any mutation, e.g. returning from Edit. */
export function useTransaction() {
  const { id: raw } = useLocalSearchParams<{ id: string }>();
  const id = /^\d+$/.test(raw ?? "") ? Number(raw) : null;
  const [data, setData] = useState<Transaction | null>(null);
  const [error, setError] = useState<string | null>(id === null ? "Transaction not found" : null);
  const loadedVersion = useRef(-1);

  const load = useCallback(async () => {
    if (id === null) return;
    loadedVersion.current = financeVersion();
    setError(null);
    try {
      setData(await transactionsApi.get(id));
    } catch (e) {
      setData(null);
      setError(e instanceof ApiError && e.status === 404 ? "Transaction not found" : userMessage(e));
    }
  }, [id]);

  useFocusEffect(useCallback(() => {
    if (loadedVersion.current !== financeVersion()) void load();
  }, [load]));

  return { id, data, error, reload: load };
}
