import type { ReactNode } from "react";
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, View, type RefreshControlProps } from "react-native";
import { SafeAreaView, type Edge } from "react-native-safe-area-context";

import { colors, sizes, spacing } from "@/constants/theme";

type Props = {
  children: ReactNode;
  /** Tab screens skip "bottom": the tab bar already pads for the home indicator / nav bar. */
  edges?: Edge[];
  /** false for screens that manage their own scrolling (e.g. a FlatList in later phases). */
  scroll?: boolean;
  refreshControl?: React.ReactElement<RefreshControlProps>;
  /** Centre the content vertically (sign-in / sign-up). A long form still scrolls. */
  center?: boolean;
};

/**
 * Every screen's outer shell: safe areas, keyboard avoidance, vertical scrolling, and a centred
 * max-width column so content never stretches edge-to-edge on large phones or in landscape.
 */
export function ScreenContainer({ children, edges = ["top", "bottom"], scroll = true, refreshControl, center = false }: Props) {
  const body = <View style={[styles.column, center && styles.centered]}>{children}</View>;
  return (
    <SafeAreaView edges={edges} style={styles.safe}>
      {/* Android resizes the window for the keyboard (app.json softwareKeyboardLayoutMode). */}
      <KeyboardAvoidingView style={styles.fill} behavior={Platform.OS === "ios" ? "padding" : undefined}>
        {scroll ? (
          <ScrollView
            testID="screen-scroll"
            contentContainerStyle={styles.scrollContent}
            keyboardShouldPersistTaps="handled"
            refreshControl={refreshControl}
          >
            {body}
          </ScrollView>
        ) : (
          <View style={[styles.fill, styles.scrollContent]}>{body}</View>
        )}
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.background },
  fill: { flex: 1 },
  scrollContent: { flexGrow: 1, paddingHorizontal: spacing.lg, paddingVertical: spacing.lg },
  centered: { justifyContent: "center" },
  column: { flexGrow: 1, width: "100%", maxWidth: sizes.maxContentWidth, alignSelf: "center", gap: spacing.lg },
});
