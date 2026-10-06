import { useCallback, useEffect, useRef, useState } from "react";

/** Loads data from an API call; re-runs when `deps` change or `reload()` is called. */
export function useApi<T>(fn: () => Promise<T>, deps: unknown[] = []) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(fn, deps);

  const latest = useRef(0);   // only the newest request may update the state (typing "2026" must not end on the answer for "2")

  const reload = useCallback(() => {
    const mine = ++latest.current;
    setLoading(true);
    setError(null);
    load()
      .then((d) => { if (mine === latest.current) setData(d); })
      .catch((e: Error) => { if (mine === latest.current) setError(e.message); })
      .finally(() => { if (mine === latest.current) setLoading(false); });
  }, [load]);

  useEffect(reload, [reload]);

  return { data, error, loading, reload };
}
