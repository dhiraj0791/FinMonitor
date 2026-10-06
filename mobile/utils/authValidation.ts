// Instant feedback only. The limits mirror backend/app/schemas/user.py; the server still validates
// everything and its 422 field errors are shown the same way.

export type AuthField = "first_name" | "last_name" | "email" | "code" | "username" | "password" | "confirm";
export type AuthErrors = Partial<Record<AuthField, string>>;

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const USERNAME = /^[A-Za-z0-9_.]{3,30}$/;

function email(v: string): string | undefined {
  if (!v.trim()) return "Enter your email address.";
  if (!EMAIL.test(v.trim())) return "Enter a valid email address.";
}

/** LoginRequest: the email address OR the username (1-255), password 1-128. */
export function validateLogin(f: { email: string; password: string }): AuthErrors {
  const e: AuthErrors = {};
  if (!f.email.trim()) e.email = "Enter your email or username.";
  if (!f.password) e.password = "Enter your password.";
  else if (f.password.length > 128) e.password = "Password must be at most 128 characters.";
  return clean(e);
}

/** Registration step 1 (RegisterStart): first name 1-50, last name 1-50, email. */
export function validatePerson(f: { first_name: string; last_name: string; email: string }): AuthErrors {
  const e: AuthErrors = { email: email(f.email) };
  const first = f.first_name.trim(), last = f.last_name.trim();
  if (!first) e.first_name = "Enter your first name.";
  else if (first.length > 50) e.first_name = "First name must be at most 50 characters.";
  if (!last) e.last_name = "Enter your last name.";
  else if (last.length > 50) e.last_name = "Last name must be at most 50 characters.";
  return clean(e);
}

/** Forgot password step 1: just the account email. */
export const validateEmail = (value: string): AuthErrors => clean({ email: email(value) });

/** Forgot password step 3: new password 8-128 and its confirmation (client-only). */
export function validateNewPassword(f: { password: string; confirm: string }): AuthErrors {
  const { username: _u, ...rest } = validateAccount({ username: "valid_name", ...f });
  return rest;
}

/** The emailed code: exactly 6 digits. */
export function validateCode(code: string): AuthErrors {
  return /^\d{6}$/.test(code.trim()) ? {} : { code: "Enter the 6-digit code from the email." };
}

/** Registration step 2 (UserCreate): username 3-30 of letters, digits, _ and ., password 8-128. Confirm is client-only. */
export function validateAccount(f: { username: string; password: string; confirm: string }): AuthErrors {
  const e: AuthErrors = {};
  if (!USERNAME.test(f.username.trim())) e.username = "Use 3-30 letters, numbers, _ or .";
  if (f.password.length < 8) e.password = "Password must be at least 8 characters.";
  else if (f.password.length > 128) e.password = "Password must be at most 128 characters.";
  if (!f.confirm) e.confirm = "Re-enter your password.";
  else if (f.confirm !== f.password) e.confirm = "Passwords don't match.";
  return clean(e);
}

const clean = (e: AuthErrors): AuthErrors =>
  Object.fromEntries(Object.entries(e).filter(([, v]) => v)) as AuthErrors;
