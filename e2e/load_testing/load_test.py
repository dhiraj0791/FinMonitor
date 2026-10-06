"""Baseline load test for the FinMonitor API: N virtual users for a fixed time, results to an Excel workbook.

    python load_test.py                      # 100 users, 60 s, think time 0.5-1.5 s
    python load_test.py --users 200 --duration 120 --think 0

It starts a THROWAWAY backend (own SQLite file and temp folders, no email, rate limits raised so the limiter does
not turn the test into 429s), seeds test users with three months of transactions and budgets, then every virtual
user signs in once and loops over the read endpoints the web/mobile apps call (weighted like real use), with a
random think time between requests. Your real database and models are never touched.

Report: reports/load_test_<timestamp>.xlsx (+ load_test_latest.xlsx): Summary, Endpoints, Timeline, Requests.
"""

import argparse
import asyncio
import json
import os
import random
import secrets
import shutil
import statistics
import subprocess
import sys
import tempfile
import time
from datetime import date, datetime
from pathlib import Path

import aiohttp
from openpyxl import Workbook
from openpyxl.chart import LineChart, Reference
from openpyxl.styles import Font, PatternFill
from openpyxl.utils import get_column_letter

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "e2e"))
from reporting.html_report import markdown_table, render  # noqa: E402
BACKEND = ROOT / "backend"
HERE = Path(__file__).resolve().parent
PASSWORD = "Load-test-123"
NAVY, GREEN, RED = "020617", "C6EFCE", "FFC7CE"

# Pass criteria for a baseline run (shown in the report).
MAX_AVG_MS, MAX_P95_MS, MAX_ERROR_RATE = 500, 1000, 0.01


def months_back(n: int) -> tuple[int, int]:
    t = date.today()
    y, m = t.year, t.month - n
    while m < 1:
        y, m = y - 1, m + 12
    return y, m


def endpoints() -> list[tuple[str, str, int]]:
    """(name, path, weight): what a signed-in user's screens request, most frequent first."""
    y, m = months_back(1)
    return [
        ("GET /api/transactions", "/api/transactions?limit=10&offset=0", 25),
        ("GET /api/budgets/status", f"/api/budgets/status?month={m}&year={y}", 20),
        ("GET /api/analytics/overview", "/api/analytics/overview", 15),
        ("GET /api/auth/me", "/api/auth/me", 15),
        ("GET /api/analytics/trends", "/api/analytics/trends", 10),
        ("GET /api/analytics/categories", "/api/analytics/categories", 10),
        ("GET /api/predictions", "/api/predictions", 5),
    ]


# ---------------------------------------------------------------- throwaway backend
def start_backend(port: int, work: Path) -> subprocess.Popen:
    py = BACKEND / ".venv" / "Scripts" / "python.exe"
    if not py.exists():
        py = BACKEND / ".venv" / "bin" / "python"
    (work / "user_models").mkdir()
    (work / "uploads").mkdir()
    env = {
        **os.environ,
        "DATABASE_URL": f"sqlite:///{(work / 'load.db').as_posix()}", "SECRET_KEY": secrets.token_urlsafe(48),
        "USER_MODELS_DIR": str(work / "user_models"), "UPLOADS_DIR": str(work / "uploads"),
        "ENVIRONMENT": "development", "EMAIL_VERIFICATION_REQUIRED": "false", "PREDICTION_TRAINING": "inline",
        "SMTP_HOST": "", "LOG_LEVEL": "WARNING",
        **{f"RATE_LIMIT_{n}_PER_MINUTE": "100000" for n in
           ("AUTH", "CLASSIFY", "FEEDBACK", "IMPORT", "IMPORT_PREVIEW", "GENERATE", "REVIEW")},
    }
    return subprocess.Popen([str(py), "-m", "uvicorn", "app.main:app", "--host", "127.0.0.1", "--port", str(port),
                             "--log-level", "warning", "--no-access-log"],
                            cwd=BACKEND, env=env, stdout=open(work / "backend.log", "wb"), stderr=subprocess.STDOUT)


def stop(proc: subprocess.Popen) -> None:
    if proc.poll() is None:
        if os.name == "nt":
            subprocess.run(["taskkill", "/F", "/T", "/PID", str(proc.pid)], capture_output=True)
        else:
            proc.terminate()


async def wait_ready(base: str, proc: subprocess.Popen) -> None:
    async with aiohttp.ClientSession() as s:
        for _ in range(180):
            if proc.poll() is not None:
                raise RuntimeError("the backend stopped while starting")
            try:
                async with s.get(base + "/api/health") as r:
                    if r.status == 200:
                        return
            except aiohttp.ClientError:
                pass
            await asyncio.sleep(0.5)
    raise RuntimeError("the backend did not start")


# ---------------------------------------------------------------- seed data
async def seed(base: str, n_users: int) -> list[str]:
    """Registers test users with three months of transactions and this month's budgets; returns their usernames."""
    names = []
    async with aiohttp.ClientSession() as s:
        for i in range(n_users):
            uname = f"load_user_{i}"
            body = {"first_name": "Load", "last_name": f"User{i}", "email": f"load{i}@example.com", "username": uname, "password": PASSWORD}
            async with s.post(base + "/api/auth/register", json=body) as r:
                assert r.status == 201, await r.text()
            async with s.post(base + "/api/auth/login", json={"email": uname, "password": PASSWORD}) as r:
                h = {"Authorization": f"Bearer {(await r.json())['access_token']}"}
            rows = []
            for back in (3, 2, 1):
                y, m = months_back(back)
                rows.append({"date": f"{y}-{m:02d}-01", "description": "Salary", "amount": 50000, "transaction_type": "income", "category": "Salary", "payment_method": "bank_transfer"})
                for d, (desc, cat, amt) in enumerate([("Groceries", "Food", 3200), ("Metro card", "Transportation", 800), ("Electricity bill", "Bills", 2100),
                                                      ("Movie night", "Entertainment", 600), ("Pharmacy", "Healthcare", 450), ("Rent", "Rent", 15000),
                                                      ("Online order", "Shopping", 1800), ("Course fee", "Education", 1200)], start=2):
                    rows.append({"date": f"{y}-{m:02d}-{d:02d}", "description": desc, "amount": amt + random.randint(0, 300),
                                 "transaction_type": "expense", "category": cat, "payment_method": "upi"})
            await asyncio.gather(*(s.post(base + "/api/transactions", json=t, headers=h) for t in rows))
            y, m = months_back(1)
            for cat, amt in (("Food", 3000), ("Bills", 2500), ("Shopping", 1500)):
                await s.post(base + "/api/budgets", json={"category": cat, "month": m, "year": y, "budget_amount": amt}, headers=h)
            names.append(uname)
    return names


# ---------------------------------------------------------------- the load
async def virtual_user(vu: int, base: str, username: str, stop_at: float, think: tuple[float, float], results: list, t0: float) -> None:
    eps = endpoints()
    weights = [w for _, _, w in eps]
    timeout = aiohttp.ClientTimeout(total=30)
    async with aiohttp.ClientSession(timeout=timeout) as s:
        async def call(name: str, method: str, path: str, **kw):
            start = time.perf_counter()
            status, error = 0, ""
            try:
                async with s.request(method, base + path, **kw) as r:
                    data = await r.read()
                    status = r.status
                    if status >= 400:
                        error = data[:200].decode(errors="ignore")
            except Exception as e:                       # timeouts, refused connections
                error = f"{type(e).__name__}: {e}"[:200]
            ms = (time.perf_counter() - start) * 1000
            results.append((round(start - t0, 3), vu, name, status, round(ms, 2), error))
            return status, data if status == 200 else None

        status, data = await call("POST /api/auth/login", "POST", "/api/auth/login", json={"email": username, "password": PASSWORD})
        if status != 200:
            return
        headers = {"Authorization": f"Bearer {json.loads(data)['access_token']}"}
        while time.perf_counter() < stop_at:
            name, path, _ = random.choices(eps, weights)[0]
            await call(name, "GET", path, headers=headers)
            if think[1] > 0:
                await asyncio.sleep(random.uniform(*think))


async def run_load(base: str, users: list[str], n_vus: int, duration: int, think: tuple[float, float], ramp: float) -> tuple[list, float]:
    results: list = []
    t0 = time.perf_counter()
    stop_at = t0 + duration

    async def delayed(i: int):
        await asyncio.sleep(ramp * i / max(n_vus, 1))      # gentle ramp-up so all users are not born in the same millisecond
        await virtual_user(i + 1, base, users[i % len(users)], stop_at, think, results, t0)

    await asyncio.gather(*(delayed(i) for i in range(n_vus)))
    return results, time.perf_counter() - t0


# ---------------------------------------------------------------- report
def pct(values: list[float], p: float) -> float:
    if not values:
        return 0.0
    v = sorted(values)
    k = (len(v) - 1) * p / 100
    f = int(k)
    return v[f] + (v[min(f + 1, len(v) - 1)] - v[f]) * (k - f)


def stats(rows: list) -> dict:
    ms = [r[4] for r in rows]
    errors = sum(1 for r in rows if not (200 <= r[3] < 300))
    return {"count": len(rows), "errors": errors, "error_rate": errors / len(rows) if rows else 0,
            "avg": statistics.fmean(ms) if ms else 0, "min": min(ms, default=0), "max": max(ms, default=0),
            "p50": pct(ms, 50), "p90": pct(ms, 90), "p95": pct(ms, 95), "p99": pct(ms, 99)}


def header(ws, row: int = 1) -> None:
    for c in ws[row]:
        c.font = Font(bold=True, color="FFFFFF")
        c.fill = PatternFill("solid", fgColor=NAVY)


def widths(ws, ws_widths) -> None:
    for i, w in enumerate(ws_widths, 1):
        ws.column_dimensions[get_column_letter(i)].width = w


def write_report(results: list, args, elapsed: float, started: datetime, seeded: int) -> Path:
    s = stats(results)
    rps = s["count"] / elapsed if elapsed else 0
    passed = s["avg"] <= MAX_AVG_MS and s["p95"] <= MAX_P95_MS and s["error_rate"] <= MAX_ERROR_RATE
    wb = Workbook()

    ws = wb.active
    ws.title = "Summary"
    ws["A1"] = "FinMonitor API: baseline load test"
    ws["A1"].font = Font(bold=True, size=16, color=NAVY)
    think = "none" if args.think_max == 0 else f"{args.think_min}-{args.think_max} s"
    rows = [
        ("Test type", "Baseline / load test"), ("Started", started.strftime("%Y-%m-%d %H:%M:%S")),
        ("Virtual users (concurrent)", args.users), ("Planned duration (s)", args.duration), ("Actual duration (s)", round(elapsed, 1)),
        ("Think time between requests", think), ("Ramp-up (s)", args.ramp), ("Seeded test accounts", seeded),
        ("Server", "uvicorn, 1 worker, SQLite (throwaway copy)"), ("", ""),
        ("Total requests", s["count"]), ("Requests per second (RPS)", round(rps, 1)),
        ("Successful requests", s["count"] - s["errors"]), ("Failed requests", s["errors"]), ("Error rate", s["error_rate"]), ("", ""),
        ("Average response time (ms)", round(s["avg"], 1)), ("Min response time (ms)", round(s["min"], 1)),
        ("Max response time (ms)", round(s["max"], 1)), ("Median / p50 (ms)", round(s["p50"], 1)),
        ("p90 (ms)", round(s["p90"], 1)), ("p95 (ms)", round(s["p95"], 1)), ("p99 (ms)", round(s["p99"], 1)), ("", ""),
        ("Pass criteria", f"avg <= {MAX_AVG_MS} ms, p95 <= {MAX_P95_MS} ms, errors <= {MAX_ERROR_RATE:.0%}"),
        ("Verdict", "PASS" if passed else "FAIL"),
    ]
    for i, (k, v) in enumerate(rows, 3):
        ws.cell(i, 1, k).font = Font(bold=True)
        ws.cell(i, 2, v)
        if k == "Error rate":
            ws.cell(i, 2).number_format = "0.00%"
        if k == "Verdict":
            ws.cell(i, 2).font = Font(bold=True)
            ws.cell(i, 2).fill = PatternFill("solid", fgColor=GREEN if passed else RED)
    widths(ws, [32, 48])

    we = wb.create_sheet("Endpoints")
    we.append(["Endpoint", "Requests", "Share", "RPS", "Errors", "Error rate", "Avg (ms)", "Min (ms)", "Max (ms)", "p50 (ms)", "p90 (ms)", "p95 (ms)", "p99 (ms)"])
    for name in sorted({r[2] for r in results}, key=lambda n: -sum(1 for r in results if r[2] == n)):
        e = stats([r for r in results if r[2] == name])
        we.append([name, e["count"], e["count"] / s["count"], round(e["count"] / elapsed, 1), e["errors"], e["error_rate"],
                   *(round(e[k], 1) for k in ("avg", "min", "max", "p50", "p90", "p95", "p99"))])
        row = we.max_row
        we.cell(row, 3).number_format = "0.0%"
        we.cell(row, 6).number_format = "0.00%"
        we.cell(row, 12).fill = PatternFill("solid", fgColor=GREEN if e["p95"] <= MAX_P95_MS else RED)
    we.append(["ALL", s["count"], 1, round(rps, 1), s["errors"], s["error_rate"], *(round(s[k], 1) for k in ("avg", "min", "max", "p50", "p90", "p95", "p99"))])
    for c in we[we.max_row]:
        c.font = Font(bold=True)
    we.cell(we.max_row, 3).number_format = "0.0%"
    we.cell(we.max_row, 6).number_format = "0.00%"
    header(we)
    widths(we, [32, 10, 8, 8, 8, 10, 10, 10, 10, 10, 10, 10, 10])

    wt = wb.create_sheet("Timeline")
    wt.append(["Second", "Requests (RPS)", "Errors", "Avg (ms)", "p95 (ms)", "Max (ms)"])
    for sec in range(int(elapsed) + 1):
        b = [r for r in results if int(r[0]) == sec]
        if b:
            t = stats(b)
            wt.append([sec, t["count"], t["errors"], round(t["avg"], 1), round(t["p95"], 1), round(t["max"], 1)])
    header(wt)
    widths(wt, [9, 15, 9, 10, 10, 10])
    n = wt.max_row
    for title, cols, anchor, ytitle in (("Requests per second", (2, 2), "H2", "req/s"), ("Response time over the test", (4, 5), "H20", "ms")):
        ch = LineChart()
        ch.title, ch.y_axis.title, ch.x_axis.title = title, ytitle, "second"
        ch.add_data(Reference(wt, min_col=cols[0], max_col=cols[1], min_row=1, max_row=n), titles_from_data=True)
        ch.set_categories(Reference(wt, min_col=1, min_row=2, max_row=n))
        ch.height, ch.width = 8, 18
        wt.add_chart(ch, anchor)

    wr = wb.create_sheet("Requests")
    wr.append(["Time (s)", "Virtual user", "Endpoint", "HTTP status", "Response time (ms)", "Error"])
    for r in results:
        wr.append(list(r))
    header(wr)
    widths(wr, [10, 13, 32, 12, 18, 60])
    wr.freeze_panes = "A2"
    wr.auto_filter.ref = wr.dimensions

    out_dir = HERE / "reports"
    out_dir.mkdir(exist_ok=True)
    out = out_dir / f"load_test_{started.strftime('%Y%m%d_%H%M%S')}.xlsx"
    wb.save(out)
    wb.save(out_dir / "load_test_latest.xlsx")

    verdict = "PASS" if passed else "FAIL"
    figures = [["Virtual users", args.users], ["Duration (s)", round(elapsed, 1)], ["Total requests", s["count"]],
               ["Requests per second", round(rps, 1)], ["Errors", f"{s['errors']} ({s['error_rate']:.2%})"],
               ["Average (ms)", round(s["avg"], 1)], ["Min (ms)", round(s["min"], 1)], ["Max (ms)", round(s["max"], 1)],
               ["p95 (ms)", round(s["p95"], 1)], ["p99 (ms)", round(s["p99"], 1)]]
    ep_rows = [[r[0].value, r[1].value, r[3].value, r[4].value, r[6].value, r[7].value, r[8].value, r[11].value]
               for r in we.iter_rows(min_row=2)]
    page = render("FinMonitor API: baseline load test", f"{args.users} virtual users for {args.duration} s, think time {think}", [
        ("Verdict", verdict, "ok" if passed else "bad"), ("Requests / second", round(rps, 1), ""), ("Total requests", s["count"], ""),
        ("Error rate", f"{s['error_rate']:.2%}", "ok" if s["error_rate"] <= MAX_ERROR_RATE else "bad"),
        ("Average", f"{s['avg']:.0f} ms", "ok" if s["avg"] <= MAX_AVG_MS else "bad"), ("Min", f"{s['min']:.0f} ms", ""),
        ("Max", f"{s['max']:.0f} ms", ""), ("p95", f"{s['p95']:.0f} ms", "ok" if s["p95"] <= MAX_P95_MS else "bad")], [
        ("Per endpoint", ["Endpoint", "Requests", "RPS", "Errors", "Avg (ms)", "Min (ms)", "Max (ms)", "p95 (ms)"], ep_rows, None),
        ("Pass criteria", ["Rule", "Limit"], [["Average response time", f"<= {MAX_AVG_MS} ms"], ["p95 response time", f"<= {MAX_P95_MS} ms"],
                                             ["Error rate", f"<= {MAX_ERROR_RATE:.0%}"]], None)])
    (out_dir / "load_test_latest.html").write_text(page, encoding="utf-8")
    md = "\n".join([f"## Load test (Python, {args.users} users): {verdict}", "", markdown_table(["Measure", "Value"], figures), ""])
    (out_dir / "load_summary.md").write_text(md, encoding="utf-8")
    return out


# ---------------------------------------------------------------- main
async def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--users", type=int, default=100, help="concurrent virtual users (default 100)")
    ap.add_argument("--duration", type=int, default=60, help="seconds of load (default 60)")
    ap.add_argument("--think-min", type=float, default=0.5)
    ap.add_argument("--think-max", type=float, default=1.5, help="0 = no pause between requests (maximum throughput)")
    ap.add_argument("--ramp", type=float, default=5, help="seconds over which the users start (default 5)")
    ap.add_argument("--accounts", type=int, default=10, help="test accounts the users share (default 10)")
    ap.add_argument("--port", type=int, default=8790)
    args = ap.parse_args()

    base = f"http://127.0.0.1:{args.port}"
    work = Path(tempfile.mkdtemp(prefix="finmonitor-load-"))
    proc = start_backend(args.port, work)
    try:
        await wait_ready(base, proc)
        print(f"Seeding {args.accounts} test accounts...")
        users = await seed(base, args.accounts)
        print(f"Running {args.users} virtual users for {args.duration} s...")
        started = datetime.now()
        results, elapsed = await run_load(base, users, args.users, args.duration, (args.think_min, args.think_max), args.ramp)
        s = stats(results)
        print(f"\nRequests: {s['count']}  |  RPS: {s['count'] / elapsed:.1f}  |  errors: {s['errors']} ({s['error_rate']:.2%})")
        print(f"Response time  avg {s['avg']:.0f} ms  |  min {s['min']:.0f} ms  |  max {s['max']:.0f} ms  |  p95 {s['p95']:.0f} ms")
        out = write_report(results, args, elapsed, started, len(users))
        print(f"Excel report: {out}")
        return 0 if s["avg"] <= MAX_AVG_MS and s["p95"] <= MAX_P95_MS and s["error_rate"] <= MAX_ERROR_RATE else 1
    finally:
        stop(proc)
        shutil.rmtree(work, ignore_errors=True)


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
