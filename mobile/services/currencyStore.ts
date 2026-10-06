import * as SecureStore from "expo-secure-store";
import { Platform } from "react-native";

const KEY = "finmonitor.currency";

// Same approach as the token store: SecureStore on devices, memory only in the web preview.
let webValue: string | null = null;

/** The display currency the user picked (an ISO 4217 code), or null when none was saved. */
export const currencyStore = Platform.OS === "web"
  ? { get: async () => webValue, set: async (code: string) => { webValue = code; } }
  : { get: () => SecureStore.getItemAsync(KEY), set: (code: string) => SecureStore.setItemAsync(KEY, code) };
