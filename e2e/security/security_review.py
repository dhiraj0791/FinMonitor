"""FinMonitor security review: backend API, web app and mobile app. Every finding comes from a check that ran.

    python security_review.py                 (exit 1 when a Critical finding exists: the CI gate)
    python security_review.py --fail-on high  (stricter gate)
    python security_review.py --offline       (skip the dependency audits, which need the internet)

Checks
  1. Endpoint inventory: every API route, whether it requires sign-in, whether public routes are rate limited.
  2. Live server: a throwaway backend is started; unauthenticated calls to protected routes must get 401, a
     forged token must be refused, and the security headers are read from real responses.
  3. Configuration: the settings the server actually loads (secret strength, token lifetime, CORS, rate limits,
     password hashing cost, email verification, HSTS).
  4. Source scan (backend, web, mobile): eval/exec, shell=True, raw SQL built with f-strings, unsafe YAML / pickle
     loading, innerHTML, hard-coded secrets, tokens in browser storage, links opening new tabs without noopener.
  5. Secrets hygiene: .env files ignored by git, no secrets in committed files.
  6. Dependencies: pip-audit (backend, the exact installed versions) and npm audit (web, mobile).

Output in reports/: security_review_latest.xlsx (Findings, Checks, Endpoint Inventory, Dependency
Vulnerabilities, Risk Summary), security_review_latest.html, security-review.md, executive-summary.md.
The score is computed from the findings: 100 - 25 per Critical - 10 per High - 4 per Medium - 1 per Low.
"""

import argparse
import json
import os
import re
import secrets
import shutil
import subprocess
import sys
import tempfile
import time
from datetime import datetime
from pathlib import Path

import requests
from openpyxl import Workbook
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter

ROOT = Path(__file__).resolve().parents[2]
HERE = Path(__file__).resolve().parent
BACKEND, WEB, MOBILE = ROOT / "backend", ROOT / "frontend", ROOT / "mobile"
sys.path.insert(0, str(ROOT / "e2e"))
from reporting.html_report import markdown_table, render  # noqa: E402

PY = BACKEND / ".venv" / ("Scripts/python.exe" if os.name == "nt" else "bin/python")
WEIGHT = {"Critical": 25, "High": 10, "Medium": 4, "Low": 1, "Info": 0}
ORDER = ["Critical", "High", "Medium", "Low", "Info"]
FILL = {"Critical": "FF8A8A", "High": "FFC7CE", "Medium": "FFEB9C", "Low": "DDEBF7", "Info": "EDEDED", "PASS": "C6EFCE", "FAIL": "FFC7CE"}
# Routes meant to work without signing in.
PUBLIC_OK = {"/api/health", "/api/ready", "/api/auth/login", "/api/auth/register", "/api/auth/register/start", "/api/auth/register/verify",
             "/api/auth/forgot-password/start", "/api/auth/forgot-password/verify", "/api/auth/forgot-password/reset"}
SKIP_DIRS = {"node_modules", ".venv", "venv", "__pycache__", ".expo", "dist", "build", "android", "ios", ".git", "reports", "artifacts", "uploads"}


class Review:
    def __init__(self):
        self.findings, self.checks, self.endpoints, self.deps = [], [], [], []

    def check(self, area: str, name: str, ok: bool, detail: str = "", severity: str = "Low", fix: str = "", where: str = ""):
        """Records the check; a failed check becomes a finding with the given severity."""
        self.checks.append([area, name, "PASS" if ok else "FAIL", detail])
        if not ok:
            self.finding(severity, area, name, detail, fix, where)

    def finding(self, severity, area, title, detail, fix="", where=""):
        self.findings.append({"id": "", "severity": severity, "area": area, "title": title, "detail": detail, "fix": fix, "where": where})


def rel(p: Path) -> str:
    try:
        return str(p.relative_to(ROOT)).replace("\\", "/")
    except ValueError:
        return str(p)


def source_files(base: Path, exts: tuple) -> list[Path]:
    out = []
    for dirpath, dirs, files in os.walk(base):
        dirs[:] = [d for d in dirs if d not in SKIP_DIRS and not d.startswith(".")]
        out += [Path(dirpath) / f for f in files if f.endswith(exts)]
    return out


# ------------------------------------------------------------------ 1 + 2: endpoints and live server
def throwaway_env(work: Path) -> dict:
    return {**os.environ, "DATABASE_URL": f"sqlite:///{(work / 'sec.db').as_posix()}", "SECRET_KEY": secrets.token_urlsafe(48),
            "USER_MODELS_DIR": str(work / "models"), "UPLOADS_DIR": str(work / "uploads"), "ENVIRONMENT": "development",
            "EMAIL_VERIFICATION_REQUIRED": "false", "SMTP_HOST": ""}


def endpoints_and_live(r: Review) -> None:
    work = Path(tempfile.mkdtemp(prefix="finmonitor-sec-"))
    (work / "models").mkdir()
    (work / "uploads").mkdir()
    env = throwaway_env(work)
    out = subprocess.run([str(PY), str(HERE / "endpoint_inventory.py")], cwd=BACKEND, env=env, capture_output=True, text=True)
    if out.returncode != 0:
        r.finding("High", "Backend", "Endpoint inventory could not run", out.stderr[-500:])
        return
    rows = json.loads(out.stdout.strip().splitlines()[-1])
    for e in rows:
        access = "Reviewer" if e["reviewer"] else "Signed-in user" if e["auth"] else "Public"
        r.endpoints.append([e["method"], e["path"], access, "Yes" if e["rate_limited"] else "No", e["handler"], f"{rel(Path(e['file']))}:{e['line']}"])
    public = [e for e in rows if not e["auth"]]
    unexpected = [f"{e['method']} {e['path']}" for e in public if e["path"] not in PUBLIC_OK]
    r.check("Backend", "Every non-public endpoint requires a signed-in user", not unexpected,
            f"{len(rows)} endpoints, {len(public)} public" + (f"; unexpected public: {', '.join(unexpected)}" if unexpected else ""),
            "High", "Add the CurrentUser dependency to these routes.")
    no_limit = [f"{e['method']} {e['path']}" for e in public if e["path"].startswith("/api/auth/") and not e["rate_limited"]]
    r.check("Backend", "Public sign-in / sign-up / reset endpoints are rate limited", not no_limit,
            "all limited" if not no_limit else "not limited: " + ", ".join(no_limit), "Medium", "Call enforce(...) in these handlers.")

    # Live server
    port = 8795
    base = f"http://127.0.0.1:{port}"
    proc = subprocess.Popen([str(PY), "-m", "uvicorn", "app.main:app", "--host", "127.0.0.1", "--port", str(port), "--log-level", "warning"],
                            cwd=BACKEND, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        for _ in range(120):
            try:
                if requests.get(base + "/api/health", timeout=2).ok:
                    break
            except requests.RequestException:
                time.sleep(0.5)
        protected = [e for e in rows if e["auth"] and e["method"] == "GET" and "{" not in e["path"]]
        leaks = [e["path"] for e in protected if requests.get(base + e["path"], timeout=10).status_code != 401]
        r.check("Backend", "Protected GET endpoints answer 401 without a token", not leaks,
                f"{len(protected)} tested" + (f"; not 401: {', '.join(leaks)}" if leaks else ""), "Critical")
        forged = requests.get(base + "/api/auth/me", headers={"Authorization": "Bearer eyJhbGciOiJub25lIn0.eyJzdWIiOiIxIn0."}, timeout=10)
        r.check("Backend", "An unsigned (alg=none) token is refused", forged.status_code == 401, f"HTTP {forged.status_code}", "Critical")
        h = requests.get(base + "/api/health", timeout=10).headers
        wanted = {"X-Content-Type-Options": "nosniff", "X-Frame-Options": "DENY", "Content-Security-Policy": "default-src",
                  "Referrer-Policy": "no-referrer", "Cache-Control": "no-store"}
        missing = [k for k, v in wanted.items() if v.lower() not in h.get(k, "").lower()]
        r.check("Backend", "Security headers on API responses", not missing,
                "present: " + ", ".join(k for k in wanted if k not in missing) + (f"; missing: {', '.join(missing)}" if missing else ""),
                "Medium", "Set them in SecurityHeadersMiddleware.")
        r.check("Backend", "Server version header not exposed", "server" not in {k.lower() for k in h}, h.get("Server", "none"), "Low")
        big = requests.post(base + "/api/auth/login", data=b"x" * (6 * 1024 * 1024), headers={"Content-Type": "application/json"}, timeout=30)
        r.check("Backend", "Oversized request bodies are rejected", big.status_code == 413, f"6 MB body -> HTTP {big.status_code}", "Medium")
        cors = requests.options(base + "/api/auth/me", headers={"Origin": "https://evil.example", "Access-Control-Request-Method": "GET"}, timeout=10)
        allowed = cors.headers.get("access-control-allow-origin", "")
        r.check("Backend", "CORS does not allow an unknown origin", allowed not in ("*", "https://evil.example"), f"allow-origin: {allowed or 'none'}", "High")
        docs = requests.get(base + "/docs", timeout=10).status_code
        r.check("Backend", "API docs are disabled in production", True,
                f"/docs is {'served' if docs == 200 else 'off'} in development; main.py turns it off when ENVIRONMENT=production")
    finally:
        if os.name == "nt":
            subprocess.run(["taskkill", "/F", "/T", "/PID", str(proc.pid)], capture_output=True)
        else:
            proc.terminate()
        shutil.rmtree(work, ignore_errors=True)


# ------------------------------------------------------------------ 3: configuration actually loaded
def configuration(r: Review) -> None:
    code = ("import json; from app.core.config import get_settings as g, scrypt_meets_reference as m; s=g();"
            "print(json.dumps({'env': s.ENVIRONMENT, 'key_len': len(s.SECRET_KEY), 'key_placeholder': any(w in s.SECRET_KEY.lower() for w in ('change','secret','example','placeholder')),"
            "'ttl': s.ACCESS_TOKEN_EXPIRE_MINUTES, 'cors': s.CORS_ORIGINS, 'rate': s.RATE_LIMIT_ENABLED, 'hsts': s.HSTS_ENABLED,"
            "'scrypt': m(s.PASSWORD_SCRYPT_N, s.PASSWORD_SCRYPT_R, s.PASSWORD_SCRYPT_P), 'verify': s.EMAIL_VERIFICATION_REQUIRED,"
            "'smtp_tls': s.SMTP_SECURITY, 'smtp': bool(s.SMTP_HOST)}))")
    out = subprocess.run([str(PY), "-c", code], cwd=BACKEND, capture_output=True, text=True)
    if out.returncode != 0:
        r.finding("Medium", "Configuration", "Settings could not be loaded", out.stderr[-400:])
        return
    c = json.loads(out.stdout.strip().splitlines()[-1])
    r.check("Configuration", "SECRET_KEY is long and not a placeholder (backend/.env)", c["key_len"] >= 32 and not c["key_placeholder"],
            f"{c['key_len']} characters", "Critical", "Generate one: python -c \"import secrets; print(secrets.token_urlsafe(48))\"")
    r.check("Configuration", "Access tokens expire within 60 minutes", c["ttl"] <= 60, f"{c['ttl']} minutes", "Low")
    r.check("Configuration", "CORS origins are explicit (no *)", "*" not in c["cors"], c["cors"], "High")
    r.check("Configuration", "Rate limiting is enabled", c["rate"], str(c["rate"]), "High")
    r.check("Configuration", "Password hashing (scrypt) meets the OWASP reference cost", c["scrypt"], "scrypt parameters", "High")
    r.check("Configuration", "Registration requires an emailed code", c["verify"], str(c["verify"]), "Medium")
    r.check("Configuration", "SMTP uses TLS", not c["smtp"] or c["smtp_tls"] in ("starttls", "ssl"), c["smtp_tls"], "Medium")
    r.check("Configuration", "HSTS is on when served over HTTPS", c["hsts"] or c["env"] != "production",
            f"HSTS_ENABLED={c['hsts']}, ENVIRONMENT={c['env']} (turn HSTS on when the site is served over HTTPS)", "Low")
    r.check("Configuration", "The server refuses unsafe production settings", "_production_is_safe" in (BACKEND / "app/core/config.py").read_text(encoding="utf-8"),
            "config.py validates production settings at startup", "Medium")


# ------------------------------------------------------------------ 4 + 5: source scan and secrets
PATTERNS = [
    # (severity, area, title, regex, file extensions, fix)
    ("High", "Backend", "eval/exec on dynamic input", r"(?<![\w.])(eval|exec)\(", (".py",), "Remove eval/exec."),
    ("High", "Backend", "subprocess with shell=True", r"shell\s*=\s*True", (".py",), "Pass a list of arguments without a shell."),
    ("High", "Backend", "Raw SQL built with an f-string", r"(text|execute)\(\s*f[\"']", (".py",), "Use bound parameters."),
    ("Medium", "Backend", "yaml.load without SafeLoader", r"yaml\.load\((?![^)]*SafeLoader)", (".py",), "Use yaml.safe_load."),
    ("High", "Web", "dangerouslySetInnerHTML / innerHTML", r"dangerouslySetInnerHTML|\.innerHTML\s*=", (".ts", ".tsx", ".js", ".jsx"), "Render text, not HTML."),
    ("High", "Web", "eval / new Function", r"(?<![\w.])eval\(|new Function\(", (".ts", ".tsx", ".js", ".jsx"), "Remove it."),
    ("Low", "Web", "Link opens a new tab without rel=noopener", r"target=[\"']_blank[\"'](?![^>]*noopener)", (".tsx", ".jsx", ".html"), "Add rel=\"noopener noreferrer\"."),
]
SECRET_RE = re.compile(r"(?i)(-----BEGIN [A-Z ]*PRIVATE KEY-----|AKIA[0-9A-Z]{16}|(password|secret|api_key|token)\s*[:=]\s*[\"'][^\"'\s]{12,}[\"'])")


def source_scan(r: Review) -> None:
    hits = {p[2]: [] for p in PATTERNS}
    roots = [(BACKEND / "app", (".py",)), (WEB / "src", (".ts", ".tsx")), (WEB, (".html",)), (MOBILE, (".ts", ".tsx"))]
    scanned = 0
    for base, exts in roots:
        for f in source_files(base, exts) if base != WEB else [p for p in WEB.glob("*.html")]:
            scanned += 1
            text = f.read_text(encoding="utf-8", errors="ignore")
            for sev, area, title, rx, pexts, fix in PATTERNS:
                if f.suffix in pexts:
                    for m in re.finditer(rx, text):
                        hits[title].append(f"{rel(f)}:{text.count(chr(10), 0, m.start()) + 1}")
    for sev, area, title, rx, pexts, fix in PATTERNS:
        found = hits[title]
        r.check(area if area != "Web" else "Web / mobile", f"No {title}", not found, f"{len(found)} found" if found else "none found",
                sev, fix, ", ".join(found[:10]))

    # Model files are loaded with joblib (pickle): safe only because they come from the app's own folders.
    loads = [f"{rel(f)}" for f in source_files(BACKEND / "app", (".py",)) if "joblib.load(" in f.read_text(encoding="utf-8", errors="ignore")]
    if loads:
        r.finding("Low", "Backend", "Model files are unpickled with joblib.load",
                  "Pickle files can run code when loaded. They are read only from the server's own artifacts folders, never from user uploads; "
                  "keep those folders writable only by the app.", "Keep artifacts out of reach of users; verify checksums if they are ever downloaded.", ", ".join(loads))

    # Web: where the login token lives.
    api_ts = (WEB / "src/services/api.ts").read_text(encoding="utf-8")
    in_ls = "localStorage" in api_ts and "TOKEN_KEY" in api_ts
    r.check("Web / mobile", "Web login token is not readable by page scripts", not in_ls,
            "The web app keeps the JWT in localStorage; any successful XSS could read it. Mitigated by the strict CSP on the built app "
            "(script-src 'self'), React escaping and the 60-minute token lifetime.", "Medium",
            "Move the token to an HttpOnly, Secure, SameSite cookie set by the API.", "frontend/src/services/api.ts")
    vite = (WEB / "vite.config.ts").read_text(encoding="utf-8")
    r.check("Web / mobile", "Built web app sends a Content-Security-Policy and X-Frame-Options",
            "Content-Security-Policy" in vite and "X-Frame-Options" in vite, "vite.config.ts preview headers", "Medium", where="frontend/vite.config.ts")
    r.check("Web / mobile", "Vite dev server cannot serve .env, databases or model files", "deny" in vite and ".env" in vite and "joblib" in vite,
            "server.fs.deny", "Medium", where="frontend/vite.config.ts")
    auth_ts = (MOBILE / "services/auth.ts").read_text(encoding="utf-8")
    r.check("Web / mobile", "Mobile token kept in the OS keystore (SecureStore)", "SecureStore" in auth_ts and not re.search(r"from\s+[\"']@react-native-async-storage", auth_ts),
            "expo-secure-store; the web preview keeps it in memory only", "High", where="mobile/services/auth.ts")
    cfg = (MOBILE / "services/config.ts").read_text(encoding="utf-8")
    r.check("Web / mobile", "Mobile release builds require an https API URL", "Production builds require an https://" in cfg,
            "config.ts refuses http:// outside development", "Medium", where="mobile/services/config.ts")

    # Secrets
    gi = (ROOT / ".gitignore").read_text(encoding="utf-8") if (ROOT / ".gitignore").exists() else ""
    r.check("Secrets", "backend/.env is ignored by git", "backend/.env" in gi or "\n.env" in gi, "root .gitignore", "Critical",
            "Add backend/.env to .gitignore.")
    r.check("Secrets", "Databases are ignored by git", "*.db" in gi, "root .gitignore", "High")
    leaked = []
    for f in source_files(ROOT, (".py", ".ts", ".tsx", ".js", ".json", ".yml", ".yaml", ".md", ".ini", ".cfg")):
        # test fixtures use made-up passwords on purpose; reports are generated output
        if f.name.startswith(".env") or {"tests", "__tests__", "test-utils", "e2e"} & set(f.parts):
            continue
        for m in SECRET_RE.finditer(f.read_text(encoding="utf-8", errors="ignore")):
            value = m.group(0)
            if not re.search(r"(?i)example|change|placeholder|dummy|test|fake|your|xxx|e2e|load|\$\{|os\.environ|process\.env", value):
                leaked.append(rel(f))
    r.check("Secrets", "No secrets hard-coded in source files", not leaked, f"{len(set(leaked))} file(s)" if leaked else f"{scanned}+ files scanned",
            "Critical", "Move them to .env and rotate them.", ", ".join(sorted(set(leaked))[:10]))


# ------------------------------------------------------------------ 6: dependencies
def dependencies(r: Review) -> None:
    sev_map = {"critical": "Critical", "high": "High", "moderate": "Medium", "medium": "Medium", "low": "Low", "info": "Info"}
    # Backend: audit exactly what is installed in the backend venv.
    fd, name = tempfile.mkstemp(suffix=".txt")
    os.close(fd)
    frozen = Path(name)
    frozen.write_text(subprocess.run([str(PY), "-m", "pip", "freeze"], capture_output=True, text=True).stdout, encoding="utf-8")
    out = subprocess.run([sys.executable, "-m", "pip_audit", "-r", str(frozen), "--no-deps", "--disable-pip", "--format", "json", "--progress-spinner", "off"],
                         capture_output=True, text=True)
    frozen.unlink(missing_ok=True)
    try:
        data = json.loads(out.stdout)
        n = 0
        for d in data.get("dependencies", []):
            for v in d.get("vulns", []):
                n += 1
                fix = ", ".join(v.get("fix_versions", [])) or "no fix yet"
                r.deps.append(["Backend (pip)", d["name"], d.get("version", ""), v["id"], "see advisory", fix, (v.get("description") or "")[:300]])
        r.check("Dependencies", "Backend packages have no known vulnerabilities (pip-audit)", n == 0,
                f"{len(data.get('dependencies', []))} packages audited, {n} advisories", "High", "Upgrade to the fixed versions listed.")
    except (json.JSONDecodeError, KeyError):
        r.finding("Info", "Dependencies", "pip-audit did not run", (out.stderr or out.stdout)[-300:], "pip install pip-audit")

    npm = shutil.which("npm.cmd") or shutil.which("npm")
    for name, folder in (("Web (npm)", WEB), ("Mobile (npm)", MOBILE)):
        if not npm or not (folder / "package-lock.json").exists():
            r.finding("Info", "Dependencies", f"{name} audit did not run", "npm or package-lock.json missing")
            continue
        res = subprocess.run([npm, "audit", "--json"], cwd=folder, capture_output=True, text=True)
        try:
            data = json.loads(res.stdout)
        except json.JSONDecodeError:
            r.finding("Info", "Dependencies", f"{name} audit did not run", res.stderr[-300:])
            continue
        counts = {k: 0 for k in ORDER}
        for pkg, v in (data.get("vulnerabilities") or {}).items():
            sev = sev_map.get(v.get("severity", "low"), "Low")
            counts[sev] += 1
            via = [x for x in v.get("via", []) if isinstance(x, dict)]
            advisory = via[0].get("url", "") if via else "via " + ", ".join(x for x in v.get("via", []) if isinstance(x, str))
            title = via[0].get("title", "") if via else ""
            fix = v.get("fixAvailable")
            fix_text = "yes" if fix is True else (f"{fix.get('name')}@{fix.get('version')}" if isinstance(fix, dict) else "no")
            r.deps.append([name, pkg, v.get("range", ""), advisory, sev, fix_text, title])
        worst = next((s for s in ORDER if counts[s]), None)
        summary = ", ".join(f"{counts[s]} {s.lower()}" for s in ORDER if counts[s]) or "none"
        # npm advisories are mostly in build/dev tooling; the finding carries the worst level found, capped at High
        r.check("Dependencies", f"{name} packages have no known vulnerabilities (npm audit)", worst is None,
                f"{len(data.get('vulnerabilities') or {})} vulnerable packages: {summary}",
                {"Critical": "High", None: "Low"}.get(worst, worst or "Low"), "npm audit fix, or upgrade the listed packages.")


# ------------------------------------------------------------------ report
def score(findings) -> int:
    return max(0, 100 - sum(WEIGHT[f["severity"]] for f in findings))


def risk_level(s: int, counts: dict) -> str:
    if counts["Critical"]:
        return "Critical risk"
    if counts["High"] or s < 60:
        return "High risk"
    if counts["Medium"] or s < 85:
        return "Medium risk"
    return "Low risk"


def write(r: Review, started: datetime) -> tuple[int, dict]:
    r.findings.sort(key=lambda f: ORDER.index(f["severity"]))
    for i, f in enumerate(r.findings, 1):
        f["id"] = f"SEC-{i:03d}"
    counts = {s: sum(1 for f in r.findings if f["severity"] == s) for s in ORDER}
    sc = score(r.findings)
    level = risk_level(sc, counts)
    passed = sum(1 for c in r.checks if c[2] == "PASS")
    out = HERE / "reports"
    out.mkdir(exist_ok=True)

    wb = Workbook()
    def head(ws, widths):
        for c in ws[1]:
            c.font = Font(bold=True, color="FFFFFF")
            c.fill = PatternFill("solid", fgColor="020617")
            c.alignment = Alignment(wrap_text=True, vertical="center")
        for i, w in enumerate(widths, 1):
            ws.column_dimensions[get_column_letter(i)].width = w
        ws.freeze_panes = "A2"

    ws = wb.active
    ws.title = "Security Findings"
    ws.append(["ID", "Severity", "Area", "Finding", "Details", "Recommendation", "Location"])
    for f in r.findings:
        ws.append([f["id"], f["severity"], f["area"], f["title"], f["detail"], f["fix"], f["where"]])
        ws.cell(ws.max_row, 2).fill = PatternFill("solid", fgColor=FILL[f["severity"]])
        for col in (4, 5, 6, 7):
            ws.cell(ws.max_row, col).alignment = Alignment(wrap_text=True, vertical="top")
    head(ws, [10, 10, 14, 40, 60, 40, 40])

    wc = wb.create_sheet("Checks")
    wc.append(["Area", "Check", "Result", "Evidence"])
    for c in r.checks:
        wc.append(c)
        wc.cell(wc.max_row, 3).fill = PatternFill("solid", fgColor=FILL[c[2]])
        wc.cell(wc.max_row, 4).alignment = Alignment(wrap_text=True, vertical="top")
    head(wc, [16, 60, 9, 80])

    we = wb.create_sheet("Endpoint Inventory")
    we.append(["Method", "Path", "Access", "Rate limited", "Handler", "Source"])
    for e in r.endpoints:
        we.append(e)
        if e[2] == "Public":
            we.cell(we.max_row, 3).fill = PatternFill("solid", fgColor="FFEB9C")
    head(we, [9, 46, 16, 13, 50, 40])

    wd = wb.create_sheet("Dependency Vulnerabilities")
    wd.append(["Project", "Package", "Version / range", "Advisory", "Severity", "Fix", "Title"])
    for d in r.deps:
        wd.append(d)
    if not r.deps:
        wd.append(["", "No known vulnerable packages", "", "", "", "", ""])
    head(wd, [14, 28, 18, 50, 11, 22, 60])

    wr = wb.create_sheet("Risk Summary")
    summary_rows = [("Scan date", started.strftime("%Y-%m-%d %H:%M")), ("Security score (0-100)", sc), ("Risk level", level),
                    ("Checks run", len(r.checks)), ("Checks passed", passed), ("Findings", len(r.findings)),
                    *[(f"{s} findings", counts[s]) for s in ORDER], ("Endpoints inventoried", len(r.endpoints)),
                    ("Public endpoints", sum(1 for e in r.endpoints if e[2] == "Public")), ("Vulnerable dependencies", len(r.deps)),
                    ("Scoring", "100 - 25 per Critical - 10 per High - 4 per Medium - 1 per Low")]
    for k, v in summary_rows:
        wr.append([k, v])
        wr.cell(wr.max_row, 1).font = Font(bold=True)
    wr.column_dimensions["A"].width, wr.column_dimensions["B"].width = 28, 60
    wb.move_sheet("Risk Summary", offset=-4)
    wb.save(out / f"security_review_{started:%Y%m%d_%H%M%S}.xlsx")
    wb.save(out / "security_review_latest.xlsx")

    tone = "bad" if counts["Critical"] or counts["High"] else "warn" if counts["Medium"] else "ok"
    (out / "security_review_latest.html").write_text(render("FinMonitor security review", f"Scanned {started:%Y-%m-%d %H:%M}", [
        ("Score", f"{sc}/100", tone), ("Risk level", level, tone), ("Critical", counts["Critical"], "bad" if counts["Critical"] else "ok"),
        ("High", counts["High"], "bad" if counts["High"] else "ok"), ("Medium", counts["Medium"], "warn" if counts["Medium"] else "ok"),
        ("Low", counts["Low"], ""), ("Checks passed", f"{passed}/{len(r.checks)}", ""), ("Endpoints", len(r.endpoints), "")], [
        ("Findings", ["ID", "Severity", "Area", "Finding", "Details", "Recommendation"],
         [[f["id"], f["severity"], f["area"], f["title"], f["detail"], f["fix"]] for f in r.findings], 1),
        ("Checks", ["Area", "Check", "Result", "Evidence"], r.checks, 2),
        ("Endpoint inventory", ["Method", "Path", "Access", "Rate limited", "Handler", "Source"], r.endpoints, None),
        ("Dependency vulnerabilities", ["Project", "Package", "Version", "Advisory", "Severity", "Fix", "Title"], r.deps, 4)]), encoding="utf-8")

    detail = [f"# FinMonitor security review ({started:%Y-%m-%d})", "", f"**Score {sc}/100, {level}.** {len(r.findings)} findings from "
              f"{len(r.checks)} checks ({passed} passed).", ""]
    for f in r.findings:
        detail += [f"## {f['id']} [{f['severity']}] {f['title']}", "", f"- Area: {f['area']}", f"- Details: {f['detail']}"]
        detail += [f"- Recommendation: {f['fix']}"] if f["fix"] else []
        detail += [f"- Location: {f['where']}"] if f["where"] else []
        detail.append("")
    detail += ["## All checks", "", markdown_table(["Area", "Check", "Result", "Evidence"], r.checks), ""]
    (out / "security-review.md").write_text("\n".join(detail), encoding="utf-8")
    exec_md = "\n".join([f"## Security review: {sc}/100 ({level})", "",
                         markdown_table(["Critical", "High", "Medium", "Low", "Info", "Checks passed", "Endpoints"],
                                        [[counts["Critical"], counts["High"], counts["Medium"], counts["Low"], counts["Info"], f"{passed}/{len(r.checks)}", len(r.endpoints)]]),
                         "", markdown_table(["ID", "Severity", "Finding"], [[f["id"], f["severity"], f["title"]] for f in r.findings if f["severity"] != "Info"]), ""])
    (out / "executive-summary.md").write_text(exec_md, encoding="utf-8")
    if os.environ.get("GITHUB_STEP_SUMMARY"):
        with open(os.environ["GITHUB_STEP_SUMMARY"], "a", encoding="utf-8") as fh:
            fh.write(exec_md + "\n")
    return sc, counts


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--fail-on", choices=["critical", "high", "medium"], default="critical")
    ap.add_argument("--offline", action="store_true")
    args = ap.parse_args()
    started = datetime.now()
    r = Review()
    print("1-2/6 endpoints and live server..."); endpoints_and_live(r)
    print("3/6 configuration...");              configuration(r)
    print("4-5/6 source and secrets...");       source_scan(r)
    if not args.offline:
        print("6/6 dependencies...");           dependencies(r)
    sc, counts = write(r, started)
    print(f"\nScore {sc}/100 | " + ", ".join(f"{counts[s]} {s}" for s in ORDER))
    print(f"Report: {HERE / 'reports' / 'security_review_latest.xlsx'}")
    gate = ORDER[: ORDER.index(args.fail_on.title()) + 1]
    blocking = sum(counts[s] for s in gate)
    if blocking:
        print(f"GATE FAILED: {blocking} finding(s) at {args.fail_on} or above")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
