"""End-to-end flows on the Android app, in order: auth with OTP, forgot password, navigation, transactions, budgets, profile."""

import secrets
from datetime import date

from conftest import PASSWORD


def test_sign_in_screen_branding(app):
    """The sign-in screen shows the product name, the heading and the forgot-password link."""
    app.see("FinMonitor")
    app.see("Welcome back")
    app.see("Forgot password?")


def test_sign_in_wrong_password(app, account):
    """A wrong password shows an error and stays on the sign-in screen."""
    app.sign_in(account["username"], "definitely-wrong")
    app.see("Invalid")
    app.see("Welcome back")


def test_register_with_otp(app, mail):
    """Details -> emailed code (a wrong one is refused) -> username/password with confirmation -> signed in."""
    tag = secrets.token_hex(3)
    email = f"new.{tag}@example.com"
    app.tap_text("Create an account")
    app.see("Create account")
    app.type("First name", "Ravi")
    app.type("Last name", "Kumar")
    app.type("Email", email)
    before = mail.count(email)
    app.tap_id("send-code")
    app.see("We emailed a 6-digit code")
    code = mail(email, after=before)
    app.type("Verification code", "000000" if code != "000000" else "111111")
    app.tap_id("verify-code")
    app.see("Incorrect code")
    app.type("Verification code", code)
    app.tap_id("verify-code")
    app.see("Email verified")
    app.type("Username", f"ravi_{tag}")
    app.type("Password", PASSWORD)
    app.type("Confirm password", "different-pass-1")
    app.tap_id("create-account")
    app.see("match")
    app.type("Confirm password", PASSWORD)
    app.tap_id("create-account")
    app.see("Home")


def test_sign_out_then_forgot_password(app, account, mail):
    """Sign out; an unknown email is refused; email -> code -> new password + confirmation; sign in with it."""
    new_pw = "Brand-new-pass-9"
    app.tap_text("More")
    app.scroll_to_text("Sign out").click()
    app.see("Welcome back")
    app.tap_id("forgot-password")
    app.type("Email", "nobody.here@example.com")
    app.tap_id("send-reset-code")
    app.see("No account is registered")
    app.type("Email", account["email"])
    before = mail.count(account["email"])
    app.tap_id("send-reset-code")
    app.see("We emailed a 6-digit code")
    app.type("Verification code", mail(account["email"], after=before))
    app.tap_id("verify-reset-code")
    app.see("Step 3 of 3")
    app.type("New password", new_pw)
    app.type("Confirm new password", "mismatch-pass-1")
    app.tap_id("reset-password")
    app.see("match")
    app.type("Confirm new password", new_pw)
    app.tap_id("reset-password")
    app.see("Welcome back")
    app.sign_in(account["username"], new_pw)
    app.see("Home")
    account["password"] = new_pw


def test_tab_order(app):
    """The tabs are Home, Budgets, Transactions and More."""
    for name in ("Home", "Budgets", "Transactions", "More"):
        assert app.has_text(name, 10), name


def test_add_transaction(app):
    """Add a Food expense for today; it appears in the list."""
    app.tap_text("Transactions")
    app.tap_id("add")
    app.type("Date", date.today().isoformat())
    app.type("Description", "E2E coffee beans")
    app.type("Amount", "450")
    app.tap_text("Food")
    app.tap_id("save")
    app.see("E2E coffee beans")


def test_add_budget_shows_exceeded(app):
    """A 100 Food budget for this month (450 spent) shows Exceeded."""
    app.tap_text("Budgets")
    app.tap_id("add-budget")
    app.tap_text("Food")
    app.type("Budget amount", "100")
    app.tap_id("save-budget")
    app.see("Food")
    app.see("Exceeded")


def test_notifications_list_exceeded_budget(app):
    """The exceeded Food budget is listed under Notifications."""
    app.tap_text("More")
    app.tap_text("Notifications")
    app.see("Food")
    app.d.back()


def test_profile_screen(app):
    """Profile shows the account, password, data and delete sections."""
    app.tap_text("More")
    app.tap_text("Profile")
    app.see("Change password")
    app.scroll_to_text("Delete my account")
    app.d.back()
