import { Pressable, StyleSheet, Text, View } from "react-native";

import { colors, radius, sizes, spacing, typography } from "@/constants/theme";

type Option<T> = { value: T; label: string };

// 40dp chips + 4dp slop on each side = the 48dp touch target.
const HIT_SLOP = (sizes.touchTarget - 40) / 2;

/**
 * Single-choice chips: a touch-friendly replacement for a dropdown when the options are few and
 * fixed (type, category, payment method). Wraps onto new lines; never scrolls sideways.
 */
export function ChipGroup<T extends string | null>({ label, options, value, onChange, error, testID }: {
  label: string; options: Option<T>[]; value: T; onChange: (v: T) => void; error?: string | null; testID?: string;
}) {
  return (
    <View style={styles.wrap} testID={testID}>
      <Text style={styles.label} nativeID={testID && `${testID}-label`}>{label}</Text>
      <View style={styles.row} accessibilityRole="radiogroup" accessibilityLabel={label}>
        {options.map((o) => {
          const on = o.value === value;
          return (
            <Pressable key={String(o.value)} onPress={() => onChange(o.value)} hitSlop={HIT_SLOP}
              accessibilityRole="radio" accessibilityState={{ checked: on }} accessibilityLabel={`${label}: ${o.label}`}
              style={({ pressed }) => [styles.chip, on && styles.on, pressed && !on && styles.pressed]}>
              <Text style={[styles.text, on && styles.textOn]}>{o.label}</Text>
            </Pressable>
          );
        })}
      </View>
      {!!error && <Text style={styles.error} accessibilityLiveRegion="polite">{error}</Text>}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: spacing.xs, alignSelf: "stretch" },
  label: { ...typography.label, color: colors.text },
  row: { flexDirection: "row", flexWrap: "wrap", gap: spacing.sm },
  chip: {
    minHeight: 40, paddingHorizontal: spacing.md, justifyContent: "center",
    borderRadius: radius.pill, borderWidth: 1, borderColor: colors.borderStrong, backgroundColor: colors.surface,
  },
  on: { backgroundColor: colors.primary, borderColor: colors.primary },
  pressed: { backgroundColor: colors.primarySoft },
  text: { ...typography.label, color: colors.text },
  textOn: { color: colors.onPrimary },
  error: { ...typography.caption, color: colors.danger },
});

