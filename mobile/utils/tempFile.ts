import { File, Paths } from "expo-file-system";
import { Platform } from "react-native";

/**
 * True only for the document picker's private copies: file:// URIs inside this app's cache folder,
 * under the picker's own "DocumentPicker" subfolder (copyToCacheDirectory: true). Anything else
 * (user documents, content:// URIs, other app files, "..") is never treated as ours.
 */
export function isPickerCacheCopy(uri: string | undefined, cacheUri: string): boolean {
  if (!uri || !cacheUri || !uri.startsWith("file://") || uri.includes("..")) return false;
  const base = cacheUri.endsWith("/") ? cacheUri : `${cacheUri}/`;
  return uri.startsWith(base) && uri.slice(base.length).split("/").includes("DocumentPicker");
}

/**
 * Delete the picker's cache copy of a CSV as soon as it's no longer needed (cancel, another file,
 * import finished, screen closed), so financial data isn't kept on the device. Only paths that
 * isPickerCacheCopy accepts are touched; on web there is no copy (the browser File lives in memory).
 */
export function discardPickedFile(uri: string | undefined) {
  if (Platform.OS === "web") return;
  try {
    if (!isPickerCacheCopy(uri, Paths.cache.uri)) return;
    const f = new File(uri!);
    if (f.exists) f.delete();
  } catch {
    // Best effort: the OS clears the app cache anyway.
  }
}
