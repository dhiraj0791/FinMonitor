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
import { colors, spacing, typography } from "@/constants/theme";
import { useAuth } from "@/hooks/useAuth";
import { fieldErrors, userMessage } from "@/services/api";
import { authApi } from "@/services/auth";
import { validateAccount, validateCode, validatePerson, type AuthErrors, type AuthField } from "@/utils/authValidation";

/**
 * Registration in two steps. Step 1: first name, last name and email; a 6-digit code is emailed and must be
 * entered before moving on. Step 2: username and password. The server refuses the final call without the proof
 * the code check returned, so an unverified address cannot create an account.
 */
export default function Register() {
  const { register } = useAuth();
  const [step, setStep] = useState<1 | 2>(1);
  const [codeSent, setCodeSent] = useState(false);
  const [person, setPerson] = useState({ first_name: "", last_name: "", email: "" });
  const [code, setCode] = useState("");
  const [token, setToken] = useState<string | null>(null);
  const [account, setAccount] = useState({ username: "", password: "", confirm: "" });
  const [cooldown, setCooldown] = useState(0);
  const [errors, setErrors] = useState<AuthErrors>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const lastRef = useRef<RNTextInput>(null);
  const emailRef = useRef<RNTextInput>(null);
  const passwordRef = useRef<RNTextInput>(null);
  const confirmRef = useRef<RNTextInput>(null);
  const working = useRef(false); // synchronous: a double tap sends one request

  // Counts the resend wait down once a second.
  useEffect(() => {
    if (cooldown <= 0) return;
    const t = setTimeout(() => setCooldown((c) => c - 1), 1000);
    return () => clearTimeout(t);
  }, [cooldown]);

  const clearError = (field: AuthField) => errors[field] && setErrors(({ [field]: _, ...rest }) => rest);

  /** Runs one server step with the double-tap guard; shows the server's message (and its field errors) on failure. */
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

  const sendCode = () => run(validatePerson(person), async () => {
    const res = await authApi.registerStart({
      first_name: person.first_name.trim(), last_name: person.last_name.trim(), email: person.email.trim(),
    });
    setCodeSent(true);
    setCode("");
    setCooldown(res.resend_in_seconds);
  });

  const verify = () => run(validateCode(code), async () => {
    setToken(await authApi.registerVerify({ email: person.email.trim(), code: code.trim() }));
    setStep(2);
  });

  const finish = () => run(validateAccount(account), async () => {
    // POST /register, then a real POST /login with the same credentials (register returns no token).
    await register({ ...person, username: account.username, password: account.password, verification_token: token! });
  });

  return (
    <ScreenContainer center>
      <View style={styles.logo}><Logo size={64} withName /></View>
      <AppHeader title="Create account" subtitle={`Step ${step} of 2 · ${step === 1 ? "Tell us who you are and verify your email" : "Choose a username and password"}`} center />
      {!!serverError && <Banner tone="error" message={serverError} />}

      {step === 1 && !codeSent && (
        <Card>
          <TextInput label="First name" value={person.first_name} error={errors.first_name} maxLength={50} autoComplete="given-name"
                     textContentType="givenName" returnKeyType="next" submitBehavior="submit" editable={!busy}
                     onChangeText={(v) => { setPerson((p) => ({ ...p, first_name: v })); clearError("first_name"); }}
                     onSubmitEditing={() => lastRef.current?.focus()} />
          <TextInput ref={lastRef} label="Last name" value={person.last_name} error={errors.last_name} maxLength={50}
                     autoComplete="family-name" textContentType="familyName" returnKeyType="next" submitBehavior="submit" editable={!busy}
                     onChangeText={(v) => { setPerson((p) => ({ ...p, last_name: v })); clearError("last_name"); }}
                     onSubmitEditing={() => emailRef.current?.focus()} />
          <TextInput ref={emailRef} label="Email" value={person.email} error={errors.email} autoCapitalize="none" autoCorrect={false}
                     autoComplete="email" keyboardType="email-address" textContentType="emailAddress" returnKeyType="go" editable={!busy}
                     onChangeText={(v) => { setPerson((p) => ({ ...p, email: v })); clearError("email"); }} onSubmitEditing={sendCode} />
          <PrimaryButton title="Send verification code" onPress={sendCode} loading={busy} testID="send-code"
                         disabled={!person.first_name || !person.last_name || !person.email} />
        </Card>
      )}

      {step === 1 && codeSent && (
        <Card>
          <Text style={styles.body}>We emailed a 6-digit code to <Text style={styles.strong}>{person.email.trim()}</Text>. It expires in 10 minutes.</Text>
          <TextInput label="Verification code" value={code} error={errors.code} keyboardType="number-pad" maxLength={6}
                     autoComplete="one-time-code" textContentType="oneTimeCode" editable={!busy} placeholder="6-digit code"
                     onChangeText={(v) => { setCode(v.replace(/\D/g, "")); clearError("code"); }} onSubmitEditing={verify} />
          <PrimaryButton title="Verify email" onPress={verify} loading={busy} disabled={code.length !== 6} testID="verify-code" />
          <SecondaryButton title={cooldown > 0 ? `Resend code in ${cooldown}s` : "Resend code"} onPress={sendCode}
                           disabled={busy || cooldown > 0} testID="resend-code" />
          <SecondaryButton title="Change email" onPress={() => { setCodeSent(false); setServerError(null); setErrors({}); }} disabled={busy} />
        </Card>
      )}

      {step === 2 && (
        <Card>
          <Text style={styles.body}>Email verified: <Text style={styles.strong}>{person.email.trim()}</Text></Text>
          <TextInput label="Username" value={account.username} error={errors.username} maxLength={30} autoCapitalize="none"
                     autoCorrect={false} autoComplete="username-new" textContentType="username" returnKeyType="next" submitBehavior="submit"
                     placeholder="Letters, numbers, _ and ." editable={!busy}
                     onChangeText={(v) => { setAccount((a) => ({ ...a, username: v })); clearError("username"); }}
                     onSubmitEditing={() => passwordRef.current?.focus()} />
          <TextInput ref={passwordRef} label="Password" value={account.password} error={errors.password} placeholder="At least 8 characters"
                     maxLength={128} secureTextEntry autoCapitalize="none" autoCorrect={false} autoComplete="new-password"
                     textContentType="newPassword" returnKeyType="next" submitBehavior="submit" editable={!busy}
                     onChangeText={(v) => { setAccount((a) => ({ ...a, password: v })); clearError("password"); }}
                     onSubmitEditing={() => confirmRef.current?.focus()} />
          <TextInput ref={confirmRef} label="Confirm password" value={account.confirm} error={errors.confirm} maxLength={128}
                     secureTextEntry autoCapitalize="none" autoCorrect={false} autoComplete="new-password" textContentType="newPassword"
                     returnKeyType="go" editable={!busy}
                     onChangeText={(v) => { setAccount((a) => ({ ...a, confirm: v })); clearError("confirm"); }} onSubmitEditing={finish} />
          <PrimaryButton title="Create account" onPress={finish} loading={busy} testID="create-account"
                         disabled={!account.username || !account.password || !account.confirm} />
          <SecondaryButton title="Back" onPress={() => { setStep(1); setServerError(null); setErrors({}); }} disabled={busy} />
        </Card>
      )}

      <View style={styles.footer}>
        <Text style={styles.prompt}>Already have an account?</Text>
        <SecondaryButton title="Sign in" onPress={() => router.replace("/login")} disabled={busy} />
      </View>
    </ScreenContainer>
  );
}

const styles = StyleSheet.create({
  logo: { alignItems: "center", paddingRight: 32 },
  body: { ...typography.body, color: colors.text },
  strong: { fontWeight: "600" },
  prompt: { ...typography.body, color: colors.textMuted, textAlign: "center" },
  footer: { gap: spacing.sm },
});
