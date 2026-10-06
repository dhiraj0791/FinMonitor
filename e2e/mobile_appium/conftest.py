"""Appium end-to-end fixtures: a throwaway backend (reachable from the emulator at 10.0.2.2) and the Android app.

Environment: APP_PATH (the APK built with EXPO_PUBLIC_API_URL=http://10.0.2.2:<E2E_API_PORT>), APPIUM_URL
(default http://127.0.0.1:4723), DEVICE_NAME, E2E_API_PORT (default 8771).
Emailed codes are read from the throwaway server's log (no SMTP is configured, so it logs them).
"""

import os
import re
import secrets
import shutil
import subprocess
import tempfile
import time
from pathlib import Path

import pytest
import requests

from helpers import App

ROOT = Path(__file__).resolve().parents[2]
BACKEND = ROOT / "backend"
API_PORT = int(os.environ.get("E2E_API_PORT", "8771"))
API = f"http://127.0.0.1:{API_PORT}"
APPIUM_URL = os.environ.get("APPIUM_URL", "http://127.0.0.1:4723")
PASSWORD = "E2e-pass-123"


def _appium_up() -> bool:
    try:
        return requests.get(APPIUM_URL + "/status", timeout=3).ok
    except requests.RequestException:
        return False


@pytest.fixture(scope="session")
def servers():
    work = Path(tempfile.mkdtemp(prefix="finmonitor-e2e-m-"))
    (work / "user_models").mkdir()
    (work / "uploads").mkdir()
    log_path = work / "backend.log"
    py = BACKEND / ".venv" / "Scripts" / "python.exe"
    if not py.exists():
        py = BACKEND / ".venv" / "bin" / "python"
    env = {
        **os.environ,
        "DATABASE_URL": f"sqlite:///{(work / 'e2e.db').as_posix()}", "SECRET_KEY": secrets.token_urlsafe(48),
        "USER_MODELS_DIR": str(work / "user_models"), "UPLOADS_DIR": str(work / "uploads"),
        "ENVIRONMENT": "development", "EMAIL_VERIFICATION_REQUIRED": "true", "PREDICTION_TRAINING": "inline",
        "SMTP_HOST": "", "SMTP_USERNAME": "", "SMTP_PASSWORD": "", "SMTP_FROM": "", "OTP_RESEND_SECONDS": "0",
        **{f"RATE_LIMIT_{n}_PER_MINUTE": "1000" for n in ("AUTH", "CLASSIFY", "FEEDBACK", "IMPORT", "IMPORT_PREVIEW", "GENERATE", "REVIEW")},
    }
    log = open(log_path, "wb")
    # 0.0.0.0: the emulator reaches the PC as 10.0.2.2, which is not loopback
    api = subprocess.Popen([str(py), "-m", "uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", str(API_PORT)],
                           cwd=BACKEND, env=env, stdout=log, stderr=subprocess.STDOUT)
    try:
        end = time.time() + 90
        while True:
            try:
                if requests.get(API + "/api/health", timeout=2).ok:
                    break
            except requests.RequestException:
                pass
            if time.time() > end or api.poll() is not None:
                raise RuntimeError("backend did not start")
            time.sleep(0.5)
        yield {"api": API, "log": log_path}
    finally:
        if api.poll() is None:
            if os.name == "nt":
                subprocess.run(["taskkill", "/F", "/T", "/PID", str(api.pid)], capture_output=True)
            else:
                api.terminate()
        log.close()
        shutil.rmtree(work, ignore_errors=True)


@pytest.fixture(scope="session")
def driver(servers):
    app_path = os.environ.get("APP_PATH")
    if not app_path or not Path(app_path).exists():
        pytest.skip("set APP_PATH to the built APK (see e2e/mobile_appium/README.md)")
    if not _appium_up():
        pytest.skip(f"no Appium server at {APPIUM_URL} (start it with: appium)")
    from appium import webdriver
    from appium.options.android import UiAutomator2Options
    opts = UiAutomator2Options()
    opts.platform_name = "Android"
    opts.device_name = os.environ.get("DEVICE_NAME", "Android Emulator")
    opts.app = app_path
    opts.auto_grant_permissions = True
    opts.new_command_timeout = 300
    drv = webdriver.Remote(APPIUM_URL, options=opts)
    drv.implicitly_wait(0)
    yield drv
    drv.quit()


@pytest.fixture
def app(driver):
    return App(driver)


@pytest.fixture(scope="session")
def mail(servers):
    def pattern(email):
        return re.compile(rf"verification code for {re.escape(email.lower())} is (\d{{6}})")

    def last_code(email: str, timeout: int = 20, after: int = 0) -> str:
        end = time.time() + timeout
        while time.time() < end:
            found = pattern(email).findall(servers["log"].read_text(errors="ignore"))
            if len(found) > after:
                return found[-1]
            time.sleep(0.3)
        raise AssertionError(f"no verification code was sent to {email}")

    last_code.count = lambda email: len(pattern(email).findall(servers["log"].read_text(errors="ignore")))
    return last_code


@pytest.fixture(scope="module")
def account(servers, mail):
    """A registered user, created through the API with a real emailed code."""
    tag = secrets.token_hex(3)
    acct = {"first": "Mia", "last": "Tester", "email": f"mia.{tag}@example.com", "username": f"mia_{tag}", "password": PASSWORD}
    base = servers["api"] + "/api/auth"
    before = mail.count(acct["email"])
    requests.post(f"{base}/register/start", json={"first_name": acct["first"], "last_name": acct["last"], "email": acct["email"]}).raise_for_status()
    token = requests.post(f"{base}/register/verify", json={"email": acct["email"], "code": mail(acct["email"], after=before)}).json()["verification_token"]
    requests.post(f"{base}/register", json={"first_name": acct["first"], "last_name": acct["last"], "email": acct["email"],
                                           "username": acct["username"], "password": PASSWORD, "verification_token": token}).raise_for_status()
    return acct
