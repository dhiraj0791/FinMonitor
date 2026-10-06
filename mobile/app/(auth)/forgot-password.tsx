import { router } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { StyleSheet, Text, View, type TextInput as RNTextInput } from "react-native";

import { Banner } from "@/components/feedback/StateViews";
import { AppHeader } from "@/components/layout/AppHeader";
import { ScreenContainer } from "@/components/layout/ScreenContainer";
import { Logo } from "@/components/ui/Logo";
import { PrimaryButton, SecondaryButton } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { TextInput } from "@/components/ui/TextInput";
import { colors, typography } from "@/constants/theme";
import { fieldErrors, userMessage } from "@/services/api";
import { authApi } from "@/services/auth";
import { validateCode, validateEmail, validateNewPassword, type AuthErrors, type AuthField } from "@/utils/authValidation";

/** Forgot password in three steps: the account email, the emailed 6-digit code, then a new password + confirmation. */
export default function ForgotPassword() {
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [token, setToken] = useState<string | null>(null);
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [cooldown, setCooldown] = useState(0);
  const [errors, setErrors] = useState<AuthErrors>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const confirmRef = useRef<RNTextInput>(null);
  const working = useRef(false); // synchronous: a double tap sends one request

  useEffect(() => {
    if (cooldown <= 0) return;
    const t = setTimeout(() => setCooldown((c) => c - 1), 1000);
    return () => clearTimeout(t);
  }, [cooldown]);

  const clearError = (field: AuthField) => errors[field] && setErrors(({ [field]: _, ...rest }) => rest);

  const run = async (invalid: AuthErrors, fn: () => Promise<void>) => {
    if (working.current) return;
    setErrors(invalid);
    setServerError(null);
    if (Object.keys(invalid).length) return;
    working.current = true;
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      setErrors(fieldErrors(e) ?? {});
      setServerError(userMessage(e));
    } finally {
      working.current = false;
      setBusy(false);
    }
  };

  const sendCode = () => run(validateEmail(email), async () => {
    const res = await authApi.forgotStart(email.trim());
    setStep(2);
    setCode("");
    setCooldown(res.resend_in_seconds);
  });

  const verify = () => run(validateCode(code), async () => {
    setToken(await authApi.forgotVerify({ email: email.trim(), code: code.trim() }));
    setStep(3);
  });

  const reset = () => run(validateNewPassword({ password, confirm }), async () => {
    await authApi.forgotReset({ email: email.trim(), verification_token: token!, new_password: password });
    router.replace({ pathname: "/login" });
  });

  return (
    <ScreenContainer center>
      <View style={styles.logo}><Logo size={64} withName /></View>
      <AppHeader title="Forgot password" subtitle={`Step ${step} of 3 \u00b7 ${step === 1 ? "Enter the email of your account" : step === 2 ? "Enter the code we emailed you" : "Choose a new password"}`} center />
      {!!serverError && <Banner tone="error" message={serverError} />}

      {step === 1 && (
        <Card>
          <TextInput label="Email" value={email} error={errors.email} autoCapitalize="none" autoCorrect={false} autoComplete="email"
                     keyboardType="email-address" textContentType="emailAddress" returnKeyType="go" editable={!busy}
                     onChangeText={(v) => { setEmail(v); clearError("email"); }} onSubmitEditing={sendCode} />
          <PrimaryButton title="Send code" onPress={sendCode} loading={busy} disabled={!email} testID="send-reset-code" />
        </Card>
      )}

      {step === 2 && (
        <Card>
          <Text style={styles.body}>We emailed a 6-digit code to <Text style={styles.strong}>{email.trim()}</Text>. It expires in 10 minutes.</Text>
          <TextInput label="Verification code" value={code} error={errors.code} keyboardType="number-pad" maxLength={6}
                     autoComplete="one-time-code" textContentType="oneTimeCode" editable={!busy} placeholder="6-digit code"
                     onChangeText={(v) => { setCode(v.replace(/\D/g, "")); clearError("code"); }} onSubmitEditing={verify} />
          <PrimaryButton title="Verify code" onPress={verify} loading={busy} disabled={code.length !== 6} testID="verify-reset-code" />
          <SecondaryButton title={cooldown > 0 ? `Resend code in ${cooldown}s` : "Resend code"} onPress={sendCode}
                           disabled={busy || cooldown > 0} testID="resend-reset-code" />
          <SecondaryButton title="Change email" onPress={() => { setStep(1); setServerError(null); setErrors({}); }} disabled={busy} />
        </Card>
      )}

      {step === 3 && (
        <Card>
          <TextInput label="New password" value={password} error={errors.password} placeholder="At least 8 characters" maxLength={128}
                     secureTextEntry autoCapitalize="none" autoCorrect={false} autoComplete="new-password" textContentType="newPassword"
                     returnKeyType="next" submitBehavior="submit" editable={!busy}
                     onChangeText={(v) => { setPassword(v); clearError("password"); }} onSubmitEditing={() => confirmRef.current?.focus()} />
          <TextInput ref={confirmRef} label="Confirm new password" value={confirm} error={errors.confirm} maxLength={128}
                     secureTextEntry autoCapitalize="none" autoCorrect={false} autoComplete="new-password" textContentType="newPassword"
                     returnKeyType="go" editable={!busy}
                     onChangeText={(v) => { setConfirm(v); clearError("confirm"); }} onSubmitEditing={reset} />
          <PrimaryButton title="Reset password" onPress={reset} loading={busy} disabled={!password || !confirm} testID="reset-password" />
        </Card>
      )}

      <Text style={styles.prompt}>Remembered it?</Text>
      <SecondaryButton title="Sign in" onPress={() => router.replace("/login")} disabled={busy} />
    </ScreenContainer>
  );
}

const styles = StyleSheet.create({
  logo: { alignItems: "center", paddingRight: 32 },
  body: { ...typography.body, color: colors.text },
  strong: { fontWeight: "600" },
  prompt: { ...typography.body, color: colors.textMuted, textAlign: "center" },
});
