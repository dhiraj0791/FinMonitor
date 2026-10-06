import { ActivityIndicator, Pressable, StyleSheet, Text, type PressableProps } from "react-native";

import { colors, radius, sizes, spacing, typography } from "@/constants/theme";

type Props = Omit<PressableProps, "children" | "style"> & { title: string; loading?: boolean };
type Variant = "primary" | "secondary" | "danger";

function Button({ title, loading, disabled, variant, ...rest }: Props & { variant: Variant }) {
  const filled = variant !== "secondary";
  const off = disabled || loading;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: !!off, busy: !!loading }}
      disabled={off}
      style={({ pressed }) => [styles.base, styles[variant], pressed && styles[`${variant}Pressed`], off && styles.disabled]}
      {...rest}
    >
      {loading
        ? <ActivityIndicator color={filled ? colors.onPrimary : colors.primary} />
        : <Text style={[styles.text, { color: filled ? colors.onPrimary : colors.primary }]}>{title}</Text>}
    </Pressable>
  );
}

export const PrimaryButton = (p: Props) => <Button variant="primary" {...p} />;
export const SecondaryButton = (p: Props) => <Button variant="secondary" {...p} />;
/** Destructive actions (delete). */
export const DangerButton = (p: Props) => <Button variant="danger" {...p} />;

const styles = StyleSheet.create({
  base: {
    minHeight: sizes.buttonHeight,
    paddingHorizontal: spacing.xl,
    borderRadius: radius.md,
    alignItems: "center",
    justifyContent: "center",
    alignSelf: "stretch",
  },
  primary: { backgroundColor: colors.primary },
  primaryPressed: { backgroundColor: colors.primaryPressed },
  secondary: { backgroundColor: colors.surface, borderWidth: 1.5, borderColor: colors.primary },
  secondaryPressed: { backgroundColor: colors.primarySoft },
  danger: { backgroundColor: colors.danger },
  dangerPressed: { backgroundColor: colors.dangerPressed },
  disabled: { opacity: 0.5 },
  text: { ...typography.label, fontSize: 16 },
});
