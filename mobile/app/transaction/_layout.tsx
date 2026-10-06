import { Stack } from "expo-router";

import { colors } from "@/constants/theme";

export default function TransactionLayout() {
  return (
    <Stack screenOptions={{
      headerTintColor: colors.primary,
      headerTitleStyle: { color: colors.text },
      headerStyle: { backgroundColor: colors.surface },
      contentStyle: { backgroundColor: colors.background },
    }}>
      <Stack.Screen name="new" options={{ title: "Add transaction", presentation: "modal" }} />
      <Stack.Screen name="[id]" options={{ title: "Transaction" }} />
      <Stack.Screen name="edit/[id]" options={{ title: "Edit transaction" }} />
    </Stack>
  );
}
