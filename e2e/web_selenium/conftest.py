"""Selenium end-to-end fixtures.

Starts a THROWAWAY FinMonitor backend (own SQLite database, user-model and upload folders in a temp dir, no real
SMTP) and the real web app (Vite dev server) pointed at it, then drives Chrome against that. Nothing touches
backend/finance.db, backend/artifacts or the real .env mail account.

Emailed codes (registration, forgot password, email change) are read from the throwaway server's log: with no SMTP
host configured the server logs the code instead of mailing it, so the OTP screens are tested for real.

Environment: HEADED=1 shows the browser; E2E_API_PORT / E2E_WEB_PORT change the ports.
"""

import itertools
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
from selenium import webdriver
from selenium.webdriver.chrome.options import Options

from helpers import Web

ROOT = Path(__file__).resolve().parents[2]
BACKEND, FRONTEND = ROOT / "backend", ROOT / "frontend"
API_PORT = int(os.environ.get("E2E_API_PORT", "8770"))
WEB_PORT = int(os.environ.get("E2E_WEB_PORT", "5180"))
API = f"http://127.0.0.1:{API_PORT}"
WEB = f"http://localhost:{WEB_PORT}"
PASSWORD = "E2e-pass-123"


def _wait_http(url: str, proc: subprocess.Popen, what: str, timeout: int = 90) -> None:
    end = time.time() + timeout
    while time.time() < end:
        if proc.poll() is not None:
            raise RuntimeError(f"{what} stopped while starting (exit {proc.returncode})")
        try:
            if requests.get(url, timeout=2).status_code < 500:
                return
        except requests.RequestException:
            pass
        time.sleep(0.5)
    raise RuntimeError(f"{what} did not start within {timeout}s")


@pytest.fixture(scope="session")
def servers():
    work = Path(tempfile.mkdtemp(prefix="finmonitor-e2e-"))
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
        "SMTP_HOST": "", "SMTP_USERNAME": "", "SMTP_PASSWORD": "", "SMTP_FROM": "",      # never send a real email
        "CORS_ORIGINS": WEB, "OTP_RESEND_SECONDS": "0",
        **{f"RATE_LIMIT_{n}_PER_MINUTE": "1000" for n in
           ("AUTH", "CLASSIFY", "FEEDBACK", "IMPORT", "IMPORT_PREVIEW", "GENERATE", "REVIEW")},
    }
    log = open(log_path, "wb")
    api = subprocess.Popen([str(py), "-m", "uvicorn", "app.main:app", "--host", "127.0.0.1", "--port", str(API_PORT)],
                           cwd=BACKEND, env=env, stdout=log, stderr=subprocess.STDOUT)
    web = None
    try:
        _wait_http(f"{API}/api/health", api, "backend")
        npm = shutil.which("npm.cmd") or shutil.which("npm")
        web = subprocess.Popen([npm, "run", "dev", "--", "--port", str(WEB_PORT), "--strictPort"], cwd=FRONTEND,
                               env={**os.environ, "VITE_API_URL": API}, stdout=subprocess.DEVNULL, stderr=subprocess.STDOUT)
        _wait_http(WEB, web, "web app")
        yield {"api": API, "web": WEB, "log": log_path}
    finally:
        for p in (web, api):
            if p and p.poll() is None:
                if os.name == "nt":
                    subprocess.run(["taskkill", "/F", "/T", "/PID", str(p.pid)], capture_output=True)
                else:
                    p.terminate()
        log.close()
        shutil.rmtree(work, ignore_errors=True)


@pytest.fixture(scope="session")
def downloads():
    path = Path(tempfile.mkdtemp(prefix="finmonitor-e2e-dl-"))
    yield path
    shutil.rmtree(path, ignore_errors=True)


@pytest.fixture(scope="session")
def driver(servers, downloads):
    opts = Options()
    if not os.environ.get("HEADED"):
        opts.add_argument("--headless=new")
    opts.add_argument("--window-size=1400,1000")
    opts.add_argument("--disable-gpu")
    opts.add_argument("--no-sandbox")
    opts.add_experimental_option("prefs", {"download.default_directory": str(downloads), "download.prompt_for_download": False,
                                           "profile.password_manager_enabled": False, "credentials_enable_service": False})
    drv = webdriver.Chrome(options=opts)     # Selenium Manager fetches the matching chromedriver
    drv.implicitly_wait(0)
    yield drv
    drv.quit()


@pytest.fixture(scope="session")
def mail(servers):
    """Reads the code the throwaway server 'emailed' (it logs it when SMTP is not configured)."""
    def last_code(email: str, timeout: int = 15, after: int = 0) -> str:
        pattern = re.compile(rf"verification code for {re.escape(email.lower())} is (\d{{6}})")
        end = time.time() + timeout
        while time.time() < end:
            found = pattern.findall(servers["log"].read_text(errors="ignore"))
            if len(found) > after:
                return found[-1]
            time.sleep(0.3)
        raise AssertionError(f"no verification code was sent to {email}")
    def count(email: str) -> int:
        return len(re.findall(rf"verification code for {re.escape(email.lower())} is", servers["log"].read_text(errors="ignore")))
    last_code.count = count
    return last_code


@pytest.fixture
def web(driver, servers):
    return Web(driver, servers["web"])


_ids = itertools.count(1)


@pytest.fixture(scope="module")
def account(servers, mail):
    """A registered user for the module (created through the API with a real emailed code)."""
    n = next(_ids)
    tag = secrets.token_hex(2)
    acct = {"first": "Asha", "last": f"Tester{n}", "email": f"asha.{tag}{n}@example.com", "username": f"asha_{tag}{n}", "password": PASSWORD}
    base = servers["api"] + "/api/auth"
    before = mail.count(acct["email"])
    requests.post(f"{base}/register/start", json={"first_name": acct["first"], "last_name": acct["last"], "email": acct["email"]}).raise_for_status()
    code = mail(acct["email"], after=before)
    token = requests.post(f"{base}/register/verify", json={"email": acct["email"], "code": code}).json()["verification_token"]
    requests.post(f"{base}/register", json={"first_name": acct["first"], "last_name": acct["last"], "email": acct["email"],
                                           "username": acct["username"], "password": PASSWORD, "verification_token": token}).raise_for_status()
    return acct


@pytest.fixture
def logged_in(web, account):
    web.ensure_logged_in(account["username"], account["password"])
    return web


MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"]


def _back(n: int):
    from datetime import date
    t = date.today()
    y, m = t.year, t.month - n
    while m < 1:
        y, m = y - 1, m + 12
    return y, m


@pytest.fixture(scope="session")
def periods():
    """The two complete months before today (the prediction needs complete past months): older, newer."""
    (y1, m1), (y2, m2) = _back(2), _back(1)
    return {"older": {"year": y1, "month": MONTH_NAMES[m1 - 1], "n": m1}, "newer": {"year": y2, "month": MONTH_NAMES[m2 - 1], "n": m2}}


@pytest.fixture(scope="session")
def csv_file(periods, tmp_path_factory):
    o, n = periods["older"], periods["newer"]
    p = tmp_path_factory.mktemp("csv") / "transactions.csv"
    p.write_text("\n".join([
        "date,description,amount,category,type,payment_method",
        f"{o['year']}-{o['n']:02d}-05,Salary older,50000,Salary,income,bank_transfer",
        f"{o['year']}-{o['n']:02d}-07,Groceries,3200,Food,expense,upi",
        f"{o['year']}-{o['n']:02d}-10,Metro card,800,Transportation,expense,debit_card",
        f"{n['year']}-{n['n']:02d}-05,Salary newer,50000,Salary,income,bank_transfer",
        f"{n['year']}-{n['n']:02d}-08,Groceries,3500,Food,expense,upi",
        f"{n['year']}-{n['n']:02d}-12,Electricity bill,2100,Bills,expense,bank_transfer",
    ]) + "\n")
    return p
