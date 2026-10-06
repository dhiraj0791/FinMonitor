import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { Fragment } from "react";

import { currencyStore } from "@/services/currencyStore";
import { getDisplayCurrency, setDisplayCurrency } from "@/utils/format";

interface CurrencyState {
  code: string;
  /** Pick the symbol shown for every amount; remembered on this device. */
  setCode: (code: string) => void;
}

const CurrencyContext = createContext<CurrencyState | null>(null);

/**
 * Loads the saved display currency once, and re-renders the tree (by keying it) when it changes, so every
 * already-mounted screen formats its amounts again. formatMoney itself stays a plain function.
 */
export function CurrencyProvider({ children }: { children: ReactNode }) {
  const [code, setCodeState] = useState(getDisplayCurrency());

  useEffect(() => {
    currencyStore.get().then((saved) => {
      if (!saved) return;
      setDisplayCurrency(saved);
      setCodeState(getDisplayCurrency());
    }).catch(() => {}); // no saved choice: the default currency stays
  }, []);

  const setCode = useCallback((next: string) => {
    setDisplayCurrency(next);
    setCodeState(getDisplayCurrency());
    void currencyStore.set(getDisplayCurrency()).catch(() => {});
  }, []);

  const value = useMemo(() => ({ code, setCode }), [code, setCode]);
  return (
    <CurrencyContext.Provider value={value}>
      <Fragment key={code}>{children}</Fragment>
    </CurrencyContext.Provider>
  );
}

export function useCurrency(): CurrencyState {
  const ctx = useContext(CurrencyContext);
  if (!ctx) throw new Error("useCurrency must be used inside <CurrencyProvider>");
  return ctx;
}
