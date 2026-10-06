import { router } from "expo-router";
import { useRef, useState } from "react";
import { StyleSheet, Text, View, type TextInput as RNTextInput } from "react-native";

import { Banner } from "@/components/feedback/StateViews";
import { AppHeader } from "@/components/layout/AppHeader";
import { ScreenContainer } from "@/components/layout/ScreenContainer";
import { Logo } from "@/components/ui/Logo";
import { PrimaryButton, SecondaryButton } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { TextInput } from "@/components/ui/TextInput";
import { colors, typography } from "@/constants/theme";
import { useAuth } from "@/hooks/useAuth";
import { fieldErrors, userMessage } from "@/services/api";
import { validateLogin, type AuthErrors } from "@/utils/authValidation";

export default function Login() {
  const { signIn, notice, clearNotice } = useAuth();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [errors, setErrors] = useState<AuthErrors>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const passwordRef = useRef<RNTextInput>(null);
  const submitting = useRef(false); // synchronous: two taps in one tick send one login

  const submit = async () => {
    if (submitting.current) return;
    const invalid = validateLogin({ email, password });
    setErrors(invalid);
    setServerError(null);
    if (Object.keys(invalid).length) return;
    submitting.current = true;
    setBusy(true);
    clearNotice();
    try {
      await signIn(email, password); // on success the route guard swaps to the tabs
    } catch (e) {
      setErrors(fieldErrors(e) ?? {});
      setServerError(userMessage(e));
      submitting.current = false;
      setBusy(false);
    }
  };

  const edit = (field: "email" | "password", set: (v: string) => void) => (v: string) => {
    set(v);
    if (errors[field]) setErrors(({ [field]: _, ...rest }) => rest);
  };

  return (
    <ScreenContainer center>
      <View style={styles.logo}><Logo size={64} withName /></View>
      <AppHeader title="Welcome back" subtitle="Sign in to FinMonitor" center />
      {!!notice && !serverError && <Banner tone="info" message={notice} />}
      {!!serverError && <Banner tone="error" message={serverError} />}
      <Card>
        <TextInput label="Email or username" value={email} onChangeText={edit("email", setEmail)} error={errors.email}
                   autoCapitalize="none" autoCorrect={false} autoComplete="username" textContentType="username"
                   returnKeyType="next" submitBehavior="submit"
                   onSubmitEditing={() => passwordRef.current?.focus()} editable={!busy} />
        <TextInput ref={passwordRef} label="Password" value={password} onChangeText={edit("password", setPassword)}
                   error={errors.password} secureTextEntry autoCapitalize="none" autoCorrect={false}
                   autoComplete="current-password" textContentType="password" returnKeyType="go"
                   onSubmitEditing={submit} editable={!busy} />
        <PrimaryButton title="Sign in" onPress={submit} loading={busy} disabled={!email || !password} />
        <SecondaryButton title="Forgot password?" onPress={() => router.push("/forgot-password")} disabled={busy} testID="forgot-password" />
      </Card>
      <Text style={styles.prompt}>Don't have an account?</Text>
      <SecondaryButton title="Create an account" onPress={() => router.replace("/register")} disabled={busy} />
    </ScreenContainer>
  );
}

const styles = StyleSheet.create({ logo: { alignItems: "center", paddingRight: 32 }, prompt: { ...typography.body, color: colors.textMuted, textAlign: "center" } });
