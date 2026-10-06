import * as DocumentPicker from "expo-document-picker";
import { useRef, useState, type ReactNode } from "react";
import { Share, StyleSheet, Text, View } from "react-native";

import { ConfirmDialog } from "@/components/feedback/ConfirmDialog";
import { Banner } from "@/components/feedback/StateViews";
import { ScreenContainer } from "@/components/layout/ScreenContainer";
import { Avatar } from "@/components/profile/Avatar";
import { DangerButton, PrimaryButton, SecondaryButton } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { TextInput } from "@/components/ui/TextInput";
import { colors, spacing, typography } from "@/constants/theme";
import { useAuth } from "@/hooks/useAuth";
import { userMessage } from "@/services/api";
import { authApi } from "@/services/auth";
import { exportApi } from "@/services/finance";
import { discardPickedFile } from "@/utils/tempFile";

const MAX_PHOTO_BYTES = 10 * 1024 * 1024;
const PHOTO_TYPES = ["image/png", "image/jpeg", "image/webp"];

/** Busy flag + message for one small form; `ref` is a synchronous guard against a double tap. */
function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const guard = useRef(false);
  const run = async (fn: () => Promise<string | void>) => {
    if (guard.current) return;
    guard.current = true;
    setBusy(true); setError(null); setDone(null);
    try {
      setDone((await fn()) ?? null);
    } catch (e) {
      setError(userMessage(e));
    } finally {
      guard.current = false;
      setBusy(false);
    }
  };
  return { busy, error, done, run, setError };
}

function Status({ error, done }: { error: string | null; done: string | null }) {
  return (
    <>
      {!!error && <Banner tone="error" message={error} />}
      {!!done && <Banner tone="info" message={done} />}
    </>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return <Card><Text style={styles.heading} accessibilityRole="header">{title}</Text>{children}</Card>;
}

export default function Profile() {
  const { user, refreshUser, signOut } = useAuth();
  const photo = useAction(), name = useAction(), email = useAction(), password = useAction(), data = useAction(), del = useAction();
  const [nameValue, setNameValue] = useState(user?.name ?? "");
  const [newEmail, setNewEmail] = useState("");
  const [emailDialog, setEmailDialog] = useState(false);
  const [emailPassword, setEmailPassword] = useState("");
  const [emailCode, setEmailCode] = useState("");
  const [codeSent, setCodeSent] = useState(false);   // the dialog's second step
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirmNext, setConfirmNext] = useState("");
  const [deleteDialog, setDeleteDialog] = useState(false);
  const [deletePassword, setDeletePassword] = useState("");
  if (!user) return null;

  const pickPhoto = () => photo.run(async () => {
    const res = await DocumentPicker.getDocumentAsync({ type: PHOTO_TYPES, copyToCacheDirectory: true, multiple: false });
    if (res.canceled || !res.assets?.[0]) return;
    const a = res.assets[0];
    try {
      if ((a.size ?? 0) > MAX_PHOTO_BYTES) throw new Error("The photo is larger than 10 MB.");
      await authApi.uploadAvatar({ uri: a.uri, name: a.name || "photo", mimeType: a.mimeType || "image/jpeg", file: a.file });
    } finally {
      discardPickedFile(a.uri); // the picker's cache copy is not kept on the device
    }
    await refreshUser();
    return "Photo updated.";
  });

  const saveName = () => name.run(async () => {
    await authApi.rename(nameValue.trim());
    await refreshUser();
    return "Name updated.";
  });

  const askPassword = () => {
    email.setError(null);
    if (!newEmail.trim()) return email.setError("Enter the new email address.");
    setEmailPassword("");
    setEmailCode("");
    setCodeSent(false);
    setEmailDialog(true);
  };
  // Dialog step 1: the password is checked and a code is emailed to the NEW address; step 2: the code completes the change.
  const confirmEmail = () => email.run(async () => {
    if (!codeSent) {
      await authApi.changeEmailStart({ new_email: newEmail.trim(), password: emailPassword });
      setCodeSent(true);
      return;
    }
    await authApi.changeEmail({ new_email: newEmail.trim(), password: emailPassword, code: emailCode.trim() });
    await refreshUser();
    setEmailDialog(false);
    setNewEmail("");
    return "Email updated.";
  });

  const savePassword = () => {
    if (next !== confirmNext) return password.setError("The new password and the confirmation do not match.");
    return password.run(async () => {
      await authApi.changePassword({ current_password: current, new_password: next });
      setCurrent(""); setNext(""); setConfirmNext("");
      return "Your password has been changed.";
    });
  };

  const share = (title: string, load: () => Promise<string>) => data.run(async () => {
    await Share.share({ title, message: await load() });   // the system share sheet: save to Files, Drive, email...
  });

  const deleteAccount = () => del.run(async () => {
    await authApi.deleteAccount(deletePassword);
    setDeleteDialog(false);
    await signOut(); // clears the token and every cached screen
  });

  return (
    <ScreenContainer edges={["bottom"]}>
      <Section title="Profile photo">
        <View style={styles.photoRow}>
          <Avatar size={72} />
          <View style={styles.flex}>
            <SecondaryButton title={photo.busy ? "Uploading…" : "Upload photo"} onPress={pickPhoto} disabled={photo.busy} testID="upload-photo" />
            {user.has_avatar && (
              <SecondaryButton title="Remove" disabled={photo.busy} testID="remove-photo"
                onPress={() => photo.run(async () => { await authApi.removeAvatar(); await refreshUser(); return "Photo removed."; })} />
            )}
          </View>
        </View>
        <Text style={styles.caption}>PNG, JPEG or WebP, up to 10 MB.</Text>
        <Status error={photo.error} done={photo.done} />
      </Section>

      <Section title="Account">
        <TextInput label="Name" value={nameValue} onChangeText={setNameValue} maxLength={100} editable={!name.busy} />
        <PrimaryButton title="Save name" onPress={saveName} loading={name.busy} disabled={!nameValue.trim()} testID="save-name" />
        <Status error={name.error} done={name.done} />
        <View style={styles.divider} />
        <Text style={styles.muted}>Current email: <Text style={styles.strong}>{user.email}</Text></Text>
        <TextInput label="New email" value={newEmail} onChangeText={setNewEmail} autoCapitalize="none" autoCorrect={false}
          keyboardType="email-address" editable={!email.busy} />
        <PrimaryButton title="Change email" onPress={askPassword} testID="change-email" />
        {!emailDialog && <Status error={email.error} done={email.done} />}
      </Section>

      <Section title="Change password">
        <TextInput label="Current password" value={current} onChangeText={setCurrent} secureTextEntry autoCapitalize="none" />
        <TextInput label="New password" value={next} onChangeText={setNext} secureTextEntry autoCapitalize="none" maxLength={128} />
        <TextInput label="Confirm new password" value={confirmNext} onChangeText={setConfirmNext} secureTextEntry autoCapitalize="none" maxLength={128} />
        <PrimaryButton title="Change password" onPress={savePassword} loading={password.busy} testID="change-password"
          disabled={!current || next.length < 8 || !confirmNext} />
        <Status error={password.error} done={password.done} />
      </Section>

      <Section title="Your data">
        <Text style={styles.muted}>Share everything you have saved as CSV, using the same columns as Import CSV.</Text>
        <SecondaryButton title="Share transactions" disabled={data.busy} testID="export-transactions"
          onPress={() => share("transactions.csv", exportApi.transactions)} />
        <SecondaryButton title="Share budgets" disabled={data.busy} testID="export-budgets"
          onPress={() => share("budgets.csv", exportApi.budgets)} />
        {!!data.error && <Banner tone="error" message={data.error} />}
      </Section>

      <Card style={styles.danger}>
        <Text style={[styles.heading, { color: colors.danger }]} accessibilityRole="header">Delete account</Text>
        <Text style={styles.muted}>Permanently deletes your account and all your transactions, budgets and predictions. This cannot be undone.</Text>
        <DangerButton title="Delete my account" onPress={() => { del.setError(null); setDeletePassword(""); setDeleteDialog(true); }} testID="delete-account" />
      </Card>

      <ConfirmDialog open={emailDialog} tone="primary" title={codeSent ? "Verify your new email" : "Confirm your password"}
        confirmLabel={codeSent ? "Confirm" : "Send code"} busy={email.busy} error={email.error}
        message={codeSent ? `We emailed a 6-digit code to ${newEmail.trim()}. Enter it to finish.`
          : `To change your email to ${newEmail.trim()}, enter your password. We will send a code to the new address.`}
        onConfirm={confirmEmail} onCancel={() => { setEmailDialog(false); email.setError(null); }}>
        {codeSent
          ? <TextInput label="Verification code" value={emailCode} onChangeText={(v) => setEmailCode(v.replace(/\D/g, ""))} keyboardType="number-pad"
              maxLength={6} autoComplete="one-time-code" testID="email-code" />
          : <TextInput label="Password" value={emailPassword} onChangeText={setEmailPassword} secureTextEntry autoCapitalize="none" />}
      </ConfirmDialog>

      <ConfirmDialog open={deleteDialog} title="Delete your account?" confirmLabel="Delete account" busy={del.busy} error={del.error}
        message="All your data will be permanently deleted. Enter your password to confirm."
        onConfirm={deleteAccount} onCancel={() => { setDeleteDialog(false); del.setError(null); }}>
        <TextInput label="Password" value={deletePassword} onChangeText={setDeletePassword} secureTextEntry autoCapitalize="none" testID="delete-password" />
      </ConfirmDialog>
    </ScreenContainer>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, gap: spacing.sm },
  photoRow: { flexDirection: "row", alignItems: "center", gap: spacing.lg },
  heading: { ...typography.heading, color: colors.text },
  muted: { ...typography.body, color: colors.textMuted },
  strong: { fontWeight: "600", color: colors.text },
  caption: { ...typography.caption, color: colors.textMuted },
  divider: { height: StyleSheet.hairlineWidth, backgroundColor: colors.border },
  danger: { borderColor: colors.danger, backgroundColor: colors.dangerSoft },
});
