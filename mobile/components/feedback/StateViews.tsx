import { Ionicons } from "@expo/vector-icons";
import type { ComponentProps } from "react";
import { ActivityIndicator, StyleSheet, Text, View } from "react-native";

import { PrimaryButton } from "@/components/ui/Button";
import { colors, radius, sizes, spacing, typography } from "@/constants/theme";

/** Shared loading / empty / error states for every data screen. They never show placeholder numbers. */

export function LoadingView({ message = "Loading..." }: { message?: string }) {
  return (
    <View style={styles.center} accessibilityRole="progressbar" accessibilityLabel={message}>
      <ActivityIndicator size="large" color={colors.primary} />
      <Text style={styles.muted}>{message}</Text>
    </View>
  );
}

type IconName = ComponentProps<typeof Ionicons>["name"];

export function EmptyState({ title = "No data available", message, icon = "file-tray-outline" }:
  { title?: string; message?: string; icon?: IconName }) {
  return (
    <View style={styles.center}>
      <Ionicons name={icon} size={sizes.iconLg} color={colors.textMuted} />
      <Text style={styles.title}>{title}</Text>
      {!!message && <Text style={styles.muted}>{message}</Text>}
    </View>
  );
}

export function ErrorState({ message, onRetry }: { message?: string; onRetry?: () => void }) {
  return (
    <View style={styles.center} accessibilityLiveRegion="polite">
      <Ionicons name="alert-circle-outline" size={sizes.iconLg} color={colors.danger} />
      <Text style={styles.title}>Something went wrong</Text>
      {!!message && <Text style={styles.muted}>{message}</Text>}
      {onRetry && <View style={styles.action}><PrimaryButton title="Try Again" onPress={onRetry} /></View>}
    </View>
  );
}

/** Inline form-level message (server error, session expired). Announced to screen readers. */
export function Banner({ tone, message }: { tone: "error" | "info"; message: string }) {
  const error = tone === "error";
  return (
    <View style={[styles.banner, error ? styles.bannerError : styles.bannerInfo]}
          accessibilityRole="alert" accessibilityLiveRegion="assertive" testID={`banner-${tone}`}>
      <Ionicons name={error ? "alert-circle" : "information-circle"} size={sizes.iconMd}
                color={error ? colors.danger : colors.primary} />
      <Text style={styles.bannerText}>{message}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  banner: { flexDirection: "row", alignItems: "flex-start", gap: spacing.sm, padding: spacing.md, borderRadius: radius.md },
  bannerError: { backgroundColor: colors.dangerSoft },
  bannerInfo: { backgroundColor: colors.primarySoft },
  bannerText: { ...typography.body, color: colors.text, flex: 1, flexShrink: 1 },
  center: { flexGrow: 1, alignItems: "center", justifyContent: "center", gap: spacing.sm, padding: spacing.xl },
  title: { ...typography.heading, color: colors.text, textAlign: "center" },
  muted: { ...typography.body, color: colors.textMuted, textAlign: "center" },
  action: { marginTop: spacing.md, alignSelf: "stretch" },
});
