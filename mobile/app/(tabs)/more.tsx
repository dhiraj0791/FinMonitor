import { Ionicons } from "@expo/vector-icons";
import { router, type Href } from "expo-router";
import type { ComponentProps } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { AppHeader } from "@/components/layout/AppHeader";
import { ScreenContainer } from "@/components/layout/ScreenContainer";
import { SecondaryButton } from "@/components/ui/Button";
import { Avatar } from "@/components/profile/Avatar";
import { Card } from "@/components/ui/Card";
import { colors, sizes, spacing, typography } from "@/constants/theme";
import { useAuth } from "@/hooks/useAuth";
import { useBudgetStatus } from "@/hooks/useBudgetStatus";
import { thisMonth } from "@/utils/format";

function Entry({ icon, title, subtitle, href, testID, badge }: {
  icon: ComponentProps<typeof Ionicons>["name"]; title: string; subtitle: string; href: Href; testID: string; badge?: number;
}) {
  return (
    <Pressable onPress={() => router.push(href)} accessibilityRole="button" accessibilityLabel={`${title}. ${subtitle}`} testID={testID}
               style={({ pressed }) => [styles.entry, pressed && styles.pressed]}>
      <Ionicons name={icon} size={sizes.iconMd} color={colors.primary} />
      <View style={styles.flex}>
        <Text style={styles.entryTitle}>{title}</Text>
        <Text style={styles.muted}>{subtitle}</Text>
      </View>
      {!!badge && <View style={styles.badge} testID={`${testID}-badge`}><Text style={styles.badgeText}>{badge > 9 ? "9+" : badge}</Text></View>}
      <Ionicons name="chevron-forward" size={18} color={colors.textMuted} />
    </Pressable>
  );
}

export default function More() {
  const { user, signOut } = useAuth();
  // Categories over budget this month: the badge on Notifications.
  const alerts = (useBudgetStatus(thisMonth()).data?.categories ?? []).filter((c) => c.status === "exceeded").length;
  return (
    <ScreenContainer edges={["top"]}>
      <AppHeader title="More" subtitle="Insights, profile and settings" />
      {user && (
        <Card>
          <View style={styles.who}>
            <Avatar size={56} />
            <View style={styles.flex}>
              <Text style={styles.name} testID="profile-name">{user.name}</Text>
              <Text style={styles.muted} testID="profile-email">{user.email}</Text>
            </View>
          </View>
          <Entry icon="person-circle-outline" title="Profile" subtitle="Photo, name, email, password, your data" href="/profile" testID="open-profile" />
          <Entry icon="notifications-outline" title="Notifications" subtitle="Budgets you have gone over this month" href="/notifications"
                 testID="open-notifications" badge={alerts} />
        </Card>
      )}
      {/* Reviewer tools appear only for the server's "reviewer" role (GET /api/auth/me). A fifth tab would
          truncate "Transactions" on 320-360dp phones. Visibility is a convenience: the server authorises
          every reviewer request itself (403 otherwise). */}
      {user?.role === "reviewer" && (
        <Card testID="reviewer-tools">
          <Text style={styles.section}>Reviewer</Text>
          <Entry icon="shield-checkmark-outline" title="Review feedback" subtitle="Approve or reject users' classification feedback" href="/review" testID="open-review" />
        </Card>
      )}
      <Card>
        <Entry icon="stats-chart-outline" title="Analytics" subtitle="Trends, categories, recurring and unusual spending" href="/analytics" testID="open-analytics" />
        <Entry icon="trending-up-outline" title="Predictions" subtitle="Predict this month's spending" href="/predictions" testID="open-predictions" />
      </Card>
      <SecondaryButton title="Sign out" onPress={signOut} />
    </ScreenContainer>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, minWidth: 0 },
  who: { flexDirection: "row", alignItems: "center", gap: spacing.md },
  badge: { minWidth: 22, height: 22, paddingHorizontal: 6, borderRadius: 11, alignItems: "center", justifyContent: "center", backgroundColor: colors.danger },
  badgeText: { ...typography.caption, fontWeight: "700", color: colors.onPrimary },
  name: { ...typography.heading, color: colors.text },
  muted: { ...typography.body, color: colors.textMuted },
  entry: { flexDirection: "row", alignItems: "center", gap: spacing.md, minHeight: sizes.touchTarget + 8, paddingVertical: spacing.sm },
  pressed: { opacity: 0.6 },
  entryTitle: { ...typography.body, fontWeight: "600", color: colors.text },
  section: { ...typography.label, color: colors.textMuted, textTransform: "uppercase" },
});
