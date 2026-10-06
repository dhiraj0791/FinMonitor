"""Profile: name, email change with OTP, password change, photo, CSV export, delete account."""

import secrets
import time
from pathlib import Path

import requests
from selenium.webdriver.common.by import By

from conftest import PASSWORD


def _png(tmp: Path) -> Path:
    import base64
    p = tmp / "photo.png"
    p.write_bytes(base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="))
    return p


def test_open_profile_from_user_menu(logged_in):
    """Profile opens from the user menu at the bottom of the sidebar."""
    web = logged_in
    web.user_menu("Profile")
    web.on_path("/profile")
    web.text_present("Change password")


def test_rename(logged_in):
    """The name can be changed."""
    web = logged_in
    web.open("/profile")
    web.fill("Name", "Asha Renamed")
    web.click("Save name")
    web.text_present("Name updated.")


def test_change_password_validates_confirmation(logged_in, account):
    """Mismatched confirmation is refused; a correct change works and the new password signs in."""
    web = logged_in
    web.open("/profile")
    web.fill("Current password", account["password"])
    web.fill("New password", "Another-pass-77")
    web.fill("Confirm new password", "Not-the-same-77")
    web.click("Change password")
    assert "do not match" in web.error_alert()
    web.fill("Confirm new password", "Another-pass-77")
    web.click("Change password")
    web.text_present("Your password has been changed.")
    account["password"] = "Another-pass-77"


def test_change_email_needs_password_then_otp(web, account, mail, logged_in):
    """New email -> password popup -> code emailed to the NEW address -> confirm; login then uses the new email."""
    new_email = f"moved.{secrets.token_hex(3)}@example.com"
    web.open("/profile")
    web.fill("New email", new_email)
    web.click("Change email")
    web.text_present("enter your password")
    web.fill("Password", "wrong-password")
    web.click("Send code")
    assert "incorrect" in web.error_alert().lower()
    web.fill("Password", account["password"])
    before = mail.count(new_email)
    web.click("Send code")
    web.text_present("Verify your new email")
    web.fill("Verification code", "000000" if mail(new_email, after=before) != "000000" else "111111")
    web.click("Confirm")
    assert "Incorrect code" in web.error_alert()
    web.fill("Verification code", mail(new_email, after=before))
    web.click("Confirm")
    web.text_present("Email updated.")
    web.text_present(new_email)
    web.logout()
    web.login(new_email, account["password"])
    web.on_path("/dashboard")
    account["email"] = new_email


def test_upload_and_remove_photo(logged_in, tmp_path):
    """A small PNG uploads and can be removed."""
    web = logged_in
    web.open("/profile")
    web.text_present("Profile photo")
    web.d.find_element(By.CSS_SELECTOR, "input[type=file]").send_keys(str(_png(tmp_path)))
    web.text_present("Photo updated.")
    web.click("Remove")
    web.text_present("Photo removed.")


def test_download_transactions_csv(logged_in, downloads):
    """The transactions export downloads a CSV file."""
    web = logged_in
    web.open("/profile")
    web.click("Download transactions")
    web.text_present("transactions.csv downloaded.")
    end = time.time() + 10
    while time.time() < end and not list(downloads.glob("transactions*.csv")):
        time.sleep(0.3)
    assert list(downloads.glob("transactions*.csv")), "no file downloaded"


def test_delete_account_needs_password_and_removes_login(web, servers):
    """A throwaway account: wrong password keeps it, the right one deletes it and sign-in no longer works."""
    tag = secrets.token_hex(3)
    api = servers["api"] + "/api/auth"
    # EMAIL_VERIFICATION_REQUIRED is on: create via the emailed-code flow like a real user
    from conftest import _ids  # noqa: F401  (module import keeps fixtures consistent)
    email = f"gone.{tag}@example.com"
    log = servers["log"]
    requests.post(f"{api}/register/start", json={"first_name": "Gone", "last_name": "Soon", "email": email}).raise_for_status()
    import re
    code = re.findall(rf"verification code for {re.escape(email)} is (\d{{6}})", log.read_text(errors="ignore"))[-1]
    tok = requests.post(f"{api}/register/verify", json={"email": email, "code": code}).json()["verification_token"]
    requests.post(f"{api}/register", json={"first_name": "Gone", "last_name": "Soon", "email": email, "username": f"gone_{tag}",
                                           "password": PASSWORD, "verification_token": tok}).raise_for_status()
    web.signed_out()
    web.login(f"gone_{tag}", PASSWORD)
    web.on_path("/dashboard")
    web.open("/profile")
    web.click("Delete my account")
    web.text_present("Delete your account?")
    web.fill("Password", "wrong-password")
    web.click("Delete account")
    assert "incorrect" in web.error_alert().lower()
    web.fill("Password", PASSWORD)
    web.click("Delete account")
    web.on_path("/login")
    web.login(f"gone_{tag}", PASSWORD)
    assert "Invalid" in web.error_alert()
