import { router, type Href } from "expo-router";

/** Leave a pushed screen: back if there is history (normal case), else to `fallback` (deep link). */
export const leaveTo = (fallback: Href) => (router.canGoBack() ? router.back() : router.replace(fallback));

/** Leave a transaction screen. */
export const leave = () => leaveTo("/transactions");
