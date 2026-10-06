import { useRef, useState, type FormEvent, type ReactNode } from "react";
import { Avatar } from "../components/Avatar";
import { Button, Card, ErrorState, Input, Modal } from "../components/ui";
import { useAuth } from "../hooks/useAuth";
import { api, download } from "../services/api";

/** Runs an action with a busy flag and an error/success message, for the small forms on this page. */
function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const run = async (fn: () => Promise<string | void>) => {
    setBusy(true); setError(null); setDone(null);
    try {
      setDone((await fn()) ?? null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, done, run, setError };
}

function Status({ error, done }: { error: string | null; done: string | null }) {
  return (
    <>
      {error && <ErrorState message={error} />}
      {done && <p role="status" className="rounded-md border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800">{done}</p>}
    </>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return <Card><h2 className="mb-3 text-base font-semibold">{title}</h2><div className="space-y-3">{children}</div></Card>;
}

const saveBlob = (blob: Blob, name: string) => {
  const url = URL.createObjectURL(blob);
  Object.assign(document.createElement("a"), { href: url, download: name }).click();
  URL.revokeObjectURL(url);
};

export function Profile() {
  const { user, refresh, logout } = useAuth();
  const photo = useAction(), name = useAction(), email = useAction(), password = useAction(), data = useAction(), del = useAction();
  const fileInput = useRef<HTMLInputElement>(null);
  const emailForm = useRef<HTMLFormElement>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [newEmail, setNewEmail] = useState<string | null>(null);   // set while the confirmation popup is open
  const [emailPw, setEmailPw] = useState<string | null>(null);      // set once the code was emailed (popup step 2)
  if (!user) return null;

  const pick = () => photo.run(async () => {
    const file = fileInput.current?.files?.[0];
    if (fileInput.current) fileInput.current.value = "";
    if (!file) return;
    if (file.size > 10 * 1024 * 1024) throw new Error("The photo is larger than 10 MB.");
    await api.auth.uploadAvatar(file);
    await refresh();
    return "Photo updated.";
  });

  const saveName = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const value = String(new FormData(e.currentTarget).get("name")).trim();
    return name.run(async () => { await api.auth.rename(value); await refresh(); return "Name updated."; });
  };

  // Step 1: the new address is typed; step 2: a popup asks for the password to verify the change.
  const askPassword = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    email.setError(null);
    setNewEmail(String(new FormData(e.currentTarget).get("new_email")).trim());
  };

  // Popup step 1: the password is checked and a code is emailed to the NEW address; step 2: the code completes the change.
  const confirmEmail = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const address = newEmail ?? "";
    if (emailPw === null) {
      const pw = String(f.get("password"));
      return email.run(async () => { await api.auth.changeEmailStart({ new_email: address, password: pw }); setEmailPw(pw); });
    }
    return email.run(async () => {
      await api.auth.changeEmail({ new_email: address, password: emailPw, code: String(f.get("code")).trim() });
      await refresh();
      closeEmail();
      emailForm.current?.reset();
      return "Email updated.";
    });
  };
  const closeEmail = () => { setNewEmail(null); setEmailPw(null); email.setError(null); };

  const savePassword = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget, f = new FormData(form);
    const next = String(f.get("new_password"));
    if (next !== String(f.get("confirm_password"))) { password.setError("The new password and the confirmation do not match."); return; }
    return password.run(async () => {
      await api.auth.changePassword({ current_password: String(f.get("current_password")), new_password: next });
      form.reset();
      return "Your password has been changed.";
    });
  };

  const exportFile = (path: string, filename: string) =>
    data.run(async () => { saveBlob(await download(path), filename); return `${filename} downloaded.`; });

  const deleteAccount = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const pw = String(new FormData(e.currentTarget).get("password"));
    return del.run(async () => { await api.auth.deleteAccount(pw); logout(); });
  };

  return (
    <div className="max-w-2xl space-y-6">
      <h1 className="text-2xl font-semibold">Profile</h1>

      <Section title="Profile photo">
        <div className="flex items-center gap-4">
          <div className="rounded-full bg-slate-950 p-0.5"><Avatar size="h-16 w-16" text="text-2xl" /></div>
          <div className="flex flex-wrap gap-2">
            <input ref={fileInput} type="file" accept="image/png,image/jpeg,image/webp" className="hidden" onChange={pick} />
            <Button type="button" variant="secondary" disabled={photo.busy} onClick={() => fileInput.current?.click()}>
              {photo.busy ? "Uploading…" : "Upload photo"}
            </Button>
            {user.has_avatar && (
              <Button type="button" variant="secondary" disabled={photo.busy}
                onClick={() => photo.run(async () => { await api.auth.removeAvatar(); await refresh(); return "Photo removed."; })}>
                Remove
              </Button>
            )}
          </div>
        </div>
        <p className="text-xs text-slate-500">PNG, JPEG or WebP, up to 10 MB.</p>
        <Status error={photo.error} done={photo.done} />
      </Section>

      <Section title="Account">
        <form onSubmit={saveName} className="space-y-3">
          <Input label="Name" name="name" required maxLength={100} defaultValue={user.name} key={user.name} />
          <Button type="submit" disabled={name.busy}>{name.busy ? "Saving…" : "Save name"}</Button>
          <Status error={name.error} done={name.done} />
        </form>
        <form ref={emailForm} onSubmit={askPassword} className="space-y-3 border-t border-slate-200 pt-4">
          <p className="text-sm text-slate-500">Current email: <span className="font-medium text-slate-950">{user.email}</span></p>
          <Input label="New email" name="new_email" type="email" required autoComplete="off" />
          <Button type="submit" disabled={email.busy}>Change email</Button>
          <Status error={newEmail === null ? email.error : null} done={email.done} />
        </form>
      </Section>

      <Section title="Change password">
        <form onSubmit={savePassword} className="space-y-3">
          <Input label="Current password" name="current_password" type="password" required autoComplete="current-password" maxLength={128} />
          <Input label="New password" name="new_password" type="password" required minLength={8} maxLength={128} autoComplete="new-password" />
          <Input label="Confirm new password" name="confirm_password" type="password" required minLength={8} maxLength={128} autoComplete="new-password" />
          <Button type="submit" disabled={password.busy}>{password.busy ? "Changing…" : "Change password"}</Button>
          <Status error={password.error} done={password.done} />
        </form>
      </Section>

      <Section title="Your data">
        <p className="text-sm text-slate-500">Download everything you have saved. The files use the same columns as Import CSV.</p>
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="secondary" disabled={data.busy} onClick={() => exportFile("/api/transactions/export", "transactions.csv")}>Download transactions</Button>
          <Button type="button" variant="secondary" disabled={data.busy} onClick={() => exportFile("/api/budgets/export", "budgets.csv")}>Download budgets</Button>
        </div>
        <Status error={data.error} done={data.done} />
      </Section>

      <div className="rounded-lg border border-red-200 bg-red-50 p-4">
        <h2 className="text-base font-semibold text-red-800">Delete account</h2>
        <p className="mt-1 text-sm text-red-800">Permanently deletes your account and all your transactions, budgets and predictions. This cannot be undone.</p>
        <Button type="button" variant="danger" className="mt-3" onClick={() => { del.setError(null); setConfirmDelete(true); }}>Delete my account</Button>
      </div>

      <Modal open={newEmail !== null} title={emailPw === null ? "Confirm your password" : "Verify your new email"} onClose={closeEmail}>
        <form key={emailPw === null ? "pw" : "code"} onSubmit={confirmEmail} className="space-y-3">
          {emailPw === null
            ? <p className="text-sm">To change your email to <strong className="break-all">{newEmail}</strong>, enter your password. We will send a code to the new address.</p>
            : <p className="text-sm">We emailed a 6-digit code to <strong className="break-all">{newEmail}</strong>. Enter it to finish. It expires in 10 minutes.</p>}
          {email.error && <ErrorState message={email.error} />}
          {emailPw === null
            ? <Input label="Password" name="password" type="password" required autoComplete="current-password" maxLength={128} />
            : <Input label="Verification code" name="code" required inputMode="numeric" pattern="\d{6}" maxLength={6} autoComplete="one-time-code" />}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={closeEmail} disabled={email.busy}>Cancel</Button>
            <Button type="submit" disabled={email.busy}>{email.busy ? "Verifying…" : emailPw === null ? "Send code" : "Confirm"}</Button>
          </div>
        </form>
      </Modal>

      <Modal open={confirmDelete} title="Delete your account?" onClose={() => setConfirmDelete(false)}>
        <form onSubmit={deleteAccount} className="space-y-3">
          <p className="text-sm">All your data will be permanently deleted. Enter your password to confirm.</p>
          {del.error && <ErrorState message={del.error} />}
          <Input label="Password" name="password" type="password" required autoComplete="current-password" maxLength={128} />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setConfirmDelete(false)} disabled={del.busy}>Cancel</Button>
            <Button type="submit" variant="danger" disabled={del.busy}>{del.busy ? "Deleting…" : "Delete account"}</Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
