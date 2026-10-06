import { Image, StyleSheet, Text, View } from "react-native";

import { colors, spacing, typography } from "@/constants/theme";

/** The FinMonitor logo (the website's in-app logo), optionally with the app name beside it. */
export function Logo({ size = 48, withName = false }: { size?: number; withName?: boolean }) {
  return (
    <View style={styles.row} accessibilityLabel="FinMonitor" testID="logo">
      <Image source={require("../../assets/logo.png")} style={{ width: size, height: size }} resizeMode="contain" accessibilityIgnoresInvertColors />
      {withName && <Text style={styles.name}>FinMonitor</Text>}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", gap: spacing.md },
  name: { ...typography.display, fontSize: 34, lineHeight: 40, color: colors.text },
});
