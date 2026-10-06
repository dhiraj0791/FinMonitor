import { useEffect, useState, type FormEvent, type InputHTMLAttributes } from "react";
import { Link, useNavigate } from "react-router-dom";
import { ErrorState } from "../components/ui";
import { useAuth } from "../hooks/useAuth";
import { api } from "../services/api";

function useSubmit(action: (form: FormData) => Promise<void>) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const onSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await action(new FormData(e.currentTarget));
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return { error, busy, onSubmit };
}

const ICONS = {
  user: "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8Zm-7 8a7 7 0 0 1 14 0",
  mail: "M4 6h16v12H4V6Zm0 0 8 7 8-7",
  lock: "M6 11h12v9H6v-9Zm2 0V8a4 4 0 0 1 8 0v3",
};

/** Labelled input with a leading icon; password fields get a show/hide toggle. */
function Field({ label, icon, ...props }: InputHTMLAttributes<HTMLInputElement> & { label: string; icon: keyof typeof ICONS }) {
  const [show, setShow] = useState(false);
  const isPassword = props.type === "password";
  return (
    <label className="block text-sm">
      <span className="mb-1.5 block font-medium text-slate-950">{label}</span>
      <span className="relative block">
        <span className="absolute inset-y-0 left-3.5 flex items-center text-slate-400">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" className="h-5 w-5">
            <path d={ICONS[icon]} />
          </svg>
        </span>
        <input
          {...props}
          type={isPassword && show ? "text" : props.type}
          className="h-12 w-full rounded-xl border border-slate-300 pr-14 pl-11 text-sm focus:border-slate-950 focus:outline-none"
        />
        {isPassword && (
          <button
            type="button"
            onClick={() => setShow((v) => !v)}
            aria-label={show ? "Hide password" : "Show password"}
            className="absolute inset-y-0 right-3.5 flex items-center text-slate-400 hover:text-slate-950"
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" className="h-5 w-5">
              <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z" />
              <circle cx="12" cy="12" r="3" />
              {show && <path d="M4 20 20 4" />}
            </svg>
          </button>
        )}
      </span>
    </label>
  );
}

function Heading({ eyebrow, title, sub }: { eyebrow: string; title: string; sub: string }) {
  return (
    <div className="mb-8">
      <p className="flex items-center gap-2 text-xs tracking-[0.25em] text-slate-500 uppercase">
        <span className="h-1.5 w-1.5 rounded-full bg-slate-950" />
        {eyebrow}
      </p>
      <h1 className="mt-3 text-4xl font-bold tracking-tight">{title}</h1>
      <p className="mt-2 text-slate-500">{sub}</p>
    </div>
  );
}

const submitClass = "h-12 w-full rounded-xl bg-slate-950 font-medium text-white hover:bg-slate-800 disabled:opacity-50";
const linkClass =
  "bg-gradient-to-r from-slate-950 to-slate-950 bg-[length:0%_2px] bg-bottom-left bg-no-repeat pb-0.5 font-medium text-slate-950 transition-[background-size] duration-300 hover:bg-[length:100%_2px]";

export function Login() {
  const { login } = useAuth();
  const { error, busy, onSubmit } = useSubmit((f) => login(String(f.get("email")), String(f.get("password"))));
  return (
    <>
      <Heading eyebrow="Secure login" title="Welcome back" sub="Sign in to continue to FinMonitor" />
      <form onSubmit={onSubmit} className="space-y-5">
        {error && <ErrorState message={error} />}
        <Field label="Email or username" icon="mail" name="email" type="text" required autoComplete="username" placeholder="Enter your email or username" />
        <Field label="Password" icon="lock" name="password" type="password" required autoComplete="current-password" placeholder="Enter your password" />
        <div className="text-right text-sm"><Link to="/forgot-password" className={linkClass}>Forgot password?</Link></div>
        <button type="submit" disabled={busy} className={submitClass}>{busy ? "Signing in…" : "Sign in →"}</button>
        <p className="pt-2 text-center text-sm text-slate-500">
          Don't have an account? <Link to="/register" className={linkClass}>Sign up</Link>
        </p>
      </form>
    </>
  );
}

/**
 * Registration in two steps. Step 1: first name, last name and email; a 6-digit code is emailed and must be
 * entered before moving on. Step 2: username and password. The server refuses the final call without the
 * proof the code check returned, so an unverified address cannot create an account.
 */
export function Register() {
  const { register } = useAuth();
  const [step, setStep] = useState<1 | 2>(1);
  const [codeSent, setCodeSent] = useState(false);
  const [person, setPerson] = useState({ first_name: "", last_name: "", email: "" });
  const [token, setToken] = useState<string | null>(null);
  const [cooldown, setCooldown] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Counts the resend wait down once a second.
  useEffect(() => {
    if (cooldown <= 0) return;
    const t = setTimeout(() => setCooldown((c) => c - 1), 1000);
    return () => clearTimeout(t);
  }, [cooldown]);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const sendCode = (p = person) => run(async () => {
    const res = await api.auth.registerStart(p);
    setPerson(p);
    setCodeSent(true);
    setCooldown(res.resend_in_seconds);
  });

  const details = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    return sendCode({ first_name: String(f.get("first_name")).trim(), last_name: String(f.get("last_name")).trim(), email: String(f.get("email")).trim() });
  };

  const verify = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const code = String(new FormData(e.currentTarget).get("code")).trim();
    return run(async () => {
      const res = await api.auth.registerVerify({ email: person.email, code });
      setToken(res.verification_token);
      setStep(2);
    });
  };

  const finish = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    if (String(f.get("password")) !== String(f.get("confirm_password"))) {
      setError("The password and the confirmation do not match.");
      return;
    }
    return run(async () => {
      await register({ ...person, username: String(f.get("username")).trim(), password: String(f.get("password")), verification_token: token! });
    });
  };

  return (
    <>
      <Heading eyebrow={`Step ${step} of 2`} title="Create account" sub={step === 1 ? "Tell us who you are and verify your email" : "Choose a username and password"} />
      {step === 1 && !codeSent && (
        <form onSubmit={details} className="space-y-5">
          {error && <ErrorState message={error} />}
          <div className="grid grid-cols-2 gap-3">
            <Field label="First name" icon="user" name="first_name" required maxLength={50} autoComplete="given-name" defaultValue={person.first_name} />
            <Field label="Last name" icon="user" name="last_name" required maxLength={50} autoComplete="family-name" defaultValue={person.last_name} />
          </div>
          <Field label="Email address" icon="mail" name="email" type="email" required autoComplete="email" placeholder="Enter your email" defaultValue={person.email} />
          <button type="submit" disabled={busy} className={submitClass}>{busy ? "Sending code…" : "Send verification code →"}</button>
          <p className="pt-2 text-center text-sm text-slate-500">
            Have an account? <Link to="/login" className={linkClass}>Sign in</Link>
          </p>
        </form>
      )}
      {step === 1 && codeSent && (
        <form onSubmit={verify} className="space-y-5">
          <p className="text-sm text-slate-500">We emailed a 6-digit code to <span className="font-medium text-slate-950">{person.email}</span>. It expires in 10 minutes.</p>
          {error && <ErrorState message={error} />}
          <Field label="Verification code" icon="lock" name="code" type="text" required inputMode="numeric" pattern="\d{6}" maxLength={6}
                 autoComplete="one-time-code" placeholder="6-digit code" />
          <button type="submit" disabled={busy} className={submitClass}>{busy ? "Verifying…" : "Verify email →"}</button>
          <div className="flex items-center justify-between text-sm">
            <button type="button" disabled={busy || cooldown > 0} onClick={() => sendCode()} className="font-medium text-slate-950 disabled:text-slate-400">
              {cooldown > 0 ? `Resend code in ${cooldown}s` : "Resend code"}
            </button>
            <button type="button" onClick={() => { setCodeSent(false); setError(null); }} className="text-slate-500 hover:text-slate-950">Change email</button>
          </div>
        </form>
      )}
      {step === 2 && (
        <form onSubmit={finish} className="space-y-5">
          <p className="text-sm text-slate-500">Email verified: <span className="font-medium text-slate-950">{person.email}</span></p>
          {error && <ErrorState message={error} />}
          <Field label="Username" icon="user" name="username" required minLength={3} maxLength={30} pattern="[A-Za-z0-9_.]+" autoComplete="username"
                 placeholder="Letters, numbers, _ and ." />
          <Field label="Password" icon="lock" name="password" type="password" required minLength={8} maxLength={128} autoComplete="new-password" placeholder="At least 8 characters" />
          <Field label="Confirm password" icon="lock" name="confirm_password" type="password" required minLength={8} maxLength={128} autoComplete="new-password" placeholder="Re-enter your password" />
          <button type="submit" disabled={busy} className={submitClass}>{busy ? "Creating…" : "Create account →"}</button>
          <button type="button" onClick={() => { setStep(1); setError(null); }} className="block w-full text-center text-sm text-slate-500 hover:text-slate-950">Back</button>
        </form>
      )}
    </>
  );
}

/** Forgot password: email (must already have an account) -> emailed code -> new password and confirmation. */
export function ForgotPassword() {
  const navigate = useNavigate();
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [email, setEmail] = useState("");
  const [token, setToken] = useState<string | null>(null);
  const [cooldown, setCooldown] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (cooldown <= 0) return;
    const t = setTimeout(() => setCooldown((c) => c - 1), 1000);
    return () => clearTimeout(t);
  }, [cooldown]);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const sendCode = (to = email) => run(async () => {
    const res = await api.auth.forgotStart(to);
    setEmail(to);
    setStep(2);
    setCooldown(res.resend_in_seconds);
  });

  const verify = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const code = String(new FormData(e.currentTarget).get("code")).trim();
    return run(async () => {
      setToken((await api.auth.forgotVerify({ email, code })).verification_token);
      setStep(3);
    });
  };

  const reset = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    if (String(f.get("password")) !== String(f.get("confirm_password"))) {
      setError("The password and the confirmation do not match.");
      return;
    }
    return run(async () => {
      await api.auth.forgotReset({ email, verification_token: token!, new_password: String(f.get("password")) });
      navigate("/login", { replace: true });
    });
  };

  return (
    <>
      <Heading eyebrow={`Step ${step} of 3`} title="Forgot password" sub={step === 1 ? "Enter the email of your account" : step === 2 ? "Enter the code we emailed you" : "Choose a new password"} />
      {step === 1 && (
        <form onSubmit={(e) => { e.preventDefault(); sendCode(String(new FormData(e.currentTarget).get("email")).trim()); }} className="space-y-5">
          {error && <ErrorState message={error} />}
          <Field label="Email address" icon="mail" name="email" type="email" required autoComplete="email" placeholder="Enter your registered email" defaultValue={email} />
          <button type="submit" disabled={busy} className={submitClass}>{busy ? "Sending code…" : "Send code →"}</button>
          <p className="pt-2 text-center text-sm text-slate-500">Remembered it? <Link to="/login" className={linkClass}>Sign in</Link></p>
        </form>
      )}
      {step === 2 && (
        <form onSubmit={verify} className="space-y-5">
          <p className="text-sm text-slate-500">We emailed a 6-digit code to <span className="font-medium text-slate-950">{email}</span>. It expires in 10 minutes.</p>
          {error && <ErrorState message={error} />}
          <Field label="Verification code" icon="lock" name="code" type="text" required inputMode="numeric" pattern="\d{6}" maxLength={6}
                 autoComplete="one-time-code" placeholder="6-digit code" />
          <button type="submit" disabled={busy} className={submitClass}>{busy ? "Verifying…" : "Verify code →"}</button>
          <div className="flex items-center justify-between text-sm">
            <button type="button" disabled={busy || cooldown > 0} onClick={() => sendCode()} className="font-medium text-slate-950 disabled:text-slate-400">
              {cooldown > 0 ? `Resend code in ${cooldown}s` : "Resend code"}
            </button>
            <button type="button" onClick={() => { setStep(1); setError(null); }} className="text-slate-500 hover:text-slate-950">Change email</button>
          </div>
        </form>
      )}
      {step === 3 && (
        <form onSubmit={reset} className="space-y-5">
          {error && <ErrorState message={error} />}
          <Field label="New password" icon="lock" name="password" type="password" required minLength={8} maxLength={128} autoComplete="new-password" placeholder="At least 8 characters" />
          <Field label="Confirm new password" icon="lock" name="confirm_password" type="password" required minLength={8} maxLength={128} autoComplete="new-password" placeholder="Re-enter the new password" />
          <button type="submit" disabled={busy} className={submitClass}>{busy ? "Saving…" : "Reset password →"}</button>
        </form>
      )}
    </>
  );
}
