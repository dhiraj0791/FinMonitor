import { validateAccount, validateCode, validateLogin, validatePerson } from "@/utils/authValidation";
import { isRealDate, parseAmount, validateTransaction } from "@/utils/transactionValidation";

test("login needs an email or username, and a password", () => {
  expect(validateLogin({ email: "", password: "" })).toEqual({
    email: "Enter your email or username.", password: "Enter your password.",
  });
  expect(validateLogin({ email: " alice_r ", password: "x" })).toEqual({});               // a username is fine
  expect(validateLogin({ email: " alice@example.com ", password: "x" })).toEqual({});
});

test("registration step 1 mirrors the backend limits", () => {
  const person = { first_name: "Alice", last_name: "Rao", email: "alice@example.com" };
  expect(validatePerson(person)).toEqual({});
  expect(validatePerson({ ...person, first_name: "   " }).first_name).toBe("Enter your first name.");
  expect(validatePerson({ ...person, last_name: "x".repeat(51) }).last_name).toMatch(/at most 50/);
  expect(validatePerson({ ...person, email: "nope" }).email).toBe("Enter a valid email address.");
});

test("the emailed code is exactly 6 digits", () => {
  expect(validateCode("123456")).toEqual({});
  expect(validateCode(" 123456 ")).toEqual({});
  expect(validateCode("12345").code).toMatch(/6-digit/);
  expect(validateCode("12a456").code).toMatch(/6-digit/);
});

test("registration step 2: username rules, password limits, confirmation", () => {
  const ok = { username: "alice_r", password: "password1", confirm: "password1" };
  expect(validateAccount(ok)).toEqual({});
  expect(validateAccount({ ...ok, username: "ab" }).username).toMatch(/3-30/);
  expect(validateAccount({ ...ok, username: "has space" }).username).toMatch(/3-30/);
  expect(validateAccount({ ...ok, username: "x".repeat(31) }).username).toMatch(/3-30/);
  expect(validateAccount({ ...ok, password: "short", confirm: "short" }).password).toMatch(/at least 8/);
  expect(validateAccount({ ...ok, password: "x".repeat(129), confirm: "x".repeat(129) }).password).toMatch(/at most 128/);
  expect(validateAccount({ ...ok, confirm: "password2" }).confirm).toBe("Passwords don't match.");
});

test("parseAmount mirrors PositiveMoney (> 0, <= 12 digits, <= 2 decimals)", () => {
  expect(parseAmount("1250")).toBe(1250);
  expect(parseAmount("1,234,567.89")).toBe(1234567.89);
  expect(parseAmount(" 12.5 ")).toBe(12.5);
  expect(parseAmount("9999999999.99")).toBe(9999999999.99); // the largest the backend accepts
  for (const bad of ["", "0", "0.00", "-5", "12.345", "abc", "1e3", "12345678901", "1.2.3"]) expect(parseAmount(bad)).toBeNull();
});

test("isRealDate rejects impossible calendar dates", () => {
  expect(isRealDate("2026-02-28")).toBe(true);
  expect(isRealDate("2028-02-29")).toBe(true);
  for (const bad of ["2026-02-29", "2026-13-01", "2026-1-5", "05/10/2026", ""]) expect(isRealDate(bad)).toBe(false);
});

test("validateTransaction: required fields and the low-confidence rule", () => {
  const ok = { description: "Tea", amount: "20", date: "2026-10-02", type: "expense" as const, category: "Food" as const, lowConfidence: false };
  expect(validateTransaction(ok)).toEqual({});
  expect(validateTransaction({ ...ok, description: "   " }).description).toBe("Enter a description.");
  expect(validateTransaction({ ...ok, description: "x".repeat(256) }).description).toMatch(/at most 255/);
  expect(validateTransaction({ ...ok, category: null }).category).toBe("Choose a category.");
  expect(validateTransaction({ ...ok, lowConfidence: true }).category).toMatch(/low confidence/);
});
