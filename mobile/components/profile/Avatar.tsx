import { useState } from "react";
import { Image, StyleSheet, Text, View } from "react-native";

import { colors } from "@/constants/theme";
import { useAuth } from "@/hooks/useAuth";
import { authApi } from "@/services/auth";

/** The user's profile photo (fetched with the login header), or their first initial when there is none. */
export function Avatar({ size = 48 }: { size?: number }) {
  const { user, avatarVersion } = useAuth();
  const [failed, setFailed] = useState(false);
  const round = { width: size, height: size, borderRadius: size / 2 };
  if (user?.has_avatar && !failed) {
    return (
      <Image
        key={avatarVersion}
        source={authApi.avatarSource(avatarVersion)}
        style={[styles.photo, round]}
        onError={() => setFailed(true)}   // unreadable photo: fall back to the initial
        accessibilityLabel="Profile photo"
        testID="avatar-photo"
      />
    );
  }
  return (
    <View style={[styles.initial, round]} accessibilityLabel="Profile photo placeholder" testID="avatar-initial">
      <Text style={[styles.letter, { fontSize: size * 0.42 }]}>{(user?.name ?? "?").charAt(0).toUpperCase()}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  photo: { backgroundColor: colors.border },
  initial: { backgroundColor: colors.primary, alignItems: "center", justifyContent: "center" },
  letter: { color: colors.onPrimary, fontWeight: "700" },
});
