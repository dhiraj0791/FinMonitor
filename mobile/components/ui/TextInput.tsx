import { useState, type Ref } from "react";
import { Pressable, TextInput as RNTextInput, StyleSheet, Text, View, type TextInputProps } from "react-native";

import { colors, radius, sizes, spacing, typography } from "@/constants/theme";

type Props = TextInputProps & { label: string; error?: string | null; ref?: Ref<RNTextInput> };

/**
 * Labelled text field. The label doubles as the accessibility label; errors are announced.
 * Password fields (secureTextEntry) get a Show/Hide toggle.
 */
export function TextInput({ label, error, style, onFocus, onBlur, secureTextEntry, ...rest }: Props) {
  const [focused, setFocused] = useState(false);
  const [revealed, setRevealed] = useState(false);
  return (
    <View style={styles.wrap}>
      <Text style={styles.label}>{label}</Text>
      <View>
        <RNTextInput
          accessibilityLabel={label}
          accessibilityHint={error ?? undefined}
          placeholderTextColor={colors.textMuted}
          secureTextEntry={secureTextEntry && !revealed}
          style={[styles.input, secureTextEntry && styles.withToggle, focused && styles.focused, !!error && styles.invalid, style]}
          onFocus={(e) => { setFocused(true); onFocus?.(e); }}
          onBlur={(e) => { setFocused(false); onBlur?.(e); }}
          {...rest}
        />
        {secureTextEntry && (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={revealed ? `Hide ${label.toLowerCase()}` : `Show ${label.toLowerCase()}`}
            onPress={() => setRevealed((v) => !v)}
            style={styles.toggle}
            hitSlop={4}
          >
            <Text style={styles.toggleText}>{revealed ? "Hide" : "Show"}</Text>
          </Pressable>
        )}
      </View>
      {!!error && <Text style={styles.error} accessibilityLiveRegion="polite">{error}</Text>}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: spacing.xs, alignSelf: "stretch" },
  label: { ...typography.label, color: colors.text },
  input: {
    ...typography.body,
    minHeight: sizes.inputHeight,
    paddingHorizontal: spacing.md,
    borderWidth: 1,
    borderColor: colors.borderStrong,
    borderRadius: radius.md,
    backgroundColor: colors.surface,
    color: colors.text,
  },
  withToggle: { paddingRight: 64 },
  focused: { borderColor: colors.primary, borderWidth: 2 },
  invalid: { borderColor: colors.danger },
  toggle: {
    position: "absolute", right: 0, top: 0, bottom: 0,
    minWidth: sizes.touchTarget, paddingHorizontal: spacing.md, justifyContent: "center",
  },
  toggleText: { ...typography.label, color: colors.primary },
  error: { ...typography.caption, color: colors.danger },
});
