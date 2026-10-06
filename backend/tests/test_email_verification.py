"""Registration with an emailed 6-digit code. SMTP is replaced by a recorder; no mail is really sent."""

import re
import smtplib
from datetime import timedelta

import pytest

from app.core import database
from app.core.config import get_settings
from app.core.security import create_access_token
from app.models import EmailVerification

START, VERIFY, REGISTER = "/api/auth/register/start", "/api/auth/register/verify", "/api/auth/register"
PERSON = {"first_name": "Asha", "last_name": "Rao", "email": "asha@example.com"}


@pytest.fixture(autouse=True)
def _verification_on(monkeypatch):
    s = get_settings()
    monkeypatch.setattr(s, "EMAIL_VERIFICATION_REQUIRED", True)
    monkeypatch.setattr(s, "OTP_RESEND_SECONDS", 0)       # the cooldown has its own test


@pytest.fixture
def mailbox(monkeypatch):
    """Replaces SMTP: every message is kept in a list instead of being sent."""
    sent: list = []

    class FakeSMTP:
        def __init__(self, *a, **k):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False

        def starttls(self, **k):
            pass

        def login(self, user, pw):
            pass

        def send_message(self, msg):
            sent.append(msg)

    monkeypatch.setattr(get_settings(), "SMTP_HOST", "smtp.example.com")
    monkeypatch.setattr(get_settings(), "SMTP_USERNAME", "bot@example.com")
    monkeypatch.setattr(get_settings(), "SMTP_PASSWORD", "app-password")
    monkeypatch.setattr(smtplib, "SMTP", FakeSMTP)
    return sent


def code_of(msg) -> str:
    return re.search(r"code is (\d{6})", msg.get_body(preferencelist=("plain",)).get_content()).group(1)


def full_payload(token, **over):
    return {**PERSON, "username": "asha_rao", "password": "s3cret-pass", "verification_token": token, **over}


def verified_token(client, mailbox, email="asha@example.com", index=0):
    return client.post(VERIFY, json={"email": email, "code": code_of(mailbox[index])}).json()["verification_token"]


def test_code_is_emailed_and_verifies_the_address(client, mailbox):
    r = client.post(START, json=PERSON)
    assert r.status_code == 200 and r.json()["expires_in_seconds"] == 600
    assert len(mailbox) == 1 and mailbox[0]["To"] == "asha@example.com"
    assert mailbox[0]["From"] == "bot@example.com" and "Hello Asha" in mailbox[0].get_body(preferencelist=("plain",)).get_content()
    html_body = mailbox[0].get_body(preferencelist=("html",)).get_content()      # the branded HTML alternative
    assert code_of(mailbox[0]) in html_body and "Valid for 10 minutes" in html_body and "#020617" in html_body
    assert 'src="cid:finmonitor-logo"' in html_body                                   # the header shows the logo
    inline = [p for p in mailbox[0].walk() if p.get_content_type() == "image/png"]
    assert len(inline) == 1 and inline[0]["Content-ID"] == "<finmonitor-logo>"         # ...attached inside the email
    created = client.post(REGISTER, json=full_payload(verified_token(client, mailbox)))
    assert created.status_code == 201
    assert created.json()["username"] == "asha_rao" and created.json()["name"] == "Asha Rao"
    for who in ("asha@example.com", "ASHA_RAO"):          # sign in with the email OR the username
        assert client.post("/api/auth/login", json={"email": who, "password": "s3cret-pass"}).status_code == 200


def test_registration_needs_the_verification_token(client, mailbox):
    assert client.post(REGISTER, json=full_payload(None)).status_code == 422
    assert client.post(REGISTER, json=full_payload("not-a-token")).status_code == 422
    assert client.post(REGISTER, json=full_payload(create_access_token(1))).status_code == 422   # a login token is no email proof
    client.post(START, json=PERSON)
    token = verified_token(client, mailbox)
    assert client.post(REGISTER, json=full_payload(token, email="someone.else@example.com")).status_code == 422


def test_wrong_code_counts_attempts_then_locks(client, mailbox):
    client.post(START, json=PERSON)
    good = code_of(mailbox[0])
    bad = "000000" if good != "000000" else "111111"
    msgs = [client.post(VERIFY, json={"email": "asha@example.com", "code": bad}).json()["error"]["message"] for _ in range(5)]
    assert msgs[0] == "Incorrect code. 4 attempts left." and msgs[-1].endswith("Request a new one.")
    assert client.post(VERIFY, json={"email": "asha@example.com", "code": good}).status_code == 422   # locked, even for the right code


def test_code_is_single_use(client, mailbox):
    client.post(START, json=PERSON)
    code = code_of(mailbox[0])
    assert client.post(VERIFY, json={"email": "asha@example.com", "code": code}).status_code == 200
    assert client.post(VERIFY, json={"email": "asha@example.com", "code": code}).status_code == 422


def test_a_new_code_replaces_the_old_one(client, mailbox):
    client.post(START, json=PERSON)
    client.post(START, json=PERSON)
    assert len(mailbox) == 2
    with database.SessionLocal() as db:
        assert db.query(EmailVerification).count() == 1                  # only the latest code is kept


def test_expired_code_is_refused(client, mailbox):
    client.post(START, json=PERSON)
    with database.SessionLocal() as db:
        row = db.query(EmailVerification).one()
        row.expires_at = row.expires_at - timedelta(minutes=30)
        db.commit()
    assert client.post(VERIFY, json={"email": "asha@example.com", "code": code_of(mailbox[0])}).status_code == 422


def test_resend_cooldown(client, mailbox, monkeypatch):
    monkeypatch.setattr(get_settings(), "OTP_RESEND_SECONDS", 60)
    assert client.post(START, json=PERSON).status_code == 200
    again = client.post(START, json=PERSON)
    assert again.status_code == 429 and len(mailbox) == 1


def test_existing_email_and_taken_username_are_refused(client, mailbox):
    client.post(START, json=PERSON)
    assert client.post(REGISTER, json=full_payload(verified_token(client, mailbox))).status_code == 201
    assert client.post(START, json=PERSON).status_code == 409           # that email already has an account
    client.post(START, json={**PERSON, "email": "second@example.com"})
    t2 = verified_token(client, mailbox, "second@example.com", index=1)
    taken = client.post(REGISTER, json=full_payload(t2, email="second@example.com", username="ASHA_RAO"))
    assert taken.status_code == 409 and "username" in taken.json()["error"]["message"].lower()


@pytest.mark.parametrize("username", ["ab", "has space", "bad!char", "x" * 31])
def test_username_rules(client, mailbox, username):
    client.post(START, json=PERSON)
    token = verified_token(client, mailbox)
    assert client.post(REGISTER, json=full_payload(token, username=username)).status_code == 422


def test_smtp_failure_is_reported_without_leaking_details(client, mailbox, monkeypatch):
    class Broken:
        def __init__(self, *a, **k):
            raise smtplib.SMTPConnectError(421, "secret-host-detail")

    monkeypatch.setattr(smtplib, "SMTP", Broken)
    r = client.post(START, json=PERSON)
    assert r.status_code == 503 and "secret-host-detail" not in r.text


def test_without_smtp_development_logs_the_code(client, caplog):
    caplog.set_level("WARNING")
    assert client.post(START, json=PERSON).status_code == 200
    assert re.search(r"verification code for asha@example.com is \d{6}", caplog.text)


def test_html_email_escapes_outside_values():
    from app.services.email_service import verification_html
    body = verification_html("FinMonitor", "<script>alert(1)</script>", "123456", 10, 'https://x.example/l.png"onerror="x')
    assert "<script>" not in body and "&lt;script&gt;" in body
    assert 'onerror="x' not in body.replace("&quot;", "")                     # the logo URL cannot break out of its attribute
    assert "<img" not in verification_html("FinMonitor", "Asha", "123456", 10)  # no logo URL: no image


START_R, VERIFY_R, RESET_R = "/api/auth/forgot-password/start", "/api/auth/forgot-password/verify", "/api/auth/forgot-password/reset"


def _account(client, mailbox):
    client.post(START, json=PERSON)
    assert client.post(REGISTER, json=full_payload(verified_token(client, mailbox))).status_code == 201


def test_forgot_password_full_flow(client, mailbox):
    _account(client, mailbox)
    assert client.post(START_R, json={"email": "asha@example.com"}).status_code == 200
    msg = mailbox[-1]
    assert "Reset your" in msg["Subject"] and "Reset Your Password" in msg.get_body(preferencelist=("html",)).get_content()
    token = client.post(VERIFY_R, json={"email": "asha@example.com", "code": code_of(msg)}).json()["verification_token"]
    body = {"email": "asha@example.com", "verification_token": token, "new_password": "brand-new-pass"}
    assert client.post(RESET_R, json=body).status_code == 204
    assert client.post("/api/auth/login", json={"email": "asha_rao", "password": "brand-new-pass"}).status_code == 200
    assert client.post("/api/auth/login", json={"email": "asha_rao", "password": "s3cret-pass"}).status_code == 401


def test_forgot_password_unknown_email_is_404_and_sends_nothing(client, mailbox):
    assert client.post(START_R, json={"email": "nobody@example.com"}).status_code == 404 and mailbox == []


def test_reset_needs_a_reset_token(client, mailbox):
    _account(client, mailbox)
    client.post(START, json={**PERSON, "email": "other@example.com"})
    reg_token = verified_token(client, mailbox, "other@example.com", index=1)     # a registration token is no reset proof
    body = {"email": "asha@example.com", "verification_token": reg_token, "new_password": "brand-new-pass"}
    assert client.post(RESET_R, json=body).status_code == 422
    assert client.post(RESET_R, json={**body, "verification_token": create_access_token(1)}).status_code == 422


def test_reset_code_and_registration_code_do_not_mix(client, mailbox):
    _account(client, mailbox)
    client.post(START_R, json={"email": "asha@example.com"})
    assert client.post(VERIFY, json={"email": "asha@example.com", "code": code_of(mailbox[-1])}).status_code == 422


def test_profile_email_change_needs_the_code_sent_to_the_new_address(client, mailbox):
    _account(client, mailbox)
    tok = client.post("/api/auth/login", json={"email": "asha_rao", "password": "s3cret-pass"}).json()["access_token"]
    h = {"Authorization": f"Bearer {tok}"}
    body = {"new_email": "New@Example.com", "password": "s3cret-pass"}
    assert client.put("/api/auth/email", headers=h, json=body).status_code == 422                       # no code
    assert client.post("/api/auth/email/start", headers=h, json={**body, "password": "bad"}).status_code == 403
    n = len(mailbox)
    assert client.post("/api/auth/email/start", headers=h, json=body).status_code == 200
    assert len(mailbox) == n + 1 and mailbox[-1]["To"] == "new@example.com"
    code = code_of(mailbox[-1])
    bad = "000000" if code != "000000" else "111111"
    assert client.put("/api/auth/email", headers=h, json={**body, "code": bad}).status_code == 422
    assert client.put("/api/auth/email", headers=h, json={**body, "new_email": "other@example.com", "code": code}).status_code == 422   # bound to the address
    r = client.put("/api/auth/email", headers=h, json={**body, "code": code})
    assert r.status_code == 200 and r.json()["email"] == "new@example.com"
    assert client.post("/api/auth/login", json={"email": "new@example.com", "password": "s3cret-pass"}).status_code == 200
    assert client.post("/api/auth/login", json={"email": "asha@example.com", "password": "s3cret-pass"}).status_code == 401


def test_email_change_to_a_taken_address_is_refused_before_sending(client, mailbox):
    _account(client, mailbox)
    client.post(START, json={**PERSON, "email": "b@example.com"})
    client.post(REGISTER, json=full_payload(verified_token(client, mailbox, "b@example.com", 1), email="b@example.com", username="bee_user"))
    tok = client.post("/api/auth/login", json={"email": "asha_rao", "password": "s3cret-pass"}).json()["access_token"]
    n = len(mailbox)
    r = client.post("/api/auth/email/start", headers={"Authorization": f"Bearer {tok}"}, json={"new_email": "b@example.com", "password": "s3cret-pass"})
    assert r.status_code == 409 and len(mailbox) == n
