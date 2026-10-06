// ponytail: a module-level counter instead of a global store. Every successful transaction
// mutation bumps it; screens remember the version they loaded and refetch on focus when it moved.
// Swap for a query cache (e.g. TanStack Query) if many screens start sharing data.
let version = 0;

export const financeVersion = () => version;

/** Call after a successful create / update / delete so Home and the list refetch on next focus. */
export const markFinanceChanged = () => { version += 1; };
