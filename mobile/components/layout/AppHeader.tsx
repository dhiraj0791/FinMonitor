import { StyleSheet, Text, View } from "react-native";

import { colors, spacing, typography } from "@/constants/theme";

export function AppHeader({ title, subtitle, center = false }: { title: string; subtitle?: string; center?: boolean }) {
  return (
    <View style={styles.wrap}>
      <Text style={[styles.title, center && styles.centered]} accessibilityRole="header">{title}</Text>
      {!!subtitle && <Text style={[styles.subtitle, center && styles.centered]}>{subtitle}</Text>}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: spacing.xs },
  centered: { textAlign: "center" },
  title: { ...typography.title, color: colors.text },
  subtitle: { ...typography.body, color: colors.textMuted },
});
