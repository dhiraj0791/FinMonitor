import { useFocusEffect } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";

import { financeVersion } from "@/hooks/financeVersion";
import { userMessage } from "@/services/api";

export const FRESH_MS = 60_000;

// ponytail: an in-memory map, not a query library. It lets a pushed screen (Analytics, Predictions)
// reopen within FRESH_MS without refetching. Memory only (never disk), and cleared on sign-out and
// whenever a session starts, so one user can never see another user's cached data.
type Entry = { data: unknown; at: number; version: number };
const cache = new Map<string, Entry>();
// Bumped on every clear (sign-out, new session). A request that was already in flight when the session
// ended must not write its (previous user's) answer into the next session's cache.
let epoch = 0;
export const clearResourceCache = () => { cache.clear(); epoch += 1; };
const fresh = (e: Entry | undefined) => !!e && e.version === financeVersion() && Date.now() - e.at < FRESH_MS;

/**
 * One independently loaded server resource (e.g. one analytics section).
 * - sections using separate hooks load concurrently and fail independently
 * - `key` identifies the resource + its parameters: a change refetches this resource only
 *   (or reuses a fresh cached answer for those parameters)
 * - on open / revisit it refetches only after a transaction / budget / import change
 *   (financeVersion) or after FRESH_MS; otherwise 0 requests
 * - newest request wins; a failed refresh keeps the previous data and sets `error`
 */
export function useResource<T>(load: () => Promise<T>, key: string) {
  const [data, setDataState] = useState<T | null>(() => (cache.get(key)?.data as T) ?? null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(() => !cache.has(key));
  const seq = useRef(0);
  const loadRef = useRef(load);
  loadRef.current = load;
  const keyRef = useRef(key);
  keyRef.current = key;
  const mountedIn = useRef(epoch); // the session this screen instance belongs to

  const run = useCallback(async () => {
    const id = ++seq.current;
    const k = keyRef.current;
    const version = financeVersion();
    const startedIn = epoch;
    setLoading(true);
    try {
      const res = await loadRef.current();
      if (startedIn !== epoch) return; // the session changed while this was in flight: drop it entirely
      if (id !== seq.current) return;
      cache.set(k, { data: res, at: Date.now(), version });
      setDataState(res);
      setError(null);
    } catch (e) {
      if (startedIn !== epoch || id !== seq.current) return;
      setError(userMessage(e));
    }
    setLoading(false);
  }, []);

  const first = useRef(true);
  useEffect(() => {
    if (first.current) { first.current = false; return; } // the focus effect does the first load
    const hit = cache.get(key);
    setDataState((hit?.data as T) ?? null); // never show the previous parameters' data under the new ones
    setError(null);
    if (fresh(hit)) { seq.current++; setLoading(false); } else void run();
  }, [key, run]);

  useFocusEffect(useCallback(() => {
    if (!fresh(cache.get(keyRef.current))) void run();
  }, [run]));

  /** Replace the data locally (e.g. from a POST response) and keep the cache in step. */
  const setData = useCallback((d: T) => {
    if (mountedIn.current !== epoch) return; // e.g. a POST that finished after sign-out
    seq.current++;
    cache.set(keyRef.current, { data: d, at: Date.now(), version: financeVersion() });
    setDataState(d);
    setError(null);
    setLoading(false);
  }, []);

  return { data, error, loading, reload: run, setData };
}
