"""Registration with an emailed code, login (email or username), forgot password, logout."""

import secrets

import pytest
import requests

from conftest import PASSWORD


def test_unauthenticated_visit_redirects_to_login(web):
    """Opening a protected page without a session lands on the sign-in page."""
    web.signed_out()
    web.open("/dashboard")
    web.on_path("/login")
    web.text_present("Welcome back")


def test_login_with_wrong_password_shows_error(web, account):
    """A wrong password is rejected with an error and no session."""
    web.open("/login")
    web.fill("Email or username", account["username"])
    web.fill("Password", "definitely-wrong")
    web.click("Sign in →")
    assert "Invalid" in web.error_alert()
    assert not web.logged_in()


def test_register_two_steps_with_otp(web, mail):
    """Details -> emailed 6-digit code -> username and password (with confirmation) -> account created and signed in."""
    web.signed_out()
    tag = secrets.token_hex(3)
    email = f"new.{tag}@example.com"
    web.open("/register")
    web.fill("First name", "Ravi")
    web.fill("Last name", "Kumar")
    web.fill("Email address", email)
    before = mail.count(email)
    web.click("Send verification code →")
    web.text_present("We emailed a 6-digit code")
    code = mail(email, after=before)
    bad = "000000" if code != "000000" else "111111"
    web.fill("Verification code", bad)
    web.click("Verify email →")
    assert "Incorrect code" in web.error_alert()
    web.fill("Verification code", code)
    web.click("Verify email →")
    web.text_present("Email verified")
    web.fill("Username", f"ravi_{tag}")
    web.fill("Password", PASSWORD)
    web.fill("Confirm password", "something-else-1")
    web.click("Create account →")
    assert "do not match" in web.error_alert()
    web.fill("Confirm password", PASSWORD)
    web.click("Create account →")
    web.on_path("/dashboard")
    assert web.logged_in()


def test_register_existing_email_is_refused(web, account):
    """Asking for a code for an email that already has an account is refused."""
    web.signed_out()
    web.open("/register")
    web.fill("First name", "Dup")
    web.fill("Last name", "User")
    web.fill("Email address", account["email"])
    web.click("Send verification code →")
    assert "already exists" in web.error_alert()


@pytest.mark.parametrize("who", ["email", "username"])
def test_login_with_email_or_username(web, account, who):
    """Both the email address and the username sign in, and logout ends the session."""
    web.signed_out()
    web.login(account[who], account["password"])
    web.on_path("/dashboard")
    assert web.logged_in()
    web.logout()
    web.on_path("/login")
    assert not web.logged_in()


def test_forgot_password_unknown_email(web):
    """An email with no account gets a clear message and no code step."""
    web.signed_out()
    web.open("/forgot-password")
    web.fill("Email address", "nobody.here@example.com")
    web.click("Send code →")
    assert "No account is registered" in web.error_alert()


def test_forgot_password_resets_and_new_password_works(web, account, mail):
    """Email -> code -> new password + confirmation -> back to sign in; the new password works, the old one does not."""
    new_pw = "Brand-new-pass-9"
    web.signed_out()
    web.open("/forgot-password")
    web.fill("Email address", account["email"])
    before = mail.count(account["email"])
    web.click("Send code →")
    web.text_present("We emailed a 6-digit code")
    web.fill("Verification code", mail(account["email"], after=before))
    web.click("Verify code →")
    web.text_present("Choose a new password")
    web.fill("New password", new_pw)
    web.fill("Confirm new password", "mismatch-pass-1")
    web.click("Reset password →")
    assert "do not match" in web.error_alert()
    web.fill("Confirm new password", new_pw)
    web.click("Reset password →")
    web.on_path("/login")
    web.login(account["username"], account["password"])      # old password
    assert "Invalid" in web.error_alert()
    web.login(account["username"], new_pw)
    web.on_path("/dashboard")
    account["password"] = new_pw
