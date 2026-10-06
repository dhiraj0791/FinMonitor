import { Stack } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { StyleSheet, View } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";

import { LoadingView } from "@/components/feedback/StateViews";
import { colors } from "@/constants/theme";
import { AuthProvider, useAuth } from "@/hooks/useAuth";
import { CurrencyProvider } from "@/hooks/useCurrency";

const styles = StyleSheet.create({ fill: { flex: 1, backgroundColor: colors.background } });
const header = {
  headerShown: true, headerTintColor: colors.primary, headerTitleStyle: { color: colors.text },
  headerStyle: { backgroundColor: colors.surface },
} as const;

function RootNavigator() {
  const { status } = useAuth();
  // The navigator mounts only once the session state is known, so the launch URL (deep link) is
  // resolved against the right guards instead of being dropped while the token is checked.
  if (status === "loading") return <View style={styles.fill}><LoadingView /></View>;
  // Protected groups: a deep link to a guarded route falls back to "/" (the auth gate),
  // so screens can't be reached in the wrong auth state.
  return (
    <Stack screenOptions={{ headerShown: false }}>
      <Stack.Screen name="index" />
      <Stack.Protected guard={status === "signedOut"}>
        <Stack.Screen name="(auth)" />
      </Stack.Protected>
      <Stack.Protected guard={status === "signedIn"}>
        <Stack.Screen name="(tabs)" />
        <Stack.Screen name="transaction" />
        <Stack.Screen name="budget" />
        <Stack.Screen name="import/[kind]" options={{ ...header, title: "Import CSV" }} />
        <Stack.Screen name="profile" options={{ ...header, title: "Profile" }} />
        <Stack.Screen name="notifications" options={{ ...header, title: "Notifications" }} />
        <Stack.Screen name="income" options={{ ...header, title: "Add income", presentation: "modal" }} />
        <Stack.Screen name="predictions" options={{ ...header, title: "Predictions" }} />
        <Stack.Screen name="analytics" options={{ ...header, title: "Analytics" }} />
        <Stack.Screen name="review" options={{ ...header, title: "Review feedback" }} />
      </Stack.Protected>
    </Stack>
  );
}

export default function RootLayout() {
  return (
    <SafeAreaProvider>
      <AuthProvider>
        <StatusBar style="dark" />
        <CurrencyProvider>
          <RootNavigator />
        </CurrencyProvider>
      </AuthProvider>
    </SafeAreaProvider>
  );
}
